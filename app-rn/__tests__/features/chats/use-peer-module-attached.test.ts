/**
 * 일반 1:1 모듈 보호 · 상대 모듈 상태 훅 (2026-11-03) — 단톡 훅과 같은 실패 · 순서 뒤집힘 규칙.
 */
const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';

import { usePeerModuleAttached } from '@/features/chats/use-peer-module-attached';
import {
  PEER_MODULE_SCOPE,
  usePeerModulePresenceStore,
} from '@/features/module/option-b/peer-module-presence';

function profile(state: string | null) {
  return { username: 'bob', nickname: 'Bob', module_state: state };
}

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockRequest.mockReset();
  usePeerModulePresenceStore.getState().reset();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('usePeerModuleAttached — 실패 · 순서 뒤집힘', () => {
  it('서버가 붙어 있다고 하면 붙어 있다', async () => {
    mockRequest.mockResolvedValue(profile('attached'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    expect(result.current).toBe(true);
  });

  const poll = async () => {
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    await flush();
  };
  const liveAttached = () =>
    usePeerModulePresenceStore.getState().apply({
      authorId: 'bob',
      peerIds: [],
      attached: true,
      scope: PEER_MODULE_SCOPE.device,
    });

  it('조회가 한 번 실패해도 깜빡이지 않고, 계속 실패하면 가린다 (2026-12-11)', async () => {
    mockRequest.mockResolvedValueOnce(profile('attached'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    mockRequest.mockRejectedValue(new Error('network'));
    await poll();
    expect(result.current).toBe(true);
    for (let i = 0; i < 3; i += 1) await poll();
    expect(result.current).toBe(false);
  });

  it('실시간으로 붙음을 봤어도 서버가 모른다고 하면 가리고, 그 뒤 조회가 실패해도 되살리지 않는다 (2026-12-11)', async () => {
    liveAttached();
    mockRequest.mockResolvedValueOnce(profile('attached'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    expect(result.current).toBe(true);
    mockRequest.mockResolvedValueOnce(profile(null));
    await poll();
    expect(result.current).toBe(false);
    mockRequest.mockRejectedValue(new Error('network'));
    for (let i = 0; i < 5; i += 1) {
      await poll();
      expect(result.current).toBe(false);
    }
    await act(async () => liveAttached()); // 다시 붙였다
    expect(result.current).toBe(true);
  });

  it('예전에 실시간으로 본 붙음은 인터넷 없이 방을 열면 믿지 않는다 (2026-12-11)', async () => {
    liveAttached();
    jest.advanceTimersByTime(60_000);
    mockRequest.mockRejectedValue(new Error('network'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    expect(result.current).toBe(false);
  });

  it('앞 요청이 안 끝났으면 다음 폴링에서 또 보내지 않는다 — 시간 제한을 걸어 보낸다 (2026-11-03)', async () => {
    const first = deferred<unknown>();
    mockRequest.mockReturnValueOnce(first.promise);
    mockRequest.mockResolvedValue(profile('detached'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      '/friends/bob',
      expect.objectContaining({ timeoutMs: 10_000 }),
    );
    first.resolve(profile('attached'));
    await flush();
    expect(result.current).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(false);
  });

  it('응답을 기다리는 사이 온 실시간 뗌 신호가 그 응답보다 이긴다', async () => {
    const pending = deferred<unknown>();
    mockRequest.mockReturnValueOnce(pending.promise);
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await act(async () => {
      jest.advanceTimersByTime(10);
      usePeerModulePresenceStore.getState().apply({
        authorId: 'bob',
        peerIds: [],
        attached: false,
        scope: PEER_MODULE_SCOPE.device,
      });
    });
    pending.resolve(profile('attached'));
    await flush();
    expect(result.current).toBe(false);
  });

  it('응답이 한동안 오지 않으면(요청이 매달림) 앞의 붙어 있음을 버린다', async () => {
    mockRequest.mockResolvedValueOnce(profile('attached'));
    mockRequest.mockReturnValue(new Promise(() => {}));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    expect(result.current).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    await flush();
    expect(result.current).toBe(false);
  });

  it('앱이 뒤에 있으면 묻지 않고, 앞으로 오면 바로 다시 묻는다 (2026-12-11)', async () => {
    let change: (next: string) => void = () => undefined;
    const go = (next: string) => {
      AppState.currentState = next as typeof AppState.currentState;
      change(next);
    };
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _e: string,
      fn: (next: string) => void,
    ) => {
      change = fn;
      return { remove: jest.fn() };
    }) as never);
    mockRequest.mockResolvedValue(profile('attached'));
    const { result } = await renderHook(() => usePeerModuleAttached('bob', true));
    await flush();
    await act(async () => {
      go('background');
      jest.advanceTimersByTime(60_000);
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false); // 오래된 '붙어 있음' 은 버렸다
    await act(async () => go('active'));
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(true);
    spy.mockRestore();
  });
});
