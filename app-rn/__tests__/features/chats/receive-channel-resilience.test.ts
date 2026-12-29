/**
 * 수신 채널(`/messages/subscribe`)이 **한 번의 실패로 영영 닫히지 않는지**.
 *
 * 2026-07-28 실기기: 보내기는 되는데 받기만 안 됐다. 서버 큐에 6건이 밀려 있었고 앱을
 * 재시작하자마자 전부 쏟아져 들어왔다 — 즉 앱이 켜져 있는 내내 수신 채널에 아예 붙지
 * 않고 있었다. 원인은 두 겹이었다.
 *
 *   1. 부트 때 서버 identity/prekey 업로드가 실패하면 `identityRegistered` 가 false 로
 *      굳었다(재시도 없음, 로그도 __DEV__ 한정).
 *   2. 수신 구독이 그 값을 조건으로 걸고 있었다 → 구독 자체가 열리지 않음.
 *
 * 수신·복호는 로컬 키만 있으면 되므로 조건에서 뺐고, 등록 실패는 백오프로 재시도한다.
 */

import { act } from '@testing-library/react-native';

import { useCryptoStore } from '@/store/crypto-store';

jest.useFakeTimers();

/** 부트에 필요한 최소 스텁 — 실제 crypto 는 다른 스위트가 고정한다. */
function bootDeps(registerIdentity: jest.Mock, initializeInitialPrekeys?: jest.Mock) {
  const identityPub = new Uint8Array(32).fill(7);
  return {
    createIdentityProvider: jest.fn(async () => ({
      identityPub: async () => identityPub,
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      clear: async () => {},
    })),
    getSessionStoreKey: jest.fn(async () => new Uint8Array(32)),
    openSessionStore: jest.fn(async () => ({}) as never),
    createPrekeyStore: jest.fn(async () => ({}) as never),
    registerIdentity,
    initializeInitialPrekeys: initializeInitialPrekeys ?? jest.fn(async () => {}),
    startRotationTimer: jest.fn(() => () => {}),
    getUserId: () => 'alice',
    now: () => 1_000,
  } as never;
}

beforeEach(() => {
  useCryptoStore.setState({
    identityProvider: null,
    sessionStore: null,
    prekeyStore: null,
    identityPub: null,
    identityRegistered: false,
    ready: false,
    bootstrapping: false,
    error: null,
  });
});

afterEach(() => {
  jest.clearAllTimers();
});

describe('서버 identity 등록 실패 · 재시도', () => {
  it('부트 때 실패해도 백오프로 다시 시도해서 결국 등록된다', async () => {
    const registerIdentity = jest
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(undefined);

    await act(async () => {
      await useCryptoStore.getState().bootstrap(bootDeps(registerIdentity));
    });

    // 첫 시도는 실패 — 하지만 부트는 성공으로 끝난다(로컬 키는 살아 있다).
    expect(useCryptoStore.getState().ready).toBe(true);
    expect(useCryptoStore.getState().identityRegistered).toBe(false);

    // 백오프가 지나면 스스로 다시 시도한다.
    await act(async () => {
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(registerIdentity).toHaveBeenCalledTimes(2);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
  });

  it('성공하면 더는 재시도하지 않는다', async () => {
    const registerIdentity = jest.fn().mockResolvedValue(undefined);

    await act(async () => {
      await useCryptoStore.getState().bootstrap(bootDeps(registerIdentity));
    });
    expect(useCryptoStore.getState().identityRegistered).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(120_000);
      await Promise.resolve();
    });

    expect(registerIdentity).toHaveBeenCalledTimes(1);
  });
});

/**
 * ⚠️ 회귀 (2026-08-22 실기기): identity 등록은 한 번 성공하면 다시 보내지
 * 않는다. 예전엔 재시도가 identity+prekey 를 한 덩어리로 다시 보냈고, 실패하는
 * 쪽은 보통 prekey 쪽이라 **이미 성공한 `POST /identity/register` 가 60초마다
 * 영원히 다시 나갔다.** 서버는 identity 갱신을 신원 회전으로 보고 그 사용자의
 * prekey 를 무효화하므로, 고치려던 상태를 매분 다시 깨뜨리는 셀프공격이었다.
 * (서버 액세스 로그에 60초 간격 201 Created 가 7분 넘게 연속으로 찍혔다)
 */
describe('identity 등록은 한 번만 · prekey 만 재시도', () => {
  it('prekey 업로드가 계속 실패해도 identity 는 다시 등록하지 않는다', async () => {
    const registerIdentity = jest.fn().mockResolvedValue(undefined);
    const initializeInitialPrekeys = jest.fn().mockRejectedValue(new Error('prekey 409'));

    await act(async () => {
      await useCryptoStore
        .getState()
        .bootstrap(bootDeps(registerIdentity, initializeInitialPrekeys));
    });

    // 부트 1회 + 백오프 재시도 여러 번을 돌려도…
    for (const delay of [2_000, 5_000, 15_000, 30_000]) {
      await act(async () => {
        jest.advanceTimersByTime(delay);
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    // … identity 는 딱 한 번만 나간다. prekey 는 계속 재시도된다.
    expect(registerIdentity).toHaveBeenCalledTimes(1);
    expect(initializeInitialPrekeys.mock.calls.length).toBeGreaterThan(1);
  });
});
