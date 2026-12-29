import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { deriveSharedSecret } from '@/crypto/public-key-crypto';
import {
  generateRoomKey,
  isValidWrapBlob,
  unwrapRoomKey,
  wrapRoomKey,
} from '@/crypto/secret-room-key-crypto';

import vectors from './vectors.json';

const e = vectors.ecies;
const ecdh = vectors.ecdh;
const roomKey = hexToBytes(e.room_key_hex);
const recipientPub = hexToBytes(ecdh.recipient_pub_uncompressed_hex);
const recipientPriv = hexToBytes(ecdh.recipient_priv_hex);
const ephemeralPriv = hexToBytes(ecdh.ephemeral_priv_hex);
const ephemeralPub = hexToBytes(ecdh.ephemeral_pub_uncompressed_hex);
const nonce = hexToBytes(e.nonce_hex);

/** Flip every bit of one byte (index into the 125-byte blob) of a hex string. */
function flipBlobByte(blobHex: string, byteIndex: number): string {
  const i = byteIndex * 2;
  const flipped = (parseInt(blobHex.slice(i, i + 2), 16) ^ 0xff).toString(16).padStart(2, '0');
  return blobHex.slice(0, i) + flipped + blobHex.slice(i + 2);
}

/**
 * SecretRoomKeyCrypto: ECIES room-key wrap. 125-byte blob → 250 lowercase hex:
 *   0x04‖x32‖y32 (ephemeral, 65) ‖ nonce12 ‖ ct32‖tag16 (48).
 * sharedX = ECDH raw X (32B); aesKey = HKDF-SHA256(sharedX, salt=32×0x00,
 * info="room_key_wrap", L=32). FROZEN wire format.
 */
describe('SecretRoomKeyCrypto.wrapRoomKey golden vector (full 125B blob)', () => {
  it('produces the exact canonical blob with injected ephemeral + nonce', () => {
    const blob = wrapRoomKey(roomKey, recipientPub, {
      ephemeralPrivateKey: ephemeralPriv,
      nonce,
    });
    expect(blob).toBe(e.blob_hex);
    expect(blob.length).toBe(250);
    expect(blob.slice(0, 2)).toBe('04');
  });

  it('throws when the room key is not exactly 32 bytes', () => {
    expect(() => wrapRoomKey(new Uint8Array(16), recipientPub)).toThrow();
  });
});

describe('SecretRoomKeyCrypto.unwrapRoomKey', () => {
  it('recovers the room key from the canonical blob', () => {
    expect(bytesToHex(unwrapRoomKey(e.blob_hex, recipientPriv))).toBe(e.room_key_hex);
  });

  it('round-trips a freshly generated room key (random ephemeral + nonce)', () => {
    const fresh = generateRoomKey();
    expect(fresh.length).toBe(32);
    const blob = wrapRoomKey(fresh, recipientPub);
    expect(bytesToHex(unwrapRoomKey(blob, recipientPriv))).toBe(bytesToHex(fresh));
  });

  it('throws on an invalid blob', () => {
    expect(() => unwrapRoomKey('not-a-blob', recipientPriv)).toThrow();
  });
});

describe('SecretRoomKeyCrypto.isValidWrapBlob boundaries', () => {
  it('accepts the canonical 250-hex 0x04 blob', () => {
    expect(isValidWrapBlob(e.blob_hex)).toBe(true);
  });

  it('rejects null / empty', () => {
    expect(isValidWrapBlob(null)).toBe(false);
    expect(isValidWrapBlob(undefined)).toBe(false);
    expect(isValidWrapBlob('')).toBe(false);
    expect(isValidWrapBlob('   ')).toBe(false);
  });

  it('rejects wrong length (124B = 248 hex, 126B = 252 hex)', () => {
    expect(isValidWrapBlob(e.blob_hex.slice(0, 248))).toBe(false);
    expect(isValidWrapBlob(e.blob_hex + '00')).toBe(false);
  });

  it('rejects a non-hex charset', () => {
    expect(isValidWrapBlob('zz' + e.blob_hex.slice(2))).toBe(false);
  });

  it('rejects a first byte that is not 0x04', () => {
    expect(isValidWrapBlob('03' + e.blob_hex.slice(2))).toBe(false);
  });
});

/**
 * Tamper resistance: the ECIES blob is AES-256-GCM authenticated, so flipping
 * ANY byte — ephemeral point, nonce, ciphertext, or auth tag — must make unwrap
 * FAIL CLOSED (throw), never silently return a wrong/partial key. A corrupted
 * ephemeral point yields a different (or off-curve) ECDH secret; a corrupted
 * nonce/ct/tag fails GCM authentication. Either way: throw.
 */
describe('SecretRoomKeyCrypto.unwrapRoomKey tamper resistance (fail closed)', () => {
  // 125-byte layout: ephemeral 0x04‖x‖y [0..64] ‖ nonce [65..76] ‖ ct [77..108] ‖ tag [109..124].
  const cases = [
    { region: 'ephemeral X coordinate', index: 1 },
    { region: 'ephemeral Y coordinate', index: 40 },
    { region: 'nonce', index: 70 },
    { region: 'ciphertext', index: 90 },
    { region: 'auth tag', index: 124 },
  ];

  it.each(cases)('throws when the $region byte is flipped', ({ index }) => {
    expect(() => unwrapRoomKey(flipBlobByte(e.blob_hex, index), recipientPriv)).toThrow();
  });

  it('the canonical (untampered) blob still unwraps — control', () => {
    expect(bytesToHex(unwrapRoomKey(e.blob_hex, recipientPriv))).toBe(e.room_key_hex);
  });
});

/**
 * Wire-format pin for the key-wrap KDF. The AES key that encrypts the room key
 * is HKDF-SHA256 over the ECDH shared X, with salt = 32 zero bytes and
 * info = "room_key_wrap", L = 32. These bytes are FROZEN (legacy
 * SecretRoomKeyCrypto.kt); this test fails if any KDF parameter drifts.
 */
describe('SecretRoomKeyCrypto key-wrap KDF (HKDF-SHA256, salt=32×0x00, info="room_key_wrap")', () => {
  it('ECDH shared X (recipientPriv × ephemeralPub) matches the canonical secret', () => {
    expect(bytesToHex(deriveSharedSecret(recipientPriv, ephemeralPub))).toBe(
      ecdh.shared_secret_x_hex,
    );
  });

  it('HKDF over the shared X reproduces the canonical wrap AES key', () => {
    const sharedX = deriveSharedSecret(recipientPriv, ephemeralPub);
    const aesKey = hkdf(sha256, sharedX, new Uint8Array(32), utf8ToBytes('room_key_wrap'), 32);
    expect(bytesToHex(aesKey)).toBe(e.aes_key_hex);
  });

  it('a different info string derives a different key (params are load-bearing)', () => {
    const sharedX = deriveSharedSecret(recipientPriv, ephemeralPub);
    const wrong = hkdf(sha256, sharedX, new Uint8Array(32), utf8ToBytes('wrong_info'), 32);
    expect(bytesToHex(wrong)).not.toBe(e.aes_key_hex);
  });
});
