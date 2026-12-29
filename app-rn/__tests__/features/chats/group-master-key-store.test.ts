/**
 * group-master-key-store · SecureStore 저장/조회 · P2-B Step 2.
 *
 * expo-secure-store 는 · in-memory · fake 로 · 교체 (Jest 환경 · 실 · SecureStore
 * 접근 · 불가).
 */

const mockSecureStoreMap = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  getItemAsync: (key: string) => Promise.resolve(mockSecureStoreMap.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    mockSecureStoreMap.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    mockSecureStoreMap.delete(key);
    return Promise.resolve();
  },
}));

import {
  deleteGroupMasterKey,
  getGroupMasterKey,
  getGroupOwnerPriv,
  saveGroupMasterKey,
  saveGroupOwnerPriv,
} from '@/features/chats/group-master-key-store';

beforeEach(() => {
  mockSecureStoreMap.clear();
});

describe('group master key SecureStore', () => {
  it('save + get roundtrips 32B master key', async () => {
    const key = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) key[i] = i;
    await saveGroupMasterKey('g_abcdef12', key);
    const loaded = await getGroupMasterKey('g_abcdef12');
    expect(loaded).not.toBeNull();
    expect(loaded).toEqual(key);
  });

  it('returns null when master key missing', async () => {
    const loaded = await getGroupMasterKey('g_missing1');
    expect(loaded).toBeNull();
  });

  it('rejects wrong-length master key on save', async () => {
    await expect(saveGroupMasterKey('g_ok12345678', new Uint8Array(10))).rejects.toThrow(
      /must be 32B/,
    );
  });

  it('save + get roundtrips 32B owner priv', async () => {
    const priv = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) priv[i] = 0xaa;
    await saveGroupOwnerPriv('g_abcdef12', priv);
    const loaded = await getGroupOwnerPriv('g_abcdef12');
    expect(loaded).toEqual(priv);
  });

  it('deleteGroupMasterKey wipes both master + owner priv', async () => {
    await saveGroupMasterKey('g_abcdef12', new Uint8Array(32));
    await saveGroupOwnerPriv('g_abcdef12', new Uint8Array(32));
    await deleteGroupMasterKey('g_abcdef12');
    expect(await getGroupMasterKey('g_abcdef12')).toBeNull();
    expect(await getGroupOwnerPriv('g_abcdef12')).toBeNull();
  });

  it('scrubs a corrupted (non-base64) master key entry and returns null', async () => {
    mockSecureStoreMap.set('group.master_key.g_corrupt1', '!!!not-base64!!!');
    const loaded = await getGroupMasterKey('g_corrupt1');
    expect(loaded).toBeNull();
    // Corrupt entry is deleted so next save can succeed clean.
    expect(mockSecureStoreMap.has('group.master_key.g_corrupt1')).toBe(false);
  });

  it('scrubs a wrong-length master key entry and returns null', async () => {
    // Valid base64 · but decodes to 10 bytes.
    mockSecureStoreMap.set('group.master_key.g_shortkey', 'AAECAwQFBgcICQ==');
    const loaded = await getGroupMasterKey('g_shortkey');
    expect(loaded).toBeNull();
    expect(mockSecureStoreMap.has('group.master_key.g_shortkey')).toBe(false);
  });

  it('rejects empty group id', async () => {
    await expect(saveGroupMasterKey('', new Uint8Array(32))).rejects.toThrow(/non-empty/);
  });
});
