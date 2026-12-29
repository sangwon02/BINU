import { hexToBytes } from '@noble/ciphers/utils.js';

import { fromBase64, toBase64 } from '@/crypto/encoding';

import vectors from './vectors.json';

/**
 * Base64 parity guard. Android `Base64.NO_WRAP` = standard alphabet (`+`/`/`),
 * `=` padding, no line breaks. RN has no global `Buffer`, so the codec is
 * hand-rolled — these vectors lock it to the exact bytes the wire expects.
 */
describe('encoding: base64 (Android NO_WRAP parity)', () => {
  it('encodes a 12-byte nonce with no padding', () => {
    const nonce = hexToBytes('020202020202020202020202');
    expect(toBase64(nonce)).toBe('AgICAgICAgICAgIC');
  });

  it('round-trips padding edge cases (0/1/2 trailing bytes)', () => {
    expect(toBase64(new Uint8Array([]))).toBe('');
    expect(toBase64(new Uint8Array([0x02]))).toBe('Ag==');
    expect(toBase64(new Uint8Array([0x02, 0x02]))).toBe('AgI=');
    expect(Array.from(fromBase64('Ag=='))).toEqual([0x02]);
    expect(Array.from(fromBase64('AgI='))).toEqual([0x02, 0x02]);
  });

  it('matches the canonical message-crypto ciphertext base64', () => {
    const c = vectors.messageCrypto.cases[0];
    expect(toBase64(hexToBytes(c.ct_with_tag_hex))).toBe(c.ciphertext_body_b64);
  });

  it('decodes back to the original bytes (round-trip)', () => {
    const c = vectors.messageCrypto.cases[2];
    const bytes = hexToBytes(c.ct_with_tag_hex);
    expect(toBase64(fromBase64(toBase64(bytes)))).toBe(toBase64(bytes));
    expect(Array.from(fromBase64(c.ciphertext_body_b64))).toEqual(Array.from(bytes));
  });
});
