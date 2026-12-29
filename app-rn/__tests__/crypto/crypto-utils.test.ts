import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';

import {
  bytesToKey,
  decrypt,
  deriveKeyFromString,
  encrypt,
  isEncrypted,
  keyToString,
  stringToKey,
} from '@/crypto/crypto-utils';
import { fromBase64 } from '@/crypto/encoding';

import vectors from './vectors.json';

const v = vectors.cryptoUtils;
const key = hexToBytes(v.derived_key_hex);

/**
 * CryptoUtils wraps DEK_r under the KEK at rest. Unlike MessageCrypto, the IV is
 * PREPENDED INLINE: combined = iv12 ‖ ct ‖ tag16, then a single Base64 blob.
 * deriveKeyFromString = SHA-256(utf8(input)). decrypt THROWS on failure (≠ null).
 */
describe('CryptoUtils golden vectors (IV-inline, distinct from MessageCrypto)', () => {
  it('deriveKeyFromString = SHA-256(utf8) — fixed key', () => {
    expect(bytesToHex(deriveKeyFromString(v.derive_input))).toBe(v.derived_key_hex);
  });

  it('encrypt with injected IV → fixed combined blob (iv‖ct‖tag)', () => {
    const iv = hexToBytes(v.iv_hex);
    expect(encrypt(v.plaintext_utf8, key, iv)).toBe(v.combined_b64);
  });

  it('combined blob carries the IV inline as its first 12 bytes', () => {
    const combined = fromBase64(v.combined_b64);
    expect(bytesToHex(combined.slice(0, 12))).toBe(v.iv_hex);
  });

  it('decrypt → original plaintext', () => {
    expect(decrypt(v.combined_b64, key)).toBe(v.plaintext_utf8);
  });
});

describe('CryptoUtils key (de)serialization and guards', () => {
  it('keyToString / stringToKey round-trip', () => {
    const s = keyToString(key);
    expect(bytesToHex(stringToKey(s))).toBe(v.derived_key_hex);
  });

  it('bytesToKey rejects a non-32-byte key', () => {
    expect(() => bytesToKey(new Uint8Array(16))).toThrow();
    expect(bytesToHex(bytesToKey(key))).toBe(v.derived_key_hex);
  });
});

describe('CryptoUtils failure handling and heuristics', () => {
  it('decrypt throws on a tampered blob (CryptoException parity)', () => {
    const tampered = 'A' + v.combined_b64.slice(1);
    expect(() => decrypt(tampered, key)).toThrow();
  });

  it('isEncrypted: true for a real blob, false for short / invalid', () => {
    expect(isEncrypted(v.combined_b64)).toBe(true);
    expect(isEncrypted('short')).toBe(false);
    expect(isEncrypted('')).toBe(false);
  });
});
