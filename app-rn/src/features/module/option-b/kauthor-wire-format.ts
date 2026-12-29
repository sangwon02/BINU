/**
 * K_author 원거리 delivery · **바이트 포맷 정본 (앱 측)**.
 *
 * 정본 상대: `firmware_optb/src/k_author.c`.
 * 대응 심볼: `HKDF_INFO_KAUTHOR_BASE` / `kauthor_build_hkdf_info` /
 * `kauthor_build_aad` / `kauthor_build_sig_msg` / `kauthor_aes_gcm_{encrypt,decrypt}`.
 *
 * 여기 있는 상수·헬퍼는 실모듈(nRF52840)과 **바이트 단위로 일치**해야 한다. 한
 * 바이트만 어긋나도 session_key 가 갈려 `kauthorAccept` 이 AES-GCM 태그 실패로
 * 떨어지고, 그 결과 실기기↔에뮬 사이 비밀 1:1 이 **양방향 모두** 성립하지 않는다.
 *
 * ## ⚠️ 2026-08-09 · off-by-one 회귀 (해결됨)
 *
 * 펌웨어는 HKDF info base 를 **27B** 로 복사한다:
 *
 * ```c
 * #define HKDF_INFO_KAUTHOR_BASE     "binu_ob_kauthor_peer_v2___"   // 26 chars
 * #define HKDF_INFO_KAUTHOR_BASE_LEN 27                             // sizeof(literal)
 * memcpy(out, HKDF_INFO_KAUTHOR_BASE, HKDF_INFO_KAUTHOR_BASE_LEN);  // 26자 + 종단 NUL
 * ```
 *
 * 즉 C 문자열 리터럴의 **종단 `0x00` 이 info 에 포함**되어 `info[26] === 0x00`,
 * 전체 길이는 `27 + 16 = 43B` 다. v1 태그(`"binu_ob_kauthor_delivery_v1"`)는 정확히
 * 27글자여서 NUL 이 안 들어갔는데, 2026-08-03 v2 개명 때 문자열만 26글자로 바뀌고
 * `_LEN 27` 이 그대로 남아 **의미가 뒤집혔다**. 앱 mock 은 26B 만 넣어 42B info 를
 * 만들었고(= `info[26]` 이 `nonce[0]`), 그래서 두 기기의 session_key 가 달랐다.
 *
 * **펌웨어가 정본이다** (실기기에 이미 플래시됨 · 문서 `docs/PHASE2_GOLDEN_VECTORS.md`
 * 가 선언한 43B 레이아웃도 펌웨어 쪽과 같다). 따라서 앱이 43B 에 맞춘다.
 *
 * 재발 방지: base 를 "글자 수" 로 두지 않고 **종단 NUL 을 담은 27B 배열**로 명시하고,
 * `__tests__/features/module/option-b/kauthor-golden-vectors.test.ts` 가 고정 벡터로
 * 바이트를 못박는다.
 */

import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';

import { sha256 } from '@/crypto/normal/primitives/hash';

/** firmware: `HKDF_INFO_KAUTHOR_BASE` 의 C 문자열 26글자 (종단 NUL 제외). */
export const KAUTHOR_HKDF_INFO_BASE_TEXT = 'binu_ob_kauthor_peer_v2___';

/**
 * firmware `memcpy(out, HKDF_INFO_KAUTHOR_BASE, 27)` 가 실제로 복사하는 27B.
 *
 * = ASCII 26글자 ‖ `0x00` (C 문자열 종단자). 마지막 바이트를 **명시적으로** 0 으로
 * 두는 게 핵심이다 — `TextEncoder().encode(...)` 만 쓰면 26B 라 펌웨어와 어긋난다.
 */
export const KAUTHOR_HKDF_INFO_BASE: Uint8Array = (() => {
  const text = new TextEncoder().encode(KAUTHOR_HKDF_INFO_BASE_TEXT);
  // 펌웨어 `HKDF_INFO_KAUTHOR_BASE_LEN` 과 같은 값 · sizeof(리터럴) = 글자수 + 1.
  const out = new Uint8Array(text.length + 1);
  out.set(text, 0);
  out[text.length] = 0x00;
  return out;
})();

/** firmware `HKDF_INFO_KAUTHOR_BASE_LEN` = 27. */
export const KAUTHOR_HKDF_INFO_BASE_LEN = KAUTHOR_HKDF_INFO_BASE.length;

/** firmware `kauthor_build_hkdf_info` 의 out 크기 = 27 + 16 = 43. */
export const KAUTHOR_HKDF_INFO_LEN = KAUTHOR_HKDF_INFO_BASE_LEN + 16;

/** firmware: `static const uint8_t zero_salt[32] = {0}`. */
export const KAUTHOR_HKDF_SALT = new Uint8Array(32);

/**
 * firmware: `static const uint8_t zero_nonce[12] = {0}`.
 *
 * session_key 가 교환마다 새로 파생되므로(ephemeral ECDH + 랜덤 nonce) 고정 IV 재사용
 * 위험이 없다.
 */
export const KAUTHOR_GCM_NONCE = new Uint8Array(12);

/** firmware `BINU_OB_PEER_ID_HASH_LEN` · peer_id_hash = SHA-256(peer_user_id) · 32B. */
export const PEER_ID_HASH_LEN = 32;

/** firmware `KAUTHOR_AAD_LEN` = peer_id_hash(32) + ts(8) = 40B 고정 · length prefix 없음. */
export const KAUTHOR_AAD_LEN = PEER_ID_HASH_LEN + 8;

/** firmware `kauthor_build_sig_msg` out 크기 = 32+32+16+8 = 88B. */
export const KAUTHOR_SIG_MSG_LEN = 88;

/** uint64 LE 8B. firmware 는 `(ts >> (8*i)) & 0xFF` 로 쓴다. */
export function u64le(value: number): Uint8Array {
  const out = new Uint8Array(8);
  let v = BigInt(Math.trunc(value));
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * peer_user_id (UTF-8) 를 · firmware 규약대로 · SHA-256 해시 · 32B 로 정규화.
 *
 * 펌웨어 NVS 는 peer 슬롯 키로 이 hash 를 쓰고 · AAD 에도 그대로 들어간다.
 */
export function hashPeerId(peerUserId: string): Uint8Array {
  return sha256(new TextEncoder().encode(peerUserId));
}

/** firmware `kauthor_build_hkdf_info`: base(27, 종단 NUL 포함) || nonce(16) = 43B. */
export function kauthorHkdfInfo(nonce: Uint8Array): Uint8Array {
  const out = new Uint8Array(KAUTHOR_HKDF_INFO_LEN);
  out.set(KAUTHOR_HKDF_INFO_BASE, 0);
  out.set(nonce.subarray(0, 16), KAUTHOR_HKDF_INFO_BASE_LEN);
  return out;
}

/**
 * firmware `kauthor_build_aad` (P2-CD Step 7 이후):
 * peer_id_hash(32) || timestamp(8B LE) = 40B 고정 · length prefix 없음.
 */
export function kauthorAad(peerUserId: string, timestamp: number): Uint8Array {
  const out = new Uint8Array(KAUTHOR_AAD_LEN);
  out.set(hashPeerId(peerUserId), 0);
  out.set(u64le(timestamp), PEER_ID_HASH_LEN);
  return out;
}

/** firmware `kauthor_build_sig_msg`: E_A_pub(32) || E_R_pub(32) || nonce(16) || ts(8 LE) = 88B. */
export function kauthorSigMsg(
  eAPub: Uint8Array,
  eRPub: Uint8Array,
  nonce: Uint8Array,
  timestamp: number,
): Uint8Array {
  const out = new Uint8Array(KAUTHOR_SIG_MSG_LEN);
  out.set(eAPub.subarray(0, 32), 0);
  out.set(eRPub.subarray(0, 32), 32);
  out.set(nonce.subarray(0, 16), 64);
  out.set(u64le(timestamp), 80);
  return out;
}

/**
 * ECDH(X25519) → HKDF-SHA256 → 32B session key.
 *
 * firmware: `kauthor_x25519_ecdh` (PSA_ALG_ECDH · Montgomery 255) →
 * `kauthor_hkdf_sha256` (ikm=shared(32) · salt=zero(32) · info=43B · L=32).
 */
export function kauthorSessionKey(
  ownEphemeralPriv: Uint8Array,
  peerEphemeralPub: Uint8Array,
  nonce: Uint8Array,
): Uint8Array {
  const shared = x25519.getSharedSecret(ownEphemeralPriv, peerEphemeralPub);
  return hkdf(nobleSha256, shared, KAUTHOR_HKDF_SALT, kauthorHkdfInfo(nonce), 32);
}

/** firmware `kauthor_verify_sig`: Ed25519 PureEdDSA · 64B. */
export function kauthorVerifySig(
  signature: Uint8Array,
  sigMsg: Uint8Array,
  authorIkPub: Uint8Array,
): boolean {
  try {
    return ed25519.verify(signature, sigMsg, authorIkPub);
  } catch {
    return false;
  }
}
