/**
 * Option B · K_author 세션 스토어 · 앱 RAM · Zustand.
 *
 * 정본 참조:
 * - docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.3 (원거리 세션 왕복) · § 3.4 (K_author
 *   로 메시지 저장) · § 3.5 (자기 사용) · § 3.6 (세션 종료 무효화).
 *
 * ## 스코프
 *
 * 세션 동안 K_author 를 앱 RAM 에만 캐시 (`memory_K_author[authorId][conversationId]`).
 * 자기 K_author (BLE Char 3 GET_KAUTHOR · 로컬) 와 상대 K_author (서버 릴레이
 * 통한 KAUTHOR_INIT → SERVE → ACCEPT 왕복) 모두 authorId 축으로 통합 저장.
 *
 * 앱 종료 · 백그라운드 30초 · 로그아웃 시 caller 가 `flushAll` 호출 → 32B 사본
 * 전부 zeroize + Map 비움. (background hook · logout hook 은 다른 계층에서 배선.)
 *
 * ## 축 — roomId → peerId → **conversationId** (방장별 방 분리 · 5단계)
 *
 * 내부 Map 구조는 `Map<authorId, Map<conversationId, KAuthor>>` 로 그대로다 —
 * 같은 authorId 로 여러 대화의 K_author 를 각각 캐시할 수 있어야 하기 때문이다
 * (Alice 가 Bob · Charlie 와 동시에 대화하면 서로 다른 두 K_author).
 *
 * 바뀐 것은 **안쪽 키의 이름**뿐이다. P2-CD Step 5 에서 이 자리가 `peerId` 로
 * 불렸는데, 실제 의미는 "상대" 가 아니라 **"어느 대화의 키인가"** 였다
 * ({@link ConversationId} 의 축 설명 참조 — 이름과 의미가 어긋나 dispatcher 에서
 * 두 번 축을 뒤집는 사고가 났다). mint · get · destroy · relay · `room_active` 가
 * 전부 이 하나의 축을 쓴다는 것이 코드에서 읽히도록 이름을 통일했다.
 *
 * ⚠️ **값은 계속 peerUserId 다.** 이번 단계는 이름만 정리했고, 실제 방 id 로의
 * 전환은 다음 단계다.
 *
 * ## 왜 store 분리?
 *
 * 원 `secret-room-keys-store` 는 K_self_R + K_recv per peer 개념. K_author 통합
 * 후 데이터 shape 이 바뀌어 (peer 축 → author 축, 방 → author 하위) 새 store 로
 * 분리. 원 store 는 후속에서 걷어냄 (Task #53).
 *
 * ## Provider 통합
 *
 * `secret-module-provider.ts` 는 React hook 이 아니라 순수 factory 함수
 * (`getSecretModuleClient()`) 를 노출. 따라서 스토어 액션 안에서 직접 호출한다.
 * 테스트에서 mock 을 주입하려면 `bindClient(client)` 로 override 가능.
 */

import { create } from 'zustand';

import { zeroize } from '@/crypto/normal/primitives/zeroize';

import { notifyKAuthorArrived } from './ct-double-pending-store';
import { getSecretModuleClient } from './secret-module-provider';
import type { SecretModuleClient } from './secret-module-client';
import { SecretModuleRequestError } from './types';
import type { AuthorId, KAuthor, ConversationId } from './types';

/**
 * 상대 K_author 요청 시 · 서버 릴레이 콜백 payload · 스토어는 릴레이 자체를
 * 모름 · caller (feature layer 또는 WS handler) 가 실제 왕복을 담당.
 *
 * `conversationId` 는 K_author 축 ({@link ConversationId}). dispatcher 가 이 값을
 * wire 의 `peer_user_id` 슬롯에 실어 보낸다 — 서버 계약을 안 건드리고 값만 갈아탈
 * 수 있게 이름을 wire 쪽은 그대로 뒀다.
 */
export interface KAuthorRequestPayload {
  kind: 'kauthor_request';
  authorId: AuthorId;
  conversationId: ConversationId;
  ephemeralPub: Uint8Array;
  nonce: Uint8Array;
  timestamp: number;
}

export interface KAuthorRelayResponse {
  ephemeralPub: Uint8Array;
  wrapped: Uint8Array;
  signature: Uint8Array;
}

export interface AcquireRemoteKAuthorParams {
  authorId: AuthorId;
  conversationId: ConversationId;
  /** X3DH 에서 이미 획득한 상대 identity Ed25519 pubkey. 서명 검증에 필요. */
  authorIkPub: Uint8Array;
  /** 서버 릴레이 왕복 콜백. resolve 는 상대 모듈이 SERVE 로 응답한 값. */
  sendToServer: (payload: KAuthorRequestPayload) => Promise<KAuthorRelayResponse>;
}

export interface KAuthorSessionState {
  /**
   * memory_K_author[authorId][conversationId] = KAuthor.
   *
   * 자기 · 상대 통합 저장 (authorId 로 구분). Zustand · Map 참조 안정성을 위해
   * mutate 시 항상 outer/inner 새 Map 으로 교체.
   */
  cache: Map<AuthorId, Map<ConversationId, KAuthor>>;

  // ── Actions ─────────────────────────────────────────────────

  /**
   * 테스트/DI · client 인스턴스 override. 지정 시 이후 액션은 이 client 사용 ·
   * null 로 리셋하면 provider default (`getSecretModuleClient()`) 복귀.
   */
  bindClient(client: SecretModuleClient | null): void;

  /**
   * 자기 K_author 획득 (BLE Char 3 GET_KAUTHOR · 로컬).
   *
   * cache hit → 그대로 반환. miss → `client.getMyKAuthor(conversationId)` · authorId 는
   * `selfUserId` 로 세팅해 저장. 모듈이 반환한 KAuthor 는 이미 자기 것이므로
   * authorId 필드가 그대로 있을 수도 있으나 · 스토어 규약 (authorId=selfUserId)
   * 을 강제하기 위해 매 저장마다 명시 override.
   */
  acquireMyKAuthor(conversationId: ConversationId, selfUserId: AuthorId): Promise<KAuthor>;

  /**
   * 상대 K_author 획득 · § 3.3 3단계 왕복.
   *   1. cache hit → 반환.
   *   2. miss → `client.kauthorInit(authorId, conversationId)` 로 자기 모듈에서 E_R_pub
   *      · nonce · ts 획득.
   *   3. `sendToServer` 콜백으로 서버 릴레이 · 상대 SERVE 응답 수신.
   *   4. `client.kauthorAccept(...)` 로 자기 모듈이 서명 검증 · ECDH · 복호 ·
   *      K_author 반환.
   *   5. cache 저장 · 반환.
   *
   * 실패 시 이미 생성된 init/response 32B 필드는 caller 가 소유 · 여기선
   * 스토어 자체의 임시 버퍼 없음 (모든 32B 는 client 반환값이라 상위 사용).
   */
  acquireRemoteKAuthor(params: AcquireRemoteKAuthorParams): Promise<KAuthor>;

  /**
   * 특정 K_author 릴리즈 · 32B zeroize + 캐시에서 제거. 관계 정리 후 UI 정리 ·
   * 개별 무효화 시 사용.
   */
  releaseKAuthor(authorId: AuthorId, conversationId: ConversationId): void;

  /**
   * 전량 flush · 앱 백그라운드 30초 · 앱 종료 · 로그아웃 시 caller 가 호출.
   * 모든 32B · zeroize + Map 비움.
   */
  flushAll(): void;

  /**
   * 특정 작성자 · 전 peer · K_author · 즉시 flush · 32B zeroize + 그 authorId · 항목 · Map 제거.
   *
   * 사용 · 서버 `revoke_kauthor` broadcast 수신 시 · 그 작성자 (자석 뗐음) · 관련 · 모든
   * peer · K_author cache · 무효화. flushAll 과 달리 · 다른 작성자 · 캐시 · 영향 없음.
   *
   * 이후 · 그 authorId 로 · lookupKAuthor · null 반환 · lockedByAuthorId · sentinel ·
   * UI · 🔒 표시. 상대 · 자석 · 다시 · 붙이면 · 다음 · 진입 · acquireRemoteKAuthor ·
   * 자동 재획득.
   */
  flushAuthor(authorId: AuthorId): void;

  /**
   * 특정 · **대화** · 모든 작성자 · K_author · 즉시 flush · 32B zeroize + 각 authorId
   * 하위의 · 그 conversationId · 항목 · Map · 제거.
   *
   * 사용 · 방 폭파 (blast) · 방 나가기 (leave) · 수신 시 · 그 대화와 · 관련 · 모든 K_author
   * cache (자기 + 상대) · 무효화. flushAuthor 와 달리 · 다른 대화 · 캐시 · 영향 없음.
   */
  flushConversation(conversationId: ConversationId): void;

  // ── Selectors ───────────────────────────────────────────────

  /** cache hit 조회 · null 이면 미획득. side effect 없음. */
  peek(authorId: AuthorId, conversationId: ConversationId): KAuthor | null;
}

/**
 * 내부 · client 참조. bindClient(null) · 미호출 시 provider default 로 fallback.
 * 스토어 state 에 두면 React re-render 유발이라 module-local 변수.
 */
let boundClient: SecretModuleClient | null = null;

/**
 * 진행 중 획득 · 합류(coalescing) 테이블. key → 진행 중 Promise.
 *
 * ⚠️ 이게 없으면 **신호 폭주가 획득 자체를 깬다**. 상대 모듈 재부착 순간 같은
 * (author, peer) 에 대해 여러 경로가 동시에 재획득을 시도한다:
 *   - dispatcher · `restore_kauthor` 스윕
 *   - `use-secret-conversation` · 방 진입 effect
 *   - `normal-message-subscription` · `kauthor_missing_remote` 회복
 * 그런데 두 번째 요청이 나가는 순간 dispatcher 의 `supersedePreviousPending` 이
 * **첫 번째 요청을 reject** 한다(서버 응답에 nonce 가 없어 (author, peer) 로만 매칭
 * 하므로 pending 을 하나만 유지해야 한다). 결과적으로 둘 다 실패하거나 왕복이 두 배로
 * 나가고, 사용자는 방을 나갔다 다시 들어와야 풀리는 상태로 남는다.
 *
 * 여기서 합쳐 두면 왕복은 항상 1회, 결과는 모든 호출자가 공유한다 (멱등).
 * 성공/실패 무관 정리 — 실패했으면 다음 호출이 새로 시도할 수 있어야 한다.
 */
const inFlightRemote = new Map<string, Promise<KAuthor>>();
const inFlightSelf = new Map<string, Promise<KAuthor>>();

function acquisitionKey(authorId: AuthorId, conversationId: ConversationId): string {
  return `${authorId}::${conversationId}`;
}

/** 진행 중 Promise 를 등록하고 · 정착 시 자동으로 걷어낸다. */
function trackInFlight(
  table: Map<string, Promise<KAuthor>>,
  key: string,
  task: Promise<KAuthor>,
): Promise<KAuthor> {
  table.set(key, task);
  // `finally` 로 지우면 이 파생 Promise 가 rejection 을 재-throw 하면서
  // unhandled rejection 이 되지 않도록 원본을 그대로 반환해야 한다.
  void task
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (table.get(key) === task) table.delete(key);
    });
  return task;
}

function resolveClient(): SecretModuleClient {
  return boundClient ?? getSecretModuleClient();
}

function cloneKAuthor(source: KAuthor, override: Partial<KAuthor> = {}): KAuthor {
  return {
    conversationId: override.conversationId ?? source.conversationId,
    authorId: override.authorId ?? source.authorId,
    bytes: source.bytes,
  };
}

function putIntoCache(
  cache: Map<AuthorId, Map<ConversationId, KAuthor>>,
  authorId: AuthorId,
  conversationId: ConversationId,
  value: KAuthor,
): Map<AuthorId, Map<ConversationId, KAuthor>> {
  const nextOuter = new Map(cache);
  const existingInner = nextOuter.get(authorId);
  const nextInner =
    existingInner === undefined ? new Map<ConversationId, KAuthor>() : new Map(existingInner);
  const prior = nextInner.get(conversationId);
  if (prior !== undefined && prior.bytes !== value.bytes) {
    // 재획득 · 원래 캐시 사본은 사용처가 없어졌으니 zeroize.
    zeroize(prior.bytes);
  }
  nextInner.set(conversationId, value);
  nextOuter.set(authorId, nextInner);
  return nextOuter;
}

export const useKAuthorSessionStore = create<KAuthorSessionState>((set, get) => ({
  cache: new Map(),

  bindClient(client): void {
    boundClient = client;
  },

  async acquireMyKAuthor(conversationId, selfUserId): Promise<KAuthor> {
    const hit = get().peek(selfUserId, conversationId);
    if (hit !== null) return hit;

    // 동시 호출 합류 · BLE GET_KAUTHOR 왕복을 두 번 태우지 않는다.
    const key = acquisitionKey(selfUserId, conversationId);
    const running = inFlightSelf.get(key);
    if (running !== undefined) return running;
    return trackInFlight(inFlightSelf, key, fetchMyKAuthor(conversationId, selfUserId, get, set));
  },

  async acquireRemoteKAuthor(params): Promise<KAuthor> {
    const { authorId, conversationId } = params;
    const hit = get().peek(authorId, conversationId);
    if (hit !== null) return hit;

    // 동시 호출 합류 · 릴레이 왕복 1회 · supersede 자멸 방지 (위 docstring 참고).
    const key = acquisitionKey(authorId, conversationId);
    const running = inFlightRemote.get(key);
    if (running !== undefined) return running;
    return trackInFlight(inFlightRemote, key, fetchRemoteKAuthor(params, get, set));
  },

  releaseKAuthor(authorId, conversationId): void {
    const { cache } = get();
    const inner = cache.get(authorId);
    if (inner === undefined) return;
    const target = inner.get(conversationId);
    if (target === undefined) return;

    zeroize(target.bytes);
    const nextInner = new Map(inner);
    nextInner.delete(conversationId);
    const nextOuter = new Map(cache);
    if (nextInner.size === 0) {
      nextOuter.delete(authorId);
    } else {
      nextOuter.set(authorId, nextInner);
    }
    set({ cache: nextOuter });
  },

  flushAll(): void {
    const { cache } = get();
    for (const inner of cache.values()) {
      for (const kAuthor of inner.values()) {
        zeroize(kAuthor.bytes);
      }
    }
    set({ cache: new Map() });
  },

  flushAuthor(authorId): void {
    const { cache } = get();
    const inner = cache.get(authorId);
    if (inner === undefined) return;
    for (const kAuthor of inner.values()) {
      zeroize(kAuthor.bytes);
    }
    const nextOuter = new Map(cache);
    nextOuter.delete(authorId);
    set({ cache: nextOuter });
  },

  flushConversation(conversationId): void {
    const { cache } = get();
    let mutated = false;
    const nextOuter = new Map(cache);
    for (const [authorId, inner] of cache) {
      if (!inner.has(conversationId)) continue;
      const target = inner.get(conversationId);
      if (target !== undefined) zeroize(target.bytes);
      const nextInner = new Map(inner);
      nextInner.delete(conversationId);
      if (nextInner.size === 0) {
        nextOuter.delete(authorId);
      } else {
        nextOuter.set(authorId, nextInner);
      }
      mutated = true;
    }
    if (mutated) set({ cache: nextOuter });
  },

  peek(authorId, conversationId): KAuthor | null {
    const inner = get().cache.get(authorId);
    if (inner === undefined) return null;
    return inner.get(conversationId) ?? null;
  },
}));

type StoreGet = () => KAuthorSessionState;
type StoreSet = (partial: Partial<KAuthorSessionState>) => void;

/** `acquireMyKAuthor` 본문 · 합류 테이블 밖으로 뺀 실제 왕복. */
async function fetchMyKAuthor(
  conversationId: ConversationId,
  selfUserId: AuthorId,
  get: StoreGet,
  set: StoreSet,
): Promise<KAuthor> {
  const client = resolveClient();
  let fetched: KAuthor;
  try {
    fetched = await client.getMyKAuthor(conversationId);
  } catch (err) {
    // GET_KAUTHOR · UNKNOWN_ROOM · 자동 · MINT fallback · retry.
    //
    // Alice · 개설 · use-start-secret-conversation · 자기 MINT · 명시 호출.
    // Bob · 첫 진입 (알림 · chat list · 어느 경로든) · 자기 MINT · 안 됐음 · GET · 실패.
    // 여기서 · 자동 MINT · Bob · 자기 · K_author · 자기 모듈 NVS · 생성 · 즉시 · GET · 재시도.
    //
    // MINT · idempotent · 이미 있으면 · 기존 · K_author · 유지 (펌웨어 · k_author.c).
    // 다른 종류 · 오류 (auth_fail · malformed · timeout) · 는 · 그대로 · rethrow.
    if (err instanceof SecretModuleRequestError && err.kind === 'unknown_room') {
      await client.mintKAuthor(conversationId);
      fetched = await client.getMyKAuthor(conversationId);
    } else {
      throw err;
    }
  }
  // 스토어 규약 강제 · authorId 는 반드시 selfUserId · 모듈 반환값이 다른
  // 값을 넣어도 저장 축은 selfUserId 로 통일.
  const normalized = cloneKAuthor(fetched, { conversationId, authorId: selfUserId });
  set({ cache: putIntoCache(get().cache, selfUserId, conversationId, normalized) });
  // Phase D · 자기 K_author 도착 · 자기 발신 재개 시 · 자기 pending 없어야 정상 ·
  // 하지만 · 대칭성 · 이론적 시나리오 (자기 SEND 실패 후 재시도 · pending 재큐잉) ·
  // 대비 · notify. 실전 · 대부분 · no-op (자기 큐 · 항상 비어있음).
  void notifyKAuthorArrived(selfUserId);
  return normalized;
}

/** `acquireRemoteKAuthor` 본문 · 합류 테이블 밖으로 뺀 실제 § 3.3 왕복. */
async function fetchRemoteKAuthor(
  params: AcquireRemoteKAuthorParams,
  get: StoreGet,
  set: StoreSet,
): Promise<KAuthor> {
  const { authorId, conversationId, authorIkPub, sendToServer } = params;
  const client = resolveClient();

  // Step 1 · R 측 준비 · 자기 모듈에서 ephemeral + nonce + ts 획득.
  const init = await client.kauthorInit(authorId, conversationId);

  // Step 2-4 · 서버 릴레이 왕복 · 상대 SERVE 응답 수신. 같은 (author, peer) 동시 요청은
  // 위 합류 테이블에서 이미 하나로 접혔으므로 dispatcher 의 supersede 는 발동하지 않는다.
  let relayResponse: KAuthorRelayResponse;
  try {
    relayResponse = await sendToServer({
      kind: 'kauthor_request',
      authorId,
      conversationId,
      ephemeralPub: init.ephemeralPub,
      nonce: init.nonce,
      timestamp: init.timestamp,
    });
  } catch (err) {
    if (err instanceof SecretModuleRequestError) throw err;
    throw new SecretModuleRequestError('timeout', err instanceof Error ? err.message : String(err));
  }

  // Step 5 · R 측 복호 · 자기 모듈이 서명 검증 · ECDH · HKDF · AES-GCM 복호.
  const kAuthor = await client.kauthorAccept({
    authorId,
    conversationId,
    remoteEphemeralPub: relayResponse.ephemeralPub,
    wrapped: relayResponse.wrapped,
    signature: relayResponse.signature,
    authorIkPub,
  });

  // Step 6 · 스토어 캐시 · authorId 축 저장.
  const normalized = cloneKAuthor(kAuthor, { conversationId, authorId });
  set({ cache: putIntoCache(get().cache, authorId, conversationId, normalized) });
  // Phase D · K_author 도착 · pending ct_double 큐 · 즉시 drain + 재처리.
  // 서버 재전송 대기 없이 · UX 즉시 반영. 실패해도 · 서버 재전송이 fallback.
  void notifyKAuthorArrived(authorId);
  return normalized;
}

/**
 * 테스트 · 개발 · 시나리오 재시작용 · 스토어 하드 리셋 (client binding 도 해제).
 * 프로덕션 코드에서 호출하지 않음.
 */
export function __resetKAuthorSessionStore(): void {
  boundClient = null;
  inFlightRemote.clear();
  inFlightSelf.clear();
  useKAuthorSessionStore.getState().flushAll();
}
