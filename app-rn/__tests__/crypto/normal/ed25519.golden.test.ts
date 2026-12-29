/**
 * Ed25519 골든 벡터 · RFC 8032 §7.1 (PROTOCOL_SPEC § 2.1 · § 2.5).
 *
 * 참조: https://www.rfc-editor.org/rfc/rfc8032#section-7.1
 * 테스트 케이스 · TEST 1 (empty msg), TEST 2 (1B), TEST 3 (2B), TEST SHA(abc).
 * 서명 형식 · raw 64B = R (32B) || S (32B) · DER 아님.
 *
 * 우리 primitive:
 *   `ed25519Sign(priv, msg) → 64B sig`
 *   `ed25519Verify(pub, msg, sig) → boolean`
 *   `ed25519PubFromPriv(priv) → 32B pub`
 */

import {
  ed25519Sign,
  ed25519Verify,
  ed25519PubFromPriv,
  ED25519_SIG_LEN,
} from '@/crypto/normal/primitives';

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

interface EdVector {
  name: string;
  section: string;
  privHex: string; // SECRET KEY (32B seed)
  pubHex: string; // PUBLIC KEY
  msgHex: string; // MESSAGE
  sigHex: string; // SIGNATURE (64B · R || S)
}

const VECTORS: EdVector[] = [
  // ---------------------------------------------------------------------------
  // RFC 8032 §7.1 · TEST 1 · Empty message
  // ---------------------------------------------------------------------------
  {
    name: 'TEST 1 · Empty message',
    section: '§7.1',
    privHex: '9d61b19deffd5a60ba844af492ec2cc4' + '4449c5697b326919703bac031cae7f60',
    pubHex: 'd75a980182b10ab7d54bfed3c964073a' + '0ee172f3daa62325af021a68f707511a',
    msgHex: '',
    sigHex:
      'e5564300c360ac729086e2cc806e828a' +
      '84877f1eb8e5d974d873e06522490155' +
      '5fb8821590a33bacc61e39701cf9b46b' +
      'd25bf5f0595bbe24655141438e7a100b',
  },
  // ---------------------------------------------------------------------------
  // RFC 8032 §7.1 · TEST 2 · 1-byte message
  // ---------------------------------------------------------------------------
  {
    name: 'TEST 2 · 1-byte message',
    section: '§7.1',
    privHex: '4ccd089b28ff96da9db6c346ec114e0f' + '5b8a319f35aba624da8cf6ed4fb8a6fb',
    pubHex: '3d4017c3e843895a92b70aa74d1b7ebc' + '9c982ccf2ec4968cc0cd55f12af4660c',
    msgHex: '72',
    sigHex:
      '92a009a9f0d4cab8720e820b5f642540' +
      'a2b27b5416503f8fb3762223ebdb69da' +
      '085ac1e43e15996e458f3613d0f11d8c' +
      '387b2eaeb4302aeeb00d291612bb0c00',
  },
  // ---------------------------------------------------------------------------
  // RFC 8032 §7.1 · TEST 3 · 2-byte message
  // ---------------------------------------------------------------------------
  {
    name: 'TEST 3 · 2-byte message',
    section: '§7.1',
    privHex: 'c5aa8df43f9f837bedb7442f31dcb7b1' + '66d38535076f094b85ce3a2e0b4458f7',
    pubHex: 'fc51cd8e6218a1a38da47ed00230f058' + '0816ed13ba3303ac5deb911548908025',
    msgHex: 'af82',
    sigHex:
      '6291d657deec24024827e69c3abe01a3' +
      '0ce548a284743a445e3680d7db5ac3ac' +
      '18ff9b538d16f290ae67f760984dc659' +
      '4a7c15e9716ed28dc027beceea1ec40a',
  },
  // ---------------------------------------------------------------------------
  // RFC 8032 §7.1 · TEST · SHA(abc) · 64-byte message
  // (RFC 8032 §7.1 마지막 벡터 · msg = SHA-512("abc"))
  // ---------------------------------------------------------------------------
  {
    name: 'TEST · SHA(abc) · 64-byte message',
    section: '§7.1',
    privHex: '833fe62409237b9d62ec77587520911e' + '9a759cec1d19755b7da901b96dca3d42',
    pubHex: 'ec172b93ad5e563bf4932c70e1245034' + 'c35467ef2efd4d64ebf819683467e2bf',
    msgHex:
      'ddaf35a193617abacc417349ae204131' +
      '12e6fa4e89a97ea20a9eeee64b55d39a' +
      '2192992a274fc1a836ba3c23a3feebbd' +
      '454d4423643ce80e2a9ac94fa54ca49f',
    sigHex:
      'dc2a4459e7369633a52b1bf277839a00' +
      '201009a3efbf3ecb69bea2186c26b589' +
      '09351fc9ac90b3ecfdfbc7c66431e030' +
      '3dca179c138ac17ad9bef1177331a704',
  },
];

describe('Ed25519 · RFC 8032 §7.1 골든 벡터', () => {
  describe.each(VECTORS)('$name ($section)', (v) => {
    const priv = hex(v.privHex);
    const pub = hex(v.pubHex);
    const msg = hex(v.msgHex);
    const expectedSig = hex(v.sigHex);

    it('public key · priv → pub 재계산 벡터 일치', () => {
      const derived = ed25519PubFromPriv(priv);
      expect(toHex(derived)).toBe(v.pubHex.toLowerCase().replace(/\s+/g, ''));
    });

    it('sign · 결정적 · 벡터 서명과 바이트 일치 (raw 64B = R || S)', () => {
      const sig = ed25519Sign(priv, msg);
      expect(sig.length).toBe(ED25519_SIG_LEN);
      expect(sig.length).toBe(64);
      expect(toHex(sig)).toBe(v.sigHex.toLowerCase().replace(/\s+/g, ''));
    });

    it('verify · 벡터 서명 valid = true', () => {
      expect(ed25519Verify(pub, msg, expectedSig)).toBe(true);
    });

    it('verify · 메시지 1 바이트 변조 · false', () => {
      if (msg.length === 0) {
        // 빈 메시지는 · 1B 추가로 대체
        const tampered = new Uint8Array([0x01]);
        expect(ed25519Verify(pub, tampered, expectedSig)).toBe(false);
        return;
      }
      const tampered = new Uint8Array(msg);
      tampered[0] ^= 0x01;
      expect(ed25519Verify(pub, tampered, expectedSig)).toBe(false);
    });

    it('verify · 서명 1 비트 플립 · false', () => {
      const tampered = new Uint8Array(expectedSig);
      tampered[0] ^= 0x01;
      expect(ed25519Verify(pub, msg, tampered)).toBe(false);
    });
  });

  it('서명 · 항상 64B raw (r || s) · DER 아님', () => {
    const priv = hex(VECTORS[0].privHex);
    const sig = ed25519Sign(priv, new Uint8Array(0));
    expect(sig.length).toBe(64);
    // DER SEQUENCE 시작 바이트(0x30) 아닐 것 · raw 형식 확인
    // (raw sig 의 첫 바이트는 R 의 최상위 · 임의값이지만 · 0x30 이 우연히 나올 수도.
    //  구조적 확인은 길이 = 64 로 충분 · DER 은 최소 68B+)
    expect(sig.length).not.toBe(0);
  });
});
