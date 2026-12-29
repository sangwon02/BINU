/**
 * Option B · 모듈 · Mock 구현 · in-memory K_author.
 *
 * 정본: docs/PHASE2_KAUTHOR_PROTOCOL.md.
 *
 * ## 2026-07-25 · K_author 리팩터
 *
 * 원 mock (K_recv/K_self_R/lock_state) → K_author 프로토콜로 통합.
 *
 * ## 결정성 (테스트용)
 *
 * `deterministic: true` · 모든 · TRNG · seed · 로 · 재현 가능:
 * 1. K_seal
 * 2. K_author (conversationId 순서대로 파생)
 * 3. ephemeral 키 (세션 순서 파생)
 *
 * ## Fail-closed 시뮬레이션
 *
 * `disconnect()` 호출 시 · 이후 · 모든 · 요청 · `not_connected` throw.
 * `__unsafeTestHelpers.simulateAuthorOffline(conversationId)` 로 · 특정 peer · KAUTHOR_SERVE
 * · 요청 · 실패 · 시뮬 (상대가 · 모듈 뗀 · 상황 · 시뮬).
 */

import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';

import { encodeRoomAuthorRequest } from './room-author-wire-format';

import { randomBytes } from '@/crypto/normal/primitives/random';

import type { ModuleFaultLogPage } from './module-fault-log';
import { serialTextToBytes } from './module-serial';
import { validateResetCode } from './reset-code';
import { sha256 } from '@/crypto/normal/primitives/hash';
import { zeroize } from '@/crypto/normal/primitives/zeroize';

import {
  KAUTHOR_GCM_NONCE,
  kauthorAad,
  kauthorSessionKey,
  kauthorSigMsg,
  kauthorVerifySig,
} from './kauthor-wire-format';
import type { SecretModuleClient } from './secret-module-client';
import {
  CONNECT_STAGE,
  OPTION_B_MODULE_STATUS,
  PEER_STATE,
  type ConnectStage,
  type PeerState,
  type OwnershipClaimRequest,
  SecretModuleRequestError,
  type AuthorId,
  type EcdsaSignRequest,
  type EcdsaSignResponse,
  type KAuthor,
  type KAuthorInitResponse,
  type KAuthorServeResponse,
  type KSeal,
  type LivenessEvent,
  type OptionBModuleStatus,
  type ConversationId,
  type SecretKey32,
  type X3dhDhRequest,
  type X3dhDhResponse,
} from './types';

/**
 * mock 모듈의 시작 소유 상태 — 등록·초기화 화면의 분기를 에뮬레이터에서 재현한다.
 *   - `owner`    · 이미 이 폰에 등록됨 (기본 · 대부분의 테스트가 전제)
 *   - `unbound`  · 새 제품 — 등록 화면이 코드 설정 → enrollOwner 로 간다
 *   - `stranger` · 남의 폰에 등록됨 — 폰 분실 흐름 (옛 코드 → 초기화 → 재등록)
 */
export type MockOwnership = 'owner' | 'unbound' | 'stranger';

/** bound 로 시작하는 mock 에 박혀 있는 초기화 코드 (옵션으로 바꿀 수 있다). */
export const MOCK_DEFAULT_RESET_CODE = '000000';

/** 실모듈 `RESET_MAX_ATTEMPTS` 와 같은 값. */
const MOCK_RESET_MAX_ATTEMPTS = 5;

export interface MockSecretModuleClientOptions {
  /** true · 모든 · TRNG · seed · 로 · 결정성 · 재현 (테스트 fixture). */
  deterministic?: boolean;
  /** deterministic seed base. */
  seed?: string;
  /** autoConnect · true · connect() · 즉시 · ready. */
  autoConnect?: boolean;
  /** 자기 사용자 id · getMyKAuthor · authorId · 필드 · 채움. */
  selfUserId?: string;
  /** 시작 소유 상태. 기본 `owner`. */
  initialOwnership?: MockOwnership;
  /** bound 로 시작할 때 박혀 있는 초기화 코드. 기본 {@link MOCK_DEFAULT_RESET_CODE}. */
  initialResetCode?: string;
}

interface KAuthorRecord {
  conversationId: ConversationId;
  bytes: SecretKey32;
}

interface PendingSession {
  authorId: AuthorId;
  conversationId: ConversationId;
  nonce: Uint8Array;
  timestamp: number;
  ephemeralPriv: SecretKey32;
  /** 서명 대상(sig_msg)에 E_R_pub 이 들어가므로 pub 도 보관해야 검증이 가능하다. */
  ephemeralPub: Uint8Array;
}

function cloneBytes(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length);
  out.set(src);
  return out;
}

/** SecureStore 는 문자열만 담으므로 키 자료는 hex 로 직렬화한다. */
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** `toHex` 역변환 · 호출자가 길이(=64자)를 먼저 확인한다. */
function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ── K_author 원거리 delivery 크립토 ──────────────────────────────────────
//
// ⚠️ 봉인·서명 바이트 포맷은 `./kauthor-wire-format` 한 곳에만 있다. 실모듈
// (작성자) ↔ mock(수신자) 조합에서 K_author 를 실제로 주고받으려면 형식이
// `firmware_optb/src/k_author.c` 와 바이트 단위로 같아야 하기 때문에, 헬퍼를 여기에
// 복제하지 말고 그 모듈을 import 해서 쓴다 (2026-08-09 · 복제본이 HKDF info 에서
// 1B 어긋나 실기기↔에뮬 비밀 1:1 이 양방향으로 깨진 적 있다 — 그 모듈 상단 주석 참고).
//
// 예전 mock 은 이 크립토를 전부 "미실장" 으로 두고 `wrapped` 를 K_author 로 그대로
// 취급했는데, 실모듈은 48B(32 암호문+16 태그)를 보내므로 수신 측에서
// `aeadEncrypt: key must be 32B, got 48` 로 깨졌다.

function derive32(label: string, seed: string): SecretKey32 {
  return sha256(new TextEncoder().encode(`${seed}::${label}`));
}

export function createMockSecretModuleClient(
  options: MockSecretModuleClientOptions = {},
): SecretModuleClient {
  const seed = options.seed ?? 'binu-option-b-mock';
  const deterministic = options.deterministic ?? false;

  let status: OptionBModuleStatus = options.autoConnect
    ? OPTION_B_MODULE_STATUS.ready
    : OPTION_B_MODULE_STATUS.disconnected;
  // 세션을 실제로 연 적이 있는가 — 실모듈의 "이미 붙어 있음". autoConnect 는 연산을 바로 쓸
  // 수 있게 status 만 ready 로 시작하므로, 이것으로 첫 connect() 의 단계 신호를 가린다.
  let linked = false;

  let kSealBytes: SecretKey32 | null = null;
  // 초기화(resetModule) 횟수 — 실모듈의 owner_epoch. K_seal 회전을 재현하는 데 쓴다.
  let mockOwnerEpoch = 0;
  // Step 5 (2026-08-03) · peer 축 · 원 `roomId` key → `conversationId`. 각 · 상대별 · K_author.
  const myKAuthors = new Map<ConversationId, KAuthorRecord>();
  // Separate namespace: legacy peer roots must never substitute for room roots.
  const roomAuthors = new Map<string, Uint8Array>();
  const roomAuthorsStorageKey = `binu.optionb.mock.room-authors-v3.${options.selfUserId ?? 'default'}`;
  const roomAuthorsSchema = z.record(
    z.string().regex(/^[a-f0-9]{64}$/),
    z.string().regex(/^[a-f0-9]{64}$/),
  );
  let roomAuthorChain: Promise<unknown> = Promise.resolve();

  function serializeRoomAuthor<T>(operation: () => Promise<T>): Promise<T> {
    const result = roomAuthorChain.then(operation);
    roomAuthorChain = result.catch(() => undefined);
    return result;
  }

  async function loadRoomAuthors(): Promise<void> {
    if (deterministic) return;
    const raw = await SecureStore.getItemAsync(roomAuthorsStorageKey);
    const saved = roomAuthorsSchema.parse(raw === null ? {} : JSON.parse(raw));
    for (const bytes of roomAuthors.values()) zeroize(bytes);
    roomAuthors.clear();
    for (const [lookup, hex] of Object.entries(saved)) roomAuthors.set(lookup, fromHex(hex));
  }

  async function persistRoomAuthors(): Promise<void> {
    if (deterministic) return;
    const saved: Record<string, string> = {};
    for (const [lookup, bytes] of roomAuthors) saved[lookup] = toHex(bytes);
    await SecureStore.setItemAsync(roomAuthorsStorageKey, JSON.stringify(saved));
  }

  function requireRoomOwner(roomId: string, authorId: string): string {
    requireConnected();
    const encoded = encodeRoomAuthorRequest(roomId, authorId);
    const accountHash =
      mockAccountHash ?? sha256(new TextEncoder().encode(options.selfUserId ?? 'mock-self'));
    if (
      !mockBound ||
      !mockAuthorizedHere ||
      toHex(accountHash) !== toHex(sha256(new TextEncoder().encode(authorId)))
    ) {
      throw new SecretModuleRequestError('not_owner', 'room author requires the enrolled account');
    }
    return toHex(sha256(encoded));
  }

  const pending = new Map<string, PendingSession>();
  const offlinePeers = new Set<ConversationId>();
  const livenessHandlers = new Set<(event: LivenessEvent) => void>();
  const connectStageHandlers = new Set<(stage: ConnectStage) => void>();

  let ephemeralCounter = 0;

  function requireConnected(): void {
    if (status !== OPTION_B_MODULE_STATUS.ready) {
      throw new SecretModuleRequestError('not_connected');
    }
  }

  /**
   * K_seal · 모듈 재부팅 후에도 **같은 값**이어야 한다.
   *
   * ⚠️ 예전엔 non-deterministic 경로가 `randomBytes(32)` 라 **앱을 켤 때마다 새 K_seal**
   * 이 나왔다. K_seal 은 비밀 vault(SQLCipher)를 여는 키라, 에뮬레이터에서 앱을
   * 재시작할 때마다 vault 가 통째로 바뀌어 그 안의 Signal 세션·메시지가 전부
   * 유실됐다. 그 결과 상대가 보낸 첫 프레임이 늘
   * `one_to_one.ek_pub required for X3DH respond` 로 깨졌다 (수신 측 세션이 없는데
   * 송신 측은 세션이 있다고 믿어 재-init 을 안 하므로).
   *
   * 실 모듈은 NVS 에 보존하므로, mock 도 SecureStore 에 보존해 동일하게 맞춘다.
   * `deterministic` (테스트) 는 seed 파생이라 원래부터 안정적이므로 저장하지 않는다.
   */
  const persistKey = `binu.optionb.mock.kseal.${options.selfUserId ?? 'default'}`;
  async function ensureKSealAsync(): Promise<SecretKey32> {
    if (kSealBytes) return kSealBytes;
    if (deterministic) {
      // epoch 0 은 기존 골든 값 그대로 · 초기화 뒤에는 다른 키가 나와야 한다.
      kSealBytes =
        mockOwnerEpoch === 0
          ? derive32('k_seal', seed)
          : derive32(`k_seal.e${mockOwnerEpoch}`, seed);
      return kSealBytes;
    }
    // ⚠️ 읽기 실패를 **삼키면 안 된다** (2026-08-16).
    // 예전엔 catch 에서 그냥 아래로 흘려보내 새 랜덤 K_seal 을 만들고, 그것으로
    // `setItemAsync` 까지 해서 **저장본을 덮어썼다.** 주석은 "세션 한정으로 동작"
    // 이라고 적혀 있었지만 실제로는 영구 파괴였다 — SecureStore 가 한 번 삐끗하면
    // 그 순간 옛 K_seal 이 사라지고, 그 키로 봉인돼 있던 비밀 vault(SQLCipher)가
    // 영영 안 열린다. self-heal 이 vault 파일을 지우고 그 안의 Signal 세션·메시지가
    // 전부 사라진다. 일시적 오류가 복구 불가능한 데이터 손실이 되는 자리였다.
    //
    // 그래서 fail-closed 로 던진다. 부트스트랩이 실패하면 재시도가 돌고, 사용자는
    // 비밀채팅이 안 열리는 것을 보게 된다 — 조용히 대화가 사라지는 것보다 낫다.
    let saved: string | null;
    try {
      saved = await SecureStore.getItemAsync(persistKey);
    } catch (err) {
      throw new Error(
        `mock-secret-module: K_seal 읽기 실패 · 새로 만들지 않는다(기존 vault 파괴 방지) · ${String(err)}`,
      );
    }
    if (typeof saved === 'string' && saved.length === 64) {
      kSealBytes = fromHex(saved);
      return kSealBytes;
    }

    // 여기까지 왔으면 **저장본이 정말 없다**(읽기는 성공했고 값이 없음) — 최초 1회다.
    const fresh = randomBytes(32);
    try {
      await SecureStore.setItemAsync(persistKey, toHex(fresh));
    } catch (err) {
      // 저장이 안 되면 다음 실행에서 또 다른 K_seal 이 나온다 = vault 가 매번 날아간다.
      // 이번 세션만 동작시키는 것은 그 손실을 뒤로 미룰 뿐이라 여기서 멈춘다.
      throw new Error(
        `mock-secret-module: K_seal 저장 실패 · 보존되지 않는 키로 vault 를 열지 않는다 · ${String(err)}`,
      );
    }
    kSealBytes = fresh;
    return fresh;
  }

  /**
   * 자기 K_author · **모듈 재부팅(=앱 재시작) 후에도 같은 값**이어야 한다.
   *
   * ⚠️ 예전엔 `myKAuthors` 가 순수 in-memory Map 이라 에뮬 앱을 재시작할 때마다
   * `getMyKAuthor` 가 `unknown_room` 을 던졌고, `k-author-session-store` 의 자동 MINT
   * fallback 이 **조용히 새 랜덤 K_author** 를 만들어 끼웠다. 그런데 K_seal 은 이미
   * 보존되므로 SQLCipher vault 는 살아남고, 그 안에 든 자기 발신 메시지의 `ct_local`
   * 은 죽은 옛 K_author 로 봉인돼 **영구 복호 불가**가 된다. 상대가 이미 받아 둔
   * `ct_double` 도 새 K_author 로는 unwrap 이 안 돼 fail-closed 로 조용히 사라진다.
   *
   * 실모듈은 NVS 슬롯에 보존하므로(k_author.c · MINT 는 idempotent), mock 도 K_seal ·
   * identity_priv 와 같은 방식으로 SecureStore 에 보존해 동일하게 맞춘다.
   * `deterministic` (테스트) 는 seed 파생이라 원래부터 안정적이므로 저장하지 않는다.
   */
  const kAuthorsKey = `binu.optionb.mock.kauthors.${options.selfUserId ?? 'default'}`;
  let kAuthorsLoaded = false;
  /**
   * 진행 중인 복원 Promise (single-flight).
   *
   * ⚠️ 예전엔 `kAuthorsLoaded = true` 를 **await 앞에서** 세웠다. `mintKAuthor` 와
   * `getMyKAuthor` 가 동시에 들어오면 두 번째 호출이 "이미 로드됨" 으로 보고 아직
   * 비어 있는 `myKAuthors` 를 읽어 — `getMyKAuthor` 는 `unknown_room` 을 던지고
   * (상위 `k-author-session-store` 의 MINT fallback 이 **조용히 새 랜덤 K_author** 를
   * 발행), `mintKAuthor` 는 idempotent 검사를 통과해 옛 값을 덮어썼다. 즉 이 파일이
   * 애초에 막으려던 "영구 복호 불가" 를 동시성 경로로 그대로 재현했다.
   */
  let kAuthorsLoadInFlight: Promise<void> | null = null;
  /**
   * 복원 실패로 **미뤄 둔** 저장이 있는지.
   *
   * ⚠️ 2026-08-09 · 저장은 항상 `myKAuthors` **전체 스냅샷 덮어쓰기**다. 그래서 복원에
   * 한 번이라도 실패한 상태(= 맵이 비었거나 일부만 있음)에서 저장하면 아직 못 본
   * 다른 peer 의 보존분을 **통째로 지운다**. SecureStore 읽기가 일시적으로 실패한
   * 뒤 `mintKAuthor(dave)` 한 번이면 bob·carol 의 K_author 가 영영 사라지고, 그
   * 방들의 `ct_local`/`ct_double` 은 **영구 복호 불가**가 된다 — 이 파일이 애초에
   * 막으려던 사고를 에러 복구 경로로 그대로 재현한 셈이다. 그래서 복원 전에는
   * 쓰지 않고, 다음 성공적인 복원(= 병합) 뒤로 미룬다.
   */
  let kAuthorsPersistPending = false;

  async function persistKAuthorsAsync(): Promise<void> {
    if (deterministic) return;
    if (!kAuthorsLoaded) {
      // 저장소를 아직 한 번도 못 읽었다 → 전체 스냅샷을 쓰면 못 본 보존분이 날아간다.
      // 이번 세션 값은 메모리에 살아 있고, 복원에 성공하는 즉시 병합해서 쓴다.
      kAuthorsPersistPending = true;
      return;
    }
    try {
      const dump: Record<string, string> = {};
      for (const [conversationId, record] of myKAuthors) {
        dump[conversationId] = toHex(record.bytes);
      }
      await SecureStore.setItemAsync(kAuthorsKey, JSON.stringify(dump));
    } catch {
      // 저장 실패해도 이번 세션은 동작한다 (다음 재시작에 유실될 뿐).
    }
  }

  /**
   * SecureStore 1회 읽기. **접근 실패는 reject 로 올린다** — 그래야 호출자가
   * in-flight 캐시를 비워 다음 호출이 다시 읽는다. 반대로 JSON 손상은 재시도해도
   * 결과가 같으므로 "로드 완료" 로 확정한다.
   */
  async function loadKAuthorsFromStoreAsync(): Promise<void> {
    const saved = await SecureStore.getItemAsync(kAuthorsKey);
    if (typeof saved === 'string' && saved.length > 0) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(saved);
      } catch {
        parsed = null; // 손상 · 보존분 없이 진행 (필요하면 상위가 MINT 한다).
      }
      if (parsed !== null && typeof parsed === 'object') {
        for (const [conversationId, hex] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof hex !== 'string' || hex.length !== 64) continue;
          // ⚠️ 충돌 시 **보존분이 이긴다**. 이 맵에 이미 값이 있다는 건 복원이 실패한
          // 사이에 MINT 된 세션 한정 값이라는 뜻인데(정상 경로의 MINT 는 복원을 먼저
          // 기다린다), 보존분이야말로 실모듈 NVS 에 해당하는 정본이고 과거 메시지가
          // 그 키로 봉인돼 있다. 세션 값을 우선하면 그 세션 값이 병합 저장에서 보존분을
          // 덮어써 과거가 통째로 복호 불가가 된다.
          const stale = myKAuthors.get(conversationId);
          if (stale) zeroize(stale.bytes);
          myKAuthors.set(conversationId, { conversationId, bytes: fromHex(hex) });
        }
      }
    }
    // ⚠️ 플래그는 반드시 **await 이후**에. 앞에서 세우면 동시 호출이 빈 맵을 본다.
    kAuthorsLoaded = true;
    // 복원 실패 중에 MINT 된 값이 있으면 지금 병합분을 쓴다. 위 루프에서 겹치는 peer 는
    // 보존분으로 되돌아갔으므로 스냅샷 = 보존분 ∪ (보존에 없던 세션 MINT) 다.
    if (kAuthorsPersistPending) {
      kAuthorsPersistPending = false;
      await persistKAuthorsAsync();
    }
  }

  async function ensureKAuthorsLoadedAsync(): Promise<void> {
    if (deterministic) {
      // seed 파생이라 저장소가 없다 — "복원 완료" 와 동치로 둔다. 아래 op 들이
      // `kAuthorsLoaded` 하나만 보고 판정할 수 있게 하기 위함.
      kAuthorsLoaded = true;
      return;
    }
    if (kAuthorsLoaded) return;
    if (!kAuthorsLoadInFlight) {
      // 첫 호출만 실제 읽기를 시작하고, 뒤따르는 호출은 같은 Promise 에 합류한다.
      kAuthorsLoadInFlight = loadKAuthorsFromStoreAsync().finally(() => {
        // 성공/실패 모두 비운다. 실패면 `kAuthorsLoaded` 가 false 로 남아 다음
        // 호출이 다시 읽는다(재시도 가능) — 실패를 "로드됨" 으로 굳히지 않는다.
        kAuthorsLoadInFlight = null;
      });
    }
    try {
      await kAuthorsLoadInFlight;
    } catch {
      // 접근 실패 · 보존분 없이 이번 호출은 진행한다 (다음 호출에서 재시도).
    }
  }

  function mintKAuthorBytes(conversationId: ConversationId): SecretKey32 {
    return deterministic ? derive32(`k_author::${conversationId}`, seed) : randomBytes(32);
  }

  function ephemeralBytes(): SecretKey32 {
    if (deterministic) {
      const key = derive32(`ephemeral::${ephemeralCounter}`, seed);
      ephemeralCounter += 1;
      return key;
    }
    return randomBytes(32);
  }

  /**
   * 모듈 Ed25519 신원키. 예전엔 `getModuleIdentityPub` 이 0x42 채움을 돌려줬는데,
   * 그러면 실모듈이 이 mock 의 KAUTHOR_SERVE 서명을 검증할 수 없어 반대 방향
   * (mock 이 작성자) 이 성립하지 않는다. 실제 keypair 를 쓴다.
   */
  let identityPriv: SecretKey32 | null = null;
  const identityKey = `binu.optionb.mock.ik.${options.selfUserId ?? 'default'}`;
  /**
   * 진행 중인 신원키 복원/생성 Promise (single-flight).
   *
   * ⚠️ 예전엔 캐시 확정이 await **뒤**에 있었지만 in-flight 합류가 없어서, 저장분이
   * 아직 없는 첫 부팅에 `getModuleIdentityPub` 과 `kauthorServe`(또는
   * `signWithIdentity`) 가 겹치면 **양쪽이 각자 randomBytes(32) 로 다른 키를 만들어**
   * 각자 자기 키를 반환하고 SecureStore 에도 서로를 덮어썼다. 그러면 서버에 등록된
   * pub 과 실제 서명 키가 갈려 상대 쪽에서
   * `kauthorAccept: Ed25519 signature verify failed` 가 난다.
   */
  let identityPrivInFlight: Promise<SecretKey32> | null = null;

  /**
   * SecureStore 1회 읽기 후 없으면 생성. **읽기 실패는 reject 로 올린다** — 읽기가
   * 실패했을 뿐인데 새 키를 만들어 캐시에 굳히면 저장된 신원키를 영영 못 쓰고
   * 서버 등록 pub 과 갈리기 때문이다. 호출자가 캐시를 비워 다음 호출에 재시도한다.
   */
  async function loadIdentityPrivAsync(): Promise<SecretKey32> {
    const saved = await SecureStore.getItemAsync(identityKey);
    if (typeof saved === 'string' && saved.length === 64) {
      const restored = fromHex(saved);
      identityPriv = restored;
      return restored;
    }
    const fresh = randomBytes(32);
    try {
      await SecureStore.setItemAsync(identityKey, toHex(fresh));
    } catch {
      // 저장 실패해도 이번 세션은 동작.
    }
    // 캐시 확정은 저장까지 끝난 뒤 (여기까지 온 실행 흐름은 single-flight 로 하나뿐).
    identityPriv = fresh;
    return fresh;
  }

  /**
   * K_seal 과 같은 이유로 재시작에도 보존해야 한다 — 이 키의 pub 이 서버에 등록되고
   * 상대가 그걸로 KAUTHOR_SERVE 서명을 검증하므로, 매번 바뀌면 서버 등록값과
   * 어긋나 `signature verify failed` 가 난다.
   */
  async function ensureIdentityPrivAsync(): Promise<SecretKey32> {
    if (identityPriv) return identityPriv;
    if (deterministic) {
      identityPriv = derive32('module_identity', seed);
      return identityPriv;
    }
    if (!identityPrivInFlight) {
      identityPrivInFlight = loadIdentityPrivAsync().finally(() => {
        // 실패면 캐시가 비어 다음 호출이 다시 시도한다.
        identityPrivInFlight = null;
      });
    }
    return identityPrivInFlight;
  }

  function emitLiveness(event: LivenessEvent): void {
    livenessHandlers.forEach((h) => {
      try {
        h(event);
      } catch (err) {
        console.warn('[mock-secret-module] liveness handler threw', err);
      }
    });
  }

  /**
   * Phase 3 · 소유자 바인딩 · mock 상태.
   *
   * 기본은 **이미 이 폰에 등록된 모듈**(`owner`)이다 — 여기서 unbound 로 시작하면
   * 모든 mock 테스트가 등록 흐름을 먼저 통과해야 해서 무관한 테스트까지 깨진다.
   *
   * `initialOwnership` 으로 시작 상태를 바꿔 등록·초기화 화면의 분기를 에뮬레이터에서
   * 재현한다 (2026-09-09 · Codex C9). 실모듈처럼 초기화 코드 대조 · 5회 잠금 · K_seal
   * 회전 · 대화 키 삭제를 흉내 낸다. 코드는 지문이 아니라 원문으로 비교한다 — mock 에는
   * 덤프당할 NVS 가 없다.
   *
   * 바인딩 프로토콜(와이어 · 서명)의 검증은 실기기(RealSecretModuleClient)와 골든 벡터
   * 테스트가 담당한다.
   */
  const initialOwnership: MockOwnership = options.initialOwnership ?? 'owner';
  let mockBound = initialOwnership !== 'unbound';
  // 이 폰(=이 mock 을 쓰는 앱)이 인가된 기기인가. stranger 는 bound 인데 인가가 아니다.
  let mockAuthorizedHere = initialOwnership === 'owner';
  let mockAccountHash: Uint8Array | null = null;
  // 등록 때 정한 초기화 코드. bound 로 시작하면 옵션값이 박혀 있다.
  let mockResetCode: string | null = mockBound
    ? (options.initialResetCode ?? MOCK_DEFAULT_RESET_CODE)
    : null;
  // 실모듈의 RAM 카운터(5회 · 재부팅 시 0). mock 은 인스턴스 생성이 곧 재부팅이다.
  let mockResetFailCount = 0;

  function mockPeerState(): PeerState {
    if (!mockBound) return PEER_STATE.unbound;
    return mockAuthorizedHere ? PEER_STATE.owner : PEER_STATE.stranger;
  }

  const client: SecretModuleClient = {
    async connect(): Promise<void> {
      // 실모듈처럼 단계를 알린다 — 즉시 끝나므로 동기로 몰아서 나간다. 연결 시트가 단계마다
      // 최소 노출 시간을 지키므로 에뮬레이터에서도 보인다. 이미 붙어 있으면 실모듈처럼 조용하다.
      // status 가 아니라 `linked` 로 본다 — autoConnect(provider 기본값) mock 은 처음부터
      // ready 라, status 로 보면 설정의 mock 토글로 붙을 때 단계가 하나도 안 나갔다.
      if (!linked) {
        for (const stage of [CONNECT_STAGE.linking, CONNECT_STAGE.verifying]) {
          connectStageHandlers.forEach((h) => {
            try {
              h(stage);
            } catch {
              // 안내가 깨져도 연결은 계속된다.
            }
          });
        }
      }
      linked = true;
      status = OPTION_B_MODULE_STATUS.ready;
    },

    onConnectStage(handler): () => void {
      connectStageHandlers.add(handler);
      return () => {
        connectStageHandlers.delete(handler);
      };
    },

    // ─── Char 7 · Ownership (Phase 3) ──────────────────────────

    peerState(): PeerState | null {
      return status === OPTION_B_MODULE_STATUS.ready ? mockPeerState() : null;
    },

    unauthorizedModuleSeen(): boolean {
      // 실 클라이언트는 일반 연결 중 건너뛴 stranger 를 기록한다. mock 은 건너뛰지 않고
      // 그대로 연결하므로, 현재 판정이 stranger 면 "봤다" 로 답한다.
      return status === OPTION_B_MODULE_STATUS.ready && mockPeerState() === PEER_STATE.stranger;
    },

    async enrollOwner(accountHash: Uint8Array, resetCode: string): Promise<void> {
      requireConnected();
      if (accountHash.length !== 32) {
        throw new SecretModuleRequestError(
          'malformed',
          `enrollOwner: account_hash must be 32B, got ${accountHash.length}`,
        );
      }
      const code = validateResetCode(resetCode);
      if (mockBound) {
        // 실 펌웨어 게이트와 같은 사유로 거부한다 (ALREADY_BOUND).
        throw new SecretModuleRequestError('already_bound', 'enrollOwner: mock is already bound');
      }
      mockAccountHash = accountHash.slice();
      mockResetCode = code;
      mockBound = true;
      mockAuthorizedHere = true;
    },

    async resetModule(resetCode: string): Promise<void> {
      requireConnected();
      const code = validateResetCode(resetCode);
      if (!mockBound) {
        throw new SecretModuleRequestError('not_bound', 'resetModule: mock is already unbound');
      }
      if (mockResetFailCount >= MOCK_RESET_MAX_ATTEMPTS) {
        // 잠김 — 맞는 코드라도 거부. 실모듈은 자석 재부착(재부팅)으로만 풀린다.
        throw new SecretModuleRequestError('reset_locked', 'resetModule: 시도 초과 (mock)');
      }
      if (mockResetCode === null || code !== mockResetCode) {
        mockResetFailCount += 1;
        // 실 펌웨어와 같이 한계에 닿은 그 시도부터 LOCKED.
        const locked = mockResetFailCount >= MOCK_RESET_MAX_ATTEMPTS;
        throw new SecretModuleRequestError(
          locked ? 'reset_locked' : 'reset_rejected',
          `resetModule: 코드 불일치 (${mockResetFailCount}/${MOCK_RESET_MAX_ATTEMPTS})`,
        );
      }
      await serializeRoomAuthor(async () => {
        if (!deterministic) await SecureStore.deleteItemAsync(roomAuthorsStorageKey);
        for (const bytes of roomAuthors.values()) zeroize(bytes);
        roomAuthors.clear();
      });
      // 실모듈 초기화 본체와 같은 결과 — K_seal 회전 → 대화 키 전부 삭제 → 미바인딩.
      mockOwnerEpoch += 1;
      if (kSealBytes) zeroize(kSealBytes);
      kSealBytes = null;
      if (!deterministic) {
        // 저장본을 지워 다음 getKSeal 이 새 키를 만들게 한다 (실모듈의 K_seal 회전).
        await SecureStore.deleteItemAsync(persistKey);
      }
      for (const rec of myKAuthors.values()) zeroize(rec.bytes);
      myKAuthors.clear();
      pending.clear();
      mockBound = false;
      mockAuthorizedHere = false;
      mockAccountHash = null;
      mockResetCode = null;
      mockResetFailCount = 0;
    },

    async claimOwnerWithAuthorization(previousDeviceSig: Uint8Array): Promise<void> {
      requireConnected();
      if (previousDeviceSig.length !== 64) {
        throw new SecretModuleRequestError(
          'malformed',
          `claimOwner: signature must be 64B, got ${previousDeviceSig.length}`,
        );
      }
      if (!mockBound) {
        throw new SecretModuleRequestError('not_bound', 'claimOwner: mock is unbound');
      }
      if (mockAuthorizedHere) {
        throw new SecretModuleRequestError(
          'already_bound',
          'claimOwner: mock is already the owner',
        );
      }
      // 서명은 검증하지 않는다 — 인수의 **결과**(이 폰이 인가 기기가 됨)만 재현한다.
      mockAuthorizedHere = true;
    },

    async getOwnerInfo(): Promise<{
      bound: boolean;
      ownerEpoch: number;
      accountHash: Uint8Array | null;
    }> {
      return { bound: mockBound, ownerEpoch: mockOwnerEpoch, accountHash: mockAccountHash };
    },

    // mock 모듈은 고장 나지 않는다.
    async getFaultLog(): Promise<ModuleFaultLogPage> {
      return { firmwareVersion: 0, serial: '00000000', dropped: 0, more: false, records: [] };
    },

    async ackFaultLog(): Promise<void> {},

    async connectForOwnershipAction(): Promise<PeerState> {
      // 등록 · 인수 연결이 연 세션은 뒤이은 부트스트랩의 connect() 가 이어받는다 — 실모듈처럼
      // 그때는 단계 없이 곧바로 연결됨이 뜬다.
      linked = true;
      status = OPTION_B_MODULE_STATUS.ready;
      return mockPeerState();
    },

    async buildOwnershipClaimRequest(): Promise<OwnershipClaimRequest> {
      // 실기기 전용 흐름이라 mock 은 결정적 더미를 돌려준다 (형태만 맞춘다).
      return {
        newDevicePub: new Uint8Array(32).fill(0xb0),
        moduleIdentityPub: new Uint8Array(32).fill(0x70),
      };
    },

    // ─── 최초 등록 · 안내형 흐름 (§ 8.1a) ──────────────────────

    async connectForEnrollment(serialText: string): Promise<PeerState> {
      // 형식 검증은 실 클라이언트와 같게 통과시킨다 — 화면이 오타를 잡는 경로를
      // mock 에서도 그대로 시험할 수 있어야 한다. 값 자체는 대조하지 않는다
      // (mock 에는 광고가 없다). 판정은 시작 상태(initialOwnership)와 그 뒤의
      // 등록·초기화 이력을 따른다.
      serialTextToBytes(serialText);
      linked = true;
      status = OPTION_B_MODULE_STATUS.ready;
      return mockPeerState();
    },

    enrollmentCandidateCount(): number {
      // mock 은 BLE 스캔을 하지 않으므로 후보가 늘 하나뿐인 셈이다.
      return 1;
    },

    moduleUptimeMs(): number | null {
      // liveness 시뮬레이션이 uptime 을 만들지 않으므로 '모름' 을 돌려준다.
      return null;
    },

    moduleRssi(): number | null {
      // BLE 광고가 없으므로 신호 세기도 없다.
      return null;
    },

    disconnect(): void {
      linked = false;
      status = OPTION_B_MODULE_STATUS.disconnected;
      pending.clear();
      emitLiveness({ kind: 'disconnected', reason: 'ble_disconnected' });
    },

    status(): OptionBModuleStatus {
      return status;
    },

    onLivenessEvent(handler): () => void {
      livenessHandlers.add(handler);
      return () => {
        livenessHandlers.delete(handler);
      };
    },

    async getKSeal(): Promise<KSeal> {
      requireConnected();
      return { bytes: cloneBytes(await ensureKSealAsync()) };
    },

    async getModuleIdentityPub(): Promise<Uint8Array> {
      requireConnected();
      // 실제 Ed25519 pub. 서버에 등록되어 상대(실모듈)가 이 mock 의 KAUTHOR_SERVE
      // 서명을 검증하는 데 쓰이므로 placeholder 면 안 된다.
      return ed25519.getPublicKey(await ensureIdentityPrivAsync());
    },

    async getRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array> {
      return serializeRoomAuthor(async () => {
        const lookup = requireRoomOwner(roomId, authorId);
        await loadRoomAuthors();
        requireRoomOwner(roomId, authorId);
        const bytes = roomAuthors.get(lookup);
        if (!bytes) throw new SecretModuleRequestError('unknown_room');
        return cloneBytes(bytes);
      });
    },

    async mintRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array> {
      return serializeRoomAuthor(async () => {
        const lookup = requireRoomOwner(roomId, authorId);
        await loadRoomAuthors();
        requireRoomOwner(roomId, authorId);
        let bytes = roomAuthors.get(lookup);
        if (!bytes) {
          if (roomAuthors.size >= 256)
            throw new SecretModuleRequestError('malformed', 'room author NVS_FULL');
          // Deterministic derivation exists only in explicit test fixtures.
          bytes = deterministic
            ? derive32(`room-author-v3::${mockOwnerEpoch}::${lookup}`, seed)
            : randomBytes(32);
          roomAuthors.set(lookup, bytes);
          try {
            await persistRoomAuthors();
          } catch (error) {
            roomAuthors.delete(lookup);
            zeroize(bytes);
            throw error;
          }
        }
        requireRoomOwner(roomId, authorId);
        return cloneBytes(bytes);
      });
    },

    async destroyRoomAuthor(roomId: string, authorId: string): Promise<void> {
      return serializeRoomAuthor(async () => {
        const lookup = requireRoomOwner(roomId, authorId);
        await loadRoomAuthors();
        requireRoomOwner(roomId, authorId);
        const bytes = roomAuthors.get(lookup);
        if (!bytes) return;
        roomAuthors.delete(lookup);
        try {
          await persistRoomAuthors();
        } catch (error) {
          roomAuthors.set(lookup, bytes);
          throw error;
        }
        zeroize(bytes);
        requireRoomOwner(roomId, authorId);
      });
    },

    async mintKAuthor(conversationId: ConversationId): Promise<void> {
      requireConnected();
      // 보존분을 먼저 복원해야 idempotent 가 성립한다 — 안 그러면 재시작 직후 MINT 가
      // 옛 K_author 를 못 보고 새 값을 덮어써 과거 메시지가 전부 복호 불가가 된다.
      await ensureKAuthorsLoadedAsync();
      if (myKAuthors.has(conversationId)) return; // idempotent noop
      myKAuthors.set(conversationId, { conversationId, bytes: mintKAuthorBytes(conversationId) });
      await persistKAuthorsAsync();
    },

    async destroyKAuthor(conversationId: ConversationId): Promise<void> {
      requireConnected();
      await ensureKAuthorsLoadedAsync();
      // 복원에 실패했으면 맵이 비어 있어 `record` 가 안 잡히고, 그대로 두면 폭파가
      // **조용히 성공한 척** 끝난다. 보존분은 SecureStore 에 남아 있다가 다음 복원에
      // 되살아난다 — 사용자가 "지웠다" 고 믿는 K_author 가 부활하는 fail-open.
      if (!kAuthorsLoaded) {
        throw new SecretModuleRequestError(
          'not_connected',
          `destroyKAuthor: conversationId=${conversationId} · 보존 저장소를 읽지 못해 폭파를 확정할 수 없다`,
        );
      }
      const record = myKAuthors.get(conversationId);
      if (record) {
        zeroize(record.bytes);
        myKAuthors.delete(conversationId);
        await persistKAuthorsAsync();
      }
    },

    async getMyKAuthor(conversationId: ConversationId): Promise<KAuthor> {
      requireConnected();
      await ensureKAuthorsLoadedAsync();
      // ⚠️ 복원 실패를 `unknown_room` 으로 보고하면 안 된다. 상위
      // `k-author-session-store.fetchMyKAuthor` 는 그 종류만 골라 **자동 MINT
      // fallback** 을 돌리므로, 저장소를 못 읽었을 뿐인데 새 랜덤 K_author 가 발행되고
      // 그걸로 이번 세션 메시지가 봉인된다. 복원은 일시적 실패이므로 재시도 가능한
      // 종류로 올려 fallback 을 타지 않게 한다.
      if (!kAuthorsLoaded) {
        throw new SecretModuleRequestError(
          'not_connected',
          `getMyKAuthor: conversationId=${conversationId} · 보존 저장소를 읽지 못했다 (재시도 가능 · MINT 금지)`,
        );
      }
      const record = myKAuthors.get(conversationId);
      if (!record) {
        throw new SecretModuleRequestError(
          'unknown_room',
          `getMyKAuthor: conversationId=${conversationId} not minted`,
        );
      }
      return {
        conversationId,
        authorId: options.selfUserId ?? 'mock-self',
        bytes: cloneBytes(record.bytes),
      };
    },

    async kauthorInit(
      authorId: AuthorId,
      conversationId: ConversationId,
    ): Promise<KAuthorInitResponse> {
      requireConnected();
      const ephemeralPriv = ephemeralBytes();
      // 실제 X25519 공개키. priv 를 그대로 pub 으로 쓰면 상대 모듈과 ECDH 가
      // 성립하지 않아 K_author 봉인을 풀 수 없다.
      const ephemeralPub = x25519.getPublicKey(ephemeralPriv);
      const nonce = randomBytes(16);
      const timestamp = Date.now();
      pending.set(`${authorId}::${conversationId}`, {
        authorId,
        conversationId,
        nonce: cloneBytes(nonce),
        timestamp,
        ephemeralPriv,
        ephemeralPub: cloneBytes(ephemeralPub),
      });
      return { ephemeralPub, nonce, timestamp };
    },

    async kauthorServe(params): Promise<KAuthorServeResponse> {
      requireConnected();
      if (offlinePeers.has(params.conversationId)) {
        throw new SecretModuleRequestError('author_offline');
      }
      await ensureKAuthorsLoadedAsync();
      // getMyKAuthor 와 같은 이유 · 복원 실패를 "그런 방 없다" 로 상대에게 알리면
      // 상대는 종결로 받아들인다. 실제로는 재시도하면 열리는 상태다.
      if (!kAuthorsLoaded) {
        throw new SecretModuleRequestError(
          'not_connected',
          `kauthorServe: conversationId=${params.conversationId} · 보존 저장소를 읽지 못했다 (재시도 가능)`,
        );
      }
      const record = myKAuthors.get(params.conversationId);
      if (!record) {
        throw new SecretModuleRequestError(
          'unknown_room',
          `kauthorServe: conversationId=${params.conversationId} not minted`,
        );
      }
      // firmware `handle_kauthor_serve` 와 동일: X25519 ephemeral 생성 → ECDH →
      // HKDF-SHA256 → AES-256-GCM 봉인(AAD=peer_id||ts) → Ed25519 서명.
      const ephemeralPriv = ephemeralBytes();
      const ephemeralPub = x25519.getPublicKey(ephemeralPriv);
      const sessionKey = kauthorSessionKey(ephemeralPriv, params.remoteEphemeralPub, params.nonce);
      const wrapped = gcm(
        sessionKey,
        KAUTHOR_GCM_NONCE,
        kauthorAad(params.conversationId, params.timestamp),
      ).encrypt(record.bytes);
      // sig_msg = E_A_pub(자기) || E_R_pub(요청자) || nonce || ts.
      const signature = ed25519.sign(
        kauthorSigMsg(ephemeralPub, params.remoteEphemeralPub, params.nonce, params.timestamp),
        await ensureIdentityPrivAsync(),
      );
      zeroize(sessionKey);
      zeroize(ephemeralPriv);
      return { ephemeralPub, wrapped, signature };
    },

    async kauthorAccept(params): Promise<KAuthor> {
      requireConnected();
      const key = `${params.authorId}::${params.conversationId}`;
      const session = pending.get(key);
      if (!session) {
        throw new SecretModuleRequestError(
          'malformed',
          `kauthorAccept: no pending init for ${key}`,
        );
      }
      pending.delete(key);

      // firmware `handle_kauthor_accept` 와 동일한 순서: 서명 검증 → ECDH → HKDF →
      // AES-GCM 복호. 예전엔 전부 미실장이라 `wrapped`(48B) 를 K_author 로 그대로
      // 돌려줬고, 그 결과 상위에서 `key must be 32B, got 48` 로 깨졌다.
      const sigMsg = kauthorSigMsg(
        params.remoteEphemeralPub,
        session.ephemeralPub,
        session.nonce,
        session.timestamp,
      );
      if (!kauthorVerifySig(params.signature, sigMsg, params.authorIkPub)) {
        zeroize(session.ephemeralPriv);
        throw new SecretModuleRequestError(
          'auth_fail',
          'kauthorAccept: Ed25519 signature verify failed · MITM or forgery',
        );
      }

      const sessionKey = kauthorSessionKey(
        session.ephemeralPriv,
        params.remoteEphemeralPub,
        session.nonce,
      );
      zeroize(session.ephemeralPriv);

      let kAuthorBytes: Uint8Array;
      try {
        kAuthorBytes = gcm(
          sessionKey,
          KAUTHOR_GCM_NONCE,
          kauthorAad(params.conversationId, session.timestamp),
        ).decrypt(params.wrapped);
      } catch {
        zeroize(sessionKey);
        throw new SecretModuleRequestError(
          'auth_fail',
          'kauthorAccept: GCM decrypt failed · tag or aad mismatch',
        );
      }
      zeroize(sessionKey);
      if (kAuthorBytes.length !== 32) {
        throw new SecretModuleRequestError(
          'malformed',
          `kauthorAccept: expected 32B K_author, got ${kAuthorBytes.length}`,
        );
      }

      return {
        conversationId: params.conversationId,
        authorId: params.authorId,
        bytes: kAuthorBytes,
      };
    },

    async signWithIdentity(request: EcdsaSignRequest): Promise<EcdsaSignResponse> {
      requireConnected();
      // 실제 Ed25519 서명. getModuleIdentityPub 이 진짜 pub 을 내주므로 서명도
      // 같은 키로 검증 가능해야 짝이 맞는다 (예전엔 sha256 앞 32B 채움이었다).
      return { signature: ed25519.sign(request.message, await ensureIdentityPrivAsync()) };
    },

    async x3dhDhEcdh(request: X3dhDhRequest): Promise<X3dhDhResponse> {
      requireConnected();
      if (request.keyId !== 'IK') {
        throw new SecretModuleRequestError(
          'malformed',
          `x3dhDhEcdh: Phase 1 · only IK supported · got=${request.keyId}`,
        );
      }
      const buf = new Uint8Array(request.peerPub.length + 9);
      buf.set(request.peerPub, 0);
      buf.set(new TextEncoder().encode('x3dh-mock'), request.peerPub.length);
      return { sharedSecret: sha256(buf) };
    },
  };

  // 그룹 모듈(mock)이 GKEK wrap 을 풀려면 **같은 신원 시드**에서 X25519 개인키를
  // 유도해야 한다 — 초대하는 쪽이 내 Ed25519 모듈 pub 을 toMontgomery 로 변환해
  // 봉인하기 때문이다. 시드를 여기서 한 번만 노출해 두 클라이언트가 같은 키를 쓴다.
  (client as unknown as Record<string, unknown>).__moduleIdentitySeed = () =>
    ensureIdentityPrivAsync();

  // 테스트 헬퍼 · production 코드는 절대 · 참조 금지.
  (client as unknown as Record<string, unknown>).__unsafeTestHelpers = {
    simulateAuthorOffline: (conversationId: ConversationId) => offlinePeers.add(conversationId),
    simulateAuthorOnline: (conversationId: ConversationId) => offlinePeers.delete(conversationId),
    emitLiveness,
    peekKAuthorCount: () => myKAuthors.size,
  };

  return client;
}
