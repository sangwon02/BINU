/**
 * Safety Number · Signal 규격 · SHA-512 5200 반복 (PROTOCOL_SPEC § 9)
 *
 * fingerprint 각자 대칭 계산 · 사전순 정렬 · 60자리 base10 인코딩.
 * Signal 공식 fingerprint 골든 벡터 · CI 게이트 (M6).
 *
 * ---------------------------------------------------------------------------
 * ▶ Option A vs B · 32B raw pub 사용 (Option A · 채택)
 * ---------------------------------------------------------------------------
 * libsignal-service-java `NumericFingerprintGenerator` 는 `IdentityKey.serialize()`
 * 결과 (`0x05 || 32B pub` · 33B) 를 그대로 넣는다. 우리는 32B raw x25519 pub 을
 * 그대로 넣는다 (Option A). 이유:
 *   • Signal wire 호환이 목표가 아님 (MITM 방어용 로컬 fingerprint)
 *   • 32B 자체가 유일하므로 fingerprint 유일성 · 충돌 저항은 동일
 *   • 나중에 libsignal 호환이 필요하면 · 아래 `identityToUnstable(pub)` 한 줄
 *     추가로 Option B (`0x05 || pub`) 전환 가능
 * ---------------------------------------------------------------------------
 * ▶ Signal 원본과의 차이 · initial hash 에 stableIdentifier 사용
 * ---------------------------------------------------------------------------
 * Signal 원본 (libsignal) 은 `hash = version || identityKey || stableIdentifier` 로
 * 시작하고 (stableIdentifier = phone number/UUID · unstableIdentifier = identityKey),
 * 우리는 stableIdentifier 가 별도로 없으므로 · PROTOCOL_SPEC § 9.1 이 정의한 변형:
 *   `initial = version || my_pub || their_pub`
 * 을 그대로 채택했다. 이후 loop `hash = SHA512(hash || my_pub)` 는 Signal 과 동일.
 * ---------------------------------------------------------------------------
 */

import { sha512 } from '../primitives';

/** SHA-512 반복 횟수 · Signal 표준 = 5200 (§ 9.1) */
export const SAFETY_NUMBER_ITERATIONS = 5200;
/** 각 side fingerprint truncate 길이 · 30B (§ 9.1) */
export const SAFETY_NUMBER_FINGERPRINT_LEN = 30;
/** 최종 Safety Number 자릿수 · 30B + 30B = 60B → 12 블록 × 5자리 = 60자리 */
export const SAFETY_NUMBER_DIGITS = 60;
/** identity_pub raw 길이 · x25519 32B */
export const SAFETY_NUMBER_PUB_LEN = 32;
/** Signal FINGERPRINT_VERSION = 0 · big-endian shortToByteArray → 0x00 0x00 */
const VERSION_PREFIX = new Uint8Array([0x00, 0x00]);

/**
 * 단방향 fingerprint 계산 · SHA-512 5200 반복.
 *
 * PROTOCOL_SPEC § 9.1 변형:
 *   initial = 0x00 0x00 || myPub || theirPub          // 2 + 32 + 32 = 66B
 *   loop:     hash = SHA512(hash || myPub)  × 5200
 *   return    hash[:30]
 *
 * 대칭 파트너 fingerprint 는 · myPub · theirPub 을 교환해 재계산.
 *
 * @param myPub    32B x25519 identity_pub · 이 fingerprint 의 "주인" 측 키
 * @param theirPub 32B x25519 identity_pub · 상대 측 키 (initial 에만 사용)
 * @returns 30B fingerprint
 * @throws Error · 입력이 32B 가 아닐 때
 */
export function computeFingerprint(myPub: Uint8Array, theirPub: Uint8Array): Uint8Array {
  assertPubLen(myPub, 'myPub');
  assertPubLen(theirPub, 'theirPub');

  // Initial: version(2B) || myPub(32B) || theirPub(32B) = 66B
  let hash: Uint8Array = concat3(VERSION_PREFIX, myPub, theirPub);

  // 5200 iterations: hash = SHA-512(hash || myPub)
  for (let i = 0; i < SAFETY_NUMBER_ITERATIONS; i++) {
    hash = sha512(concat(hash, myPub));
  }

  return hash.slice(0, SAFETY_NUMBER_FINGERPRINT_LEN);
}

/**
 * A · B 두 유저의 Safety Number 계산.
 *
 * Alice · Bob 각자 이 함수를 호출해도 · 결과는 동일 (사전순 정렬로 대칭 보장).
 *
 * @param myIdentityPub    32B x25519 identity_pub · 이 단말
 * @param theirIdentityPub 32B x25519 identity_pub · 상대 단말
 * @returns 60자리 숫자 문자열 · 5자리 × 12 블록 · 공백 구분
 *          (예: "12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890")
 * @throws Error · 입력이 32B 가 아닐 때
 */
export function computeSafetyNumber(
  myIdentityPub: Uint8Array,
  theirIdentityPub: Uint8Array,
): string {
  assertPubLen(myIdentityPub, 'myIdentityPub');
  assertPubLen(theirIdentityPub, 'theirIdentityPub');

  const fpMine = computeFingerprint(myIdentityPub, theirIdentityPub);
  const fpTheirs = computeFingerprint(theirIdentityPub, myIdentityPub);

  // 사전순 정렬 · Alice · Bob 어느 쪽에서 호출해도 동일 결과 보장
  const [a, b] = compareBytes(fpMine, fpTheirs) <= 0 ? [fpMine, fpTheirs] : [fpTheirs, fpMine];
  const combined = concat(a, b); // 60B

  return encodeBase10Blocks(combined);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function assertPubLen(pub: Uint8Array, name: string): void {
  if (!(pub instanceof Uint8Array)) {
    throw new Error(`safety-number: ${name} must be Uint8Array`);
  }
  if (pub.length !== SAFETY_NUMBER_PUB_LEN) {
    throw new Error(`safety-number: ${name} must be ${SAFETY_NUMBER_PUB_LEN}B, got ${pub.length}B`);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function concat3(a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length + c.length);
  out.set(a, 0);
  out.set(b, a.length);
  out.set(c, a.length + b.length);
  return out;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * 60B → 60자리 base10 · 5B 청크 × 12 블록 · 공백 구분.
 *
 * Signal `NumericFingerprint.getEncodedChunk()` 알고리즘:
 *   chunk = big-endian uint40(bytes[i..i+5]) % 100000
 *   → 5자리 zero-padded 문자열
 *
 * cf. `libsignal-service-java` · `NumericFingerprintGenerator` · `getEncodedChunk`
 */
function encodeBase10Blocks(bytes: Uint8Array): string {
  const blocks: string[] = [];
  for (let i = 0; i < 60; i += 5) {
    // 5B → uint40 (big-endian)
    let n = 0n;
    for (let j = 0; j < 5; j++) {
      n = (n << 8n) | BigInt(bytes[i + j]);
    }
    // mod 10^5 · 5자리 zero-padded
    const s = (n % 100000n).toString().padStart(5, '0');
    blocks.push(s);
  }
  return blocks.join(' ');
}
