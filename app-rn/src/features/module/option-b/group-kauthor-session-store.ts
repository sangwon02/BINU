/**
 * Option B · 비밀 그룹 · K_author 세션 스토어 · 앱 RAM · Zustand.
 *
 * 정본 참조:
 * - docs/PHASE2E_GROUP_KAUTHOR.md § 4.3 (K_author PUT flow) · § 4.4 (acquire flow)
 *   · § 4.7 (revoke) · § 5 (BLE opcodes 0x50-0x57).
 *
 * ## 스코프
 *
 * 세션 · 동안 · 비밀 그룹 · 별 · 작성자 · 별 · K_author · 를 · 앱 · RAM · 에만
 * 캐시 (`memory_group_K_author[groupId][authorId]`). 자기 · K_author · (BLE ·
 * GET_GROUP_KAUTHOR · 로컬) · 와 · 상대 · K_author · (서버 · PUT/GET · 로 · 배급된
 * · wrap · 을 · GKEK · 로 · unwrap) · 모두 · 같은 · 축 · 으로 · 통합 · 저장.
 *
 * 앱 · 종료 · 백그라운드 · 30초 · 로그아웃 · 시 · caller · 가 · `flushAll` · 호출
 * → · 32B · 사본 · 전부 · zeroize · + · Map · 비움.
 *
 * ## 1:1 · 스토어와의 · 차이
 *
 * 1:1 (`k-author-session-store.ts`) · 는 · 매 · 세션 · X3DH · 왕복 · 처럼 · KAUTHOR
 * · 릴레이 · (INIT · SERVE · ACCEPT · 3-way) · 로 · 왕복. 서버는 · 그 · 왕복 ·
 * frame · 만 · 중계 · 하고 · wrap · 을 · 영구 · 저장하지 · 않는다. 그래서 · 스토어
 * · 액션 · 이 · `sendToServer` · 콜백 · 을 · 받는다.
 *
 * 그룹 · 은 · 다르다 · 서버가 · `group_author_keys` · 테이블 · 에 · wrap · 을 · 영구
 * · 저장 · (PUT /groups/{gid}/author_key) · 하고 · GET · 으로 · 목록 · 조회. 앱은
 * · GET · 을 · 상위 · 계층 · (예: use-normal-group · 확장) · 에서 · 수행한 · 다음
 * · 이 · 스토어의 · `acquireRemoteGroupKAuthor` · 에 · `{groupId, authorId, wrap,
 * signature, authorIkPub}` · 을 · 넣어 · 준다. 스토어는 · 서명 · 검증 · +
 * · module.unwrapGroupKAuthorUnderGkek · 만 · 담당.
 *
 * ## 서명 · 형식
 *
 * `signature = Ed25519(NormalIdentity_priv, msg)` · where · `msg = "P2E_KAUTHOR|"
 * + gid + "|" + author_id + "|" + wrap_bytes`. 서버 · 라우터 · (services/group_
 * author_keys.py) · 와 · 반드시 · 동일 · 형식. 검증 · 실패 · 시 · `SecretModuleRequestError
 * ('auth_fail')` · 로 · 던진다 · (MITM · 의심).
 *
 * ## 축 · 구조
 *
 * `Map<GroupId, Map<AuthorId, GroupKAuthor>>` · 한 · 비밀 · 그룹 · 안에 · 각 ·
 * 멤버(작성자) · 별 · 하나. 1:1 · 스토어 · 는 · `Map<AuthorId, Map<PeerId, ...>>`
 * · 였지만 · 그룹은 · 방(group) · 이 · 자연 · outer · 이고 · author · 가 · inner.
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { create } from 'zustand';

import { zeroize } from '@/crypto/normal/primitives/zeroize';

import { notifyKAuthorArrived } from './ct-double-pending-store';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { SecretModuleRequestError } from './types';
import type { AuthorId, SecretKey32 } from './types';

/** Group identifier (비밀 그룹 · sg_ · 접두 · 서버 · 방 · id). */
export type GroupId = string;

/**
 * 비밀 · 그룹 · K_author · 32B · AES-256. `authorId` · 는 · 이 · K_author · 를 · 소유
 * · 한 · 작성자 · (내 · 것이면 · 내 · userId · 상대 · 것이면 · 상대 · userId).
 * `groupId` · 는 · 이 · K_author · 가 · 봉인 · 하는 · 그룹 · 방.
 */
export interface GroupKAuthor {
  groupId: GroupId;
  authorId: AuthorId;
  bytes: SecretKey32;
}

/**
 * 그룹 · 모듈 · 클라이언트 · 인터페이스 (최소). 실 · BLE · 구현 · 은 · P2-E · Step
 * 4 · 이후 · `real-secret-module-client.ts` · 확장 · 또는 · 별도 · 파일 · 로 · 붙는다.
 *
 * ## GKEK · 왜 · 필요한가
 *
 * 그룹 · 마스터 · 키 · (GKEK) · 는 · 방 · 별 · 하나 · 로 · 각 · 멤버 · 모듈 · NVS
 * · 에 · 봉인 · 저장. K_author · wrap · 은 · GKEK · 로 · 봉인 · 된 · 60B (32 · 평문 +
 * 12 · nonce + 16 · GCM · tag) · 로 · 서버에 · 올라간다. 상대 · 는 · 자기 · 모듈 ·
 * NVS · 의 · GKEK · 를 · 사용해 · unwrap.
 */
export interface GroupSecretModuleClient {
  /** 자기 · K_author · 신규 · 생성 · 모듈 · NVS · 에 · 저장. idempotent. */
  mintGroupKAuthor(groupId: string): Promise<void>;

  /** 자기 · K_author · 조회 · NVS · 에서. Alice · 자기 · 사용 · 경로. */
  getMyGroupKAuthor(groupId: string): Promise<GroupKAuthor>;

  /** 자기 · K_author · 를 · GKEK · 로 · 봉인 · 60B · wrap · 반환. 서버 · PUT · body · 재료. */
  sealGroupKAuthorUnderGkek(groupId: string): Promise<Uint8Array>;

  /**
   * 상대 · wrap · 을 · 자기 · 모듈 · NVS · 의 · GKEK · 로 · unwrap · K_author · 반환.
   * 서버 · GET · 으로 · 받은 · wrap · 을 · 이 · 함수 · 에 · 넘긴다.
   */
  unwrapGroupKAuthorUnderGkek(groupId: string, wrap: Uint8Array): Promise<GroupKAuthor>;

  /** 자기 · K_author · 파기 · NVS · 에서 · 지우고 · 관련 · 캐시 · 제거. */
  destroyGroupKAuthor(groupId: string): Promise<void>;

  /** GKEK · 신규 · 생성 · 방 · 개설자 · (owner) · 만 · 호출. */
  mintGkek(groupId: string): Promise<void>;

  /** GKEK · 를 · 대상 · peer · 의 · IK · 공개키 · 로 · 봉인 · ~113B · wrap · 반환. 초대 · 시. */
  wrapGkekForPeer(groupId: string, peerPubKey: Uint8Array): Promise<Uint8Array>;

  /** 초대 · 받은 · 쪽 · wrapped_gkek · 을 · 자기 · 모듈 · NVS · 에 · 설치. */
  installGkek(groupId: string, wrappedGkek: Uint8Array): Promise<void>;

  /** GKEK · 파기 · 방 · 탈퇴 · 방 · 폭파 · 시. */
  destroyGkek(groupId: string): Promise<void>;
}

/**
 * `acquireRemoteGroupKAuthor` · 파라미터. 상위 · 계층 · 이 · 서버 · GET · 응답 ·
 * 하나의 · item · (author_id · wrap_base64 · signature_base64) · 을 · 이 · shape ·
 * 으로 · 변환 · 한 · 뒤 · 호출.
 */
export interface AcquireRemoteGroupKAuthorParams {
  groupId: GroupId;
  authorId: AuthorId;
  /** GKEK · 로 · 봉인된 · K_author · wrap · (서버 · GET · items[].wrap_base64 · decoded). */
  wrap: Uint8Array;
  /** Ed25519 · 서명 · 64B · (서버 · GET · items[].signature_base64 · decoded). */
  signature: Uint8Array;
  /** 작성자 · Normal · Identity · Ed25519 · 공개키 · 32B · 서명 · 검증에 · 필요. */
  authorIkPub: Uint8Array;
}

export interface GroupKAuthorSessionState {
  /**
   * `memory_group_K_author[groupId][authorId] = GroupKAuthor`.
   *
   * Zustand · Map · 참조 · 안정성을 · 위해 · mutate · 시 · 항상 · outer/inner · 새
   * · Map · 으로 · 교체.
   */
  cache: Map<GroupId, Map<AuthorId, GroupKAuthor>>;

  // ── Actions ─────────────────────────────────────────────────

  /**
   * 테스트 · DI · client · 인스턴스 · override. `null` · 로 · 리셋 · 하면 · provider
   * · default · (`getGroupSecretModuleClient()`) · 복귀.
   */
  bindClient(client: GroupSecretModuleClient | null): void;

  /**
   * 자기 · K_author · 획득 · (BLE · GET_GROUP_KAUTHOR · 로컬).
   *
   * cache · hit · → · 그대로 · 반환. miss · → · `client.getMyGroupKAuthor(groupId)`
   * · authorId · 는 · `selfUserId` · 로 · 강제 · 저장. UNKNOWN_ROOM · 오류면 · 자동
   * · MINT · 후 · 재시도 · (1:1 · fetchMyKAuthor · 와 · 동일 · 패턴).
   */
  acquireMyGroupKAuthor(groupId: GroupId, selfUserId: AuthorId): Promise<GroupKAuthor>;

  /**
   * 상대 · K_author · 획득 · § 4.4 · flow.
   *   1. cache · hit · → · 반환.
   *   2. miss · → · 서명 · 검증 · (Ed25519 · authorIkPub · msg · = · "P2E_KAUTHOR|" +
   *      groupId + "|" + authorId + "|" + wrap_bytes).
   *   3. `client.unwrapGroupKAuthorUnderGkek(groupId, wrap)` · 로 · 자기 · 모듈 ·
   *      NVS · GKEK · 로 · unwrap.
   *   4. cache · 저장 · 반환.
   *
   * 서명 · 검증 · 실패 · → · `SecretModuleRequestError('auth_fail')`. 1:1 · 처럼 ·
   * `sendToServer` · 콜백 · 없음 · (서버가 · wrap · 을 · 영구 · 저장하므로).
   */
  acquireRemoteGroupKAuthor(params: AcquireRemoteGroupKAuthorParams): Promise<GroupKAuthor>;

  /**
   * 특정 · (group, author) · 릴리즈 · 32B · zeroize · + · 캐시 · 제거. 관계 · 정리 ·
   * 후 · UI · 정리 · 개별 · 무효화 · 시 · 사용.
   */
  releaseGroupKAuthor(groupId: GroupId, authorId: AuthorId): void;

  /**
   * 전량 · flush · 앱 · 백그라운드 · 30초 · 앱 · 종료 · 로그아웃 · 시 · caller · 가
   * · 호출. 모든 · 32B · zeroize · + · Map · 비움.
   */
  flushAll(): void;

  /**
   * 특정 · 그룹 · 전 · 작성자 · K_author · 즉시 · flush · 32B · zeroize · + · 그 ·
   * groupId · 항목 · Map · 제거.
   *
   * 사용 · 방 · 폭파 · (blast) · 방 · 나가기 · (leave) · 수신 · 시 · 그 · 방과 · 관련
   * · 모든 · K_author · cache · (자기 + 상대 · 여러 · 명) · 무효화.
   */
  flushGroup(groupId: GroupId): void;

  /**
   * 특정 · 작성자 · 전 · 그룹 · K_author · 즉시 · flush · 32B · zeroize · + · 각 ·
   * groupId · 하위의 · 그 · authorId · 항목 · Map · 제거.
   *
   * 사용 · 서버 · `group_kauthor_revoked` · broadcast · 수신 · 시 · 그 · 작성자 (자석
   * · 뗐음) · 가 · 속한 · 모든 · 그룹 · 에서 · K_author · cache · 무효화. flushGroup
   * · 과 · 달리 · 다른 · 작성자 · 캐시 · 영향 · 없음.
   */
  flushAuthor(authorId: AuthorId): void;

  // ── Selectors ───────────────────────────────────────────────

  /** cache · hit · 조회 · null · 이면 · 미획득. side · effect · 없음. */
  peek(groupId: GroupId, authorId: AuthorId): GroupKAuthor | null;
}

/**
 * 내부 · client · 참조. `bindClient(null)` · 미호출 · 시 · provider · default · 로
 * · fallback. 스토어 · state · 에 · 두면 · React · re-render · 유발 · 이라 · module-
 * local · 변수.
 */
let boundClient: GroupSecretModuleClient | null = null;

/**
 * 진행 · 중 · 획득 · 합류(coalescing) · 테이블. key · → · 진행 · 중 · Promise.
 *
 * ⚠️ 1:1 · 스토어 · docstring · 참고 · 동시 · 호출 · 이 · 왕복 · 을 · 두 · 배로 ·
 * 밀면 · dispatcher · supersede · 로 · 첫 · 요청 · 이 · reject · 되는 · 함정. 그룹
 * · 은 · 서버 · 왕복 · 없이 · 로컬 · unwrap · 만 · 이지만 · 모듈 · 왕복 · (BLE) ·
 * 이 · 여전 · 히 · 있으므로 · 합류 · 는 · 유지.
 */
const inFlightRemote = new Map<string, Promise<GroupKAuthor>>();
const inFlightSelf = new Map<string, Promise<GroupKAuthor>>();

function acquisitionKey(groupId: GroupId, authorId: AuthorId): string {
  return `${groupId}::${authorId}`;
}

/** 진행 · 중 · Promise · 를 · 등록하고 · 정착 · 시 · 자동으로 · 걷어낸다. */
function trackInFlight(
  table: Map<string, Promise<GroupKAuthor>>,
  key: string,
  task: Promise<GroupKAuthor>,
): Promise<GroupKAuthor> {
  table.set(key, task);
  // `finally` · 로 · 지우면 · 이 · 파생 · Promise · 가 · rejection · 을 · 재-throw
  // · 하면서 · unhandled · rejection · 이 · 되지 · 않도록 · 원본을 · 그대로 · 반환.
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

function resolveClient(): GroupSecretModuleClient {
  return boundClient ?? getGroupSecretModuleClient();
}

function cloneGroupKAuthor(
  source: GroupKAuthor,
  override: Partial<GroupKAuthor> = {},
): GroupKAuthor {
  return {
    groupId: override.groupId ?? source.groupId,
    authorId: override.authorId ?? source.authorId,
    bytes: source.bytes,
  };
}

function putIntoCache(
  cache: Map<GroupId, Map<AuthorId, GroupKAuthor>>,
  groupId: GroupId,
  authorId: AuthorId,
  value: GroupKAuthor,
): Map<GroupId, Map<AuthorId, GroupKAuthor>> {
  const nextOuter = new Map(cache);
  const existingInner = nextOuter.get(groupId);
  const nextInner =
    existingInner === undefined ? new Map<AuthorId, GroupKAuthor>() : new Map(existingInner);
  const prior = nextInner.get(authorId);
  if (prior !== undefined && prior.bytes !== value.bytes) {
    // 재획득 · 원래 · 캐시 · 사본은 · 사용처가 · 없어졌으니 · zeroize.
    zeroize(prior.bytes);
  }
  nextInner.set(authorId, value);
  nextOuter.set(groupId, nextInner);
  return nextOuter;
}

/**
 * 서명 · 메시지 · 조립 · 서버 · services/group_author_keys.py · 와 · 정확히 · 동일
 * · 형식. Ed25519 · verify · msg · = · "P2E_KAUTHOR|" + gid + "|" + author_id +
 * "|" + wrap_bytes.
 *
 * gid · author_id · 는 · UTF-8 · encode · wrap · 은 · raw · bytes · 로 · concat.
 */
function buildGroupKAuthorSignatureMsg(
  groupId: GroupId,
  authorId: AuthorId,
  wrap: Uint8Array,
): Uint8Array {
  const prefix = new TextEncoder().encode(`P2E_KAUTHOR|${groupId}|${authorId}|`);
  const out = new Uint8Array(prefix.length + wrap.length);
  out.set(prefix, 0);
  out.set(wrap, prefix.length);
  return out;
}

export const useGroupKAuthorSessionStore = create<GroupKAuthorSessionState>((set, get) => ({
  cache: new Map(),

  bindClient(client): void {
    boundClient = client;
  },

  async acquireMyGroupKAuthor(groupId, selfUserId): Promise<GroupKAuthor> {
    const hit = get().peek(groupId, selfUserId);
    if (hit !== null) return hit;

    // 동시 · 호출 · 합류 · BLE · GET_GROUP_KAUTHOR · 왕복을 · 두 · 번 · 태우지 · 않는다.
    const key = acquisitionKey(groupId, selfUserId);
    const running = inFlightSelf.get(key);
    if (running !== undefined) return running;
    return trackInFlight(inFlightSelf, key, fetchMyGroupKAuthor(groupId, selfUserId, get, set));
  },

  async acquireRemoteGroupKAuthor(params): Promise<GroupKAuthor> {
    const { groupId, authorId } = params;
    const hit = get().peek(groupId, authorId);
    if (hit !== null) return hit;

    // 동시 · 호출 · 합류 · 모듈 · unwrap · 왕복 · 1회.
    const key = acquisitionKey(groupId, authorId);
    const running = inFlightRemote.get(key);
    if (running !== undefined) return running;
    return trackInFlight(inFlightRemote, key, fetchRemoteGroupKAuthor(params, get, set));
  },

  releaseGroupKAuthor(groupId, authorId): void {
    const { cache } = get();
    const inner = cache.get(groupId);
    if (inner === undefined) return;
    const target = inner.get(authorId);
    if (target === undefined) return;

    zeroize(target.bytes);
    const nextInner = new Map(inner);
    nextInner.delete(authorId);
    const nextOuter = new Map(cache);
    if (nextInner.size === 0) {
      nextOuter.delete(groupId);
    } else {
      nextOuter.set(groupId, nextInner);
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

  flushGroup(groupId): void {
    const { cache } = get();
    const inner = cache.get(groupId);
    if (inner === undefined) return;
    for (const kAuthor of inner.values()) {
      zeroize(kAuthor.bytes);
    }
    const nextOuter = new Map(cache);
    nextOuter.delete(groupId);
    set({ cache: nextOuter });
  },

  flushAuthor(authorId): void {
    const { cache } = get();
    let mutated = false;
    const nextOuter = new Map(cache);
    for (const [groupId, inner] of cache) {
      if (!inner.has(authorId)) continue;
      const target = inner.get(authorId);
      if (target !== undefined) zeroize(target.bytes);
      const nextInner = new Map(inner);
      nextInner.delete(authorId);
      if (nextInner.size === 0) {
        nextOuter.delete(groupId);
      } else {
        nextOuter.set(groupId, nextInner);
      }
      mutated = true;
    }
    if (mutated) set({ cache: nextOuter });
  },

  peek(groupId, authorId): GroupKAuthor | null {
    const inner = get().cache.get(groupId);
    if (inner === undefined) return null;
    return inner.get(authorId) ?? null;
  },
}));

type StoreGet = () => GroupKAuthorSessionState;
type StoreSet = (partial: Partial<GroupKAuthorSessionState>) => void;

/** `acquireMyGroupKAuthor` · 본문 · 합류 · 테이블 · 밖으로 · 뺀 · 실제 · 왕복. */
async function fetchMyGroupKAuthor(
  groupId: GroupId,
  selfUserId: AuthorId,
  get: StoreGet,
  set: StoreSet,
): Promise<GroupKAuthor> {
  const client = resolveClient();
  let fetched: GroupKAuthor;
  try {
    fetched = await client.getMyGroupKAuthor(groupId);
  } catch (err) {
    // UNKNOWN_ROOM · 자동 · MINT · fallback · retry · (1:1 · 스토어와 · 동일 · 패턴).
    //
    // Alice · 개설 · 명시 · 호출 · Bob · 첫 · 진입 · MINT · 안 · 됐을 · 수 · 있음.
    // MINT · idempotent · 이미 · 있으면 · 기존 · K_author · 유지.
    if (err instanceof SecretModuleRequestError && err.kind === 'unknown_room') {
      await client.mintGroupKAuthor(groupId);
      fetched = await client.getMyGroupKAuthor(groupId);
    } else {
      throw err;
    }
  }
  // 스토어 · 규약 · 강제 · authorId · 는 · 반드시 · selfUserId · groupId · 도 · 명시.
  const normalized = cloneGroupKAuthor(fetched, { groupId, authorId: selfUserId });
  set({ cache: putIntoCache(get().cache, groupId, selfUserId, normalized) });
  return normalized;
}

/** `acquireRemoteGroupKAuthor` · 본문 · 서명 · 검증 · + · GKEK · unwrap. */
async function fetchRemoteGroupKAuthor(
  params: AcquireRemoteGroupKAuthorParams,
  get: StoreGet,
  set: StoreSet,
): Promise<GroupKAuthor> {
  const { groupId, authorId, wrap, signature, authorIkPub } = params;

  // Step 1 · 서명 · 검증 · 서버 · services/group_author_keys.py · 와 · 동일 · msg · 형식.
  const sigMsg = buildGroupKAuthorSignatureMsg(groupId, authorId, wrap);
  let sigOk = false;
  try {
    sigOk = ed25519.verify(signature, sigMsg, authorIkPub);
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    throw new SecretModuleRequestError('auth_fail', 'group K_author signature verify failed');
  }

  // Step 2 · 모듈 · NVS · GKEK · 로 · unwrap.
  const client = resolveClient();
  const kAuthor = await client.unwrapGroupKAuthorUnderGkek(groupId, wrap);

  // Step 3 · 스토어 · 캐시 · (group, author) · 축 · 저장.
  const normalized = cloneGroupKAuthor(kAuthor, { groupId, authorId });
  set({ cache: putIntoCache(get().cache, groupId, authorId, normalized) });
  // Phase D · group K_author 도착 · pending ct_double 큐 · 즉시 drain + 재처리.
  // 서버 재전송 대기 없이 · UX 즉시 반영.
  void notifyKAuthorArrived(authorId);
  return normalized;
}

/**
 * 테스트 · 개발 · 시나리오 · 재시작용 · 스토어 · 하드 · 리셋 · (client · binding
 * · 도 · 해제). 프로덕션 · 코드 · 에서 · 호출 · 하지 · 않음.
 */
export function __resetGroupKAuthorSessionStore(): void {
  boundClient = null;
  inFlightRemote.clear();
  inFlightSelf.clear();
  useGroupKAuthorSessionStore.getState().flushAll();
}
