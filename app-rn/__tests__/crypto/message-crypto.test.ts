import { hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import { decrypt, decryptToBytes, encrypt, encryptBytes } from '@/crypto/message-crypto';

import vectors from './vectors.json';

const roomKey = hexToBytes(vectors.messageCrypto.key_hex);

/**
 * MessageCrypto: AES-256-GCM with a 12-byte nonce; output is two SEPARATE
 * Base64 NO_WRAP fields (ciphertext_body, body_nonce). Ciphertext is `ct‖tag16`.
 * Golden vectors generated independently (Node builtin crypto == @noble).
 */
describe('MessageCrypto golden vectors (byte parity)', () => {
  vectors.messageCrypto.cases.forEach((c) => {
    it(`encrypt → fixed wire bytes: ${c.name}`, () => {
      const nonce = hexToBytes(c.nonce_hex);
      expect(encrypt(c.plaintext_utf8, roomKey, nonce)).toEqual({
        ciphertextBody: c.ciphertext_body_b64,
        bodyNonce: c.body_nonce_b64,
      });
    });

    it(`decrypt → original plaintext: ${c.name}`, () => {
      expect(decrypt(c.ciphertext_body_b64, c.body_nonce_b64, roomKey)).toBe(c.plaintext_utf8);
    });
  });

  it('encryptBytes matches encrypt for the same UTF-8 input', () => {
    const c = vectors.messageCrypto.cases[2];
    const nonce = hexToBytes(c.nonce_hex);
    expect(encryptBytes(utf8ToBytes(c.plaintext_utf8), roomKey, nonce)).toEqual({
      ciphertextBody: c.ciphertext_body_b64,
      bodyNonce: c.body_nonce_b64,
    });
  });
});

describe('MessageCrypto round-trip and failure handling', () => {
  it('round-trips an injected nonce', () => {
    const nonce = hexToBytes('0a0b0c0d0e0f000102030405');
    const { ciphertextBody, bodyNonce } = encrypt('round-trip ✅', roomKey, nonce);
    expect(decrypt(ciphertextBody, bodyNonce, roomKey)).toBe('round-trip ✅');
  });

  it('returns null when the ciphertext is tampered (GCM tag fails)', () => {
    const c = vectors.messageCrypto.cases[0];
    const tampered = 'A' + c.ciphertext_body_b64.slice(1);
    expect(decrypt(tampered, c.body_nonce_b64, roomKey)).toBeNull();
  });

  it('returns null for a wrong key', () => {
    const c = vectors.messageCrypto.cases[0];
    const wrong = hexToBytes('ff'.repeat(32));
    expect(decrypt(c.ciphertext_body_b64, c.body_nonce_b64, wrong)).toBeNull();
    expect(decryptToBytes(c.ciphertext_body_b64, c.body_nonce_b64, wrong)).toBeNull();
  });

  it('decryptToBytes returns raw bytes (binary media path)', () => {
    const c = vectors.messageCrypto.cases[0];
    const bytes = decryptToBytes(c.ciphertext_body_b64, c.body_nonce_b64, roomKey);
    expect(bytes).not.toBeNull();
    expect(Array.from(bytes as Uint8Array)).toEqual(Array.from(utf8ToBytes('hello')));
  });
});
