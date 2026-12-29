/**
 * Media padding · 250B bucket 방식 (PROTOCOL_SPEC § 11.2)
 *
 * ⚠️ 텍스트 envelope 의 160B 배수 padding(§ 2.4a `padding/padding.ts`)과는 별도.
 *    미디어는 파일 크기가 크므로 · 더 큰 bucket 으로 · size-hiding.
 *
 * 형식:
 *   padMedia(file) = file || 0x80 || 0x00 × N
 *   where N 은 · 다음 250B 배수까지의 padding 크기.
 *
 * 결정: 250B fixed bucket
 *   - Signal 은 1.05^n 지수 성장 · exact bucket · size 유출 최소화.
 *   - Phase 1 은 · § 11.2 의 예시(250B bucket) 를 그대로 채용 · 단순·검증 용이.
 *   - Trade-off: 큰 파일 (예: 100MB) 도 · 최대 249B (< 0.0003%) padding overhead 만.
 *   - 향후 · 1.05^n 로 강화 시 · padMedia/unpadMedia 만 교체 · wire 호환 유지.
 *
 * ⚠️ InvalidPadding 은 fail-closed · 부분 처리 금지.
 */

/** Media bucket size · § 11.2. */
export const MEDIA_BUCKET = 250;

const TERMINATOR = 0x80;

/**
 * 파일 바이트를 · 다음 250B 배수까지 padding.
 *
 * @param bytes 원본 파일 바이트
 * @returns padded bytes (길이는 250B 배수)
 */
export function padMedia(bytes: Uint8Array): Uint8Array {
  const withTerm = bytes.length + 1; // + 1 for 0x80 terminator
  const padLen = (MEDIA_BUCKET - (withTerm % MEDIA_BUCKET)) % MEDIA_BUCKET;
  const totalLen = withTerm + padLen;

  const out = new Uint8Array(totalLen);
  out.set(bytes, 0);
  out[bytes.length] = TERMINATOR;
  // 나머지는 이미 0x00 (Uint8Array 기본값)

  return out;
}

/**
 * padded 바이트에서 원본 파일 바이트 복원.
 *
 * @param padded padMedia 결과
 * @returns 원본 파일 바이트
 * @throws {Error} MediaInvalidPadding · terminator 못 찾거나 길이 위반
 */
export function unpadMedia(padded: Uint8Array): Uint8Array {
  if (padded.length === 0) {
    throw new Error('MediaInvalidPadding: empty input');
  }
  if (padded.length % MEDIA_BUCKET !== 0) {
    throw new Error(`MediaInvalidPadding: length ${padded.length} not multiple of ${MEDIA_BUCKET}`);
  }

  // 뒤에서부터 · 0x00 skip · 첫 non-zero 는 0x80 이어야 함.
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0x00) {
    i -= 1;
  }
  if (i < 0 || padded[i] !== TERMINATOR) {
    throw new Error('MediaInvalidPadding: terminator not found');
  }
  return padded.slice(0, i);
}
