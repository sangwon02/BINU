/**
 * Envelope Padding · Signal 규격 (PROTOCOL_SPEC § 2.4a)
 *
 * plaintext 를 160 바이트 배수로 padding · 트래픽 분석 저항 (T-META-2).
 * 형식: plaintext || 0x80 || 0x00 × N (다음 160 배수까지)
 *
 * ⚠️ InvalidPadding 은 fail-closed · 부분 처리 금지.
 */

export const PADDING_MULTIPLE = 160;
const TERMINATOR = 0x80;

/**
 * plaintext 를 다음 160 배수까지 padding.
 * @param plaintext 원본 바이트
 * @returns padded bytes (길이는 160 배수)
 */
export function padPlaintext(plaintext: Uint8Array): Uint8Array {
  const withTerm = plaintext.length + 1; // + 1 for 0x80 terminator
  const padLen = (PADDING_MULTIPLE - (withTerm % PADDING_MULTIPLE)) % PADDING_MULTIPLE;
  const totalLen = withTerm + padLen;

  const padded = new Uint8Array(totalLen);
  padded.set(plaintext, 0);
  padded[plaintext.length] = TERMINATOR;
  // 나머지는 이미 0x00 (Uint8Array 기본값)

  return padded;
}

/**
 * padded bytes 에서 원본 plaintext 복원.
 * @param padded padPlaintext 결과
 * @returns 원본 plaintext
 * @throws {Error} InvalidPadding · terminator 못 찾으면
 */
export function unpadPlaintext(padded: Uint8Array): Uint8Array {
  if (padded.length === 0) {
    throw new Error('InvalidPadding: empty input');
  }
  if (padded.length % PADDING_MULTIPLE !== 0) {
    throw new Error(`InvalidPadding: length ${padded.length} not multiple of ${PADDING_MULTIPLE}`);
  }

  // 뒤에서부터 · 0x00 skip · 첫 non-zero 는 0x80 이어야 함
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0x00) {
    i -= 1;
  }
  if (i < 0 || padded[i] !== TERMINATOR) {
    throw new Error('InvalidPadding: terminator not found');
  }
  return padded.slice(0, i);
}
