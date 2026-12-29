import { isSameLoginSession } from '../jwt-claims';

import { parseWsFrame, type WsEnvelope } from './events';
import {
  FOREGROUND_PONG_TIMEOUT_MS,
  isPongFrame,
  PONG_SCOPE,
  PONG_TIMEOUT_MS,
  SocketHeartbeat,
} from './socket-heartbeat';

/**
 * Realtime `/ws` client — a TypeScript port of the legacy Android
 * `ChatSocketClient.kt`. Owns the connection lifecycle: Bearer-header
 * handshake, exponential reconnect backoff, a pending-send queue flushed on
 * (re)connect, and inbound-frame dispatch.
 *
 * Inbound frames are parsed through the PERMISSIVE envelope from `events.ts`
 * (`{type, ts?}` + passthrough) so unknown event types are still delivered to
 * subscribers — never dropped. Per-type refinement is the subscriber's job.
 * Outbound frames are built with the `ws/outbound.ts` helpers and passed to
 * `send()`.
 *
 * Two frames are synthesized client-side (not sent by the server):
 *  - `ws_open` — emitted right after the socket opens (mirrors the legacy
 *    client; consumers re-request `my_rooms`, etc.).
 *  - `unauthorized` — emitted when the server closes with 1008 (bad/expired
 *    token); reconnection stops until the caller `connect()`s again with a
 *    fresh token, avoiding a busy auth-failure loop.
 */

/** Structural subset of WebSocket used here (RN/browser/global compatible). */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

export type WsEventHandler = (event: WsEnvelope) => void;
export type Unsubscribe = () => void;

export interface ChatSocketOptions {
  /** Full `/ws` URL (e.g. `ws://host:5000/ws`). */
  url: string;
  /** Bearer source — re-read on every (re)connect so a refreshed token is used. */
  getToken: () => string | null | undefined;
  /** Socket factory (override in tests / to inject the RN header handshake). */
  createWebSocket?: (url: string, token: string) => WebSocketLike;
  /** Reconnect backoff in ms; index clamps to the last entry (the cap). */
  backoffMs?: number[];
  /**
   * 열려 있는 동안 이 간격(ms)으로 `{type:'hb'}` 를 보낸다. 미지정 · 0 이면 안 보낸다.
   *
   * 서버가 마지막 소켓이 끊길 때 "살아 있다가 끊겼나(앱 종료) · 이미 조용했나(iOS
   * 백그라운드 정지 · 네트워크)" 를 이걸로 가른다(server `ws.offline_reason`). 상대 앱은
   * 앞의 경우에만 비밀 메시지를 잠근다 (2026-10-21).
   */
  heartbeatMs?: number;
  /**
   * 생존 확인 ping 간격(ms) — 미지정 · 0 이면 끈다 (2026-10-27).
   *
   * 위 `hb` 는 서버에 "살아 있다" 를 알리는 한 방향 신호라, 반쯤 끊긴(half-open) 소켓을 **앱이**
   * 알아채지는 못한다. 그동안 읽음 커서 같은 상대 신호가 몇 분씩 조용히 사라졌다. 메시지 ·
   * K_author 소켓과 같은 규칙(`socket-heartbeat.ts`)으로 `{type:'ping'}` 을 보내고, **이 연결에서
   * pong 을 한 번이라도 받은 뒤에만** 무응답을 죽음으로 본다 — ping 을 모르는 옛 서버에서는
   * pong 이 안 오므로 끊지 않는다.
   */
  pingIntervalMs?: number;
  /** ping 뒤 무응답 한도(ms) · 기본 `socket-heartbeat.ts`. */
  pongTimeoutMs?: number;
}

/**
 * 재연결 백오프. **상한이 곧 복구 지연**이다 — 네트워크가 돌아와도 다음 타이머가
 * 돌기 전까지는 아무 일도 안 일어난다.
 *
 * ⚠️ 예전 상한은 30초였다. 인터넷이 잠깐 끊겼다 돌아오면 그동안 시도가 쌓여
 * 30초 간격까지 올라가 있고, 사용자가 와이파이를 고쳐도 앱은 최대 30초를 더
 * 끊긴 채로 있었다(제보: "다시 연결했는데 앱은 인식을 못 한다").
 *
 * 상한을 10초로 낮춘다. 진짜로 오프라인일 때 시도가 조금 늘지만(10초마다 한 번),
 * 채팅 앱에서 30초를 끊긴 채 두는 비용이 훨씬 크다. 그리고 아래 `reconnectNow`
 * 가 있으면 대부분은 타이머를 기다리지도 않는다.
 */
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 8000, 10000];
const NORMAL_CLOSURE = 1000;
const POLICY_VIOLATION = 1008;
const HEARTBEAT_FRAME = JSON.stringify({ type: 'hb' });
/** 마지막 `hb` 뒤 이 안에 끊기면 서버가 "앱 종료" 로 읽는다(`ws.py WS_HB_ALIVE_WINDOW_S` 15초). */
const HB_CLOSED_WINDOW_MS = 16_000;
/**
 * 무응답으로 버린 소켓을 **새 소켓이 열린 뒤에** 닫는다 — 늦어도 이만큼 지나면 닫는다.
 *
 * 먼저 닫으면 서버가 "마지막 소켓이 끊겼다" 로 보고 친구들에게 끊김을 알릴 수 있다(신호가
 * 최근이라 앱 종료로 읽혀 상대 화면이 비밀 메시지를 잠근다). 새 소켓이 먼저 붙어 있으면 서버는
 * 그냥 소켓 하나를 정리할 뿐이다. 정말 끊긴 소켓이면 언제 닫든 같다.
 *
 * ⚠️ 서버의 앱 종료 판정 창(`WS_HB_ALIVE_WINDOW_S` 15초) + 하트비트 간격(5초)보다 길어야 한다.
 * 버리는 순간 하트비트도 멈추므로, 새 소켓이 끝내 안 열려 이 타이머가 닫을 때는 마지막 hb 가
 * 이만큼 오래된 것이 된다. 창 안에서 닫으면 서버가 `closed`(앱 종료)로 읽어 상대 화면이 내 비밀
 * 메시지를 잠근다 — 망이 느려 pong 이 늦었을 뿐 앱은 앞에 떠 있는데도. 창 밖이면 `stale` 이라
 * 잠그지 않는다. 늦게 도착한 hb 를 감안해 여유를 더 둔다.
 */
export const RETIRE_GRACE_MS = 25_000;

/**
 * Default RN/browser factory. RN's `WebSocket` accepts a third `options`
 * argument carrying request headers, which is how the Bearer handshake is sent
 * (the server reads `Authorization: Bearer …`). The DOM lib types omit it, so
 * the constructor is narrowed locally.
 */
function defaultCreateWebSocket(url: string, token: string): WebSocketLike {
  const Ctor = (globalThis as { WebSocket?: unknown }).WebSocket as
    | (new (
        url: string,
        protocols?: string | string[],
        options?: { headers?: Record<string, string> },
      ) => WebSocketLike)
    | undefined;
  if (!Ctor) throw new Error('global WebSocket is not available');
  return new Ctor(url, undefined, { headers: { Authorization: `Bearer ${token}` } });
}

export class ChatSocket {
  private ws: WebSocketLike | null = null;
  private shouldStayConnected = false;
  private isOpen = false;
  private tokenUsed: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pending: string[] = [];
  private readonly anyHandlers = new Set<WsEventHandler>();
  private readonly typeHandlers = new Map<string, Set<WsEventHandler>>();
  /** 생존 확인 (`pingIntervalMs`). 끈 경우 null. */
  private readonly liveness: SocketHeartbeat | null;
  /** 무응답으로 버렸지만 아직 닫지 않은 소켓 (`RETIRE_GRACE_MS`). */
  private retiring: WebSocketLike | null = null;
  private retireTimer: ReturnType<typeof setTimeout> | null = null;
  /** 앱이 뒤에 있다 — `hb` 를 보내지 않고 새로 붙지도 않는다 (`quiet` · `park`). */
  private held = false;
  /** 마지막으로 `hb` 를 보낸 시각. */
  private lastBeatAt = 0;

  constructor(private readonly options: ChatSocketOptions) {
    const pingMs = options.pingIntervalMs ?? 0;
    this.liveness =
      pingMs > 0
        ? new SocketHeartbeat(
            {
              sendNow: (text) => {
                if (this.ws && this.isOpen) this.ws.send(text);
              },
              onDead: (reason) => this.restartAfterSilence(reason),
            },
            pingMs,
            options.pongTimeoutMs ?? PONG_TIMEOUT_MS,
            // ⚠️ 메시지 소켓이 배운 "서버가 답한다" 를 빌려 쓰지 않는다 (`PONG_SCOPE` 주석).
            PONG_SCOPE.connection,
          )
        : null;
  }

  /** True while the socket is open. */
  get connected(): boolean {
    return this.isOpen;
  }

  /**
   * Open the socket (idempotent for the same token while open/connecting).
   * Returns false if no token is available yet.
   */
  connect(): boolean {
    const token = this.options.getToken();
    if (!token) return false;
    this.shouldStayConnected = true;
    if (this.held) return true; // `unpark` 뒤의 `reconnectNow` 가 붙인다.

    // 같은 로그인의 갱신된 토큰이면 살아 있는 소켓을 그대로 둔다 (2026-10-27). 옛 토큰은
    // 아직 유효하고, 서버는 접속할 때만 토큰을 본다. 끊겨서 다시 붙을 때 여기로 오면 `ws` 가
    // null 이라 아래에서 지금 토큰으로 새로 붙는다. 계정이 바뀌거나 다시 로그인한 토큰
    // (세대가 다르다)은 예전처럼 갈아 끼운다 — `isSameLoginSession` 주석.
    if (
      (this.tokenUsed === token || isSameLoginSession(this.tokenUsed, token)) &&
      (this.isOpen || this.ws !== null)
    ) {
      return true;
    }

    if (this.ws) {
      // Replacing the live socket (e.g. token changed): close it so the server
      // does not keep a now-orphaned connection alive until its own reap
      // (presence-aware servers would over-count the user's connections).
      // Mirrors the legacy ChatSocketClient.kt `webSocket?.cancel()`. Handlers
      // are detached first, so this close() never re-enters handleClose.
      const previous = this.ws;
      this.teardown(previous);
      previous.close(NORMAL_CLOSURE);
      this.ws = null;
      this.isOpen = false;
    }

    this.tokenUsed = token;
    const factory = this.options.createWebSocket ?? defaultCreateWebSocket;
    const ws = factory(this.options.url, token);
    this.ws = ws;
    ws.onopen = () => this.handleOpen(ws);
    ws.onmessage = (event) => this.handleMessage(event);
    ws.onclose = (event) => this.handleClose(ws, event);
    ws.onerror = () => this.handleError(ws);
    return true;
  }

  /**
   * **지금 즉시** 다시 붙는다 — 네트워크가 돌아왔을 때처럼 "기다릴 이유가 없어진"
   * 순간에 부른다.
   *
   * 백오프는 "서버가 죽었을 때 몰려가지 않기" 위한 것이다. 그런데 원인이 내 쪽
   * 네트워크였다가 복구된 경우엔 기다릴 이유가 사라지므로, 쌓인 시도 횟수를
   * 0으로 되돌리고 대기 중인 타이머도 버린다.
   *
   * ⚠️ 살아 있지 않은 소켓은 **먼저 버린다.** 네트워크가 끊기면 `ws` 가 null 이
   * 아닌 채로 반쯤 죽어 있을 수 있는데, 그대로 두면 `connect()` 가 "이미 있음"
   * 으로 판단해 그냥 true 만 돌려주고 아무것도 안 한다.
   *
   * 의도적으로 끊은 상태(로그아웃)는 건드리지 않는다.
   *
   * 열려 있으면 ping 으로 확인만 한다 (2026-10-27 · `pingIntervalMs`). 백그라운드에서 끊긴
   * 소켓이 "열림" 으로 남아 있으면 짧게 기다렸다 새로 붙는다 — 이 연결에서 pong 을 받아 본
   * 적이 없으면(옛 서버) 아무 일도 없다.
   */
  reconnectNow(): boolean {
    if (!this.shouldStayConnected) return false;
    if (this.isOpen) {
      this.liveness?.probe(FOREGROUND_PONG_TIMEOUT_MS);
      return true;
    }
    this.clearReconnect();
    this.reconnectAttempt = 0;
    if (this.ws !== null) {
      const stale = this.ws;
      this.teardown(stale);
      try {
        stale.close(NORMAL_CLOSURE);
      } catch {
        // 이미 죽은 소켓 — 닫기 실패는 무시한다.
      }
      this.ws = null;
      this.isOpen = false;
    }
    if (this.connect()) return true;
    this.scheduleReconnect();
    return false;
  }

  /**
   * 앱이 뒤로 갔다 — `hb` 를 멈춘다 (2026-12-11). 예전에는 OS 가 앱을 재워 저절로 멈췄는데, 모듈을 계속
   * 확인하는 동안에는 앱이 깨어 있다. 계속 보내면 나중에 끊길 때 서버가 "앱 종료"(`closed`)로 읽어 상대
   * 화면이 내 비밀 메시지를 잠근다. 그동안 끊겨도 다시 붙지 않는다.
   */
  quiet(): void {
    this.held = true;
    this.stopHeartbeat();
  }

  /** 앱이 뒤에 오래 있다 — 로그인 · 보낼 것은 그대로 두고 연결만 쉰다. `unpark` 전에는 다시 붙지 않는다. */
  park(): void {
    this.held = true;
    // 뒤로 간 뒤 늦게 붙어 방금 `hb` 를 보냈다 — 지금 끊으면 서버가 "앱 종료" 로 읽는다.
    if (this.isOpen && Date.now() - this.lastBeatAt < HB_CLOSED_WINDOW_MS) {
      setTimeout(() => this.held && this.park(), HB_CLOSED_WINDOW_MS);
      return;
    }
    this.clearReconnect();
    this.closeRetiring();
    const ws = this.ws;
    this.ws = null;
    this.isOpen = false;
    if (ws) {
      this.teardown(ws);
      ws.close(NORMAL_CLOSURE);
    }
  }

  /** 앱이 앞으로 왔다 — 다시 붙는 것은 이어서 부르는 `reconnectNow` 가 한다. */
  unpark(): void {
    if (!this.held) return;
    this.held = false;
    if (this.ws && this.isOpen) this.startHeartbeat(this.ws);
  }

  /** Close intentionally (no reconnect) and drop any queued sends. */
  disconnect(): void {
    this.shouldStayConnected = false;
    this.held = false; // 뒤에서 로그아웃돼도 다음 로그인은 바로 붙는다
    this.isOpen = false;
    this.tokenUsed = null;
    this.clearReconnect();
    this.liveness?.stop();
    this.closeRetiring();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      this.teardown(ws);
      ws.close(NORMAL_CLOSURE, 'client close');
    }
    this.pending.length = 0;
  }

  /** Send an outbound frame (queued + flushed on open if not yet connected). */
  send(frame: object): void {
    const text = JSON.stringify(frame);
    if (this.ws && this.isOpen) {
      this.ws.send(text);
    } else {
      this.pending.push(text);
    }
  }

  /** Subscribe to every inbound (and synthesized) frame. Returns a disposer. */
  onEvent(handler: WsEventHandler): Unsubscribe {
    this.anyHandlers.add(handler);
    return () => this.anyHandlers.delete(handler);
  }

  /** Subscribe to frames of a single `type`. Returns a disposer. */
  onType(type: string, handler: WsEventHandler): Unsubscribe {
    let set = this.typeHandlers.get(type);
    if (!set) {
      set = new Set();
      this.typeHandlers.set(type, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  // --- internals -------------------------------------------------------------

  private handleOpen(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    this.isOpen = true;
    this.reconnectAttempt = 0;
    const toFlush = this.pending.splice(0, this.pending.length);
    for (const text of toFlush) ws.send(text);
    this.startHeartbeat(ws);
    if (this.liveness) {
      this.liveness.start();
      // 열리자마자 한 번 — 이 연결이 pong 을 주는 서버인지 바로 배운다. 첫 ping 을 25초 뒤로
      // 미루면 그 사이 반쯤 끊겨도 알아챌 수 없다.
      this.liveness.probe();
    }
    // 새 소켓이 붙었으니 무응답으로 버린 소켓을 이제 닫는다 (`RETIRE_GRACE_MS`).
    this.closeRetiring();
    this.dispatch({ type: 'ws_open' });
  }

  /** 열리자마자 한 번 보내고 이후 주기마다 — 서버가 이 소켓이 신호를 아는 앱인지 바로 안다. */
  private startHeartbeat(ws: WebSocketLike): void {
    this.stopHeartbeat();
    const ms = this.options.heartbeatMs ?? 0;
    if (ms <= 0) return;
    const beat = () => {
      if (this.ws !== ws || !this.isOpen) return;
      this.lastBeatAt = Date.now();
      try {
        ws.send(HEARTBEAT_FRAME);
      } catch {
        // 막 닫히는 소켓 — 다음 open 에서 다시 시작한다.
      }
    };
    beat();
    // 뒤로 가는 순간 붙던 소켓 — 한 번은 보내야 서버가 신호를 아는 앱으로 본다.
    if (!this.held) this.heartbeatTimer = setInterval(beat, ms);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private handleMessage(event: { data: unknown }): void {
    let frame: WsEnvelope;
    try {
      const raw: unknown = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (raw !== null && typeof raw === 'object') {
        const record = raw as Record<string, unknown>;
        // 무엇이 왔든 소켓은 살아 있다 (pong · 신호 · 목록 갱신).
        this.liveness?.noteInbound(record);
        // pong 은 생존 확인용이라 구독자에게 넘기지 않는다.
        if (isPongFrame(record)) return;
      }
      frame = parseWsFrame(raw);
    } catch {
      // Unparseable JSON or a frame with no `type` — tolerate and drop.
      return;
    }
    this.dispatch(frame);
  }

  /**
   * 하트비트 무응답 — 죽은 소켓을 버리고 바로 새로 붙는다. 버린 소켓은 새 소켓이 열린 뒤에
   * 닫는다 (`RETIRE_GRACE_MS`).
   */
  private restartAfterSilence(reason: string): void {
    if (!this.shouldStayConnected) return;
    console.warn(`[chat-socket] 소켓 응답 없음 · 다시 연결 · ${reason}`);
    const stale = this.ws;
    this.ws = null;
    this.isOpen = false;
    if (stale) {
      this.teardown(stale);
      this.retire(stale);
    }
    this.clearReconnect();
    if (!this.connect()) this.scheduleReconnect();
  }

  private retire(ws: WebSocketLike): void {
    this.closeRetiring();
    this.retiring = ws;
    this.retireTimer = setTimeout(() => this.closeRetiring(), RETIRE_GRACE_MS);
    (this.retireTimer as { unref?: () => void }).unref?.();
  }

  private closeRetiring(): void {
    if (this.retireTimer !== null) clearTimeout(this.retireTimer);
    this.retireTimer = null;
    const ws = this.retiring;
    this.retiring = null;
    if (ws === null) return;
    try {
      ws.close(NORMAL_CLOSURE);
    } catch {
      // 이미 죽은 소켓 — 닫기 실패는 무시한다.
    }
  }

  private handleClose(ws: WebSocketLike, event: { code: number }): void {
    if (this.ws === ws) {
      this.isOpen = false;
      this.ws = null;
      this.teardown(ws);
    }
    if (event.code === POLICY_VIOLATION) {
      this.dispatch({ type: 'unauthorized' });
      return;
    }
    if (event.code !== NORMAL_CLOSURE) this.scheduleReconnect();
  }

  private handleError(ws: WebSocketLike): void {
    if (this.ws === ws) {
      this.isOpen = false;
      this.ws = null;
      this.teardown(ws);
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.shouldStayConnected) return;
    if (this.reconnectTimer !== null) return;
    const schedule = this.options.backoffMs ?? DEFAULT_BACKOFF_MS;
    const delay = schedule[Math.min(this.reconnectAttempt, schedule.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldStayConnected && !this.isOpen && this.ws === null) {
        if (!this.connect()) this.scheduleReconnect();
      }
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
  }

  private dispatch(frame: WsEnvelope): void {
    for (const handler of this.anyHandlers) handler(frame);
    const set = this.typeHandlers.get(frame.type);
    if (set) for (const handler of set) handler(frame);
  }

  private teardown(ws: WebSocketLike): void {
    this.stopHeartbeat();
    this.liveness?.stop();
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
  }
}
