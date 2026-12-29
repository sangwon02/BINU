/**
 * master key 동시 생성 경합 (2026-09-28).
 *
 * 로그아웃이 master 를 지운 뒤 첫 부팅에서 여러 DB 가 동시에 키를 요청하면, 예전엔
 * 각자 master 를 새로 만들어 DB 마다 다른 master 로 봉인됐다. 동시 호출이 master 를
 * **하나만** 만들고 모두 같은 master 에서 파생하는지 못박는다.
 */

import * as SecureStore from 'expo-secure-store';

import {
  clearSessionStoreKey,
  getNormalMessageDbKey,
  getSessionStoreKey,
} from '@/crypto/normal/keys/passphrase';

// jest.mock 은 import 위로 끌어올려지므로 순서와 무관하게 목이 먼저 걸린다.
const mockStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => {
    // 실제 SecureStore 처럼 비동기 경계를 둔다 — 동시 호출이 서로 끼어들 틈.
    await Promise.resolve();
    return mockStore.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    await Promise.resolve();
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));

describe('readOrCreateMaster · 동시 호출', () => {
  beforeEach(() => {
    mockStore.clear();
    jest.clearAllMocks();
  });

  it('creates exactly one master when several keys are requested at once', async () => {
    await Promise.all([
      getSessionStoreKey(),
      getNormalMessageDbKey(),
      getSessionStoreKey(),
      getNormalMessageDbKey(),
    ]);
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it('derives every concurrent key from the same master', async () => {
    const [a, b] = await Promise.all([getSessionStoreKey(), getSessionStoreKey()]);
    expect(Array.from(a)).toEqual(Array.from(b));
    // 저장된 master 로 나중에 다시 파생해도 같다 — 첫 봉인과 다음 open 이 일치한다.
    expect(Array.from(await getSessionStoreKey())).toEqual(Array.from(a));
  });

  it('makes a new master again after logout clears it', async () => {
    const before = await getSessionStoreKey();
    await clearSessionStoreKey();
    const after = await getSessionStoreKey();
    expect(Array.from(after)).not.toEqual(Array.from(before));
  });
});
