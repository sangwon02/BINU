import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import {
  SPKI_P256_PREFIX,
  deriveSessionKey,
  deriveSharedSecret,
  fingerprintOfEncodedBase64,
  fingerprintOfUncompressedPoint,
  publicKeyToString,
  sharedSecretToAesKey,
  sign,
  spkiFromUncompressedPoint,
  verify,
} from '@/crypto/public-key-crypto';

import vectors from './vectors.json';

const ecdh = vectors.ecdh;
const fp = vectors.fingerprint;
const sig = vectors.ecdsa;

const recipientPriv = hexToBytes(ecdh.recipient_priv_hex);
const recipientPub = hexToBytes(ecdh.recipient_pub_uncompressed_hex);
const ephemeralPriv = hexToBytes(ecdh.ephemeral_priv_hex);
const ephemeralPub = hexToBytes(ecdh.ephemeral_pub_uncompressed_hex);

/** PublicKeyCrypto: ECDH raw X (32B), ECDSA verify (DER, lowS:false), and a
 *  fingerprint over the X.509 SPKI DER (NOT the raw EC point). */
describe('PublicKeyCrypto.deriveSharedSecret (ECDH raw X, 32B)', () => {
  it('ephemeralPriv × recipientPub = canonical shared X', () => {
    expect(bytesToHex(deriveSharedSecret(ephemeralPriv, recipientPub))).toBe(
      ecdh.shared_secret_x_hex,
    );
  });

  it('recipientPriv × ephemeralPub = same shared X (ECDH symmetry)', () => {
    expect(bytesToHex(deriveSharedSecret(recipientPriv, ephemeralPub))).toBe(
      ecdh.shared_secret_x_hex,
    );
  });

  it('sharedSecretToAesKey takes the first 32 bytes', () => {
    const x = deriveSharedSecret(ephemeralPriv, recipientPub);
    expect(bytesToHex(sharedSecretToAesKey(x))).toBe(ecdh.shared_secret_x_hex);
    expect(sharedSecretToAesKey(x).length).toBe(32);
  });
});

describe('PublicKeyCrypto fingerprint (X.509 SPKI DER hash)', () => {
  it('locks the constant P-256 SPKI prefix (26 bytes)', () => {
    expect(bytesToHex(SPKI_P256_PREFIX)).toBe(fp.spki_prefix_hex);
  });

  it('rebuilds the 91-byte SPKI DER from the raw uncompressed point', () => {
    expect(bytesToHex(spkiFromUncompressedPoint(recipientPub))).toBe(fp.spki_der_hex);
  });

  it('fingerprintOfUncompressedPoint = SHA-256(SPKI) lowercase hex', () => {
    expect(fingerprintOfUncompressedPoint(recipientPub)).toBe(fp.fingerprint_hex);
  });

  it('fingerprintOfEncodedBase64 hashes the base64 SPKI directly', () => {
    expect(fingerprintOfEncodedBase64(fp.spki_der_b64)).toBe(fp.fingerprint_hex);
  });

  it('publicKeyToString re-encodes the SPKI DER as base64', () => {
    expect(publicKeyToString(hexToBytes(fp.spki_der_hex))).toBe(fp.spki_der_b64);
  });
});

describe('PublicKeyCrypto ECDSA verify/sign', () => {
  const data = utf8ToBytes(sig.data_utf8);

  it('verifies a known-good DER signature from an independent oracle (Node)', () => {
    expect(verify(data, hexToBytes(sig.sig_der_hex), recipientPub)).toBe(true);
  });

  it('rejects a tampered signature', () => {
    expect(verify(data, hexToBytes(sig.sig_tampered_der_hex), recipientPub)).toBe(false);
  });

  it('rejects a signature over different data', () => {
    expect(verify(utf8ToBytes('other-data'), hexToBytes(sig.sig_der_hex), recipientPub)).toBe(
      false,
    );
  });

  it('sign → verify round-trips (sign is non-deterministic, so no byte vector)', () => {
    const produced = sign(data, recipientPriv);
    expect(verify(data, produced, recipientPub)).toBe(true);
  });

  // Legacy JCE / server / module signatures are NOT low-S normalized, so verify()
  // passes `lowS:false`. These two assertions pin that: the first proves we accept
  // a high-S signature; the second proves the vector is genuinely high-S (a
  // low-S-only verifier rejects it). Drop `lowS:false` and the first test breaks.
  it('accepts a high-S DER signature (lowS:false — required for JCE/server sigs)', () => {
    expect(verify(data, hexToBytes(sig.sig_high_s_der_hex), recipientPub)).toBe(true);
  });

  it('the high-S vector is genuinely high-S: a low-S-only verifier rejects it', () => {
    const rejected = p256.verify(hexToBytes(sig.sig_high_s_der_hex), data, recipientPub, {
      format: 'der',
      prehash: true,
    });
    expect(rejected).toBe(false);
  });
});

describe('PublicKeyCrypto.sharedSecretToAesKey (first 32B of the ECDH secret)', () => {
  it('returns the leading 32 bytes of the shared secret unchanged', () => {
    const sharedX = deriveSharedSecret(ephemeralPriv, recipientPub);
    const aesKey = sharedSecretToAesKey(sharedX);
    expect(aesKey.length).toBe(32);
    expect(bytesToHex(aesKey)).toBe(ecdh.shared_secret_x_hex);
  });

  it('takes only the first 32 bytes when the secret is longer', () => {
    const longSecret = new Uint8Array(48).fill(0xab);
    expect(sharedSecretToAesKey(longSecret).length).toBe(32);
  });
});

describe('PublicKeyCrypto.deriveSessionKey (BLE 작업 B)', () => {
  const shared = Uint8Array.from({ length: 32 }, (_, i) => (i * 3) & 0xff);
  const phoneChallenge = new Uint8Array(32).fill(0x11);
  const moduleChallenge = new Uint8Array(32).fill(0x22);

  it('is deterministic for the same material and 32 bytes long', () => {
    const k1 = deriveSessionKey(shared, phoneChallenge, moduleChallenge);
    const k2 = deriveSessionKey(shared, phoneChallenge, moduleChallenge);
    expect(k1.length).toBe(32);
    expect(bytesToHex(k1)).toBe(bytesToHex(k2));
  });

  it('changes when any challenge changes (nonce-reuse prevention)', () => {
    const base = deriveSessionKey(shared, phoneChallenge, moduleChallenge);
    const other = deriveSessionKey(shared, new Uint8Array(32).fill(0x33), moduleChallenge);
    expect(bytesToHex(other)).not.toBe(bytesToHex(base));
  });

  it('is order-sensitive (salt = SHA-256(phone ‖ module), fixed order)', () => {
    const base = deriveSessionKey(shared, phoneChallenge, moduleChallenge);
    const swapped = deriveSessionKey(shared, moduleChallenge, phoneChallenge);
    expect(bytesToHex(swapped)).not.toBe(bytesToHex(base));
  });

  it('rejects non-32-byte challenges', () => {
    expect(() => deriveSessionKey(shared, new Uint8Array(31), moduleChallenge)).toThrow();
    expect(() => deriveSessionKey(shared, phoneChallenge, new Uint8Array(33))).toThrow();
  });

  it('matches an independent RFC5869 HKDF-SHA256 recomputation (firmware parity)', () => {
    // salt = SHA-256(phone ‖ module); OKM = HKDF(salt, IKM=shared, "binu3_session_v1", 32).
    // Recomputed here with a standalone extract/expand so a spec drift is caught.
    const ikm = new Uint8Array(32).fill(0x0b);
    const phone = new Uint8Array(32).fill(0x01);
    const mod = new Uint8Array(32).fill(0x02);

    const derived = deriveSessionKey(ikm, phone, mod);

    const salt = sha256(Uint8Array.from([...phone, ...mod]));
    const prk = hmac(sha256, salt, ikm); // Extract
    const expand = hmac(sha256, prk, Uint8Array.from([...utf8ToBytes('binu3_session_v1'), 0x01])); // Expand T(1)

    expect(bytesToHex(derived)).toBe(bytesToHex(expand));
  });
});
