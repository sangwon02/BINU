import { p256 } from '@noble/curves/nist.js';

import { fingerprintOfUncompressedPoint } from '@/crypto/public-key-crypto';
import {
  generateChallenge,
  moduleFingerprint,
  signModuleChallenge,
  verifyModuleSignature,
} from '@/features/module/ble/module-identity';

/**
 * Locks the mutual-auth DIRECTIONS (who signs which challenge) so a swap mutation
 * goes RED. Uses ephemeral keypairs — no SecureStore, no hardware.
 */
describe('BLE mutual-auth crypto', () => {
  const phonePriv = p256.utils.randomSecretKey();
  const phonePub = p256.getPublicKey(phonePriv, false);
  const modulePriv = p256.utils.randomSecretKey();
  const modulePub = p256.getPublicKey(modulePriv, false);

  it('phone signs the challenge the MODULE sent; module verifies with phone cert', () => {
    const moduleChallenge = generateChallenge();
    const sig = signModuleChallenge(moduleChallenge, phonePriv);
    // The "module" side verifies sig over its own challenge against the phone pubkey.
    expect(verifyModuleSignature(moduleChallenge, sig, phonePub)).toBe(true);
    // A different challenge must NOT verify.
    expect(verifyModuleSignature(generateChallenge(), sig, phonePub)).toBe(false);
  });

  it('phone verifies the module signature over OUR challenge with the module cert', () => {
    const ourChallenge = generateChallenge();
    const moduleSig = signModuleChallenge(ourChallenge, modulePriv);
    expect(verifyModuleSignature(ourChallenge, moduleSig, modulePub)).toBe(true);
    // Wrong signer (phone key) must fail.
    expect(verifyModuleSignature(ourChallenge, moduleSig, phonePub)).toBe(false);
  });

  it('challenges are 32 bytes and fresh', () => {
    const a = generateChallenge();
    const b = generateChallenge();
    expect(a.length).toBe(32);
    expect(a).not.toEqual(b);
  });

  it('moduleFingerprint == SHA-256(SPKI DER) hex', () => {
    expect(moduleFingerprint(modulePub)).toBe(fingerprintOfUncompressedPoint(modulePub));
  });
});
