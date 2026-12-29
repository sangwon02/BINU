/**
 * K_seal → HKDF 도메인 분리 · vault key 파생 · unit tests.
 */

import {
  K_SEAL_VAULT_INFO,
  deriveAllVaultKeys,
  deriveVaultKey,
  zeroizeVaultKeys,
  type KSealVaultDomain,
} from '@/features/module/option-b/k-seal-vault';

const FIXED_KSEAL = new Uint8Array(32).fill(0xa5);

describe('deriveVaultKey', () => {
  it('returns 32B derived key for each domain', () => {
    const domains: KSealVaultDomain[] = ['ratchet', 'prekey', 'senderKeys', 'messages'];
    for (const domain of domains) {
      const key = deriveVaultKey(FIXED_KSEAL, domain);
      expect(key.length).toBe(32);
      // 32B non-zero (HKDF 결과 · 항상 · non-zero 확률 1 - 2^-256).
      expect(key.every((b) => b === 0)).toBe(false);
    }
  });

  it('produces DIFFERENT keys per domain (info-분리 보장)', () => {
    const ratchet = deriveVaultKey(FIXED_KSEAL, 'ratchet');
    const prekey = deriveVaultKey(FIXED_KSEAL, 'prekey');
    const senderKeys = deriveVaultKey(FIXED_KSEAL, 'senderKeys');
    const messages = deriveVaultKey(FIXED_KSEAL, 'messages');

    // 4개 도메인 · 서로 · 다름 · 유출 도메인 격리 (HKDF · info-분리).
    expect(Buffer.from(ratchet)).not.toEqual(Buffer.from(prekey));
    expect(Buffer.from(ratchet)).not.toEqual(Buffer.from(senderKeys));
    expect(Buffer.from(ratchet)).not.toEqual(Buffer.from(messages));
    expect(Buffer.from(prekey)).not.toEqual(Buffer.from(senderKeys));
    expect(Buffer.from(prekey)).not.toEqual(Buffer.from(messages));
    expect(Buffer.from(senderKeys)).not.toEqual(Buffer.from(messages));
  });

  it('is deterministic · same kSeal + domain → same output', () => {
    const first = deriveVaultKey(FIXED_KSEAL, 'ratchet');
    const second = deriveVaultKey(FIXED_KSEAL, 'ratchet');
    expect(Buffer.from(first)).toEqual(Buffer.from(second));
  });

  it('is sensitive to kSeal · different kSeal → different key', () => {
    const otherSeal = new Uint8Array(32).fill(0x5a);
    const a = deriveVaultKey(FIXED_KSEAL, 'ratchet');
    const b = deriveVaultKey(otherSeal, 'ratchet');
    expect(Buffer.from(a)).not.toEqual(Buffer.from(b));
  });

  it('rejects non-32B kSeal', () => {
    expect(() => deriveVaultKey(new Uint8Array(16), 'ratchet')).toThrow(/kSeal must be 32B/);
    expect(() => deriveVaultKey(new Uint8Array(64), 'ratchet')).toThrow(/kSeal must be 32B/);
  });

  it('info strings are v1 · schema migration path 예약', () => {
    // 스키마 · v1 이 · info 에 · 명시적으로 · 포함 · 마이그레이션 확정성.
    expect(K_SEAL_VAULT_INFO.ratchet).toBe('binu-secret-ratchet-v1');
    expect(K_SEAL_VAULT_INFO.prekey).toBe('binu-secret-prekey-v1');
    expect(K_SEAL_VAULT_INFO.senderKeys).toBe('binu-secret-senderkeys-v1');
    expect(K_SEAL_VAULT_INFO.messages).toBe('binu-secret-messages-v1');
  });
});

describe('deriveAllVaultKeys', () => {
  it('returns all 4 domains · each 32B · all distinct', () => {
    const keys = deriveAllVaultKeys(FIXED_KSEAL);
    expect(keys.ratchet.length).toBe(32);
    expect(keys.prekey.length).toBe(32);
    expect(keys.senderKeys.length).toBe(32);
    expect(keys.messages.length).toBe(32);

    const set = new Set([
      Buffer.from(keys.ratchet).toString('hex'),
      Buffer.from(keys.prekey).toString('hex'),
      Buffer.from(keys.senderKeys).toString('hex'),
      Buffer.from(keys.messages).toString('hex'),
    ]);
    expect(set.size).toBe(4);
  });

  it('matches individual deriveVaultKey outputs', () => {
    const bundle = deriveAllVaultKeys(FIXED_KSEAL);
    expect(Buffer.from(bundle.ratchet)).toEqual(
      Buffer.from(deriveVaultKey(FIXED_KSEAL, 'ratchet')),
    );
    expect(Buffer.from(bundle.prekey)).toEqual(Buffer.from(deriveVaultKey(FIXED_KSEAL, 'prekey')));
    expect(Buffer.from(bundle.senderKeys)).toEqual(
      Buffer.from(deriveVaultKey(FIXED_KSEAL, 'senderKeys')),
    );
    expect(Buffer.from(bundle.messages)).toEqual(
      Buffer.from(deriveVaultKey(FIXED_KSEAL, 'messages')),
    );
  });
});

describe('zeroizeVaultKeys', () => {
  it('wipes all four keys in place', () => {
    const keys = deriveAllVaultKeys(FIXED_KSEAL);
    // 사전 · non-zero 확인.
    expect(keys.ratchet.every((b) => b === 0)).toBe(false);
    zeroizeVaultKeys(keys);
    expect(keys.ratchet.every((b) => b === 0)).toBe(true);
    expect(keys.prekey.every((b) => b === 0)).toBe(true);
    expect(keys.senderKeys.every((b) => b === 0)).toBe(true);
    expect(keys.messages.every((b) => b === 0)).toBe(true);
  });
});
