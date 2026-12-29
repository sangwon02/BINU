/**
 * Dedicated WebSocket client for the Signal-level Normal E2EE endpoint
 * (`/messages/subscribe`).
 *
 * Why a separate socket from `chatSocket` (`/ws`)?
 *   - The legacy `/ws` router (secret chat · non-E2EE features) requires every
 *     inbound frame to carry a top-level `type`; `parseWsFrame` drops frames
 *     without one.
 *   - The Signal `/messages/subscribe` endpoint (server
 *     `binu_server/api/routers/normal_e2ee/messages.py`) pushes **flat** frames
 *     `{delivery_receipt_id, envelope_base64}` with no `type`, and expects the
 *     ack frame to be equally flat: `{delivery_receipt_id}`.
 *   - We keep `chatSocket` untouched (secret chat still uses it) and expose a
 *     minimal parallel singleton for the E2EE downstream.
 *
 * Wire contract (server → client):
 *   `{ delivery_receipt_id: string, envelope_base64: string }` per envelope.
 *   The server also sends `{type: "ack_result", delivery_receipt_id, ok}` after
 *   processing our ack — we ignore those (they carry no work, but we don't
 *   want to route them as deliveries).
 *
 * Wire contract (client → server):
 *   Ack: `{ delivery_receipt_id: string }` — flat, no `type`.
 *
 * Auth: `Authorization: Bearer <jwt>` header (server `extract_token` reads
 * `websocket.headers['authorization']`). RN's `WebSocket` accepts a third
 * `options` argument carrying request headers.
 *
 * Reconnect: same shape as `ChatSocket` — capped exponential backoff, stops on
 * 1008 (policy violation → bad/expired token), auto-flushes any pending acks
 * queued while offline.
 */

import Constants from 'expo-constants';

import { isSameLoginSession } from '@/api/jwt-claims';
import { useAuthStore } from '@/store/auth-store';

import {
  type CheckAliveOptions,
  FOREGROUND_PONG_TIMEOUT_MS,
  SocketHeartbeat,
} from './socket-heartbeat';

/** Structural subset of WebSocket used here (RN/browser/global compatible). */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

/** Server-pushed delivery frame (flat · no `type`). */
export interface NormalDeliveryFrame {
  delivery_receipt_id: string;
  envelope_base64: string;
  /**
   * 서버가 이 봉투를 아이폰 다이내믹 아일랜드(편지 Live Activity)로 실제로 알렸나 (2026-10-27 · 서버
   * `live_activity_alerts`). 접속 때 큐를 비우며 보낸 봉투 중 그런 것에만 붙는다 — 실시간 push 에는
   * 없다. 앱은 이 봉투에서만 자기 배너를 거른다(`chat-notifications.ts`). 이전 서버는 안 싣는다.
   */
  live_activity_alerted?: boolean;
  /**
   * Phase 1 M9 · Slice 9 · Option B · 서버가 · MessageQueue 에 · 저장한 · roomId
   * · opaque relay. 정상 채팅은 · null/미존재 · 비밀 채팅은 · "r_xxxxxxxx".
   * 구독 층 · `normal-message-ws.ts` 가 · 이 값으로 · normal / secret store · 분기.
   */
  conversation_id?: string | null;
  /**
   * Phase 1 · Envelope 스키마 재설계 (2026-08-02) · Sealed Sender (Phase 8) 대비.
   *
   * sender_hint · UI 힌트/디버그 용도만. **인증 판단 · 절대 · 사용 금지.**
   *   Phase 8 · Sealed Sender 도입 시 · 서버가 · 항상 · null 로 · 통일 예정.
   *   수신측 앱은 · 봉투 안 · Sealed Sender cert 만이 · 진짜 발신자 신원이라는 ·
   *   원칙을 · 유지한다.
   * kind · 'text' | 'signal' | 'author-key' | 'media-ref' · 서버가 · 봉투에서 ·
   *   decode 하지 않고 · 발신자가 · 넣은 값을 · 그대로 · relay. 라우팅 hint 로만 사용.
   */
  sender_hint?: string | null;
  kind?: string;
  /** PC 비누 기기 메시지함(`/v2/normal/subscribe`)만 싣는다 — 보낸 기기 · 경로(direct · own · group). */
  sender_user_id?: string;
  sender_device_id?: string;
  route?: string;
}

export type DeliveryHandler = (frame: NormalDeliveryFrame) => void;
export type Unsubscribe = () => void;

export interface NormalMessageSocketOptions {
  /** Full subscribe URL (e.g. `ws://host:8000/messages/subscribe`). */
  url: string;
  /** Bearer source — re-read on every (re)connect so a refreshed token is used. */
  getToken: () => string | null | undefined;
  /** Socket factory (override in tests / to inject the RN header handshake). */
  createWebSocket?: (url: string, token: string) => WebSocketLike;
  /** Reconnect backoff in ms; index clamps to the last entry (the cap). */
  backoffMs?: number[];
  /** 하트비트 간격 · 무응답 한도 (테스트용 · 기본 `socket-heartbeat.ts`). */
  heartbeatIntervalMs?: number;
  pongTimeoutMs?: number;
}

/**
 * 상한 10초 — 채팅 소켓(`socket.ts`)과 같다 (2026-10-21 · 에뮬 오프라인 수신 실측).
 *
 * 30초였을 때는 네트워크가 돌아와도 이 소켓만 최대 30초를 더 끊긴 채였다. 오프라인이던 사람은
 * 그동안 온 메시지를 그만큼 늦게 받았다(복구 뒤 첫 메시지까지 33~41초).
 */
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 8000, 10000];
const NORMAL_CLOSURE = 1000;
const POLICY_VIOLATION = 1008;
/** 최근 ACK 한 영수증을 이만큼 기억한다 (`recentAcks`). */
const RECENT_ACK_LIMIT = 512;
/** 구독자가 붙기 전에 온 봉투를 이만큼까지 들고 있는다 (`early`). 넘치면 다음 접속의 재전송에 맡긴다. */
const EARLY_LIMIT = 1000;

/**
 * Default RN/browser factory. RN's `WebSocket` accepts a third `options`
 * argument carrying request headers; the DOM lib types omit it, so the
 * constructor is narrowed locally.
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

export class NormalMessageSocket {
  private ws: WebSocketLike | null = null;
  private shouldStayConnected = false;
  private isOpen = false;
  private tokenUsed: string | null = null;
  /**
   * 서버가 1008 로 닫았을 때 쓰던 토큰 (2026-11-26). 그 토큰으로는 다시 붙지 않지만, 토큰이
   * 바뀌면(갱신) `checkAlive` 가 다시 붙는다. 예전엔 1008 한 번이면 앱을 다시 켤 때까지 수신
   * 채널이 닫힌 채였다. 로그아웃(`disconnect`)은 null 로 비워 되살아나지 않게 한다.
   */
  private policyClosedToken: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending: string[] = [];
  private readonly handlers = new Set<DeliveryHandler>();
  /** `type` 이 붙은 서버 알림(봉투 아님 · 예: PC 비누 `read_cursor`) · 소켓이 열릴 때 — 쓰는 쪽만 단다. */
  private readonly typedHandlers = new Set<(frame: Record<string, unknown>) => void>();
  private readonly openHandlers = new Set<() => void>();
  /**
   * 구독자(1:1 · 그룹 수신)가 붙기 전에 온 봉투 (2026-11-26 · 알림 눌러 들어올 때 지연).
   *
   * 예전엔 소켓을 구독자가 직접 열었고, 구독자는 암호 저장소가 준비된 뒤에야 붙었다. 그래서 앱을
   * 켜면 저장소 준비(신원 키 · 암호화 DB · 사전 키, S21 실측 0.85초)가 끝나야 연결 · TLS · 큐 받기
   * (0.65초)가 시작됐다. 이제 로그인한 셸이 뜨자마자 소켓을 먼저 열고(`(app)/_layout.tsx`), 그
   * 사이에 온 봉투는 여기 들고 있다가 구독자가 붙는 대로 넘긴다.
   *
   * 붙는 구독자마다 남은 것을 다 넘긴다 — 1:1 과 그룹 구독은 서로 자기 몫(`conversation_id`)만
   * 가져가므로 먼저 붙은 쪽이 다른 쪽 몫을 버려도 나중에 붙는 쪽이 받는다. ACK 된 것은 뺀다.
   * 새로 접속하면 비운다 — 서버가 ACK 안 된 봉투를 접속할 때마다 처음부터 다시 보낸다.
   */
  private readonly early = new Map<string, NormalDeliveryFrame>();
  /**
   * 최근 ACK 한 영수증 (2026-10-20).
   *
   * 죽은 소켓으로 나간 ACK 는 서버에 닿지 않는다. 다시 붙으면 서버가 그 메시지를 또
   * 보내는데, 이미 연 메시지라 세션 키가 지나가 복호가 실패하고 → ACK 를 못 해 → 서버
   * 큐에 남아 접속할 때마다 같은 실패가 반복됐다. 이미 ACK 한 영수증이면 열지 않고
   * ACK 만 다시 보낸다.
   */
  private readonly recentAcks = new Set<string>();
  private readonly heartbeat: SocketHeartbeat;
  /** 앱이 뒤에 오래 있어 연결을 쉰다 (`park`). */
  private parked = false;

  constructor(private readonly options: NormalMessageSocketOptions) {
    this.heartbeat = new SocketHeartbeat(
      {
        sendNow: (text) => {
          if (this.ws && this.isOpen) this.ws.send(text);
        },
        onDead: (reason) => this.restart(reason),
      },
      options.heartbeatIntervalMs,
      options.pongTimeoutMs,
    );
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
    this.policyClosedToken = null;
    if (this.parked) return true; // `unpark` 뒤의 `checkAlive` 가 붙인다.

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
      // Replace the live socket (e.g. token changed): close so the server does
      // not keep an orphaned connection alive. Handlers are detached first, so
      // this close() never re-enters handleClose.
      const previous = this.ws;
      this.teardown(previous);
      previous.close(NORMAL_CLOSURE);
      this.ws = null;
      this.isOpen = false;
      this.heartbeat.stop();
      // 다른 로그인으로 갈아 끼운다 — 이전 계정 앞으로 온 봉투를 넘기면 안 된다.
      this.early.clear();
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
   * 소켓이 살아 있는지 지금 확인한다 — 앱이 다시 앞으로 나왔을 때 부른다.
   *
   * 닫혀서 백오프를 기다리는 중이면 기다리지 않고 바로 붙는다. 열려 있으면 ping 을 보내
   * 짧게 기다리고, 답이 없으면 새로 붙는다 (백그라운드에서 끊긴 소켓이 "열림" 으로 남는
   * 경우 · `socket-heartbeat.ts`). 연결 중이면 그대로 둔다.
   *
   * 원격 알림이 왔을 때는 `{ suspectDead: true }` 로 부른다 (`CheckAliveOptions`).
   * 서버가 1008 로 닫은 뒤 토큰이 바뀌었으면 다시 붙는다 (`policyClosedToken`).
   */
  checkAlive(options: CheckAliveOptions = {}): void {
    if (!this.shouldStayConnected) {
      this.resumeAfterPolicyClose();
      return;
    }
    if (this.isOpen) {
      if (
        options.suspectDead === true &&
        this.heartbeat.quietForMs() >= FOREGROUND_PONG_TIMEOUT_MS
      ) {
        this.restart('remote notification while socket was quiet');
        return;
      }
      this.heartbeat.probe(FOREGROUND_PONG_TIMEOUT_MS);
      return;
    }
    if (this.ws !== null) return; // 연결 중.
    this.clearReconnect();
    if (!this.connect()) this.scheduleReconnect();
  }

  /** 앱이 뒤에 오래 있다 — 로그인 · 보낼 것은 그대로 두고 연결만 쉰다 (2026-12-11 · `ChatSocket.park`). */
  park(): void {
    this.parked = true;
    this.clearReconnect();
    this.heartbeat.stop();
    const ws = this.ws;
    this.ws = null;
    this.isOpen = false;
    if (ws) {
      this.teardown(ws);
      ws.close(NORMAL_CLOSURE);
    }
  }

  /** 앱이 앞으로 왔다 — 다시 붙는 것은 이어서 부르는 `checkAlive` 가 한다. */
  unpark(): void {
    this.parked = false;
  }

  /** Close intentionally (no reconnect) and drop any queued sends. */
  disconnect(): void {
    this.shouldStayConnected = false;
    this.parked = false; // 뒤에서 로그아웃돼도 다음 로그인은 바로 붙는다
    this.policyClosedToken = null;
    this.isOpen = false;
    this.tokenUsed = null;
    this.heartbeat.stop();
    this.recentAcks.clear();
    this.early.clear();
    this.clearReconnect();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      this.teardown(ws);
      ws.close(NORMAL_CLOSURE, 'client close');
    }
    this.pending.length = 0;
  }

  /**
   * Ack a delivered envelope. Server deletes the queue row on receipt. If we're
   * offline, the ack is queued and flushed on the next open — the server will
   * re-push the frame on reconnect, so a duplicate ack is harmless (rowcount 0).
   */
  ack(deliveryReceiptId: string): void {
    this.rememberAck(deliveryReceiptId);
    this.early.delete(deliveryReceiptId);
    const text = JSON.stringify({ delivery_receipt_id: deliveryReceiptId });
    if (this.ws && this.isOpen) {
      this.ws.send(text);
    } else {
      this.pending.push(text);
    }
  }

  /**
   * 이 영수증을 최근에 ACK 했는가. 처리 직전에 본다 — 같은 봉투가 drain 과 실시간 push 로
   * 거의 동시에 두 번 오면(서버 subscribe 주석) 둘 다 도착 시점엔 아직 ACK 전이라
   * `handleMessage` 의 걸러내기를 통과한다. 두 번째가 처리될 때는 첫 번째가 이미 ACK 됐으므로
   * 여기서 걸러 "이미 쓴 번호" 복호 오류를 내지 않는다.
   */
  wasAcked(deliveryReceiptId: string): boolean {
    return this.recentAcks.has(deliveryReceiptId);
  }

  /**
   * Subscribe to every delivered envelope. Returns a disposer.
   *
   * 구독자가 없을 때 온 봉투(`early`)를 붙는 즉시 도착 순서대로 넘긴다.
   */
  onDelivery(handler: DeliveryHandler): Unsubscribe {
    this.handlers.add(handler);
    // 넘기는 도중 ACK 로 빠질 수 있어 사본으로 돈다.
    for (const frame of [...this.early.values()]) handler(frame);
    return () => this.handlers.delete(handler);
  }

  /** `type` 이 붙은 프레임(pong · ack_result 포함 — 받는 쪽이 type 을 고른다). */
  onTypedFrame(handler: (frame: Record<string, unknown>) => void): Unsubscribe {
    this.typedHandlers.add(handler);
    return () => this.typedHandlers.delete(handler);
  }

  /** 소켓이 (다시) 열렸다 — 끊겨 있던 동안의 몫을 맞출 때. */
  onOpen(handler: () => void): Unsubscribe {
    this.openHandlers.add(handler);
    return () => this.openHandlers.delete(handler);
  }

  // --- internals -------------------------------------------------------------

  private handleOpen(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    this.isOpen = true;
    this.reconnectAttempt = 0;
    // 새 접속 — 서버가 ACK 안 된 봉투를 처음부터 다시 보낸다 (`early` 주석).
    this.early.clear();
    this.heartbeat.start();
    const toFlush = this.pending.splice(0, this.pending.length);
    for (const text of toFlush) ws.send(text);
    for (const h of this.openHandlers) h();
  }

  private rememberAck(receiptId: string): void {
    this.recentAcks.delete(receiptId);
    this.recentAcks.add(receiptId);
    if (this.recentAcks.size > RECENT_ACK_LIMIT) {
      const oldest = this.recentAcks.values().next().value;
      if (oldest !== undefined) this.recentAcks.delete(oldest);
    }
  }

  /** 1008 로 멈춘 소켓 — 토큰이 바뀌었을 때만 다시 붙는다 (같은 토큰은 또 거절당한다). */
  private resumeAfterPolicyClose(): void {
    const closedWith = this.policyClosedToken;
    if (closedWith === null) return; // 1008 이 아니다 — 로그아웃 등 일부러 닫았다.
    const token = this.options.getToken();
    if (!token || token === closedWith) return;
    console.warn('[normal-message-socket] 1008 뒤 토큰이 바뀌었다 · 다시 연결');
    this.clearReconnect();
    if (!this.connect()) this.scheduleReconnect();
  }

  /** 죽은 소켓을 버리고 바로 새로 붙는다 (하트비트 무응답). */
  private restart(reason: string): void {
    if (!this.shouldStayConnected) return;
    console.warn(`[normal-message-socket] 소켓 응답 없음 · 다시 연결 · ${reason}`);
    const stale = this.ws;
    this.ws = null;
    this.isOpen = false;
    this.heartbeat.stop();
    if (stale) {
      this.teardown(stale);
      try {
        stale.close(NORMAL_CLOSURE);
      } catch {
        // 이미 죽은 소켓 — 닫기 실패는 무시한다.
      }
    }
    this.clearReconnect();
    if (!this.connect()) this.scheduleReconnect();
  }

  private handleMessage(event: { data: unknown }): void {
    let raw: unknown;
    try {
      raw = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    } catch {
      return;
    }
    if (raw === null || typeof raw !== 'object') return;
    const frame = raw as Record<string, unknown>;
    // 무엇이 왔든 소켓은 살아 있다 (pong · ack_result · 봉투 · K_author 프레임).
    this.heartbeat.noteInbound(frame);
    // Server also emits `{type: "ack_result", ...}` after we ack — that's not a
    // new delivery, just an audit response. Ignore anything with a type field;
    // deliveries are strictly flat. (`{type: "pong"}` 도 여기서 걸러진다.)
    if (typeof frame['type'] === 'string') {
      for (const h of this.typedHandlers) h(frame);
      return;
    }
    const receiptId = frame['delivery_receipt_id'];
    const envelope = frame['envelope_base64'];
    if (typeof receiptId !== 'string' || receiptId.length === 0) return;
    if (typeof envelope !== 'string' || envelope.length === 0) return;
    if (this.recentAcks.has(receiptId)) {
      // 이미 열고 ACK 한 메시지 — ACK 가 서버에 닿지 않았을 뿐이다 (`recentAcks`).
      this.ack(receiptId);
      return;
    }
    // Slice 9 · Option B · 서버가 · MessageQueue.conversation_id 를 · 실어 · 보내면
    // · 그대로 · pass-through. null · undefined · non-empty · string · 만 · 허용.
    //
    // Slice 10 · code-review · HIGH #6 · fix: `""` · 빈 · 문자열 · 명시적 · 거부.
    // 이전 · `typeof rawConv === 'string'` · 만 · 검사 · 빈 · 문자열 · 통과 →
    // storageKey 가 · `""` 로 · 확정 · 모든 · 비밀 · 대화 · 같은 · Map · bucket · 병합.
    // 이제 · length > 0 · 이 · 아닌 · string 은 · undefined · 로 · drop.
    const rawConv = frame['conversation_id'];
    const conversationId =
      typeof rawConv === 'string' && rawConv.length > 0
        ? rawConv
        : rawConv === null
          ? null
          : undefined;
    // Phase 1 · Envelope 스키마 재설계 (2026-08-02) · sender_hint · kind · optional
    // pass-through. 서버가 · null · 보내면 · null 로 · 유지 · 미존재 시 · undefined.
    // 소비 층 (`normal-message-ws.ts` zod 스키마) 이 · nullish 로 · 관대하게 수용.
    const rawHint = frame['sender_hint'];
    const senderHint =
      typeof rawHint === 'string' && rawHint.length > 0
        ? rawHint
        : rawHint === null
          ? null
          : undefined;
    const rawKind = frame['kind'];
    const kind = typeof rawKind === 'string' && rawKind.length > 0 ? rawKind : undefined;
    const delivery: NormalDeliveryFrame = {
      delivery_receipt_id: receiptId,
      envelope_base64: envelope,
      ...(frame['live_activity_alerted'] === true && { live_activity_alerted: true }),
      ...(conversationId !== undefined && { conversation_id: conversationId }),
      ...(senderHint !== undefined && { sender_hint: senderHint }),
      ...(kind !== undefined && { kind }),
      ...(typeof frame['sender_user_id'] === 'string' && {
        sender_user_id: frame['sender_user_id'],
      }),
      ...(typeof frame['sender_device_id'] === 'string' && {
        sender_device_id: frame['sender_device_id'],
      }),
      ...(typeof frame['route'] === 'string' && { route: frame['route'] }),
    };
    if (this.handlers.size === 0) {
      this.holdEarly(delivery);
      return;
    }
    for (const handler of this.handlers) handler(delivery);
  }

  /** 구독자가 아직 없다 — 붙을 때까지 들고 있는다 (`early`). 같은 영수증은 한 번만. */
  private holdEarly(delivery: NormalDeliveryFrame): void {
    if (this.early.has(delivery.delivery_receipt_id)) return;
    if (this.early.size >= EARLY_LIMIT) return; // 넘친 것은 다음 접속 때 서버가 다시 보낸다.
    this.early.set(delivery.delivery_receipt_id, delivery);
  }

  private handleClose(ws: WebSocketLike, event: { code: number }): void {
    if (this.ws === ws) {
      this.isOpen = false;
      this.ws = null;
      this.teardown(ws);
      this.heartbeat.stop();
    }
    if (event.code === POLICY_VIOLATION) {
      // Bad/expired token — stop reconnecting; caller must connect() again
      // after refreshing the auth token to avoid a busy auth-failure loop.
      // 토큰이 바뀌면 `checkAlive` 가 다시 붙는다 (`policyClosedToken`).
      this.shouldStayConnected = false;
      this.policyClosedToken = this.tokenUsed ?? '';
      return;
    }
    // 서버가 닫은 것이면 코드가 1000 이어도 다시 붙는다 (2026-10-20). 우리가 닫을 때는
    // 핸들러를 먼저 떼므로 여기로 오지 않는다 — 여기 온 1000 은 서버 · 프록시가 닫은 것이고,
    // 예전엔 그걸 "정상 종료" 로 보고 앱을 다시 켤 때까지 메시지 채널이 닫힌 채였다.
    this.scheduleReconnect();
  }

  private handleError(ws: WebSocketLike): void {
    if (this.ws === ws) {
      this.isOpen = false;
      this.ws = null;
      this.teardown(ws);
      this.heartbeat.stop();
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

  private teardown(ws: WebSocketLike): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
  }
}

/**
 * Compose the subscribe URL. `EXPO_PUBLIC_SERVER_WS_URL` is expected to be the
 * bare origin (e.g. `ws://192.168.0.10:8000`); the endpoint path segment lives
 * here so the env var stays symmetric with `EXPO_PUBLIC_SERVER_URL`.
 */
export function resolveServerWsUrl(path = '/messages/subscribe'): string {
  const base =
    (process.env.EXPO_PUBLIC_SERVER_WS_URL as string | undefined) ??
    (Constants.expoConfig?.extra?.serverWsUrl as string | undefined) ??
    'ws://localhost:5000';
  return `${base.replace(/\/$/, '')}${path}`;
}

/**
 * App-wide singleton for the Signal E2EE delivery channel. Consumers call
 * `normalMessageSocket.connect()` and subscribe via `onDelivery(...)`. The
 * socket handles reconnect + pending-ack flush itself; callers only need to
 * `ack(receiptId)` after successfully decoding + persisting a delivery.
 */
export const normalMessageSocket = new NormalMessageSocket({
  url: resolveServerWsUrl(),
  getToken: () => useAuthStore.getState().token,
});
