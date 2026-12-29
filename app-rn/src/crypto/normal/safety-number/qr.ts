/**
 * Safety Number QR payload · PROTOCOL_SPEC § 9.2
 *
 * ```
 * qr_payload = base64(identityPubA || identityPubB)   // 사전순 정렬
 * ```
 *
 * 실제 QR 이미지 생성은 UI 계층 (`react-native-qrcode-svg`). 여기서는 payload
 * 바이트/문자열만 만들어 넘긴다.
 *
 * ⚠️ 두 pub 을 사전순 정렬 · Alice/Bob 어느 쪽이 인코딩해도 동일 payload 생성 →
 *    스캔 · 검증 로직이 대칭적.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

/** identity_pub raw 길이 · x25519 32B */
const PUB_LEN = 32;
/** QR payload 총 길이 · 32 + 32 = 64B */
export const QR_PAYLOAD_BYTES = PUB_LEN * 2;

/**
 * 두 identity_pub 을 QR payload (base64) 로 인코딩.
 *
 * 사전순 정렬 후 concat · base64 → Alice · Bob 어느 쪽에서 생성해도 동일 문자열.
 *
 * @param myIdentityPub    32B x25519 identity_pub · 이 단말
 * @param theirIdentityPub 32B x25519 identity_pub · 상대 단말
 * @returns base64 문자열 · 64B 원본 · 88자 (padding 포함)
 * @throws Error · 입력이 32B 가 아닐 때
 */
export function computeQrPayload(myIdentityPub: Uint8Array, theirIdentityPub: Uint8Array): string {
  assertPubLen(myIdentityPub, 'myIdentityPub');
  assertPubLen(theirIdentityPub, 'theirIdentityPub');

  const [a, b] =
    compareBytes(myIdentityPub, theirIdentityPub) <= 0
      ? [myIdentityPub, theirIdentityPub]
      : [theirIdentityPub, myIdentityPub];

  const combined = new Uint8Array(QR_PAYLOAD_BYTES);
  combined.set(a, 0);
  combined.set(b, PUB_LEN);

  return toBase64(combined);
}

/**
 * 스캔한 QR payload 를 검증.
 *
 * 상대(또는 나 자신)가 만든 QR 을 스캔한 뒤 · 내가 알고 있는 두 identity_pub 과
 * 비교 · 동일한지 확인. base64 디코드 실패, 길이 불일치, 바이트 불일치 등은
 * 모두 `false` 반환 · throw 하지 않음 (사용자 스캔 실패는 예외가 아니라 결과).
 *
 * @param scanned  스캔한 base64 문자열
 * @param expected 내가 알고 있는 나 · 상대 identity_pub 쌍
 * @returns 스캔한 값이 · expected 를 사전순 정렬해 만든 payload 와 동일한가
 */
export function verifyQrPayload(
  scanned: string,
  expected: {
    myIdentityPub: Uint8Array;
    theirIdentityPub: Uint8Array;
  },
): boolean {
  let scannedBytes: Uint8Array;
  try {
    scannedBytes = fromBase64(scanned);
  } catch {
    return false;
  }
  if (scannedBytes.length !== QR_PAYLOAD_BYTES) {
    return false;
  }

  let expectedPayload: string;
  try {
    expectedPayload = computeQrPayload(expected.myIdentityPub, expected.theirIdentityPub);
  } catch {
    return false;
  }

  // string 비교 (canonical base64 · 우리 codec 은 결정적)
  return scanned === expectedPayload;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function assertPubLen(pub: Uint8Array, name: string): void {
  if (!(pub instanceof Uint8Array)) {
    throw new Error(`safety-number qr: ${name} must be Uint8Array`);
  }
  if (pub.length !== PUB_LEN) {
    throw new Error(`safety-number qr: ${name} must be ${PUB_LEN}B, got ${pub.length}B`);
  }
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}
