/**
 * Dedicated WebSocket client for the K_author interactive relay endpoint
 * (`/kauthor/relay`).
 *
 * Why a separate socket from `normalMessageSocket` (`/messages/subscribe`)?
 *   - `/messages/subscribe` relays user-encrypted envelopes (Sealed Sender). It
 *     acks every delivered envelope and its frame shape is fixed
 *     (`{delivery_receipt_id, envelope_base64}`).
 *   - `/kauthor/relay` (server:
 *     `binu_server/api/routers/normal_e2ee/kauthor.py`) is a live session-only
 *     bidirectional relay. It does not persist frames, does not ack, and the
 *     frame shape is domain-specific (`{kind: kauthor_request|kauthor_response,
 *     ...}`). Mixing them into one socket would tangle two different
 *     lifecycles (subscribe is drain-on-open · relay is fire-and-forget).
 *
 * Wire contract (client → server):
 *   `{kind: "kauthor_request", author_user_id, peer_user_id, ephemeral_pub_b64,
 *     nonce_b64, timestamp_ms}`
 *   `{kind: "kauthor_response", requester_user_id, peer_user_id, ephemeral_pub_b64,
 *     wrapped_b64, signature_b64}`
 *
 * Wire contract (server → client · forwarded or error):
 *   `{kind: "kauthor_request", requester_user_id, ...}`      (we are Author)
 *   `{kind: "kauthor_response", author_user_id, ...}`        (we are Reader)
 *   `{kind: "kauthor_response", peer_user_id, error: "..."}` (server-generated)
 *
 * Auth: `Authorization: Bearer <jwt>` header, exactly like
 * `normalMessageSocket`. Reconnect uses the same capped exponential backoff.
 *
 * Zero-knowledge logging: we NEVER log payload internals (ephemeral pub,
 * wrapped, signature, nonce). Only `kind`, correlation ids (author/requester
 * user id), and peer_user_id are permitted.
 *
 * P2-CD Step 6 (2026-08-03) · 방 축 완전 폐기 · peer 축 재배선. 원 wire · `room_id` /
 * `room_ids` · → · `peer_user_id` / `peer_ids`. 서버 계약 · Step 3 · 이미 · peer 축.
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

/** Discriminated union of every frame we may see on this socket. */
export interface KAuthorRequestFrame {
  kind: 'kauthor_request';
  author_user_id: string;
  /** P2-CD Step 6 · 원 · `room_id` · → · `peer_user_id`. 1:1 K_author 는 · peer 축. */
  peer_user_id: string;
  ephemeral_pub_b64: string;
  nonce_b64: string;
  timestamp_ms: number;
  /** Server-injected when forwarding to Author. Absent on client→server frames. */
  requester_user_id?: string;
}

export interface KAuthorResponseFrame {
  kind: 'kauthor_response';
  /** P2-CD Step 6 · 원 · `room_id` · → · `peer_user_id`. */
  peer_user_id: string;
  ephemeral_pub_b64: string;
  wrapped_b64: string;
  signature_b64: string;
  /** Present on client→server frames; server strips/overrides going both ways. */
  requester_user_id?: string;
  /** Server-injected when forwarding to Reader. Absent on client→server frames. */
  author_user_id?: string;
}

export interface KAuthorErrorFrame {
  kind: 'kauthor_response';
  /** P2-CD Step 6 · 원 · `room_id` · → · `peer_user_id`. */
  peer_user_id: string;
  /**
   * `author_not_present` · 작성자가 · 이 peer 관계에서 · 동시 접속을 요구하는데 · 지금
   * · 대화창에 · 안 들어와 있음. `author_offline`(모듈/앱 자체가 없음) 과 · 구분 · 전자
   * 는 "상대가 방에 들어오면 자동으로 풀림" · 후자는 "상대 모듈이 꺼짐" · 안내가 다르다.
   */
  error: 'author_offline' | 'author_not_present' | 'rate_limited' | 'invalid_payload';
}

/**
 * Alice · 자석 뗌 · 클라 → 서버 · 자기 자신 · offline 알림.
 * Hall 센서 · DETACH_IMMINENT notify · 수신 · use-secret-module-bootstrap · 콜백에서 발신.
 * 서버 · JWT 로 · sender_id · 검증 · 참여 · 전 방 · 다른 참여자에게 · revoke_kauthor · broadcast.
 */
export interface KAuthorAuthorOfflineFrame {
  kind: 'author_offline';
  author_id: string;
  /**
   * 회수 대상을 좁힌다 — 없으면 내 K_author 관계 전부 (자석 뗌 · 기기 단위 사건).
   *
   * 방 하나를 나간 것은 그 방 상대에 대한 사건이므로 여기에 그 상대만 넣는다.
   * 서버는 요청 목록을 그대로 쓰지 않고 실제 관계와 교집합을 낸다.
   */
  peer_ids?: string[];
  /**
   * **K_author 축** 값들 (`ConversationId`) — 방장별 방 분리 이후 `peer_ids` 와 갈렸다.
   *
   * `peer_ids` 는 서버가 **라우팅**(누구에게 push 할지)에 쓰는 username 목록이라
   * 반드시 사용자 이름이어야 한다. 반면 회수/복구의 실제 대상은 K_author 캐시 키의
   * 대화 축이고, 그건 이제 방 id(`sd_…`)다. 두 값을 한 필드에 담으면 라우팅이
   * 깨지거나(방 id 를 사용자로 push) 회수가 빗나간다(사용자 이름으로 캐시 조회).
   *
   * 서버는 이 목록을 해석하지 않고 그대로 되실어 보낸다. 없으면 옛 클라이언트라
   * 받는 쪽이 `peer_ids` 로 떨어진다 (하위 호환).
   */
  conversation_ids?: string[];
  /** `copresence` · 방을 나갔다는 뜻. 받는 쪽이 그 관계만 놓고 나머지는 유지. */
  reason?: 'copresence';
}

/**
 * Alice · 자석 재부착 · Mutual Auth 완결 · phase='ready' 도달 시 · 서버에 online 알림.
 * 서버 · 참여 · 전 방 · 다른 참여자에게 · restore_kauthor · broadcast · Bob · 자동 재획득.
 * offline 과 대칭 · UX · "대화창 나갔다 다시 들어와야 갱신되는" 문제 · 방지.
 */
export interface KAuthorAuthorOnlineFrame {
  kind: 'author_online';
  author_id: string;
  /** offline 과 대칭 · 없으면 전체 · 있으면 그 상대들만 복구. */
  peer_ids?: string[];
  /**
   * **K_author 축** 값들 (`ConversationId`) — 방장별 방 분리 이후 `peer_ids` 와 갈렸다.
   *
   * `peer_ids` 는 서버가 **라우팅**(누구에게 push 할지)에 쓰는 username 목록이라
   * 반드시 사용자 이름이어야 한다. 반면 회수/복구의 실제 대상은 K_author 캐시 키의
   * 대화 축이고, 그건 이제 방 id(`sd_…`)다. 두 값을 한 필드에 담으면 라우팅이
   * 깨지거나(방 id 를 사용자로 push) 회수가 빗나간다(사용자 이름으로 캐시 조회).
   *
   * 서버는 이 목록을 해석하지 않고 그대로 되실어 보낸다. 없으면 옛 클라이언트라
   * 받는 쪽이 `peer_ids` 로 떨어진다 (하위 호환).
   */
  conversation_ids?: string[];
  /** `copresence` · 그 방에 다시 들어왔다는 뜻. */
  reason?: 'copresence';
}

/**
 * 서버 → Bob · 특정 작성자 · offline · K_author 즉시 revocation broadcast.
 * Bob 폰 · 수신 · useKAuthorSessionStore.flushAuthor(author_id) · RAM cache · 무효화.
 * UI · 다음 렌더 · locked · 표시.
 *
 * P2-CD Step 6 · 원 · `room_ids` · → · `peer_ids` (peer_user_id 배열). 서버 · Step 3 ·
 * 이미 · peer 축으로 · 계산 후 broadcast.
 */
export interface KAuthorRevokeFrame {
  kind: 'revoke_kauthor';
  author_id: string;
  /** 라우팅 축 (username 목록). presence 표시 판정도 이 값을 쓴다. */
  peer_ids: string[];
  /**
   * K_author 축 (방 id) — 있으면 캐시 회수는 이 목록으로 한다.
   * 없으면 옛 서버/클라이언트라 `peer_ids` 로 떨어진다 (하위 호환).
   */
  conversation_ids?: string[];
  /**
   * `copresence` · 동시 접속 요구 · 작성자가 · 그 대화창에서 · 나감 · **peer_ids 만**
   * · 폐기. 없으면(자석 뗌) · 그 작성자 · 전 peer · 폐기 · 기존 동작.
   *
   * 구분이 필요한 이유 · 자석은 · 기기 단위 · 사건이라 · 그 사람 · 모든 관계 · 잠기는
   * 게 · 맞지만 · 동시 접속은 · peer 단위 · 설정 · 다른 관계까지 · 잠그면 · 사용자가 ·
   * 켜지도 않은 · 관계 · 대화가 · 사라진다.
   */
  reason?: 'copresence';
}

/**
 * 서버 → Bob · 특정 작성자 · online · K_author 자동 복구 broadcast.
 * Bob 폰 · 수신 · 각 peer · acquireRemoteKAuthor + loadConversation · 자동 재획득.
 * revoke_kauthor 와 대칭.
 *
 * P2-CD Step 6 · 원 · `room_ids` · → · `peer_ids`.
 */
export interface KAuthorRestoreFrame {
  kind: 'restore_kauthor';
  author_id: string;
  /** 라우팅 축 (username 목록). presence 표시 판정도 이 값을 쓴다. */
  peer_ids: string[];
  /** K_author 축 (방 id) — 있으면 재획득 대상이 이 목록이다. 없으면 `peer_ids`. */
  conversation_ids?: string[];
  /** revoke 와 대칭 · `copresence` · 작성자가 · 그 대화창에 · 다시 · 들어옴. */
  reason?: 'copresence';
}

/**
 * 서버 → Sender · 정상 그룹 · SKDM 재요청 signal.
 *
 * 시나리오 · Bob (수신자) 가 · Alice (sender) 의 · SKDM 이 · 아직 · 로컬에 ·
 * 설치되지 않은 상태에서 · Alice 의 · group 메시지가 · 먼저 · 도착 · Bob 앱은
 * · UnknownGroup 감지 · 서버 · `POST /groups/{group_id}/sender_key_dist/request`
 * · 호출 · 서버는 · 이 signal 을 · Alice 에게 · push · Alice 앱은 · Bob 에게 ·
 * 자기 현재 · Sender Chain seed 를 · 다시 · 봉인 · 배포한다.
 *
 * 반드시 · requester_id 만 · 대상으로 · fan-out (전체 · 재배포 · 금지). Zero-
 * knowledge · 서버는 · 봉투를 · 만들지 · 않고 · 배포는 · sender 앱이 · 담당.
 */
export interface SenderKeyDistRequestFrame {
  kind: 'sender_key_dist_request';
  group_id: string;
  requester_id: string;
}

/**
 * 서버 → 발신자 · **1:1 X3DH 세션 재수립 요청** (2026-08-16).
 *
 * 위 SKDM 재요청의 1:1 대칭이다. 수신자가 자기 Signal 세션을 잃었는데(재설치 ·
 * 로그아웃 · vault 삭제) 발신자는 세션이 살아 있다고 믿으면, 발신자는 ek_pub 없는
 * continuation 봉투를 계속 보내고 수신자는 X3DH respond 를 못 해 **전부 버린다**
 * (`one_to_one.ek_pub required for X3DH respond`). 화면에 아무것도 안 뜨고 발신자는
 * 그 사실을 모른다 — 그룹에는 있던 자가치유가 1:1 에만 없어서 영구 단방향 불통이었다.
 *
 * 이 프레임을 받은 앱은 `requester_id` 축의 자기 세션을 버린다. 그러면 다음 발송이
 * 자동으로 X3DH init 을 타고 ek_pub 이 실려 상대가 응답할 수 있게 된다.
 *
 * Zero-knowledge · 서버는 두 사용자 id 만 관찰한다. 봉투도 키도 오가지 않는다.
 */
export interface SessionResetRequestFrame {
  kind: 'session_reset_request';
  requester_id: string;
}

/**
 * 서버 → 그룹 참여자 · 비밀 그룹 · K_author (그룹 축) · offer broadcast.
 *
 * P2-E · 비밀 그룹 K_author (server commit 26c769e). 어떤 · 그룹 참여자 (author) 가
 * · `PUT /groups/{group_id}/kauthor_wrap` · 로 · 자기 · K_author 를 · GKEK 로 wrap ·
 * 서명 · 서버에 · publish 하면 · 서버가 · 나머지 · 참여자에게 · 이 프레임 · fan-out.
 *
 * Reader 앱은 · 이 프레임 · 수신 · signature 검증 · GKEK 로 · unwrap · 로컬 ·
 * useGroupKAuthorSessionStore · 캐시. 이후 · 그 · authorId · 가 · 보낸 · 그룹
 * 메시지 · rowToMessage · lookupGroupKAuthor · hit · UI · 언잠금.
 *
 * Zero-knowledge · 서버 · payload · 내용 · 관여하지 · 않음. `wrap_base64` · `signature_base64`
 * · 서버가 · 그대로 · 전달.
 */
export interface GroupKAuthorOfferedFrame {
  kind: 'group_kauthor_offered';
  group_id: string;
  author_id: string;
  wrap_base64: string;
  signature_base64: string;
}

/**
 * 서버 → 그룹 참여자 · 비밀 그룹 · K_author · revoke broadcast.
 *
 * 그룹 판 · Hall detach 후속 · author_offline · 처리. 어떤 · 그룹 참여자 (author) 가
 * · revoke 를 · 요청하거나 · 서버가 · author_offline 을 · 그룹 축으로 · fan-out 하면
 * · 서버가 · 나머지 · 참여자에게 · 이 프레임 · 발신.
 *
 * Reader 앱은 · 로컬 · useGroupKAuthorSessionStore · (groupId, authorId) · 무효화.
 * 그 · authorId · 의 · 이후 · 그룹 메시지 · rowToMessage · miss · UI · 🔒 잠금.
 */
export interface GroupKAuthorRevokedFrame {
  kind: 'group_kauthor_revoked';
  group_id: string;
  author_id: string;
}

/**
 * 서버 → 그룹 신규 참여자 · GKEK · wrap · offer broadcast.
 *
 * 시나리오 · owner (또는 기존 참여자) 가 · `POST /groups/{group_id}/gkek_wrap` · 로
 * · 새 참여자 · IK 로 · 봉인한 · GKEK 를 · publish · 서버가 · 지정된 · 신규 참여자
 * 에게 · 이 프레임 · 발신.
 *
 * 신규 참여자 앱은 · 이 프레임 · 수신 · 자기 · IK_priv · 로 · unwrap · GKEK · 로컬
 * · 캐시 · 이후 · 이 그룹 · group_kauthor_offered · unwrap · 가능.
 *
 * NOTE · 지금은 · dispatcher · listener 로만 · 노출. app join lifecycle · 다음 · 세션
 * 에서 · 실제 · unwrap · 배선 예정.
 */
export interface GroupGkekWrapOfferedFrame {
  kind: 'group_gkek_wrap_offered';
  group_id: string;
  from_user_id: string;
  wrapped_gkek_base64: string;
}

/**
 * 서명된 생존 증명 릴레이 — Alice 앱 → 서버 → Bob 앱.
 *
 * ## 무엇을 푸는가
 *
 * 자석 뗌 `revoke_kauthor` 는 **신호가 오면 잠그는** 방식이라, 신호가 못 오면
 * (서버 다운 · 적대적 서버 · 상대의 비행기 모드) 상대는 K_author 를 계속 들고
 * 읽는다. 이 프레임은 반대로 **신호가 끊기면 잠근다** (fail-closed).
 *
 * ## 왜 서명이 필요한가
 *
 * 서버를 믿지 않기 때문이다. 평범한 "살아 있음" 메시지라면 적대적 서버가 계속
 * 지어내 상대를 영원히 열어 둘 수 있다. `frame` 안의 Ed25519 서명은 **모듈만**
 * 만들 수 있고 수신자가 모듈 identity pub 으로 검증한다.
 *
 * ## 재생 방어
 *
 * `frame` = boot_counter(4B LE) ‖ uptime_ms(4B LE) ‖ sig(64B). 앞 8B 는 모듈
 * 일생 동안 엄격히 증가하므로, 수신자는 마지막으로 본 값보다 큰 것만 받아들인다
 * — 옛 프레임 재생도, 최신 프레임 반복도 통과하지 못한다.
 */
export interface KAuthorAliveFrame {
  kind: 'author_alive';
  /** 살아 있는 작성자. 서버가 JWT sub 로 덮어쓴다 (위조 방지). */
  author_id: string;
  /** 모듈이 서명한 72B 증명 · base64. 서버는 해석하지 않고 그대로 중계한다. */
  attest_base64: string;
}

export type KAuthorInboundFrame =
  | KAuthorRequestFrame
  | KAuthorAliveFrame
  | KAuthorResponseFrame
  | KAuthorErrorFrame
  | KAuthorRevokeFrame
  | KAuthorRestoreFrame
  | SenderKeyDistRequestFrame
  | SessionResetRequestFrame
  | GroupKAuthorOfferedFrame
  | GroupKAuthorRevokedFrame
  | GroupGkekWrapOfferedFrame;

export type KAuthorOutboundFrame =
  | KAuthorRequestFrame
  | KAuthorResponseFrame
  | KAuthorAliveFrame
  | KAuthorAuthorOfflineFrame
  | KAuthorAuthorOnlineFrame;

export type KAuthorFrameHandler = (frame: KAuthorInboundFrame) => void;
/**
 * P2-CD 실기기 검증 · Bug 3 대응 · 소켓 · open · 시 · 매번 · 발화. reconnect
 * 후에도 · sendAuthorOnline · 을 · 다시 · broadcast 해서 · 서버 · WS 레지스트리
 * 재등록 직후에 · 피어들이 · restore_kauthor · 로 · K_author 를 · 재획득하게 한다.
 * 원 · handleOpen 은 · pending frame flush · 만 · 담당했다 · reconnect · 후 · 피어가
 * · 나를 · offline · 으로 · 기억한 채 · 남을 위험을 · 이 훅으로 · 해소.
 */
export type KAuthorOpenHandler = () => void;
export type Unsubscribe = () => void;

export interface KAuthorRelaySocketOptions {
  /** Full relay URL (e.g. `ws://host:8000/kauthor/relay`). */
  url: string;
  /** Bearer source · re-read on every (re)connect. */
  getToken: () => string | null | undefined;
  /** Socket factory (override in tests / to inject the RN header handshake). */
  createWebSocket?: (url: string, token: string) => WebSocketLike;
  /** Reconnect backoff in ms; last entry is the cap. */
  backoffMs?: number[];
  /** 하트비트 간격 · 무응답 한도 (테스트용 · 기본 `socket-heartbeat.ts`). */
  heartbeatIntervalMs?: number;
  pongTimeoutMs?: number;
}

/**
 * 상한 10초 — 채팅 소켓(`socket.ts`)과 같다 (2026-10-21 · 에뮬 오프라인 수신 실측).
 *
 * 30초였을 때는 네트워크가 돌아와도 이 소켓만 최대 30초를 더 끊긴 채였다. 오프라인이던 사람은
 * 그동안 온 K_author를 그만큼 늦게 받았다(복구 뒤 첫 메시지까지 33~41초).
 */
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 8000, 10000];
const NORMAL_CLOSURE = 1000;
const POLICY_VIOLATION = 1008;

/** RN's WebSocket accepts a 3rd `options.headers` argument; DOM lib omits it. */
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

/**
 * K_author relay socket · singleton in the app but the class is exported so
 * tests can instantiate their own with a mock factory + deterministic backoff.
 */
export class KAuthorRelaySocket {
  private ws: WebSocketLike | null = null;
  private shouldStayConnected = false;
  private isOpen = false;
  private tokenUsed: string | null = null;
  /** 서버가 1008 로 닫았을 때 쓰던 토큰 (`normal-message-socket` 의 같은 필드와 같은 규칙). */
  private policyClosedToken: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending: string[] = [];
  private readonly handlers = new Set<KAuthorFrameHandler>();
  private readonly openHandlers = new Set<KAuthorOpenHandler>();
  /** 죽은 소켓 감지 (`socket-heartbeat.ts`) — K_author · 잠금 신호가 조용히 사라지지 않게. */
  private readonly heartbeat: SocketHeartbeat;

  constructor(private readonly options: KAuthorRelaySocketOptions) {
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
      const previous = this.ws;
      this.teardown(previous);
      previous.close(NORMAL_CLOSURE);
      this.ws = null;
      this.isOpen = false;
      this.heartbeat.stop();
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
   * 소켓이 살아 있는지 지금 확인한다 — 앱이 다시 앞으로 나왔을 때 부른다
   * (`normalMessageSocket.checkAlive` 와 같은 규칙 · `CheckAliveOptions` · 1008 뒤 토큰 갱신).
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

  /** Close intentionally (no reconnect) and drop any queued sends. */
  close(): void {
    this.shouldStayConnected = false;
    this.policyClosedToken = null;
    this.isOpen = false;
    this.tokenUsed = null;
    this.heartbeat.stop();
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
   * Send an outbound frame · flushed on next open if offline. K_author is a
   * live protocol · queuing a stale request is usually pointless, but a single
   * frame that pre-dates a race with `connect()` should still make it through
   * once the socket is up.
   */
  send(frame: KAuthorOutboundFrame): void {
    const text = JSON.stringify(frame);
    if (this.ws && this.isOpen) {
      this.ws.send(text);
    } else {
      this.pending.push(text);
    }
  }

  /** Subscribe to every inbound frame. Returns a disposer. */
  onFrame(handler: KAuthorFrameHandler): Unsubscribe {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * 소켓 · open (첫 연결 · 재연결 · 모두) · 시 · 발화. Bug 3 대응 · 재연결 후 ·
   * `sendAuthorOnline` · 재-broadcast · 용도 · 서버 registry 재등록 직후 · 피어들이
   * · restore_kauthor · 로 · K_author 를 · 재획득하게 한다.
   */
  onOpen(handler: KAuthorOpenHandler): Unsubscribe {
    this.openHandlers.add(handler);
    return () => {
      this.openHandlers.delete(handler);
    };
  }

  // --- internals -------------------------------------------------------------

  /** 1008 로 멈춘 소켓 — 토큰이 바뀌었을 때만 다시 붙는다 (같은 토큰은 또 거절당한다). */
  private resumeAfterPolicyClose(): void {
    const closedWith = this.policyClosedToken;
    if (closedWith === null) return; // 1008 이 아니다 — 로그아웃 등 일부러 닫았다.
    const token = this.options.getToken();
    if (!token || token === closedWith) return;
    console.warn('[kauthor-relay-socket] 1008 뒤 토큰이 바뀌었다 · 다시 연결');
    this.clearReconnect();
    if (!this.connect()) this.scheduleReconnect();
  }

  /** 죽은 소켓을 버리고 바로 새로 붙는다 (하트비트 무응답). */
  private restart(reason: string): void {
    if (!this.shouldStayConnected) return;
    console.warn(`[kauthor-relay-socket] 소켓 응답 없음 · 다시 연결 · ${reason}`);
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

  private handleOpen(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    this.isOpen = true;
    this.reconnectAttempt = 0;
    this.heartbeat.start();
    const toFlush = this.pending.splice(0, this.pending.length);
    for (const text of toFlush) ws.send(text);
    // Bug 3 대응 · open (첫 · reconnect · 모두) 시 · 구독자 · notify. 실패는 · 다른
    // 구독자에 · 영향 없이 · best-effort.
    for (const handler of this.openHandlers) {
      try {
        handler();
      } catch {
        // 무시 · 로그 · 훅 · 없이 · WS · 층 · 조용히 유지.
      }
    }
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
    // 무엇이 왔든 소켓은 살아 있다. pong 은 여기서 끝난다.
    this.heartbeat.noteInbound(frame);
    if (frame['type'] === 'pong') return;
    const kind = frame['kind'];
    if (
      kind !== 'kauthor_request' &&
      kind !== 'kauthor_response' &&
      kind !== 'revoke_kauthor' &&
      kind !== 'restore_kauthor' &&
      // 서명된 생존 증명 · 30초마다 · 끊기면 수신자가 K_author 를 폐기한다.
      kind !== 'author_alive' &&
      kind !== 'sender_key_dist_request' &&
      // 1:1 세션 재수립 요청 (2026-08-16) · 그룹 SKDM 재요청의 1:1 대칭.
      kind !== 'session_reset_request' &&
      // P2-E Step 3 · 그룹 K_author · 새 프레임 · 3종.
      kind !== 'group_kauthor_offered' &&
      kind !== 'group_kauthor_revoked' &&
      kind !== 'group_gkek_wrap_offered'
    ) {
      return;
    }
    // We do NOT validate every field here · the dispatcher is responsible for
    // strict parsing so it can reply with a meaningful error to the app layer.
    // The socket layer just needs to know it's a K_author frame worth
    // dispatching.
    for (const handler of this.handlers) {
      try {
        handler(frame as unknown as KAuthorInboundFrame);
      } catch {
        // best-effort · other handlers still fire.
      }
    }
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
    // 서버가 닫은 것이면 1000 이어도 다시 붙는다 (`normal-message-socket` 과 같은 이유).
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
 * Compose the relay URL. `EXPO_PUBLIC_SERVER_WS_URL` is expected to be the bare
 * origin (e.g. `ws://192.168.0.10:8000`); the endpoint path segment lives here
 * so the env var stays symmetric with `normalMessageSocket`.
 */
function resolveKAuthorRelayWsUrl(): string {
  const base =
    (process.env.EXPO_PUBLIC_SERVER_WS_URL as string | undefined) ??
    (Constants.expoConfig?.extra?.serverWsUrl as string | undefined) ??
    'ws://localhost:5000';
  return `${base.replace(/\/$/, '')}/kauthor/relay`;
}

/**
 * App-wide singleton for the K_author relay channel. Consumers call
 * `kauthorRelaySocket.connect()` and subscribe via `onFrame(...)`. Frames are
 * pushed both ways with `send(...)`.
 */
export const kauthorRelaySocket = new KAuthorRelaySocket({
  url: resolveKAuthorRelayWsUrl(),
  getToken: () => useAuthStore.getState().token,
});
