/**
 * AES-256-GCM AEAD 골든 벡터 · NIST SP 800-38D + gcmEncryptExtIV256.rsp
 * (PROTOCOL_SPEC § 2.4).
 *
 * 참조:
 * - NIST SP 800-38D (GCM 명세)
 * - https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/mac/gcmtestvectors.zip
 *   내부 파일 `gcmEncryptExtIV256.rsp` (Keylen=256, IVlen=96)
 *
 * 우리 primitive: `aeadEncrypt(key, nonce, plaintext, aad) → ciphertext || tag(16B)`,
 *                 `aeadDecrypt(...) → plaintext | null` (tag fail 시 null).
 *
 * 각 벡터의 `CT_expected = ciphertext || tag` 로 concat 하여 · 우리 출력과 바이트 완전 일치 검증.
 * · 빈 PT, 빈 AAD, 실데이터, tampering(비트 플립 시 null) 포함.
 *
 * 커버리지:
 *  - PTlen=0, AADlen=0     · 빈 평문 · 빈 AAD (tag-only 봉인)
 *  - PTlen=0, AADlen=128   · 빈 평문 · AAD 검증
 *  - PTlen=128, AADlen=0   · 평문 존재 · AAD 없음
 *  - PTlen=128, AADlen=128 · 평문 + AAD (Signal 실사용 형태)
 */

import { aeadEncrypt, aeadDecrypt } from '@/crypto/normal/primitives';

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * NIST CAVP `gcmEncryptExtIV256.rsp` · Keylen=256, IVlen=96 발췌 벡터.
 * 각 벡터는 · encrypt 결과 = CT || Tag 로 우리 primitive 반환값과 일치.
 * 벡터 원문의 필드 이름: Key, IV, PT, AAD, CT, Tag.
 */
interface GcmVector {
  name: string;
  keyHex: string;
  ivHex: string;
  aadHex: string;
  ptHex: string;
  ctHex: string;
  tagHex: string;
}

const NIST_VECTORS: GcmVector[] = [
  // -------------------------------------------------------------------------
  // [Keylen=256, IVlen=96, PTlen=0, AADlen=0, Taglen=128] · Count = 0
  // (gcmEncryptExtIV256.rsp · 파일 최상단 카운트 0)
  // -------------------------------------------------------------------------
  {
    name: 'PTlen=0, AADlen=0 · Count=0',
    keyHex: 'b52c505a37d78eda5dd34f20c22540ea1b58963cf8e5bf8ffa85f9f2492505b4',
    ivHex: '516c33929df5a3284ff463d7',
    aadHex: '',
    ptHex: '',
    ctHex: '',
    tagHex: 'bdc1ac884d332457a1d2664f168c76f0',
  },
  // -------------------------------------------------------------------------
  // [Keylen=256, IVlen=96, PTlen=0, AADlen=128, Taglen=128] · Count = 0
  // -------------------------------------------------------------------------
  {
    name: 'PTlen=0, AADlen=128 · Count=0',
    keyHex: '78dc4e0aaf52d935c3c01eea57428f00ca1fd475f5da86a49c8dd73d68c8e223',
    ivHex: 'd79cf22d504cc793c3fb6c8a',
    aadHex: 'b96baa8c1c75a671bfb2d08d06be5f36',
    ptHex: '',
    ctHex: '',
    tagHex: '3e5d486aa2e30b22e040b85723a06e76',
  },
  // -------------------------------------------------------------------------
  // [Keylen=256, IVlen=96, PTlen=128, AADlen=0, Taglen=128] · Count = 0
  // -------------------------------------------------------------------------
  {
    name: 'PTlen=128, AADlen=0 · Count=0',
    keyHex: '31bdadd96698c204aa9ce1448ea94ae1fb4a9a0b3c9d773b51bb1822666b8f22',
    ivHex: '0d18e06c7c725ac9e362e1ce',
    aadHex: '',
    ptHex: '2db5168e932556f8089a0622981d017d',
    ctHex: 'fa4362189661d163fcd6a56d8bf0405a',
    tagHex: 'd636ac1bbedd5cc3ee727dc2ab4a9489',
  },
  // -------------------------------------------------------------------------
  // [Keylen=256, IVlen=96, PTlen=128, AADlen=128, Taglen=128] · Count = 0
  // -------------------------------------------------------------------------
  {
    name: 'PTlen=128, AADlen=128 · Count=0',
    keyHex: '92e11dcdaa866f5ce790fd24501f92509aacf4cb8b1339d50c9c1240935dd08b',
    ivHex: 'ac93a1a6145299bde902f21a',
    aadHex: '1e0889016f67601c8ebea4943bc23ad6',
    ptHex: '2d71bcfa914e4ac045b2aa60955fad24',
    ctHex: '8995ae2e6df3dbf96fac7b7137bae67f',
    tagHex: 'eca5aa77d51d4a0a14d9c51e1da474ab',
  },
];

describe('AES-256-GCM · NIST 골든 벡터 · gcmEncryptExtIV256.rsp', () => {
  describe.each(NIST_VECTORS)('$name', (v) => {
    const key = hex(v.keyHex);
    const nonce = hex(v.ivHex);
    const aad = hex(v.aadHex);
    const plaintext = hex(v.ptHex);
    const expectedCt = hex(v.ctHex);
    const expectedTag = hex(v.tagHex);
    const expectedOutput = concat(expectedCt, expectedTag);

    it('encrypt · ciphertext || tag 벡터 일치', () => {
      const out = aeadEncrypt(key, nonce, plaintext, aad);
      expect(toHex(out)).toBe(toHex(expectedOutput));
    });

    it('decrypt · plaintext 복원', () => {
      const pt = aeadDecrypt(key, nonce, expectedOutput, aad);
      expect(pt).not.toBeNull();
      expect(toHex(pt!)).toBe(v.ptHex.toLowerCase());
    });

    it('tampering · ciphertext/tag 비트 플립 · null', () => {
      if (expectedOutput.length === 0) {
        // PT=0, AAD=0 시 · CT 는 비어있음 → tag 만 변조
        const tampered = new Uint8Array(expectedTag);
        tampered[0] ^= 0x01;
        expect(aeadDecrypt(key, nonce, tampered, aad)).toBeNull();
        return;
      }
      const tampered = new Uint8Array(expectedOutput);
      tampered[0] ^= 0x01; // ciphertext 앞바이트 1 비트 플립
      expect(aeadDecrypt(key, nonce, tampered, aad)).toBeNull();

      const tamperedTag = new Uint8Array(expectedOutput);
      tamperedTag[tamperedTag.length - 1] ^= 0x80; // tag 뒷바이트 플립
      expect(aeadDecrypt(key, nonce, tamperedTag, aad)).toBeNull();
    });

    it('tampering · AAD 변조 시 · null', () => {
      if (aad.length === 0) {
        // AAD 가 원래 없음 · non-empty AAD 로 검증 시도 → null
        if (expectedOutput.length === 0) return;
        const wrongAad = new Uint8Array([0xff]);
        expect(aeadDecrypt(key, nonce, expectedOutput, wrongAad)).toBeNull();
        return;
      }
      const tamperedAad = new Uint8Array(aad);
      tamperedAad[0] ^= 0x01;
      expect(aeadDecrypt(key, nonce, expectedOutput, tamperedAad)).toBeNull();
    });
  });

  it('출력 = ciphertext(N) || tag(16) · 길이 계약', () => {
    const key = new Uint8Array(32).fill(0x11);
    const nonce = new Uint8Array(12).fill(0x22);
    const pt = new Uint8Array([1, 2, 3, 4, 5]);
    const out = aeadEncrypt(key, nonce, pt);
    expect(out.length).toBe(pt.length + 16);
  });
});
