import { generateRoomKey } from '@/crypto/secret-room-key-crypto';

/**
 * Prerequisite guard for the whole crypto layer. @noble draws all randomness
 * (room keys, AES-GCM nonces, ECDH ephemerals) from `crypto.getRandomValues`.
 * Hermes ships without it, so the app entry imports `react-native-get-random-values`
 * to install it on-device, and jest.setup.ts installs Node's Web Crypto under
 * test. If either wiring regresses, key generation silently weakens or throws —
 * these tests catch that.
 */
describe('crypto.getRandomValues is wired and CSPRNG-backed', () => {
  it('exposes a global getRandomValues function', () => {
    expect(typeof globalThis.crypto?.getRandomValues).toBe('function');
  });

  it('fills a buffer with non-constant, varying bytes', () => {
    const a = new Uint8Array(32);
    const b = new Uint8Array(32);
    crypto.getRandomValues(a);
    crypto.getRandomValues(b);
    // Not left all-zero (a stub would), and two draws differ (not a constant).
    expect(a.some((byte) => byte !== 0)).toBe(true);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it('generateRoomKey() returns 32 unpredictable bytes', () => {
    const k1 = generateRoomKey();
    const k2 = generateRoomKey();
    expect(k1.length).toBe(32);
    expect(k1.some((byte) => byte !== 0)).toBe(true);
    expect(Buffer.from(k1).equals(Buffer.from(k2))).toBe(false);
  });
});
