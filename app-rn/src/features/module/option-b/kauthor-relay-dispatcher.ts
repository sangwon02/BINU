/**
 * K_author relay dispatcher · Option B · Phase 2 · § 3.3.
 *
 * Central coordinator between:
 *   - the WS relay socket (`kauthorRelaySocket`)
 *   - the local hardware module (`getSecretModuleClient()`)
 *   - the K_author session store (`useKAuthorSessionStore`)
 *
 * ## Roles
 *
 * The same client acts as both **Author (A)** and **Reader (R)** depending on
 * which frame the server pushes.
 *
 *   - Inbound `kauthor_request` (we are A):
 *     → decode → module.kauthorServe → send `kauthor_response` back.
 *     On module error → send `kauthor_error` (server rejects `error` on
 *     responses coming from A, so we send a `kauthor_response`-shaped frame
 *     with an inline `error` string that R can surface — the server itself
 *     never generates one from A→R traffic).
 *
 *   - Inbound `kauthor_response` (we are R waiting):
 *     → decode → look up pending request by (author_user_id, peer_user_id,
 *     nonce+timestamp correlator) → resolve the Promise.
 *     If the frame carries an `error` field (server-generated: `author_offline`
 *     / `rate_limited` / `invalid_payload`) → reject the pending Promise.
 *
 * ## Correlation key (R side)
 *
 * The store hands us `{authorId, conversationId, ephemeralPub, nonce, timestamp}`
 * from `client.kauthorInit(...)`. When A replies, the server injects
 * `author_user_id` (JWT-verified sender) into the forwarded frame. There is no
 * request id in the wire spec, so we correlate by
 * `${author_user_id}::${peer_user_id}::${nonce_b64}` — nonce is 16B TRNG so the
 * collision probability across concurrent requests is negligible.
 *
 * ## Timeout
 *
 * 15 seconds per request (author must fetch the wrap from their module and
 * reply). On timeout we reject with `SecretModuleRequestError('timeout')` so
 * the store's `acquireRemoteKAuthor` re-throws the expected error shape.
 *
 * ## Backoff on server error
 *
 * `rate_limited` (server allows 5 req/sec per sender) → we back off 1 second
 * before allowing any new request from this user; further hits inside the
 * window just fail-fast without spamming. This is a soft cap — the store
 * already dedupes by cache hit so real callers rarely hit it.
 *
 * ## Zero-knowledge logging
 *
 * We NEVER log `ephemeral_pub_b64`, `wrapped_b64`, `signature_b64`, `nonce_b64`
 * bodies. Log lines are limited to `kind`, correlation identifiers (author /
 * requester user id), and peer_user_id.
 *
 * ## 축 이름 — roomId → peerId → **conversationId** (방장별 방 분리 · 5단계)
 *
 * dispatcher 내부 상태(pending · correlation key · sweep)의 축 이름을 K_author 축
 * ({@link ConversationId}) 으로 통일했다. mint · get · destroy · relay ·
 * `room_active` 가 전부 같은 축을 쓴다는 것이 코드에서 읽혀야 하기 때문이다 —
 * 이름과 의미가 어긋나 있던 탓에 아래 revoke/restore 에서 두 번 축을 뒤집었다.
 *
 * **wire 필드 이름은 그대로 둔다** (`peer_user_id` · `peer_ids`). 서버 계약이라
 * 바꾸면 배포 순서 문제가 생기고, 값만 갈아타면 되도록 축을 고른 것이 애초의
 * 설계다. ⚠️ 이번 단계에서 값은 계속 peerUserId 다 — 이름만 정리했다.
 */

import {
  kauthorRelaySocket,
  type GroupGkekWrapOfferedFrame,
  type GroupKAuthorOfferedFrame,
  type GroupKAuthorRevokedFrame,
  type KAuthorAliveFrame,
  type KAuthorAuthorOfflineFrame,
  type KAuthorAuthorOnlineFrame,
  type KAuthorErrorFrame,
  type KAuthorInboundFrame,
  type KAuthorRelaySocket,
  type KAuthorRequestFrame,
  type KAuthorResponseFrame,
  type KAuthorRestoreFrame,
  type KAuthorRevokeFrame,
  type Unsubscribe,
} from '@/api/ws/kauthor-relay-socket';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import {
  isSecretDirectRoomId,
  secretDirectRoomIdsFor,
} from '@/features/chats/secret-direct-room-id';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import {
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
import { useAuthStore } from '@/store/auth-store';

import { getActiveSecretRoom, orderRoomsByFocus } from './active-secret-room';
import { acceptAuthorAlive } from './author-alive-tracker';
import { fetchModuleIdentityPub } from './module-identity-api';
import {
  PEER_MODULE_SCOPE,
  usePeerModulePresenceStore,
  type PeerModuleScope,
} from './peer-module-presence';
import { getSecretModuleClient } from './secret-module-provider';
import type { SecretModuleClient } from './secret-module-client';
import { SecretModuleRequestError, type AuthorId, type ConversationId } from './types';
import {
  useKAuthorSessionStore,
  type KAuthorRelayResponse,
  type KAuthorRequestPayload,
} from './k-author-session-store';
// P2-E Step 3 · 그룹 K_author 세션 스토어. 다른 · 에이전트 · 병렬 작업 · 산출물 ·
// (`group-kauthor-session-store.ts`). 지금 · dispatcher · 층 · 사용처 · handleInboundGroupRevoked
// · 에서 · flushGroup / flushAuthor / releaseGroupKAuthor 중 · 가장 · 세밀한 · release
// · 를 · 우선 · 사용. offer / gkek_wrap · 처리 · 는 · 상위 · 리스너에 · 위임 · (dispatcher
// · 층 · 은 · 서명 검증 · 없이 · 캐시 · 갱신 · 안 함).
import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';

/**
 * Default per-request timeout (author reply). Matches spec § 3.3.
 *
 * 5s · 원래 15s 였는데 · 실제 · 서버 릴레이 왕복은 · <1s. 15s 는 · 상대가 · 방
 * 미진입 · 자기 mint 안 함 · 그동안 · 대기 · caller (recovery) 재시도 시점을
 * 늦춤. 짧게 · caller retry 가 · 자연스러운 backoff 로 · 상대 mint 완료 기다림.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;

/** Server rate cap · we back off after a `rate_limited` for this window. */
const RATE_LIMIT_BACKOFF_MS = 1_100;

/**
 * Structural view of the sub-set of `KAuthorRelaySocket` we use · lets tests
 * inject a fake without importing the whole module.
 */
export interface KAuthorRelaySocketLike {
  connect(): boolean;
  send: KAuthorRelaySocket['send'];
  onFrame: KAuthorRelaySocket['onFrame'];
}

interface PendingRequest {
  resolve: (value: KAuthorRelayResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  authorId: AuthorId;
  conversationId: ConversationId;
}

export interface KAuthorRelayDispatcherOptions {
  socket?: KAuthorRelaySocketLike;
  moduleClient?: () => SecretModuleClient;
  requestTimeoutMs?: number;
  now?: () => number;
}

/**
 * Cross-cutting error surfaced to the receive-path recovery layer when the
 * server itself refuses to forward. Wrapped in `SecretModuleRequestError` at
 * the store boundary so callers see a single error shape.
 */
export type KAuthorRelayErrorReason =
  | 'author_offline'
  | 'author_not_present'
  | 'rate_limited'
  | 'invalid_payload';

export class KAuthorRelayError extends Error {
  readonly reason: KAuthorRelayErrorReason;

  constructor(reason: KAuthorRelayErrorReason) {
    super(`KAuthorRelayError(${reason})`);
    this.name = 'KAuthorRelayError';
    this.reason = reason;
  }
}

/**
 * P2-E Step 3 · 그룹 K_author · 프레임 리스너 시그니처.
 *
 * dispatcher · WS 프레임 · 수신 · 즉시 · 자체 처리 (예 · 캐시 zeroize) 를 · 하지 않고
 * · 상위 레이어 (use-secret-group · app join lifecycle) 에 · 위임하기 위한 훅. 이유 ·
 *   - `group_kauthor_offered` · 처리에는 · author IK 조회 (module-identity-api) + 서명
 *     검증 · GKEK 해제 · store · acquireRemoteGroupKAuthor · 가 · 필요한데 · dispatcher
 *     · 층은 · 이 · 서비스 · 의존성 · 최소화가 · 목표 (1:1 K_author · request/response
 *     · 협상만 · 담당). 그룹 offer 는 · sender broadcast 이므로 · 협상 · 없이 · 상위
 *     레이어에서 · 정책적으로 · 처리한다.
 *   - `group_gkek_wrap_offered` · 는 · UX-triggered · (신규 참여자가 · 초대 수락 후 ·
 *     자기 IK 로 unwrap) · dispatcher · 층 · 관여 · 없음.
 */
export type GroupKAuthorOfferedListener = (frame: GroupKAuthorOfferedFrame) => void;
export type GroupKAuthorRevokedListener = (frame: GroupKAuthorRevokedFrame) => void;
export type GroupGkekWrapOfferedListener = (frame: GroupGkekWrapOfferedFrame) => void;

export class KAuthorRelayDispatcher {
  private readonly socket: KAuthorRelaySocketLike;
  private readonly resolveClient: () => SecretModuleClient;
  private readonly requestTimeoutMs: number;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly groupOfferedListeners = new Set<GroupKAuthorOfferedListener>();
  private readonly groupRevokedListeners = new Set<GroupKAuthorRevokedListener>();
  private readonly groupGkekWrapListeners = new Set<GroupGkekWrapOfferedListener>();
  /**
   * 진행 중 `restore_kauthor` 스윕 · authorId 축. 재진입 방지.
   *
   * WHY · 상대가 자석을 붙이면 `author_online` 이 여러 번 날아올 수 있다 (부트스트랩
   * 재시도 루프 · 앱 포그라운드 복귀 · WS 재연결). 그때마다 스윕을 새로 돌리면 같은
   * (author, room) 요청이 겹쳐 서버 rate limit(5 req/s) 을 때리고 · 릴레이가 시끄러워
   * 진다. 첫 스윕이 끝날 때까지 뒤 프레임은 접어 둔다 — 어차피 같은 일을 한다(멱등).
   * presence 반영은 이 게이트 **밖** 에서 하므로 헤더는 항상 최신이다.
   */
  private readonly restoreSweeps = new Set<AuthorId>();
  /**
   * 스윕 중에 도착해 접어 둔 프레임의 최신 room 목록. 스윕이 끝나면 **한 번** 더 돈다.
   *
   * WHY · 그냥 버리면 안 되는 경우가 있다. 상대 모듈이 flapping 하면(ready→idle→ready)
   * 첫 `author_online` 으로 시작한 스윕이 죽은 링크를 붙들고 타임아웃을 기다리는 동안
   * 두 번째 `author_online` 이 오는데, 그걸 버리면 이쪽은 방을 나갔다 들어올 때까지
   * 잠긴 채로 굳는다. 플래그가 boolean 성격이라 프레임이 열 번 와도 재실행은 한 번이다
   * (신호 폭주가 왕복 폭주로 번지지 않는다).
   */
  private readonly restoreQueued = new Map<AuthorId, readonly unknown[]>();
  private unsubscribe: Unsubscribe | null = null;
  private rateLimitedUntil = 0;

  constructor(options: KAuthorRelayDispatcherOptions = {}) {
    this.socket = options.socket ?? kauthorRelaySocket;
    this.resolveClient = options.moduleClient ?? getSecretModuleClient;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Subscribe to inbound frames. Idempotent · calling twice keeps the first
   * subscription. Must be called from a bootstrap once auth + module are
   * ready.
   */
  mount(): void {
    if (this.unsubscribe !== null) return;
    this.unsubscribe = this.socket.onFrame((frame) => this.handleFrame(frame));
  }

  /**
   * 소켓 프레임을 받고 있는가. 소켓은 이보다 먼저 열릴 수 있다(앱이 앞으로 나올 때의
   * `checkAlive` 등) — 그 사이 온 프레임은 받을 곳이 없어 버려진다. 답을 기다리는 요청은
   * 이게 true 일 때만 보낸다 (`group-kauthor-request-signal`).
   */
  get mounted(): boolean {
    return this.unsubscribe !== null;
  }

  /**
   * Tear down the frame subscription and cancel every in-flight request. Used
   * by tests · at logout the top-level bootstrap can simply drop the whole
   * dispatcher.
   */
  unmount(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new SecretModuleRequestError('not_connected', 'dispatcher unmounted'));
    }
    this.pending.clear();
    // 접어 둔 restore 프레임까지 버린다 — 소켓이 내려간 뒤 재실행해 봐야 실패만 쌓인다.
    this.restoreQueued.clear();
    // 그룹 리스너 · 명시적으로 · clear 하지 않는다 · 상위 layer (use-secret-group) 가
    // 자기 · unmount · lifecycle · 에서 · unsubscribe() · 호출. dispatcher · 재-mount ·
    // 시나리오에 · 리스너 · 유지가 · 자연스럽다.
  }

  /**
   * P2-E Step 3 · 그룹 K_author · offer 리스너 등록.
   *
   * 상위 레이어 (use-secret-group · 다음 세션에 배선) · 는 · 이 훅으로 · offer
   * 프레임 · 구독 · 서명 검증 (author IK · module-identity-api 조회) · GKEK 로 wrap
   * 해제 · `useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor(...)`
   * · 로 · 로컬 캐시 · 갱신 · 을 · 담당한다.
   *
   * dispatcher · 는 · 이 처리를 · 자기가 · 하지 않는 이유 · module-identity-api ·
   * 등 · 추가 의존성 · 최소화 (1:1 K_author · 왕복 · 협상 · 만 · 담당).
   */
  onGroupKAuthorOffered(listener: GroupKAuthorOfferedListener): Unsubscribe {
    this.groupOfferedListeners.add(listener);
    return () => {
      this.groupOfferedListeners.delete(listener);
    };
  }

  /**
   * P2-E Step 3 · 그룹 K_author · revoke 리스너 등록.
   *
   * dispatcher · 자체 · 처리 (store · flushAuthor / releaseGroupKAuthor) · 도 · 병행
   * · 하지만 · 상위 layer · (UI · 재렌더 · 트리거 등) 도 · 추가 · 훅 · 가능하도록 ·
   * 리스너 · 공개.
   */
  onGroupKAuthorRevoked(listener: GroupKAuthorRevokedListener): Unsubscribe {
    this.groupRevokedListeners.add(listener);
    return () => {
      this.groupRevokedListeners.delete(listener);
    };
  }

  /**
   * P2-E Step 3 · GKEK wrap · offer 리스너 등록.
   *
   * app join lifecycle · (신규 참여자가 · 초대 수락 후 · 자기 IK · 로 · unwrap ·
   * 로컬 · GKEK 캐시 · 채움) · 이 · 구독 · 예정. 지금은 · 파이프만 · 뚫어 둠.
   */
  onGroupGkekWrapOffered(listener: GroupGkekWrapOfferedListener): Unsubscribe {
    this.groupGkekWrapListeners.add(listener);
    return () => {
      this.groupGkekWrapListeners.delete(listener);
    };
  }

  /**
   * Send an outbound `kauthor_request` and await the matching `kauthor_response`
   * frame. Signature matches the `sendToServer` callback expected by
   * `k-author-session-store.acquireRemoteKAuthor`.
   */
  async requestRemoteKAuthor(payload: KAuthorRequestPayload): Promise<KAuthorRelayResponse> {
    if (payload.ephemeralPub.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `requestRemoteKAuthor: ephemeralPub must be 32B, got ${payload.ephemeralPub.length}`,
      );
    }
    if (payload.nonce.length !== 16) {
      throw new SecretModuleRequestError(
        'malformed',
        `requestRemoteKAuthor: nonce must be 16B, got ${payload.nonce.length}`,
      );
    }
    // Soft rate-limit gate · avoid spamming the server after a 429.
    if (this.now() < this.rateLimitedUntil) {
      throw new SecretModuleRequestError('timeout', 'rate_limited · backing off');
    }

    // Make sure the socket is up before we queue a frame that would sit in the
    // pending buffer with no one to answer it.
    this.socket.connect();

    const nonceB64 = toBase64(payload.nonce);
    // correlation key 도 WS frame 도 같은 K_author 축을 쓴다. wire 슬롯 이름만
    // `peer_user_id` 로 남아 있다 (서버 계약 · 파일 상단 주석).
    const conversationId = payload.conversationId;
    const key = correlationKey(payload.authorId, conversationId, nonceB64);

    // 서버 · kauthor_response · nonce · 필드 · 없음 · dispatcher · 응답 · 매칭 시 · (author,
    // peer) · 기준. 동일 · (author, peer) · pending · 두 개 · 있으면 · 첫 응답이 · 잘못된
    // pending · 매칭 · ephemeral privkey · 불일치 · ECDH · 실패. 이 요청 · 나가기 · 전 ·
    // 동일 · (author, peer) · 기존 · pending · supersede · reject (superseded). 클라 · 이 항상
    // · 하나의 · 유효 · 요청만 · 재도전 · 응답 · 명확 · 매칭.
    this.supersedePreviousPending(payload.authorId, conversationId);

    return new Promise<KAuthorRelayResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new SecretModuleRequestError('timeout', 'kauthor_request'));
      }, this.requestTimeoutMs);

      this.pending.set(key, {
        resolve,
        reject,
        timer,
        authorId: payload.authorId,
        conversationId,
      });

      const frame: KAuthorRequestFrame = {
        kind: 'kauthor_request',
        author_user_id: payload.authorId,
        peer_user_id: conversationId,
        ephemeral_pub_b64: toBase64(payload.ephemeralPub),
        nonce_b64: nonceB64,
        timestamp_ms: payload.timestamp,
      };

      try {
        this.socket.send(frame);
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.log(
            `[kauthor-relay] → request · author=${payload.authorId} peer=${conversationId}`,
          );
        }
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(key);
        reject(
          err instanceof Error ? err : new SecretModuleRequestError('malformed', 'send failed'),
        );
      }
    });
  }

  // ── Inbound routing ────────────────────────────────────────────

  private handleFrame(frame: KAuthorInboundFrame): void {
    if (frame.kind === 'kauthor_request') {
      void this.handleInboundRequest(frame as KAuthorRequestFrame);
      return;
    }
    if (frame.kind === 'author_alive') {
      // 서명된 생존 증명. 검증 실패는 조용히 버린다 — 위조든 잡음이든 우리가 할
      // 일은 "받아들이지 않는 것" 뿐이고, 안 받아들이면 침묵으로 취급돼 결국
      // 만료로 이어진다 (fail-closed).
      const alive = frame as KAuthorAliveFrame;
      if (typeof alive.author_id === 'string' && typeof alive.attest_base64 === 'string') {
        void acceptAuthorAlive(alive.author_id, alive.attest_base64);
      }
      return;
    }
    if (frame.kind === 'revoke_kauthor') {
      this.handleInboundRevoke(frame as KAuthorRevokeFrame);
      return;
    }
    if (frame.kind === 'restore_kauthor') {
      void this.handleInboundRestore(frame as KAuthorRestoreFrame);
      return;
    }
    // P2-E Step 3 · 그룹 K_author · 프레임. dispatcher · 자체 처리 없음 · 상위 리스너
    // (use-secret-group · app join lifecycle) · 에게 · 라우팅만 담당.
    if (frame.kind === 'group_kauthor_offered') {
      this.handleInboundGroupOffered(frame as GroupKAuthorOfferedFrame);
      return;
    }
    if (frame.kind === 'group_kauthor_revoked') {
      this.handleInboundGroupRevoked(frame as GroupKAuthorRevokedFrame);
      return;
    }
    if (frame.kind === 'group_gkek_wrap_offered') {
      this.handleInboundGroupGkekWrap(frame as GroupGkekWrapOfferedFrame);
      return;
    }
    // Both `kauthor_response` (Author reply) and `kauthor_error` (server-
    // generated) come across the wire with `kind: 'kauthor_response'`. The
    // discriminator is the presence of an `error` field, per spec.
    const maybe = frame as Partial<KAuthorErrorFrame> & Partial<KAuthorResponseFrame>;
    if (typeof maybe.error === 'string') {
      this.handleInboundError(frame as KAuthorErrorFrame);
      return;
    }
    this.handleInboundResponse(frame as KAuthorResponseFrame);
  }

  /**
   * Server → Bob · revoke_kauthor broadcast · 자석 뗌 · Alice · offline.
   *
   * Bob 폰 · 관련 · K_author cache · 즉시 · zeroize. 그 authorId · 관련 · 활성 대화
   * · loadConversation · 재실행 · rowToMessage · lookupKAuthor · null · lockedByAuthorId
   * · sentinel · 다음 · 렌더 · UI · 🔒.
   *
   * Alice · 자석 · 다시 · 붙이면 · 대화 재진입 · acquireRemoteKAuthor · 자동 · 재획득
   * · useSecretConversation useEffect · 이미 · 배선.
   *
   * wire 의 `peer_ids` 배열은 **K_author 축** 값들이다 ({@link ConversationId}) —
   * 이름만 옛 peer 축 그대로다 (서버 계약 · 파일 상단 주석).
   */
  private handleInboundRevoke(frame: KAuthorRevokeFrame): void {
    const { author_id: authorId, peer_ids: peerIds } = frame;
    if (typeof authorId !== 'string' || authorId.length === 0) return;
    if (!Array.isArray(peerIds)) return;
    // K_author 축 (방 id) · 없으면 옛 계약대로 peer_ids (=내 이름) 로 떨어진다.
    const conversationIds = Array.isArray(frame.conversation_ids)
      ? frame.conversation_ids
      : peerIds;
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[kauthor-relay] 🚨 revoke_kauthor · 수신 · author=${authorId} peers=${peerIds.length}`,
      );
    }
    // 0. 헤더 presence · 프레임 도착 즉시 반영 (동기). 자석 뗌은 즉시 잠겨야 하므로
    //    아래 캐시 zeroize 보다 먼저, 어떤 await 도 끼지 않은 자리에 둔다.
    this.publishPeerModulePresence(authorId, peerIds, false, frame.reason);
    // 1. cache · zeroize.
    //    자석 뗌 (reason 없음) · 기기 단위 사건 · 그 작성자 · 전 peer · flushAuthor.
    //    동시 접속 (reason='copresence') · peer 단위 설정 · peer_ids · 만 · release ·
    //    다른 관계 · 대화까지 · 잠기면 · 사용자가 · 켜지도 않은 · 관계가 · 사라진다.
    const store = useKAuthorSessionStore.getState();
    if (frame.reason === 'copresence') {
      for (const conversationId of conversationIds) {
        if (typeof conversationId !== 'string' || conversationId.length === 0) continue;
        store.releaseKAuthor(authorId, conversationId as ConversationId);
      }
    } else {
      store.flushAuthor(authorId);
    }
    // 2. 관련 · 활성 대화 · UI · 즉시 · locked 재렌더. loadConversation · 재실행 시
    //    rowToMessage · lookupKAuthor · null → lockedByAuthorId · 세팅 · Map · 갱신 ·
    //    zustand · listener · 컴포넌트 · rerender.
    //
    //    방 축에서는 DB 대화 id 와 K_author 축이 **같은 방 id** 로 합쳐졌다. 그래서
    //    `conversation_ids` 가 실려 오면 그 값으로 그대로 다시 읽으면 된다.
    //
    //    ⚠️ 옛 프레임(`conversation_ids` 없음 · 자석 뗌처럼 방을 지목하지 않는 사건)
    //    에서는 두 축이 여전히 다르다 — `peer_ids` 는 받는 쪽 관점에서 **자기 이름**
    //    이라 그걸로 다시 읽으면 없는 대화를 읽고 정작 상대 대화는 갱신되지 않는다
    //    (2026-08-06 실기기: 자석을 떼도 상대 화면이 안 잠겼다). 그 경우
    //    `secretDirectConversationIdsFor` 가 이 작성자와 나 사이의 **두 방 + 옛
    //    peer 축 id** 를 만들어 준다 — 방 id 가 결정적이라 저장된 목록을 뒤질 필요가
    //    없다.
    for (const roomId of secretDirectConversationIdsFor(authorId, conversationIds)) {
      useSecretSignalMessageStore
        .getState()
        .loadConversation(roomId)
        .catch((err: unknown) => {
          if (__DEV__) {
            // eslint-disable-next-line no-console
            console.warn(
              `[kauthor-relay] revoke · re-load conversation · FAILED · room=${roomId}`,
              err,
            );
          }
        });
    }
  }

  /**
   * 상대 앱이 서버에서 사라졌을 때(`presence_change: offline`) — 모듈을 뗀 것과 똑같이
   * 그 작성자의 비밀 메시지를 잠근다 (2026-10-17 · `offline-peer-secret-lock`).
   *
   * 앱을 강제종료하면 작성자 앱이 `author_offline` 을 보낼 틈이 없다. 그러면 잠금은 생존
   * 증명 침묵(90초 · `author-alive-tracker`)에만 기대서, 그동안 상대 화면에 메시지가
   * 그대로 보였다. 서버는 마지막 연결이 끊기는 순간 친구들에게 offline 을 알리므로 그걸로
   * 바로 잠근다.
   *
   * - 잠그는 쪽으로만 쓴다 — 서버가 거짓 offline 을 보내도 잠길 뿐 풀리지 않는다. 풀리는
   *   건 예전처럼 작성자 앱이 돌아와 `author_online` 을 보낼 때다(`handleInboundRestore`).
   * - 그 작성자의 키를 하나도 갖고 있지 않으면 아무것도 안 한다. 이미 잠겨 있고, 비밀
   *   채팅을 안 하는 친구의 모듈 배지를 "해제됨" 으로 바꿀 이유가 없다.
   *
   * @returns 실제로 잠갔는지.
   */
  lockAuthorWentOffline(authorId: AuthorId, selfId: string): boolean {
    const holdsDirect = useKAuthorSessionStore.getState().cache.has(authorId);
    const groupIds: string[] = [];
    for (const [groupId, inner] of useGroupKAuthorSessionStore.getState().cache) {
      if (inner.has(authorId)) groupIds.push(groupId);
    }
    if (!holdsDirect && groupIds.length === 0) return false;
    if (holdsDirect) {
      // 자석 뗌과 같은 revoke 다(사유 없음 = 기기 단위). 서버의 자석 뗌 프레임처럼 방을
      // 지목하지 않고, peer_ids 는 받는 쪽 관점에서 내 이름이다.
      this.handleInboundRevoke({ kind: 'revoke_kauthor', author_id: authorId, peer_ids: [selfId] });
    }
    for (const groupId of groupIds) {
      this.handleInboundGroupRevoked({
        kind: 'group_kauthor_revoked',
        group_id: groupId,
        author_id: authorId,
      });
    }
    return true;
  }

  /**
   * Alice · 자석 뗌 · 자기 자신 · offline 알림. 서버 · 검증 · 참여 · 전 방 · 다른
   * 참여자 · revoke_kauthor · broadcast.
   *
   * Hall 센서 · DETACH_IMMINENT notify · 도착 · use-secret-module-bootstrap · 콜백에서
   * · 호출. 서버 WS · JWT · 로 · sender_id · 검증 · authorId · 는 · JWT 값 · 그대로 ·
   * 서버가 · 무시하고 · 자기 · sub 사용. 여기 · payload 는 · 명시적 · 편의.
   */
  /**
   * 서명된 생존 증명 중계 — 모듈 notify (op 0x62) 를 받은 그대로 서버로 보낸다.
   *
   * 앱은 내용을 해석하지 않는다. 서명은 모듈만 만들 수 있고 검증은 받는 쪽이
   * 하므로, 중간의 누구도(이 앱도 · 서버도) 위조할 수 없다.
   *
   * 실패는 조용히 넘긴다 — 30초 뒤 다음 증명이 온다. 억지로 성공시킬 이유가
   * 없고, 못 보내면 상대가 잠기는 쪽이 올바른 방향이다 (fail-closed).
   */
  sendAuthorAlive(authorId: AuthorId, attestBase64: string): void {
    this.socket.connect();
    try {
      this.socket.send({
        kind: 'author_alive',
        author_id: authorId,
        attest_base64: attestBase64,
      });
    } catch {
      // noop · 다음 주기에 다시 온다.
    }
  }

  /**
   * `scope` 를 주면 그 상대들에 대해서만 회수한다 (방을 나갔다).
   *
   * 안 주면 예전대로 전부 — 자석을 뗀 것은 기기 단위 사건이라 그게 맞다. 두 경우를
   * 한 함수로 두는 이유는 서버 프레임이 하나이기 때문이고, 구분은 `reason` 이 한다.
   */
  sendAuthorOffline(
    authorId: AuthorId,
    scope?: readonly string[],
    conversationIds?: readonly string[],
  ): void {
    this.socket.connect();
    const frame: KAuthorAuthorOfflineFrame = {
      kind: 'author_offline',
      author_id: authorId,
      ...(scope !== undefined && scope.length > 0
        ? {
            peer_ids: [...scope],
            // 라우팅(username)과 K_author 축(방 id)은 다른 값이다 — 서버가 재실
            // 기록·회수 대상 계산에 이 목록을 쓴다 (`kauthor.py` _record_room_presence).
            ...(conversationIds !== undefined &&
              conversationIds.length > 0 && { conversation_ids: [...conversationIds] }),
            reason: 'copresence' as const,
          }
        : {}),
    };
    try {
      this.socket.send(frame);
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] → author_offline · self=${authorId} · revocation broadcast 트리거`,
        );
      }
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(`[kauthor-relay] author_offline · send failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Alice · 자석 재부착 · Mutual Auth 완결 · 자기 자신 · online 알림.
   * 서버 · 참여 · 전 방 · Bob 등 · 다른 참여자에게 · restore_kauthor · broadcast.
   *
   * use-secret-module-bootstrap · phase='ready' 도달 시 호출. Alice · 앱 부팅 ·
   * 매번 · 발신 (부팅 · 재연결 · 구분 · 서버 · 안 함 · Bob · idempotent · 재획득).
   */
  /** offline 과 대칭 · `scope` 를 주면 그 상대들만 복구 (방에 들어왔다). */
  sendAuthorOnline(
    authorId: AuthorId,
    scope?: readonly string[],
    conversationIds?: readonly string[],
  ): void {
    this.socket.connect();
    const frame: KAuthorAuthorOnlineFrame = {
      kind: 'author_online',
      author_id: authorId,
      ...(scope !== undefined && scope.length > 0
        ? {
            peer_ids: [...scope],
            ...(conversationIds !== undefined &&
              conversationIds.length > 0 && { conversation_ids: [...conversationIds] }),
            reason: 'copresence' as const,
          }
        : {}),
    };
    try {
      this.socket.send(frame);
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] → author_online · self=${authorId} · restore broadcast 트리거`,
        );
      }
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(`[kauthor-relay] author_online · send failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Server → Bob · restore_kauthor broadcast · Alice · 자석 · 재부착 · online.
   *
   * 각 peer · authorId (=Alice) · module identity_pub · 조회 · acquireRemoteKAuthor ·
   * 새 · K_author · 자동 재획득 · 캐시 채움. 이후 · loadConversation · 재실행 · Map
   * · lookupKAuthor · hit · lockedByAuthorId · null · 자동 · UI · 잠금 해제.
   *
   * 이미 · cache · hit · 인 peer · 은 · acquireRemoteKAuthor · 첫 라인 · early return ·
   * 왕복 없음. Alice · 자석 · 뗐다가 · 다시 · 붙였을 때만 · flushAuthor · 로 · 캐시가
   * · 비었으므로 · 여기서 · 실제 · 재획득 · 발생.
   *
   * wire 의 `peer_ids` 배열은 **K_author 축** 값들이다 ({@link ConversationId}).
   */
  private async handleInboundRestore(frame: KAuthorRestoreFrame): Promise<void> {
    const { author_id: authorId, peer_ids: peerIds } = frame;
    if (typeof authorId !== 'string' || authorId.length === 0) return;
    if (!Array.isArray(peerIds)) return;
    // K_author 축 (방 id) · 없으면 옛 계약대로 peer_ids.
    const conversationIds = Array.isArray(frame.conversation_ids)
      ? frame.conversation_ids
      : peerIds;
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[kauthor-relay] ✅ restore_kauthor · 수신 · author=${authorId} peers=${peerIds.length}`,
      );
    }

    // 0. 헤더 presence · 프레임 도착 즉시 반영 (동기 · await 앞).
    //
    //    ⚠️ 이 한 줄이 "상대가 모듈 붙인 걸 바로 확인" 의 핵심이다. 아래 재획득은
    //    module_pub 조회 + 릴레이 왕복이라 수백 ms~수 초가 걸리는데, 예전엔 그게 끝나야
    //    화면이 바뀌었다(그것도 말풍선만 · 헤더 점은 영영 안 바뀜). 표시용 판정은
    //    잠금을 풀지 않으므로 먼저 반영해도 보안 후퇴가 없다.
    //
    //    재진입 게이트 **밖** 에 둔다 — 스윕이 돌고 있어도 최신 프레임은 항상 반영.
    this.publishPeerModulePresence(authorId, peerIds, true, frame.reason);

    // 1. 재진입 · 신호 폭주 방어. 같은 작성자에 대한 스윕이 이미 돌고 있으면 겹쳐 돌리지
    //    않고 접어 둔다 (서버 rate limit 5 req/s). 접어 둔 건 스윕 후 한 번만 재실행.
    if (this.restoreSweeps.has(authorId)) {
      this.restoreQueued.set(authorId, conversationIds);
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.log(`[kauthor-relay] restore · 스윕 진행 중 · 프레임 접어 둠 · author=${authorId}`);
      }
      return;
    }

    this.restoreSweeps.add(authorId);
    try {
      await this.sweepRestore(authorId, secretDirectKAuthorAxesFor(authorId, conversationIds));
      // 접어 둔 프레임이 있으면 한 번 더. 이미 캐시에 든 peer 는 `acquireRemoteKAuthor`
      // 첫 줄에서 early return 이라 왕복이 다시 나가지 않는다.
      const queued = this.restoreQueued.get(authorId);
      if (queued !== undefined) {
        this.restoreQueued.delete(authorId);
        await this.sweepRestore(authorId, secretDirectKAuthorAxesFor(authorId, queued));
      }
    } finally {
      this.restoreSweeps.delete(authorId);
      this.restoreQueued.delete(authorId);
    }
  }

  /**
   * `restore_kauthor` 실 작업 · peer 마다 K_author 재획득 + 대화 재-hydrate.
   *
   * **지금 보고 있는 peer 를 맨 앞** 으로 돌린다 (`orderRoomsByFocus`). 서버가 준 순서
   * 는 `peer_kauthor_meta` 행 순서라 화면의 대화 상대가 끝에 올 수 있는데, 앞 상대들이
   * 실패하면 요청당 최대 15초(dispatcher timeout) 씩 기다리므로 peer 가 N 명이면 체감
   * 지연이 N 배가 됐다. 비밀 1:1 은 새 상대와 대화를 시작할 때마다 관계가 늘어 N 이
   * 쉽게 커진다.
   *
   * 나머지 peer 는 **순차** 유지 — 한꺼번에 병렬로 쏘면 서버 rate limit(사용자당 5
   * req/s) 에 걸려 `rate_limited` → 1.1초 백오프가 연쇄된다. 화면의 상대는 이미
   * 처리됐으므로 뒤쪽이 느린 건 체감되지 않는다.
   *
   * 파라미터는 wire 의 `peer_ids` 지만 값은 **K_author 축** 이다
   * ({@link ConversationId} · 파일 상단 주석).
   */
  private async sweepRestore(
    authorId: AuthorId,
    conversationIds: readonly unknown[],
  ): Promise<void> {
    const ordered = orderRoomsByFocus(conversationIds, getActiveSecretRoom());
    if (ordered.length === 0) return;

    // 상대 module identity_pub · 조회 · KAUTHOR_ACCEPT 서명 검증 · 필수. 서버 · 미등록
    // 이면 · 이 사이클 · skip · 다음 · 대화 진입 시 · use-secret-conversation 이 · 재시도.
    const peerModulePub = await fetchModuleIdentityPub(authorId).catch(() => null);
    if (peerModulePub === null) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] restore · peer module_identity_pub · 조회 실패 · author=${authorId} · skip`,
        );
      }
      return;
    }

    const sessionStore = useKAuthorSessionStore.getState();
    const messageStore = useSecretSignalMessageStore.getState();
    let reacquired = false;
    for (const conversationId of ordered) {
      // 한 번 실패하면 **한 번만** 다시 시도한다.
      //
      // 첫 시도가 흔히 실패하는 이유는 상대 모듈이 바쁘기 때문이다. 상대가 방에
      // 막 들어온 참이면 그쪽 앱이 자기 K_author 작업을 BLE 로 먼저 걸어 두는데,
      // 링크가 하나라 우리 요청이 그 뒤에 줄을 선다. 5초 타임아웃을 넘기면 예전엔
      // 그대로 포기해서, 방에 다시 들어와도 상대 화면이 안 풀렸다 (2026-08-07).
      //
      // 무한 재시도는 안 한다 — 예전에 죽은 암호문이 재요청을 무한 유발해 상대
      // 모듈을 AUTH_FAIL 로 몰아넣은 적이 있다. 한 번이면 줄이 빠지기 충분하다.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await sessionStore.acquireRemoteKAuthor({
            authorId,
            conversationId: conversationId as ConversationId,
            // 두 번째 시도는 모듈 pub 을 서버에서 다시 읽는다 — 상대가 모듈을 갈았다면
            // 캐시된 옛 pub 으로는 서명 검증이 영영 실패한다.
            authorIkPub:
              attempt === 0
                ? peerModulePub
                : ((await fetchModuleIdentityPub(authorId, { refresh: true }).catch(() => null)) ??
                  peerModulePub),
            sendToServer: (payload) => this.requestRemoteKAuthor(payload),
          });
          reacquired = true;
          break;
        } catch (err) {
          if (__DEV__) {
            // eslint-disable-next-line no-console
            console.warn(
              `[kauthor-relay] restore · acquireRemoteKAuthor · FAILED · peer=${conversationId} · 시도=${attempt + 1}`,
              err,
            );
          }
        }
      }
    }
    // 대화 id 는 **authorId** 다 — revoke 쪽과 같은 이유 (`handleInboundRevoke` 주석).
    // `peer_ids` 는 받는 쪽 관점에서 자기 자신이라, 그걸로 다시 읽으면 없는 대화를
    // 읽고 정작 상대 대화는 갱신되지 않는다. 키만 다시 받고 화면은 잠긴 채 남아,
    // 자석을 다시 붙여도 방을 나갔다 들어와야 풀렸다.
    //
    // 획득에 한 번이라도 성공했을 때만 다시 읽는다 — 전부 실패했으면 잠긴 상태가
    // 정답이라 굳이 같은 결과로 다시 그릴 필요가 없다.
    if (reacquired) {
      // 다시 읽을 DB 대화 id — 방 축이면 획득 축과 같은 값이고, 옛 축이면 갈린다.
      for (const roomId of secretDirectConversationIdsFor(authorId, ordered)) {
        messageStore.loadConversation(roomId).catch((err: unknown) => {
          if (__DEV__) {
            // eslint-disable-next-line no-console
            console.warn(
              `[kauthor-relay] restore · re-load conversation · FAILED · room=${String(roomId)}`,
              err,
            );
          }
        });
      }
    }
  }

  /**
   * revoke / restore 프레임 → 헤더 presence 판정. 표시 전용 (`peer-module-presence`
   * docstring 참고 · 이 값으로 잠금이 열리지 않는다).
   *
   * `reason='copresence'` 는 **peer 단위** 사건(그 관계에서 나갔다/들어왔다)이라 그
   * 사람의 다른 관계까지 꺼진 것처럼 보이면 안 된다. reason 이 없으면 자석 뗌/붙임 =
   * 기기 단위.
   *
   * Step 6 · 원 · `roomIds` · → · `peerIds`. presence store · 이벤트 필드 이름 정리.
   */
  private publishPeerModulePresence(
    authorId: AuthorId,
    peerIds: readonly unknown[],
    attached: boolean,
    reason: 'copresence' | undefined,
  ): void {
    const scope: PeerModuleScope =
      reason === 'copresence' ? PEER_MODULE_SCOPE.room : PEER_MODULE_SCOPE.device;
    usePeerModulePresenceStore.getState().apply({ authorId, peerIds, attached, scope });
  }

  /**
   * P2-E Step 3 · 그룹 K_author · offer · 서버 → Reader broadcast.
   *
   * dispatcher · 층 · 처리 · 없음 (서명 검증 · GKEK 해제 · store · acquireRemoteGroupKAuthor
   * · 은 · 상위 리스너 · use-secret-group · 이 · 담당). 여기서는 · 등록된 리스너에
   * · fan-out · 만.
   *
   * WHY · dispatcher · 는 · 1:1 · request/response · 협상 · 만 · 담당하고 · module-identity
   * -api · 등 · 추가 의존성 · 최소화가 · 목표. 그룹 offer · 는 · sender broadcast · (
   * 협상 · 없음) · 이라 · 상위 · 정책 · 층 · 에서 · 처리해야 · 자연스럽다.
   */
  private handleInboundGroupOffered(frame: GroupKAuthorOfferedFrame): void {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        `[kauthor-relay] ← group_kauthor_offered · group=${frame.group_id} author=${frame.author_id}`,
      );
    }
    for (const listener of this.groupOfferedListeners) {
      try {
        listener(frame);
      } catch (err) {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[kauthor-relay] group_kauthor_offered · listener failed: ${(err as Error).message}`,
          );
        }
      }
    }
  }

  /**
   * P2-E Step 3 · 그룹 K_author · revoke · 서버 → Reader broadcast.
   *
   * dispatcher · 자체 · 처리 · (groupId, authorId) · 축 · release 는 · 확실한 액션이라
   * · 여기서 · 즉시 · 수행. 상위 리스너에도 · 통지 · UI · 재렌더 등 · 후속 · 훅 · 여지.
   *
   * 정책 · 1:1 revoke_kauthor · 는 · reason 별 · flushAuthor vs releaseKAuthor · 로 ·
   * 분기하는데 · 그룹 · 은 · (group, author) · 단위 · 하나만 · 필요. store · 계약 상
   * · `releaseGroupKAuthor(groupId, authorId)` · 가 · 가장 · 세밀한 · release 여서 · 이
   * · 를 · 사용.
   */
  private handleInboundGroupRevoked(frame: GroupKAuthorRevokedFrame): void {
    const { group_id: groupId, author_id: authorId } = frame;
    if (typeof groupId !== 'string' || groupId.length === 0) return;
    if (typeof authorId !== 'string' || authorId.length === 0) return;
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[kauthor-relay] 🚨 group_kauthor_revoked · group=${groupId} author=${authorId}`,
      );
    }
    try {
      useGroupKAuthorSessionStore.getState().releaseGroupKAuthor(groupId, authorId);
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] group_kauthor_revoked · releaseGroupKAuthor failed: ${(err as Error).message}`,
        );
      }
    }
    // 키만 지우면 **화면은 그대로다.** 이미 그려진 행은 복호된 상태로 Map 에 남아
    // 있어서, 다음 trigger (새 메시지 등) 전까지 상대가 계속 읽는다. 실기기에서
    // "Alice 가 방을 나갔는데 Alice 메시지가 그대로 보인다" 로 나타났다 — 회수
    // 신호는 도착했는데 재렌더가 없었다 (2026-08-06). 1:1 revoke 가 이미 같은
    // 이유로 `loadConversation` 을 부른다. 그룹의 짝은 `loadGroup` 이다.
    void useSecretGroupMessageStore
      .getState()
      .loadGroup(groupId)
      .catch((err: unknown) => {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[kauthor-relay] group_kauthor_revoked · loadGroup failed: ${(err as Error).message}`,
          );
        }
      });
    for (const listener of this.groupRevokedListeners) {
      try {
        listener(frame);
      } catch (err) {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[kauthor-relay] group_kauthor_revoked · listener failed: ${(err as Error).message}`,
          );
        }
      }
    }
  }

  /**
   * P2-E Step 3 · GKEK wrap · offer · 서버 → 신규 참여자.
   *
   * dispatcher · 층 · 자체 · 처리 · 없음. app join lifecycle · (다음 세션에서 배선)
   * · 이 · 리스너로 · 자기 IK · 로 · unwrap · 로컬 GKEK 캐시 · 채움 · 담당.
   */
  private handleInboundGroupGkekWrap(frame: GroupGkekWrapOfferedFrame): void {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        `[kauthor-relay] ← group_gkek_wrap_offered · group=${frame.group_id} from=${frame.from_user_id}`,
      );
    }
    for (const listener of this.groupGkekWrapListeners) {
      try {
        listener(frame);
      } catch (err) {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[kauthor-relay] group_gkek_wrap_offered · listener failed: ${(err as Error).message}`,
          );
        }
      }
    }
  }

  /**
   * We are Author · a Reader is asking us to unwrap K_author for them. Serve
   * via the local module and echo the wrap back through the relay.
   */
  private async handleInboundRequest(frame: KAuthorRequestFrame): Promise<void> {
    const requesterId = frame.requester_user_id;
    if (typeof requesterId !== 'string' || requesterId.length === 0) {
      // Server always injects `requester_user_id` on forward · drop if missing
      // (would be a bug on the server or a malformed peer frame).
      return;
    }
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        `[kauthor-relay] ← request · requester=${requesterId} peer=${frame.peer_user_id}`,
      );
    }
    let remoteEphemeralPub: Uint8Array;
    let nonce: Uint8Array;
    try {
      remoteEphemeralPub = fromBase64(frame.ephemeral_pub_b64);
      nonce = fromBase64(frame.nonce_b64);
    } catch {
      // malformed base64 · nothing we can do (the server has already validated
      // the length range · but decoding could still surface an invalid
      // character). Silently drop · the requester will time out.
      return;
    }
    if (remoteEphemeralPub.length !== 32 || nonce.length !== 16) return;

    let served;
    try {
      const client = this.resolveClient();
      served = await client.kauthorServe({
        // Step 6 (2026-08-03) · wire · `peer_user_id` (원 · `room_id`). 값 · 은 · peer user id.
        conversationId: frame.peer_user_id as ConversationId,
        remoteEphemeralPub,
        nonce,
        timestamp: frame.timestamp_ms,
      });
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] serve failed · requester=${requesterId} peer=${frame.peer_user_id}: ${(err as Error).message}`,
        );
      }
      // Notify the requester via a response frame carrying an inline error.
      // Server strips arbitrary fields · but the requester's dispatcher will
      // pick up the frame by (author, peer, correlator) and reject.
      const errFrame = {
        kind: 'kauthor_response' as const,
        requester_user_id: requesterId,
        peer_user_id: frame.peer_user_id,
        error: mapModuleErrorToRelay(err),
      };
      // Cast: `error` is not part of the client→server response schema but the
      // server currently just forwards any `kauthor_response` after validating
      // the required fields. If validation now rejects it, the requester will
      // simply time out (still fail-closed).
      this.trySend(errFrame as unknown as KAuthorResponseFrame);
      return;
    }

    const response: KAuthorResponseFrame = {
      kind: 'kauthor_response',
      requester_user_id: requesterId,
      peer_user_id: frame.peer_user_id,
      ephemeral_pub_b64: toBase64(served.ephemeralPub),
      wrapped_b64: toBase64(served.wrapped),
      signature_b64: toBase64(served.signature),
    };
    this.trySend(response);
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        `[kauthor-relay] → response · requester=${requesterId} peer=${frame.peer_user_id}`,
      );
    }
  }

  /**
   * We are Reader · Author has replied. Resolve the pending Promise by
   * (author_user_id, peer_user_id, nonce). The nonce is not present on the
   * response frame per the wire spec, but for correlation the Reader keeps the
   * nonce from the outbound request as the map key and matches on (author, peer)
   * alone if only one is in-flight for that pair.
   *
   * Because the wire spec omits nonce from the response, we fall back to the
   * first pending entry for the (author, peer) pair. If two Reader requests
   * for the same pair race, the store's cache-check should absorb the second.
   */
  private handleInboundResponse(frame: KAuthorResponseFrame): void {
    const authorId = frame.author_user_id;
    if (typeof authorId !== 'string' || authorId.length === 0) return;
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(`[kauthor-relay] ← response · author=${authorId} peer=${frame.peer_user_id}`);
    }
    const pending = this.takePendingByAuthorConversation(authorId, frame.peer_user_id);
    if (pending === null) {
      // Nothing waiting · drop (e.g. we already timed out).
      return;
    }
    let ephemeralPub: Uint8Array;
    let wrapped: Uint8Array;
    let signature: Uint8Array;
    try {
      ephemeralPub = fromBase64(frame.ephemeral_pub_b64);
      wrapped = fromBase64(frame.wrapped_b64);
      signature = fromBase64(frame.signature_b64);
    } catch (err) {
      pending.reject(
        new SecretModuleRequestError(
          'malformed',
          `kauthor_response base64 decode failed: ${(err as Error).message}`,
        ),
      );
      return;
    }
    if (ephemeralPub.length !== 32 || wrapped.length !== 48 || signature.length !== 64) {
      pending.reject(
        new SecretModuleRequestError(
          'malformed',
          `kauthor_response length mismatch (E=${ephemeralPub.length} wrap=${wrapped.length} sig=${signature.length})`,
        ),
      );
      return;
    }
    // 상대 모듈이 실제로 SERVE 를 해 줬다 = 지금 붙어 있다. revoke/restore 를 아직 한
    // 번도 못 받은 첫 진입에서도 헤더가 맞게 켜진다 (표시 전용 · 잠금과 무관).
    this.publishPeerModulePresence(authorId, [frame.peer_user_id], true, undefined);
    pending.resolve({ ephemeralPub, wrapped, signature });
  }

  /**
   * Server-generated error frame · reject the matching pending Promise. The
   * server does not include author_user_id on error frames, so we look up by
   * peer alone and take the first pending entry that matches.
   */
  private handleInboundError(frame: KAuthorErrorFrame): void {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(`[kauthor-relay] ← error · peer=${frame.peer_user_id} reason=${frame.error}`);
    }
    if (frame.error === 'rate_limited') {
      this.rateLimitedUntil = this.now() + RATE_LIMIT_BACKOFF_MS;
    }
    const pending = this.takePendingByConversation(frame.peer_user_id);
    if (pending === null) return;
    // 대화 진입 직후처럼 revoke/restore 를 아직 한 번도 못 받은 상태에서도 헤더가 진실을
    // 말하게 한다. 서버가 "그 작성자 못 붙여줌" 이라고 답한 것이므로 그대로 반영:
    //   author_offline     · 상대 앱/모듈 자체가 없음 → 기기 단위
    //   author_not_present · 동시 접속 요구 관계에 상대가 안 들어와 있음 → peer 단위
    if (frame.error === 'author_offline' || frame.error === 'author_not_present') {
      this.publishPeerModulePresence(
        pending.authorId,
        [pending.conversationId],
        false,
        frame.error === 'author_not_present' ? 'copresence' : undefined,
      );
    }
    pending.reject(
      new SecretModuleRequestError(
        frame.error === 'author_offline' ? 'author_offline' : 'malformed',
        `kauthor_relay: ${frame.error}`,
      ),
    );
  }

  // ── Correlation helpers ────────────────────────────────────────

  private takePendingByAuthorConversation(
    authorId: AuthorId,
    conversationId: ConversationId,
  ): PendingRequest | null {
    for (const [key, req] of this.pending) {
      if (req.authorId === authorId && req.conversationId === conversationId) {
        clearTimeout(req.timer);
        this.pending.delete(key);
        return req;
      }
    }
    return null;
  }

  /**
   * 새 · outbound · request · 이전에 · 같은 · (author, peer) · pending · reject · Map · 제거.
   * 서버 · 응답 · nonce · 없이 · (author, peer) · 매칭 · race · 방지 · 클라 · 이 항상 · 하나의
   * · 유효 · 요청만 · 유지. reject · 사유 · `superseded` · caller · (on-enter 등) · 는 · warn
   * · 후 · 새 요청 · 자연 · 재시도 (subscription · recovery · 등).
   */
  private supersedePreviousPending(authorId: AuthorId, conversationId: ConversationId): void {
    const toRemove: string[] = [];
    for (const [key, req] of this.pending) {
      if (req.authorId === authorId && req.conversationId === conversationId) {
        clearTimeout(req.timer);
        req.reject(
          new SecretModuleRequestError('timeout', 'kauthor_request superseded by newer request'),
        );
        toRemove.push(key);
      }
    }
    for (const key of toRemove) this.pending.delete(key);
  }

  private takePendingByConversation(conversationId: ConversationId): PendingRequest | null {
    for (const [key, req] of this.pending) {
      if (req.conversationId === conversationId) {
        clearTimeout(req.timer);
        this.pending.delete(key);
        return req;
      }
    }
    return null;
  }

  private trySend(frame: KAuthorResponseFrame): void {
    try {
      this.socket.send(frame);
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[kauthor-relay] send failed peer=${frame.peer_user_id}: ${(err as Error).message}`,
        );
      }
    }
  }
}

/**
 * 프레임이 지목한 값들을 **K_author 축**(재획득 대상)으로 정규화한다.
 *
 * `conversation_ids` 에 방 id(`sd_…`)가 실려 오면 그게 곧 축이다. 없으면 옛 프레임
 * 이거나 방을 지목하지 않는 기기 단위 사건(자석 뗌)이라, 이 작성자와 나 사이에 있을
 * 수 있는 **두 방**을 결정적으로 만들어 낸다 (`H(나,상대)` · `H(상대,나)`). 방 id 가
 * 해시 파생이라 저장된 목록을 뒤지지 않아도 후보가 정확히 둘로 닫힌다.
 *
 * 옛 peer 축(v2 봉투로 저장된 대화)의 K_author 축은 **내 이름**이라 그것도 함께 넣는다
 * — 없는 축으로 요청하면 그 한 건만 실패하고 나머지는 정상 진행한다.
 */
export function secretDirectKAuthorAxesFor(
  authorId: string,
  declared: readonly unknown[],
): string[] {
  const out: string[] = [];
  for (const id of declared) {
    if (typeof id === 'string' && isSecretDirectRoomId(id)) out.push(id);
  }
  if (out.length > 0) return out;
  const self = useAuthStore.getState().username;
  // 내 이름을 모르면 도출이 불가능하다 — 프레임이 준 값을 그대로 쓴다(옛 동작).
  if (self === '')
    return declared.filter((id): id is string => typeof id === 'string' && id !== '');

  // 도출한 후보 중 **내가 실제로 아는 방만** 남긴다 (2026-08-16).
  //
  // 예전엔 도출한 두 방 + v2 축을 존재 여부와 무관하게 전부 쏘았다. 비밀 1:1 은 보통
  // 방이 하나뿐이라 나머지는 **구조적으로 항상** 상대 모듈에서 UNKNOWN_ROOM(0x03)이
  // 난다. 그런데 그 실패가 요청자에게 전달되지 않아(서버가 에러 프레임을 스키마에서
  // 떨군다) 축마다 5초 타임아웃을 그대로 먹고, 재시도까지 하면 20초 동안 BLE 링크를
  // 붙잡는다. 그 사이 도착한 진짜 메시지는 K_author 가 없어 저장조차 안 된다.
  // (2026-08-16 실측: peer=sd_ad67dfeb… · peer=uxe99po2s1p6x 두 축이 그 낭비였다.)
  //
  // ⚠️ fail-open. 아는 방 목록이 아직 안 채워졌으면(콜드부팅 등) 거르지 않는다 —
  // 걸러서 아무 축도 안 남으면 정당한 복구까지 막힌다.
  const known = knownSecretDirectRoomIds();
  const derived = secretDirectRoomIdsFor(self, authorId);
  if (known.size > 0) {
    for (const roomId of derived) {
      if (known.has(roomId)) out.push(roomId);
    }
    // v2 하위 호환 축(= 내 이름)은 **옛 peer 축 대화가 실제로 있을 때만** 넣는다.
    if (known.has(authorId)) out.push(self);
    if (out.length > 0) return out;
    // 아는 방과 하나도 안 겹치면 도출값으로 되돌아간다 — 목록이 부분적으로만 로드된
    // 상태일 수 있어서, 여기서 빈 배열을 주면 복구가 영영 안 돈다.
  }
  for (const roomId of derived) out.push(roomId);
  out.push(self); // v2 하위 호환 축 (상대가 작성자면 옛 K_author 축은 내 이름).
  return out;
}

/**
 * 이 기기가 아는 비밀 1:1 대화 id 집합 (방 축 `sd_…` + 옛 peer 축 둘 다).
 *
 * 두 소스를 합친다 — 이력이 있는 방(요약)과 이력이 아직 없는 방(방 기록, SecureStore
 * persist). 어느 한쪽만 보면 "개설했지만 아직 대화가 없는 방" 또는 "재시작 직후"가
 * 빠진다.
 *
 * 방 기록 중 **지운 방 표식은 뺀다** (2026-10-20). 예전엔 지우면 기록이 없어져 여기서
 * 자연히 빠졌다 — 표식으로 남기게 되면서 그대로 두면 지운 방의 상대 키를 다시 받아 온다.
 */
function knownSecretDirectRoomIds(): Set<string> {
  const ids = new Set<string>();
  for (const s of useSecretSignalMessageStore.getState().conversationSummaries) {
    if (s.conversationId !== '') ids.add(s.conversationId);
  }
  for (const [roomId, record] of Object.entries(
    useSecretPeerConversationsStore.getState().records,
  )) {
    if (roomId !== '' && !isSecretRoomDeleted(record)) ids.add(roomId);
  }
  return ids;
}

/**
 * 같은 정규화를 **DB 대화 id**(재-hydrate 대상)로. 방 축에서는 위와 같은 값이고,
 * 옛 축에서는 `authorId` 다 (내 관점의 1:1 대화 id = 상대 이름).
 */
function secretDirectConversationIdsFor(authorId: string, declared: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const id of declared) {
    if (typeof id === 'string' && isSecretDirectRoomId(id)) out.push(id);
  }
  if (out.length > 0) return out;
  const self = useAuthStore.getState().username;
  if (self !== '') {
    for (const roomId of secretDirectRoomIdsFor(self, authorId)) out.push(roomId);
  }
  out.push(authorId); // v2 하위 호환 DB 축 (내 관점의 1:1 대화 id = 상대 이름).
  return out;
}

function correlationKey(
  authorId: AuthorId,
  conversationId: ConversationId,
  nonceB64: string,
): string {
  return `${authorId}::${conversationId}::${nonceB64}`;
}

/**
 * Best-effort map · a module failure while serving becomes an error string
 * the Reader can surface. The server does not know about these values, but
 * the Reader dispatcher does (it treats any `error` on a response frame as a
 * relay-level failure).
 */
function mapModuleErrorToRelay(
  err: unknown,
): 'author_offline' | 'rate_limited' | 'invalid_payload' {
  if (err instanceof SecretModuleRequestError) {
    if (err.kind === 'not_connected') return 'author_offline';
    if (err.kind === 'timeout') return 'author_offline';
  }
  return 'invalid_payload';
}

/**
 * App-wide singleton · mounted from `_layout.tsx` after auth + crypto are
 * hydrated (so the socket already knows the JWT).
 */
export const kauthorRelayDispatcher = new KAuthorRelayDispatcher();
