/**
 * HKDF-SHA256 골든 벡터 · RFC 5869 §A.1, §A.2, §A.3 (PROTOCOL_SPEC § 2.2 · § 2.3).
 *
 * RFC 5869 (https://www.rfc-editor.org/rfc/rfc5869) SHA-256 변형만 검증.
 * A.1 · Basic test case with SHA-256
 * A.2 · Test with SHA-256 and longer inputs/outputs
 * A.3 · Test with SHA-256 and zero-length salt/info
 *
 * 주의 · 우리 `hkdfSha256(ikm, salt, info, length)` 는 `info` 를 `string | Uint8Array` 로 받음.
 * RFC 5869 벡터의 `info` 는 raw bytes 이므로 · Uint8Array 오버로드로 전달.
 */

import { hkdfSha256 } from '@/crypto/normal/primitives';

/** hex 문자열 → Uint8Array */
function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Uint8Array → hex 문자열 (소문자) */
function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

describe('HKDF-SHA256 · RFC 5869 골든 벡터', () => {
  // ---------------------------------------------------------------------------
  // RFC 5869 §A.1 · Test Case 1 · Basic test case with SHA-256
  // ---------------------------------------------------------------------------
  it('§A.1 · Basic test case with SHA-256 · L=42', () => {
    const IKM = hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
    const salt = hex('000102030405060708090a0b0c');
    const info = hex('f0f1f2f3f4f5f6f7f8f9');
    const L = 42;
    // Expected OKM (42 octets)
    const expectedOkm =
      '3cb25f25faacd57a90434f64d0362f2a' +
      '2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
      '34007208d5b887185865';

    const okm = hkdfSha256(IKM, salt, info, L);
    expect(okm.length).toBe(L);
    expect(toHex(okm)).toBe(expectedOkm);
  });

  // ---------------------------------------------------------------------------
  // RFC 5869 §A.2 · Test Case 2 · Test with SHA-256 and longer inputs/outputs
  // ---------------------------------------------------------------------------
  it('§A.2 · SHA-256 with longer inputs/outputs · L=82', () => {
    const IKM = hex(
      '000102030405060708090a0b0c0d0e0f' +
        '101112131415161718191a1b1c1d1e1f' +
        '202122232425262728292a2b2c2d2e2f' +
        '303132333435363738393a3b3c3d3e3f' +
        '404142434445464748494a4b4c4d4e4f',
    );
    const salt = hex(
      '606162636465666768696a6b6c6d6e6f' +
        '707172737475767778797a7b7c7d7e7f' +
        '808182838485868788898a8b8c8d8e8f' +
        '909192939495969798999a9b9c9d9e9f' +
        'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf',
    );
    const info = hex(
      'b0b1b2b3b4b5b6b7b8b9babbbcbdbebf' +
        'c0c1c2c3c4c5c6c7c8c9cacbcccdcecf' +
        'd0d1d2d3d4d5d6d7d8d9dadbdcdddedf' +
        'e0e1e2e3e4e5e6e7e8e9eaebecedeeef' +
        'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff',
    );
    const L = 82;
    // Expected OKM (82 octets)
    const expectedOkm =
      'b11e398dc80327a1c8e7f78c596a4934' +
      '4f012eda2d4efad8a050cc4c19afa97c' +
      '59045a99cac7827271cb41c65e590e09' +
      'da3275600c2f09b8367793a9aca3db71' +
      'cc30c58179ec3e87c14c01d5c1f3434f' +
      '1d87';

    const okm = hkdfSha256(IKM, salt, info, L);
    expect(okm.length).toBe(L);
    expect(toHex(okm)).toBe(expectedOkm);
  });

  // ---------------------------------------------------------------------------
  // RFC 5869 §A.3 · Test Case 3 · SHA-256 with zero-length salt/info
  // ---------------------------------------------------------------------------
  it('§A.3 · SHA-256 with zero-length salt/info · L=42', () => {
    const IKM = hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
    // salt · not provided (RFC 상 default = HashLen 개의 0x00)
    // 하지만 벡터 스펙 상 · salt = "" (빈 배열) 이므로 · noble 은 내부 default 처리.
    // RFC 5869 §2.2 · "if not provided, it is set to a string of HashLen zeros"
    // 따라서 salt = new Uint8Array(0) 이 정확한 벡터 입력.
    const salt = new Uint8Array(0);
    const info = new Uint8Array(0);
    const L = 42;
    const expectedOkm =
      '8da4e775a563c18f715f802a063c5a31' +
      'b8a11f5c5ee1879ec3454e5f3c738d2d' +
      '9d201395faa4b61a96c8';

    const okm = hkdfSha256(IKM, salt, info, L);
    expect(okm.length).toBe(L);
    expect(toHex(okm)).toBe(expectedOkm);
  });

  // ---------------------------------------------------------------------------
  // 추가 · info string 오버로드 도메인 분리 · smoke-level 재확인
  // ---------------------------------------------------------------------------
  it('info string vs Uint8Array · 같은 UTF-8 바이트면 · 같은 결과', () => {
    const ikm = new Uint8Array(32).fill(0x0b);
    const salt = new Uint8Array(32);
    const infoStr = 'binu-e2ee-msg-v1';
    const infoBytes = new TextEncoder().encode(infoStr);
    const a = hkdfSha256(ikm, salt, infoStr, 32);
    const b = hkdfSha256(ikm, salt, infoBytes, 32);
    expect(toHex(a)).toBe(toHex(b));
  });
});
