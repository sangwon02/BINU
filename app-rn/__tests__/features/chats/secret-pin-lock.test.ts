jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

import { utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as SecureStore from 'expo-secure-store';

import { toBase64 } from '@/crypto/encoding';
import { clearPin, hasPin, hashPin, setPin, verifyPin } from '@/features/chats/secret-pin-lock';

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;

beforeEach(() => store.clear());

describe('hashPin (legacy parity: Base64(SHA-256(utf8(pin))))', () => {
  it('equals the legacy GateViewModel.hashPin output', () => {
    expect(hashPin('1234')).toBe(toBase64(sha256(utf8ToBytes('1234'))));
  });

  it('is deterministic and differs per PIN', () => {
    expect(hashPin('1234')).toBe(hashPin('1234'));
    expect(hashPin('1234')).not.toBe(hashPin('9999'));
  });
});

describe('secret PIN lock — secure-store, HASH only (never plaintext)', () => {
  it('setPin stores the hash, NOT the plaintext PIN', async () => {
    await setPin('r_1', '1234');
    const stored = [...store.values()];
    expect(stored).toEqual([hashPin('1234')]);
    // The plaintext PIN never lands in secure-store.
    expect(JSON.stringify([...store.entries()])).not.toContain('1234');
  });

  it('hasPin reflects set → clear', async () => {
    expect(await hasPin('r_1')).toBe(false);
    await setPin('r_1', '1234');
    expect(await hasPin('r_1')).toBe(true);
    await clearPin('r_1');
    expect(await hasPin('r_1')).toBe(false);
  });

  it('verifyPin is true ONLY for the correct PIN', async () => {
    await setPin('r_1', '1234');
    expect(await verifyPin('r_1', '1234')).toBe(true);
    expect(await verifyPin('r_1', '0000')).toBe(false);
  });

  it('verifyPin is false when no PIN is set (nothing to unlock)', async () => {
    expect(await verifyPin('r_1', '1234')).toBe(false);
  });

  it('is isolated per conversation', async () => {
    await setPin('r_1', '1234');
    expect(await hasPin('r_2')).toBe(false);
    expect(await verifyPin('r_2', '1234')).toBe(false);
  });
});
