/**
 * Option B · K_seal 봉투 층 · SQLCipher DB 키 파생.
 *
 * 정본 참조: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` §5 · §7.
 *
 * ## 개요
 *
 * `K_seal` (32B · 모듈에서 · BLE 로 배급받은 마스터) 로부터 · **HKDF-SHA256 도메인
 * 분리** 로 · 여러 SQLCipher DB 키를 · 파생한다. 정본 §5 는 · "SQLCipher (K_seal
 * 로 열림)" 을 · 논리적으로 · 하나의 봉인으로 서술하지만 · 실전에선 · chain_state
 * · prekey · SenderKey · ct 등 · 목적별 · 분리 파일이 · 관리 용이. 정상 채팅
 * (`crypto/normal/keys/passphrase.ts`) 패턴을 · 그대로 · 따른다.
 *
 * ## 도메인
 *
 * 1. **`ratchet_states`**: `chain_state per room` 저장 · 정본 §7 스키마.
 * 2. **`prekey_store`**: `signed_prekey_priv` · `OPK_priv × 100`.
 * 3. **`sender_keys`**: 그룹 Sender Keys 저장.
 * 4. **`messages`**: `ct_self` · `ct_recv` · 로컬 봉인 메시지.
 *
 * 각 도메인 · HKDF `info` 는 · `binu-secret-<domain>-v1` 로 · 유니크. 한 DB 키가
 * · 유출돼도 · 다른 DB 를 · 파생 불가 (HKDF · 일방향 · info-분리 보장).
 *
 * ## 왜 K_seal 을 · 그대로 · 안 쓰나?
 *
 * 정본 §5 는 · SQLCipher 를 · "K_seal 로 열림" 으로 서술하지만 · 4개 DB 파일을
 * · 같은 32B 로 · 여는 것은 · 이론상 · 오염 위험 (같은 파일 시스템 · 다른 논리
 * · 봉인). HKDF 로 · 파생하면 · SQLCipher raw key 비교 시에도 · 도메인 격리 확
 * 인 가능. K_seal 자체는 · 앱 RAM 캐시 · 세션 동안 유지 · zeroize 정책 그대로.
 *
 * ## Fail-closed
 *
 * - K_seal 이 · 32B 아님 · 예외 throw.
 * - 파생 결과 · 32B 항상 · 검증 후 반환.
 * - 호출자 · 사용 후 · 반드시 · `.fill(0)` 로 zeroize (SQLCipher open 시 · 내부
 *   사본 만들고 · 원본은 · caller 가 지운다).
 */

import { hkdfSha256, ZERO_SALT_32 } from '@/crypto/normal/primitives';

/** 파생 키 · SQLCipher · 32B 요구. */
const DERIVED_KEY_LEN = 32;

/** K_seal · 32B 만 유효. */
const K_SEAL_LEN = 32;

/**
 * 도메인 · HKDF `info` 상수. 각 · 유니크 · 한 도메인 유출 시 · 다른 도메인 안전.
 *
 * `-v1` 은 · 스키마 · 마이그레이션 대비 · 향후 · 스키마 변경 시 · `-v2` 로 · 새
 * DB · fresh 생성 흐름 (기존 SQLCipher 재키잉 대신).
 */
export const K_SEAL_VAULT_INFO = {
  ratchet: 'binu-secret-ratchet-v1',
  prekey: 'binu-secret-prekey-v1',
  senderKeys: 'binu-secret-senderkeys-v1',
  messages: 'binu-secret-messages-v1',
} as const;

/** 도메인 이름 · 타입 안전 소비를 위한 · 유니온. */
export type KSealVaultDomain = keyof typeof K_SEAL_VAULT_INFO;

/**
 * K_seal 로부터 · 도메인 분리된 · 32B SQLCipher 키 파생.
 *
 * @param kSeal   32B 마스터 (모듈에서 · BLE 배급받은 · 앱 RAM 사본).
 * @param domain  `ratchet` · `prekey` · `senderKeys` · `messages`.
 * @returns       32B 파생 키. Caller 가 · SQLCipher open 후 · zeroize.
 */
export function deriveVaultKey(kSeal: Uint8Array, domain: KSealVaultDomain): Uint8Array {
  if (kSeal.length !== K_SEAL_LEN) {
    throw new Error(`deriveVaultKey: kSeal must be ${K_SEAL_LEN}B, got ${kSeal.length}`);
  }
  const info = K_SEAL_VAULT_INFO[domain];
  const derived = hkdfSha256(kSeal, ZERO_SALT_32, info, DERIVED_KEY_LEN);
  if (derived.length !== DERIVED_KEY_LEN) {
    // hkdfSha256 이 · 요청 길이 · 정확 반환 · 이 브랜치는 · defensively.
    throw new Error(
      `deriveVaultKey: derived key length ${derived.length}, expected ${DERIVED_KEY_LEN}`,
    );
  }
  return derived;
}

/**
 * 모든 도메인의 · 파생 키를 · 한꺼번에 · 반환. Bootstrap 시 · 편의.
 *
 * 각 값은 · 32B · Caller 는 · 사용 후 · 반드시 · zeroize.
 */
export interface VaultKeys {
  ratchet: Uint8Array;
  prekey: Uint8Array;
  senderKeys: Uint8Array;
  messages: Uint8Array;
}

export function deriveAllVaultKeys(kSeal: Uint8Array): VaultKeys {
  return {
    ratchet: deriveVaultKey(kSeal, 'ratchet'),
    prekey: deriveVaultKey(kSeal, 'prekey'),
    senderKeys: deriveVaultKey(kSeal, 'senderKeys'),
    messages: deriveVaultKey(kSeal, 'messages'),
  };
}

/**
 * VaultKeys · zeroize 헬퍼. 로그아웃 · 모듈 분리 · 세션 종료 시 · 호출.
 */
export function zeroizeVaultKeys(keys: VaultKeys): void {
  keys.ratchet.fill(0);
  keys.prekey.fill(0);
  keys.senderKeys.fill(0);
  keys.messages.fill(0);
}
