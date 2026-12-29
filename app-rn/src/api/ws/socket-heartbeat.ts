/**
 * E2EE 소켓(`/messages/subscribe` · `/kauthor/relay`) 하트비트 (2026-10-20) · 채팅 소켓(`/ws`)
 * 생존 확인 (2026-10-27).
 *
 * ## 왜
 *
 * 망이 바뀌거나(와이파이 ↔ LTE) 기기가 잠들었다 깨면, OS 는 소켓을 "열림" 으로 둔 채
 * 실제로는 끊긴 상태(half-open)로 남길 수 있다. 그동안 앱은 연결된 줄 알고 다시 붙지
 * 않고, 서버가 보내는 메시지 · 키는 어디에도 닿지 않는다. 앱을 껐다 켜야 풀렸다.
 *
 * 25초마다 `{"type":"ping"}` 을 보내고, 10초 안에 **아무 프레임도** 안 오면 죽은 소켓으로
 * 보고 새로 붙는다. 서버는 ping 에 `{"type":"pong"}` 으로 답한다(서버 messages.py ·
 * kauthor.py · ws.py). 다시 붙으면 서버가 못 받은 메시지를 큐에서 다시 보낸다.
 *
 * ## 옛 서버
 *
 * ping 에 답하지 않는 서버(이 기능 이전 배포)에서는 무응답이 정상이다. 그걸 죽음으로
 * 보면 25초마다 끊고 붙기를 반복한다. 그래서 **pong 을 한 번이라도 받은 뒤에만** 무응답을
 * 죽음으로 본다 — 앱 실행 동안 두 소켓이 함께 기억한다(같은 서버다).
 *
 * 채팅 소켓(`/ws`)은 이 기억을 함께 쓰지 않는다 (2026-10-27 · `PONG_SCOPE.connection`).
 * `/ws` 의 pong 은 메시지 소켓보다 늦게 배포됐다 — 메시지 소켓의 pong 을 보고 `/ws` 도 답할
 * 거라 믿으면, 옛 서버에서 `/ws` 를 25초마다 끊고 붙이고 그때마다 친구들에게 접속/끊김이
 * 오간다. 그래서 그 소켓은 **이 연결에서 직접 받은 pong** 만 본다.
 */

export const HEARTBEAT_INTERVAL_MS = 25_000;
export const PONG_TIMEOUT_MS = 10_000;
/** 앱이 앞으로 나왔을 때는 더 짧게 기다린다 — 사용자가 화면을 보고 있다. */
export const FOREGROUND_PONG_TIMEOUT_MS = 5_000;

export const PING_FRAME = JSON.stringify({ type: 'ping' });

/** 메시지 · K_author 소켓의 `checkAlive` 옵션. */
export interface CheckAliveOptions {
  /**
   * 이 소켓이 죽었다고 의심할 근거가 있다 — 서버가 원격 알림(FCM)을 보냈다 (2026-11-26).
   *
   * 서버는 열린 소켓으로 보낸 봉투에 5초 동안 ACK 가 없을 때만 원격 알림을 보낸다
   * (`messages.py::_push_fcm_best_effort`). 그러니 알림이 왔는데 그동안 소켓에서 아무것도
   * 못 들었다면 ping 으로 다시 5초를 기다릴 이유가 없다 — 바로 새로 붙어 큐를 받는다.
   * 최근에 무엇이든 들었으면(수신 처리가 밀려 ACK 가 늦은 것) 예전처럼 ping 으로 확인만 한다.
   */
  suspectDead?: boolean;
}

let serverAnswersPing = false;

/** "서버가 ping 에 답한다" 를 어디에 기억하나 — 위 "옛 서버" 참고. */
export const PONG_SCOPE = {
  /** 앱 실행 동안 메시지 · K_author 소켓이 함께 기억한다 (기본 · 예전 그대로). */
  shared: 'shared',
  /** 이 연결에서 받은 pong 만 본다. 다시 열면(`start`) 처음부터 다시 배운다. */
  connection: 'connection',
} as const;
export type PongScope = (typeof PONG_SCOPE)[keyof typeof PONG_SCOPE];

/** 테스트 격리. */
export function __resetHeartbeatServerSupportForTest(): void {
  serverAnswersPing = false;
}

/** 이 프레임이 서버의 pong 인지. */
export function isPongFrame(frame: Record<string, unknown>): boolean {
  return frame['type'] === 'pong';
}

export interface HeartbeatHost {
  /** 지금 열린 소켓으로 보낸다. 열린 소켓이 없으면 아무것도 하지 않는다. */
  sendNow(text: string): void;
  /** 죽은 소켓 — 버리고 새로 붙어라. */
  onDead(reason: string): void;
}

export class SocketHeartbeat {
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  /** 지금 기다리는 답의 마감 시각 (`probe`). */
  private deadlineAt = 0;
  /** 마지막으로 서버에서 무엇이든 들은 시각 (열린 순간 포함). */
  private lastInboundAt = 0;
  /** `PONG_SCOPE.connection` 일 때 — 지금 연결에서 pong 을 받았나. */
  private connectionAnswersPing = false;

  constructor(
    private readonly host: HeartbeatHost,
    private readonly intervalMs: number = HEARTBEAT_INTERVAL_MS,
    private readonly timeoutMs: number = PONG_TIMEOUT_MS,
    private readonly pongScope: PongScope = PONG_SCOPE.shared,
  ) {}

  /** 소켓이 열렸다. */
  start(): void {
    this.stop();
    // 새 연결이다 — 연결 단위로 기억하는 쪽은 처음부터 다시 배운다.
    this.connectionAnswersPing = false;
    this.lastInboundAt = Date.now();
    this.intervalTimer = setInterval(() => this.probe(this.timeoutMs), this.intervalMs);
    // Node(테스트)에서는 이 타이머 하나 때문에 프로세스가 안 끝나지 않게 한다. RN 에서는 없는 메서드다.
    (this.intervalTimer as { unref?: () => void }).unref?.();
  }

  /** 소켓이 닫혔다 · 닫는다. */
  stop(): void {
    if (this.intervalTimer !== null) clearInterval(this.intervalTimer);
    this.intervalTimer = null;
    this.clearDeadline();
  }

  /** 서버에서 프레임이 왔다 — 살아 있다. */
  noteInbound(frame: Record<string, unknown>): void {
    if (isPongFrame(frame)) {
      if (this.pongScope === PONG_SCOPE.connection) this.connectionAnswersPing = true;
      else serverAnswersPing = true;
    }
    this.lastInboundAt = Date.now();
    this.clearDeadline();
  }

  /** 서버에서 마지막으로 무엇이든 들은 지 몇 ms 지났나. */
  quietForMs(): number {
    return Date.now() - this.lastInboundAt;
  }

  /**
   * 지금 ping 을 보내고 `timeoutMs` 안에 답이 없으면 죽은 소켓으로 본다.
   *
   * 이미 답을 기다리는 중이면 마감이 **더 이른 쪽**을 따른다 (2026-11-26). 안드로이드는 앱이
   * 백그라운드에 있는 동안 JS 타이머를 멈춰 두었다가 앞으로 나올 때 밀린 하트비트를 한꺼번에
   * 돌린다. 그 하트비트가 10초 마감을 먼저 걸면, 바로 뒤의 "앞으로 나옴" 확인(5초)이 무시돼
   * 죽은 소켓을 알아채는 데 두 배가 걸렸다.
   */
  probe(timeoutMs: number = this.timeoutMs): void {
    this.host.sendNow(PING_FRAME);
    const dueAt = Date.now() + timeoutMs;
    if (this.deadlineTimer !== null) {
      if (dueAt >= this.deadlineAt) return; // 이미 같거나 더 이른 마감으로 기다리는 중.
      clearTimeout(this.deadlineTimer);
    }
    this.deadlineAt = dueAt;
    this.deadlineTimer = setTimeout(() => {
      this.deadlineTimer = null;
      if (!this.answersPing()) return; // 옛 서버 — 무응답이 정상이다.
      this.host.onDead(`no frame within ${timeoutMs}ms after ping`);
    }, timeoutMs);
    (this.deadlineTimer as { unref?: () => void }).unref?.();
  }

  private answersPing(): boolean {
    return this.pongScope === PONG_SCOPE.connection
      ? this.connectionAnswersPing
      : serverAnswersPing;
  }

  private clearDeadline(): void {
    if (this.deadlineTimer !== null) clearTimeout(this.deadlineTimer);
    this.deadlineTimer = null;
  }
}
