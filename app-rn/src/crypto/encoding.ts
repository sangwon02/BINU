/**
 * Standard Base64 codec matching Android `Base64.NO_WRAP` byte-for-byte:
 * standard alphabet (`+`/`/`), `=` padding, NO line wrapping — NOT base64url.
 *
 * React Native has no global `Buffer`, and @noble ships only hex/utf8 helpers,
 * so this is hand-rolled. The crypto wire format (ciphertext_body, body_nonce,
 * wrapped_room_key_*) is frozen, so this codec is golden-vector tested.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const LOOKUP: Record<string, number> = {};
for (let i = 0; i < ALPHABET.length; i += 1) {
  LOOKUP[ALPHABET[i]] = i;
}

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      ALPHABET[n & 63];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + '==';
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + '=';
  }
  return out;
}

export function fromBase64(input: string): Uint8Array {
  const clean = input.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let value = 0;
  let bits = 0;
  let p = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const c = LOOKUP[clean[i]];
    if (c === undefined) {
      throw new Error('Invalid base64 character');
    }
    value = (value << 6) | c;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[p] = (value >> bits) & 0xff;
      p += 1;
    }
  }
  return out;
}
