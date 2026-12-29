/**
 * 세션 스토어 마스터키 파생 · Phase 1 M8 (PROTOCOL_SPEC § 12.1 · § 14.2)
 *
 * `SqlcipherSessionStore` 는 · 32B `encryptionKey` 를 요구한다. 이 파일은
 * · 그 32B 를 · **디바이스 스코프** 로 · 안전하게 확보한다.
 *
 * 정책 · Phase 1
 *   1. 최초 부팅 시 · CSPRNG 로 32B `master` 생성 · SecureStore 저장 (재부팅 후
 *      최초 unlock 시점부터 접근 가능 · AFTER_FIRST_UNLOCK).
 *   2. 이후 부팅 시 · 저장된 `master` 로드.
 *   3. `master` 를 · HKDF-SHA256 (salt=0x00×32, info="binu-e2ee-sessionstore-v1")
 *      로 파생 → 32B session-store 키.
 *
 * 왜 HKDF · 도메인 분리?
 *   같은 `master` 로부터 · 향후 · 미디어 캐시 · 노트 등 · 다른 store 를 · 도메인
 *   분리된 키로 파생할 수 있다 (info 만 바꿔서 · 상호 오염 없이).
 *
 * ⚠️ Phase 1 트레이드오프 · **device-locked · NOT PIN-gated**
 *   - 하드웨어 UNLOCK 후 · 프로세스가 · SecureStore 를 열 수 있으면 · 세션 DB 도 열림.
 *   - 즉 · 디바이스 잠금이 곧 · 세션 DB 잠금.
 *   - PIN · 생체 게이팅 (앱 진입 시 · 별도 PIN 요구) 은 · UX 레이어에서 · 별도 도입 예정.
 *     (T-APP-2 · § 5 위협 모델 · Phase 1 은 · "디바이스 도난 + 잠금 우회" 는 · 대상 밖.)
 */

import * as SecureStore from 'expo-secure-store';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { hkdfSha256, randomBytes, ZERO_SALT_32 } from '@/crypto/normal/primitives';

/** SecureStore alias · v1 · 스키마 변경 시 · v2 로 · migration path 별도. */
const SS_MASTER_KEY = 'binu.normal.sessionstore.masterkey.v1';

/** HKDF info · session-store 도메인 · 다른 store 는 · 다른 info 사용. */
const SESSION_STORE_INFO = 'binu-e2ee-sessionstore-v1';

/**
 * HKDF info · 일반 채팅 · E2EE 로컬 메시지 DB (Phase 1 M9 · B2).
 * SessionStore 와 · 같은 master 에서 파생하지만 · info 로 · 완전히 · 도메인 분리.
 * 두 DB 는 · 물리적으로 · 다른 파일 · 논리적으로 · 다른 키 · 한쪽 유출이
 * · 다른쪽 · 복호화로 · 이어지지 않는다 (HKDF · info-separation 보장).
 */
const NORMAL_MESSAGE_DB_INFO = 'binu-e2ee-normal-messages-v1';

/**
 * HKDF info · 일반 그룹 채팅 · E2EE 로컬 메시지 DB (Phase 1 M9 · B3).
 * SessionStore · 1:1 메시지 DB · 셋 모두 · 같은 master 에서 파생하지만 · info 로
 * · 완전 도메인 분리. 세 DB 는 · 물리적으로 · 다른 파일 · 논리적으로 · 다른 키
 * · 어느 하나의 유출이 · 나머지 · 복호화로 · 이어지지 않는다.
 */
const NORMAL_GROUP_DB_INFO = 'binu-e2ee-normal-groups-v1';

/**
 * HKDF info · Prekey (signed + one-time) SQLCipher store.
 * 부트마다 · 새 배치 재생성으로 인한 · 서버측 `409 duplicate key_id` 를 · 방지하기
 * 위해 · Phase 1 M8 후속으로 · `InMemoryPrekeyStore` → `SqlcipherPrekeyStore` 로
 * 전환한다. SessionStore · 메시지 DB · 그룹 DB 와 · 같은 master 에서 파생하지만
 * info 로 · 완전 도메인 분리 — 이 파일의 유출이 · 다른 DB 의 복호화로 · 이어지지
 * 않는다 (HKDF · 일방향 · info-separation 보장).
 */
const PREKEY_DB_INFO = 'binu-e2ee-prekeys-v1';

/**
 * HKDF info · 비밀 채팅 (Option B) · Signal Protocol · 로컬 메시지 DB (Phase 1 M9 · Slice 9).
 * 정상 채팅 DB (`NORMAL_MESSAGE_DB_INFO`) 와 · 같은 master 에서 파생하지만 · info
 * 로 · 완전 도메인 분리 · 두 DB 는 · 물리적으로 · 다른 파일 · 논리적으로 · 다른
 * 키. 목적: 비밀 채팅의 · 로컬 메시지 rows 를 · 정상 채팅 저장소와 · 완전 격리
 * (설령 · 정상 DB 키가 · 유출돼도 · 이 DB 는 · 별도 봉인).
 *
 * ⚠️ Phase 1 트레이드오프: Option B 정본은 · K_seal + K_recv 로 · vault 를 열지만
 * · 배선 복잡도 · 및 · Signal 파이프라인이 · SessionStore 를 · 정상 채팅과 · 공유
 * 하는 · 현 실장에서 · chain_state 는 · 정상 DB 와 · 공유 (별도 vault 배선은
 * Phase 3 하드닝). 그래도 · 로컬 히스토리(rows)만은 · 여기서 · 물리 · 논리 분리.
 */
const SECRET_SIGNAL_MESSAGE_DB_INFO = 'binu-e2ee-secret-signal-messages-v1';

const MASTER_KEY_LEN = 32;
const DERIVED_KEY_LEN = 32;

/**
 * 진행 중인 master 생성. 동시에 들어온 호출은 새로 만들지 않고 이것을 함께 기다린다.
 *
 * 로그아웃이 master 를 지운 뒤 첫 부팅에서는 세션 · 프리키 · 1:1 · 그룹 · 리액션 DB 가
 * **동시에** 키를 달라고 한다. 예전엔 각자 "없네 → 새로 만듦" 을 해서 DB 마다 다른
 * master 로 봉인됐고(마지막 저장만 살아남는다), 다음 open 부터 전부 HMAC 불일치 →
 * 파일 삭제가 연쇄로 일어났다. 그 와중에 공유 핸들이 닫혀 일반채팅 전송이 죽었다
 * (2026-09-28).
 */
let masterCreation: Promise<string> | null = null;

async function createMaster(): Promise<string> {
  // 앞선 생성이 막 끝나 저장까지 됐을 수 있다 — 한 번 더 읽고 없을 때만 만든다.
  const stored = await SecureStore.getItemAsync(SS_MASTER_KEY);
  if (stored !== null) return stored;
  // 최초 부팅 · 32B CSPRNG · SecureStore 저장.
  const fresh = randomBytes(MASTER_KEY_LEN);
  const masterB64 = toBase64(fresh);
  fresh.fill(0);
  await SecureStore.setItemAsync(SS_MASTER_KEY, masterB64, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
  return masterB64;
}

async function readOrCreateMaster(): Promise<Uint8Array> {
  const stored = await SecureStore.getItemAsync(SS_MASTER_KEY);
  if (stored !== null) return fromBase64(stored);
  masterCreation ??= createMaster().finally(() => {
    masterCreation = null;
  });
  return fromBase64(await masterCreation);
}

/**
 * 세션 스토어 32B 키를 반환. 최초 호출 시 · master 생성 · 저장.
 *
 * @returns 32B derived key · caller 는 · 사용 후 · zeroize 책임 (SessionStore
 *          가 open 시 · 내부 사본을 만들고 · 원본은 caller 가 지운다).
 */
export async function getSessionStoreKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, SESSION_STORE_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/**
 * 일반 채팅 · 로컬 메시지 DB (Phase 1 M9 · B2) 32B 키를 반환.
 *
 * 세션 스토어와 · **같은 master** 에서 · 파생하지만 · HKDF `info` 를 · 완전히
 * 다르게 두어 · 두 DB 는 · 논리적으로 · 다른 키를 사용한다. 즉 · session DB
 * 키가 · 어떤 이유로 유출돼도 · 이 함수의 출력을 · 계산할 수 없고 · 그 반대도
 * 마찬가지 (HKDF 의 · 일방향 · info-도메인 분리).
 *
 * `clearSessionStoreKey()` 가 · master 를 · 제거하면 · 이 키도 · 함께 · 사라진다
 * (같은 master 를 · 공유하므로). 즉 · 로그아웃 시 · 두 DB 모두 · 봉인 해제 불가.
 *
 * @returns 32B derived key · caller 는 · 사용 후 · zeroize 책임 (SQLCipher DB
 *          open 시 · 내부 사본을 만들고 · 원본은 · caller 가 · 지운다).
 */
export async function getNormalMessageDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, NORMAL_MESSAGE_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/**
 * 일반 그룹 채팅 · 로컬 메시지 DB (Phase 1 M9 · B3) 32B 키를 반환.
 *
 * 세션 스토어 · 1:1 메시지 DB 와 · **같은 master** 에서 · 파생하지만 · HKDF `info`
 * 를 · 완전히 다르게 두어 · 세 DB 는 · 논리적으로 · 다른 키를 사용한다. 즉 ·
 * 어느 한 DB 키가 · 유출돼도 · 다른 DB 키를 · 계산할 수 없다 (HKDF · 일방향
 * · info-도메인 분리).
 *
 * `clearSessionStoreKey()` 가 · master 를 · 제거하면 · 이 키도 · 함께 · 사라진다
 * (같은 master 를 · 공유하므로). 로그아웃 시 · 세 DB 모두 · 봉인 해제 불가.
 *
 * @returns 32B derived key · caller 는 · 사용 후 · zeroize 책임.
 */
export async function getNormalGroupDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, NORMAL_GROUP_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/**
 * Prekey (signed + one-time) SQLCipher store · 32B key 를 반환.
 *
 * 세션 스토어 · 메시지 DB · 그룹 DB 와 · **같은 master** 에서 · 파생하지만 · HKDF
 * `info` 를 · 완전히 다르게 두어 · 네 DB 는 · 논리적으로 · 다른 키를 사용한다. 즉
 * · 어느 한 DB 키가 · 유출돼도 · 다른 DB 키를 · 계산할 수 없다 (HKDF · 일방향
 * · info-도메인 분리).
 *
 * `clearSessionStoreKey()` 가 · master 를 · 제거하면 · 이 키도 · 함께 · 사라진다
 * (같은 master 를 · 공유하므로). 로그아웃 시 · 네 DB 모두 · 봉인 해제 불가.
 *
 * @returns 32B derived key · caller 는 · 사용 후 · zeroize 책임.
 */
export async function getPrekeyDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, PREKEY_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/**
 * 비밀 채팅 (Option B) · Signal Protocol 로컬 메시지 DB (Slice 9) 32B 키를 반환.
 *
 * 세션 스토어 · 정상 메시지 DB 와 · 같은 master 에서 파생하지만 · HKDF `info` 를
 * · 완전히 다르게 두어 · 이 DB 는 · 논리적으로 · 별도 · 키를 사용한다. 어떤 · DB
 * 키가 · 유출돼도 · 이 함수 · 출력을 · 계산할 수 없다 (HKDF · 일방향 · info-도메인
 * 분리). 로그아웃 시 · `clearSessionStoreKey()` 가 · master 를 지우면 · 이 키도
 * · 함께 · 사라진다.
 *
 * @returns 32B derived key · caller 는 · 사용 후 · zeroize 책임.
 */
export async function getSecretSignalMessageDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, SECRET_SIGNAL_MESSAGE_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/** HKDF info · 메시지 리액션 (하트/체크) DB · 4 스레드 공유. */
const MESSAGE_REACTIONS_DB_INFO = 'binu-e2ee-message-reactions-v1';

/** 리액션 DB 32B key · 같은 master · info 로 도메인 분리. */
export async function getMessageReactionsDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, MESSAGE_REACTIONS_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/** HKDF info · 라임이(온디바이스 AI) DB — 방별 기억 · 판정 결과 · 제안 · 기록. */
const ASSISTANT_DB_INFO = 'binu-assistant-v1';

/** 라임이 DB 32B key · 같은 master · info 로 도메인 분리(메시지 DB 키와 서로 계산 불가). */
export async function getAssistantDbKey(): Promise<Uint8Array> {
  const master = await readOrCreateMaster();
  try {
    return hkdfSha256(master, ZERO_SALT_32, ASSISTANT_DB_INFO, DERIVED_KEY_LEN);
  } finally {
    master.fill(0);
  }
}

/**
 * 로그아웃 · 계정 삭제 시 · master 를 · SecureStore 에서 · 제거.
 * 이후 · `getSessionStoreKey` 재호출 시 · 새 master 로 · fresh 세션 DB 를 사용.
 * (기존 DB 파일은 · 상위 계층이 · 별도로 삭제해야 · 실제로 · 접근 불가 상태가 됨.)
 */
export async function clearSessionStoreKey(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_MASTER_KEY);
}
