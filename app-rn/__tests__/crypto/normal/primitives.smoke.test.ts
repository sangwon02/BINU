/**
 * Primitive smoke tests · @noble 어댑터 · Phase 1 (PROTOCOL_SPEC § 2)
 *
 * 각 primitive 가 · 규격대로 · 결정적 · 대칭 동작 확인.
 * 정식 골든 벡터 (RFC 5869 · RFC 7748 · RFC 8032) 는 M2 에서 확장.
 */

import {
  hkdfSha256,
  ZERO_SALT_32,
  aeadEncrypt,
  aeadDecrypt,
  x25519GenerateKeyPair,
  x25519Dh,
  ed25519GenerateKeyPair,
  ed25519Sign,
  ed25519Verify,
  ed25519PubToX25519,
  ed25519PrivToX25519,
  sha256,
  sha512,
  randomBytes,
  zeroize,
} from '@/crypto/normal/primitives';

describe('primitives · @noble 어댑터 smoke', () => {
  describe('random', () => {
    it('randomBytes(32) · 매번 다름 · 32B', () => {
      const a = randomBytes(32);
      const b = randomBytes(32);
      expect(a.length).toBe(32);
      expect(b.length).toBe(32);
      expect(Array.from(a)).not.toEqual(Array.from(b));
    });

    it('randomBytes(0) · error', () => {
      expect(() => randomBytes(0)).toThrow();
      expect(() => randomBytes(-1)).toThrow();
    });
  });

  describe('hash', () => {
    it('sha256("abc") · known vector', () => {
      const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
      const got = sha256(new TextEncoder().encode('abc'));
      expect(Buffer.from(got).toString('hex')).toBe(expected);
    });

    it('sha512("abc") · known vector', () => {
      const expected =
        'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a' +
        '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f';
      const got = sha512(new TextEncoder().encode('abc'));
      expect(Buffer.from(got).toString('hex')).toBe(expected);
    });
  });

  describe('hkdf', () => {
    it('결정적 · 같은 입력 → 같은 출력', () => {
      const ikm = new Uint8Array(32).fill(0x0b);
      const a = hkdfSha256(ikm, ZERO_SALT_32, 'binu-e2ee-test-v1', 32);
      const b = hkdfSha256(ikm, ZERO_SALT_32, 'binu-e2ee-test-v1', 32);
      expect(Array.from(a)).toEqual(Array.from(b));
      expect(a.length).toBe(32);
    });

    it('info 다르면 · 다른 출력 (도메인 분리)', () => {
      const ikm = new Uint8Array(32).fill(0x0b);
      const a = hkdfSha256(ikm, ZERO_SALT_32, 'binu-e2ee-msg-v1', 32);
      const b = hkdfSha256(ikm, ZERO_SALT_32, 'binu-e2ee-next-v1', 32);
      expect(Array.from(a)).not.toEqual(Array.from(b));
    });
  });

  describe('aead · AES-256-GCM', () => {
    it('encrypt → decrypt · round-trip', () => {
      const key = randomBytes(32);
      const nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode('hello binu e2ee');
      const aad = new TextEncoder().encode('associated-data');

      const ct = aeadEncrypt(key, nonce, plaintext, aad);
      const pt = aeadDecrypt(key, nonce, ct, aad);
      expect(pt).not.toBeNull();
      expect(Array.from(pt!)).toEqual(Array.from(plaintext));
    });

    it('tag verify fail · aad 다르면 · null', () => {
      const key = randomBytes(32);
      const nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode('msg');
      const ct = aeadEncrypt(key, nonce, plaintext, new TextEncoder().encode('aad1'));
      const pt = aeadDecrypt(key, nonce, ct, new TextEncoder().encode('aad2'));
      expect(pt).toBeNull();
    });

    it('tampering · ciphertext 변조 시 · null', () => {
      const key = randomBytes(32);
      const nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode('secret');
      const ct = aeadEncrypt(key, nonce, plaintext);
      ct[0] ^= 0xff; // 1 bit flip
      const pt = aeadDecrypt(key, nonce, ct);
      expect(pt).toBeNull();
    });
  });

  describe('x25519', () => {
    it('DH · Alice · Bob 대칭 · 같은 shared secret', () => {
      const alice = x25519GenerateKeyPair();
      const bob = x25519GenerateKeyPair();
      const sharedA = x25519Dh(alice.priv, bob.pub);
      const sharedB = x25519Dh(bob.priv, alice.pub);
      expect(Array.from(sharedA)).toEqual(Array.from(sharedB));
      expect(sharedA.length).toBe(32);
    });
  });

  describe('ed25519', () => {
    it('sign → verify · 서명 유효', () => {
      const { priv, pub } = ed25519GenerateKeyPair();
      const msg = new TextEncoder().encode('binu identity check');
      const sig = ed25519Sign(priv, msg);
      expect(sig.length).toBe(64);
      expect(ed25519Verify(pub, msg, sig)).toBe(true);
    });

    it('verify · 메시지 변조 시 · false', () => {
      const { priv, pub } = ed25519GenerateKeyPair();
      const msg = new TextEncoder().encode('original');
      const sig = ed25519Sign(priv, msg);
      const tampered = new TextEncoder().encode('tampered');
      expect(ed25519Verify(pub, tampered, sig)).toBe(false);
    });

    it('Ed → X 변환 · X3DH DH 대칭 성립', () => {
      // Alice: Ed25519 identity + Bob X25519 pub → shared
      const aliceEd = ed25519GenerateKeyPair();
      const bobX = x25519GenerateKeyPair();

      const aliceXpriv = ed25519PrivToX25519(aliceEd.priv);
      const aliceXpub = ed25519PubToX25519(aliceEd.pub);

      const sharedA = x25519Dh(aliceXpriv, bobX.pub);
      const sharedB = x25519Dh(bobX.priv, aliceXpub);
      expect(Array.from(sharedA)).toEqual(Array.from(sharedB));
    });
  });

  describe('zeroize', () => {
    it('Uint8Array · .fill(0) 확인', () => {
      const a = new Uint8Array([1, 2, 3, 4]);
      const b = new Uint8Array([5, 6, 7, 8]);
      zeroize(a, b);
      expect(Array.from(a)).toEqual([0, 0, 0, 0]);
      expect(Array.from(b)).toEqual([0, 0, 0, 0]);
    });
  });
});
