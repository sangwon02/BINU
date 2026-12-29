/**
 * 주변 찾기 블루투스 수명주기 (2026-10-30 진단 반영) — `useNearbyPeers`.
 *
 * 지키는 것:
 * - 하드웨어 지원은 열 때 한 번만 묻는다(렌더마다 다시 물어 블루투스가 꺼진 폰을 "못 써요" 로 굳혔다).
 * - 권한이 없으면 시작하지 않는다(denied).
 * - 안드로이드: 시작 전에 스캔 시작 예산을 거친다 · 기다리다 화면을 떠나면 시작하지 않는다 · 블루투스가
 *   다시 켜지면(poweredOn) 다시 시작 · 잠깐 난 스캔 실패는 2/5/10초 뒤 다시(4 = 못 함 · 1 = 이미 도는 중은 아님).
 * - 아이폰: username 대신 서버 임시 코드를 알린다 · 코드를 못 받으면 username(길면 듣기만 · hidden).
 * - 들은 임시 코드는 서버에 물어 username 으로 바꾼다 · 못 푸는 코드는 빼고 · 서버가 못 답하면 다시 묻는다.
 * - 끄면 멈춘다.
 *
 * 2026-10-31 리뷰 반영:
 * - 아이폰: 코드를 기다리지 않고 username(듣기만)으로 먼저 시작 · 잠깐 못 받으면 5/15/30초 뒤 다시 ·
 *   화면이 열린 동안 75초마다 다시 묻고 바뀌면 다시 시작 · 코드가 지났는데 새 코드가 없으면 hidden.
 * - 광고 경고(advertiseFailed · listenOnly)는 다시 시작할 때 걷는다.
 * - 띄엄띄엄 난 스캔 실패는 새로 센다(누가 들렸거나 30초 조용했으면).
 * - 서버가 "모른다" 고 한 코드는 45초 뒤 다시 묻는다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import {
  forgetStaleUnresolved,
  NEARBY_CODE_RECHECK_MS,
  NEARBY_CODE_RETRY_MS,
  NEARBY_SCAN_RETRY_MS,
  NEARBY_SCAN_RETRY_RESET_MS,
  NEARBY_STATUS,
  NEARBY_UNRESOLVED_RETRY_MS,
  useNearbyPeers,
} from '@/features/nearby/use-nearby-peers';

type Listener = (e: { username?: string; state?: string; rssi?: number }) => void;

const mockNative = {
  listeners: { onPeer: [] as Listener[], onState: [] as Listener[] },
  isSupported: jest.fn(() => true),
  start: jest.fn((_name: string) => {}),
  stop: jest.fn(() => {}),
  addListener: jest.fn((event: 'onPeer' | 'onState', listener: Listener) => {
    mockNative.listeners[event].push(listener);
    return {
      remove: () => {
        mockNative.listeners[event] = mockNative.listeners[event].filter((l) => l !== listener);
      },
    };
  }),
};
const mockPermission = jest.fn(async () => true);
jest.mock('@/features/nearby/nearby-native', () => {
  const actual = jest.requireActual('@/features/nearby/nearby-native');
  return {
    ...actual,
    nearbyNative: () => mockNative,
    ensureNearbyPermissions: () => mockPermission(),
  };
});

const mockAcquire = jest.fn(async (_abort: () => boolean): Promise<number | null> => 0);
jest.mock('@/features/module/ble/ble-scan-budget', () => ({
  bleScanBudget: { acquireUnless: (abort: () => boolean) => mockAcquire(abort) },
}));

type CodeResult =
  | { kind: 'code'; code: string; expiresAt: number }
  | { kind: 'unsupported' }
  | { kind: 'transient' };
const codeResult = (code = '~abcdefg', ttlMs = 600_000): CodeResult => ({
  kind: 'code',
  code,
  expiresAt: Date.now() + ttlMs,
});
const mockFetchCode = jest.fn(async (): Promise<CodeResult> => codeResult());
const mockResolve = jest.fn(async (_codes: readonly string[]) => ({
  users: {} as Record<string, string>,
  ok: true,
  unsupported: false,
}));
jest.mock('@/features/nearby/nearby-code', () => ({
  NEARBY_RESOLVE_MAX: 30,
  fetchNearbyCode: () => mockFetchCode(),
  resolveNearbyCodes: (codes: readonly string[]) => mockResolve(codes),
}));

const emitState = (state: string) => mockNative.listeners.onState.forEach((l) => l({ state }));
const emitPeer = (username: string) =>
  mockNative.listeners.onPeer.forEach((l) => l({ username, rssi: -50 }));

async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function setPlatform(os: 'ios' | 'android') {
  jest.replaceProperty(Platform, 'OS', os);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockNative.listeners = { onPeer: [], onState: [] };
  mockNative.isSupported.mockClear();
  mockNative.isSupported.mockReturnValue(true);
  mockNative.start.mockClear();
  mockNative.stop.mockClear();
  mockPermission.mockReset();
  mockPermission.mockResolvedValue(true);
  mockAcquire.mockReset();
  mockAcquire.mockResolvedValue(0);
  mockFetchCode.mockReset();
  mockFetchCode.mockImplementation(async () => codeResult());
  mockResolve.mockReset();
  mockResolve.mockResolvedValue({ users: {}, ok: true, unsupported: false });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function mount(enabled = true, me = 'uuf1asjez3n2z') {
  const hook = await renderHook(({ on }: { on: boolean }) => useNearbyPeers(on, me), {
    initialProps: { on: enabled },
  });
  await act(async () => {
    await flush();
  });
  return hook;
}

describe('안드로이드', () => {
  beforeEach(() => setPlatform('android'));

  it('스캔 시작 예산을 거쳐 username 으로 시작한다 · 하드웨어 지원은 한 번만 묻는다', async () => {
    const hook = await mount();
    expect(mockAcquire).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith('uuf1asjez3n2z');
    await hook.rerender({ on: true });
    await hook.rerender({ on: true });
    expect(mockNative.isSupported).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe(NEARBY_STATUS.searching);
    expect(mockFetchCode).not.toHaveBeenCalled();
    await hook.unmount();
    expect(mockNative.stop).toHaveBeenCalled();
  });

  it('예산을 기다리다 그만두면(null) 시작하지 않는다', async () => {
    mockAcquire.mockResolvedValue(null);
    const hook = await mount();
    expect(mockNative.start).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('블루투스가 꺼지면 poweredOff, 다시 켜지면 예산을 거쳐 다시 시작한다', async () => {
    const hook = await mount();
    await act(async () => emitState('poweredOff'));
    expect(hook.result.current.status).toBe(NEARBY_STATUS.poweredOff);
    await act(async () => {
      emitState('poweredOn');
      await flush();
    });
    expect(hook.result.current.status).toBe(NEARBY_STATUS.searching);
    expect(mockAcquire).toHaveBeenCalledTimes(2);
    expect(mockNative.start).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it('잠깐 난 스캔 실패는 2초 뒤 다시 · 4 는 못 함 · 1 은 그대로', async () => {
    const hook = await mount();
    await act(async () => emitState('scanFailed:2'));
    expect(hook.result.current.status).toBe(NEARBY_STATUS.searching);
    await act(async () => {
      jest.advanceTimersByTime(NEARBY_SCAN_RETRY_MS[0]);
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(2);

    await act(async () => emitState('scanFailed:1'));
    await act(async () => {
      jest.advanceTimersByTime(60_000);
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(2);

    await act(async () => emitState('scanFailed:4'));
    expect(hook.result.current.status).toBe(NEARBY_STATUS.unsupported);
    await hook.unmount();
  });

  it('광고가 잠깐 실패해 hidden 이어도 다시 시작하면(poweredOn) 걷힌다', async () => {
    const hook = await mount();
    await act(async () => emitState('advertiseFailed:4'));
    expect(hook.result.current.hidden).toBe(true);
    await act(async () => {
      emitState('poweredOn');
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(2);
    expect(hook.result.current.hidden).toBe(false);
    // 다시 시작해도 또 실패하면 네이티브가 다시 알린다.
    await act(async () => emitState('listenOnly'));
    expect(hook.result.current.hidden).toBe(true);
    await hook.unmount();
  });

  /** 잠깐 실패 → 2초 뒤 다시 시작해 잘 된다. `i` 번째 실패면 시작은 모두 i+1 번. */
  const failThenRecover = async (i: number) => {
    await act(async () => emitState('scanFailed:2'));
    await act(async () => {
      jest.advanceTimersByTime(NEARBY_SCAN_RETRY_MS[0]);
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(i + 1);
  };

  it('띄엄띄엄 난 스캔 실패 — 사이에 누가 들렸으면 새로 세어 네 번째도 다시 한다', async () => {
    const hook = await mount();
    for (let i = 1; i <= NEARBY_SCAN_RETRY_MS.length + 1; i += 1) {
      await failThenRecover(i);
      await act(async () => emitPeer('u_hana'));
    }
    await hook.unmount();
  });

  it('띄엄띄엄 난 스캔 실패 — 아무도 안 들려도 30초 조용했으면 새로 세어 네 번째도 다시 한다', async () => {
    const hook = await mount();
    for (let i = 1; i <= NEARBY_SCAN_RETRY_MS.length + 1; i += 1) {
      await failThenRecover(i);
      await act(async () => {
        jest.advanceTimersByTime(NEARBY_SCAN_RETRY_RESET_MS);
        await flush();
      });
    }
    await hook.unmount();
  });

  it('바로 이어서 계속 나는 스캔 실패는 세 번에서 멈춘다', async () => {
    const hook = await mount();
    for (const wait of NEARBY_SCAN_RETRY_MS) {
      await act(async () => emitState('scanFailed:2'));
      await act(async () => {
        jest.advanceTimersByTime(wait);
        await flush();
      });
    }
    expect(mockNative.start).toHaveBeenCalledTimes(1 + NEARBY_SCAN_RETRY_MS.length);
    await act(async () => emitState('scanFailed:2'));
    await act(async () => {
      jest.advanceTimersByTime(60_000);
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(1 + NEARBY_SCAN_RETRY_MS.length);
    await hook.unmount();
  });

  it('권한이 없으면 시작하지 않고 denied', async () => {
    mockPermission.mockResolvedValue(false);
    const hook = await mount();
    expect(mockNative.start).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe(NEARBY_STATUS.denied);
    await hook.unmount();
  });
});

describe('아이폰', () => {
  beforeEach(() => setPlatform('ios'));

  it('username 대신 서버 임시 코드를 알린다', async () => {
    const hook = await mount();
    expect(mockNative.start).toHaveBeenLastCalledWith('~abcdefg');
    expect(hook.result.current.hidden).toBe(false);
    expect(mockAcquire).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('옛 서버(unsupported)면 username — 8바이트를 넘으면 듣기만(hidden) · 다시 묻지 않는다', async () => {
    mockFetchCode.mockResolvedValueOnce({ kind: 'unsupported' });
    const hook = await mount();
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith('uuf1asjez3n2z');
    expect(hook.result.current.hidden).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(10 * 60_000);
      await flush();
    });
    expect(mockFetchCode).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('코드를 기다리는 동안에도 리스너를 달고 username(듣기만)으로 먼저 듣는다 — "안 보여요" 는 깜빡이지 않는다', async () => {
    let answer: (r: CodeResult) => void = () => {};
    mockFetchCode.mockImplementationOnce(
      () =>
        new Promise<CodeResult>((resolve) => {
          answer = resolve;
        }),
    );
    const hook = await mount();
    expect(mockNative.listeners.onPeer).toHaveLength(1);
    expect(mockNative.listeners.onState).toHaveLength(1);
    expect(mockNative.start).toHaveBeenCalledWith('uuf1asjez3n2z');
    // 네이티브가 "이름이 길어 듣기만" 이라고 해도 곧 코드로 바꾸니 숨김으로 치지 않는다.
    await act(async () => emitState('listenOnlyName'));
    expect(hook.result.current.hidden).toBe(false);
    await act(async () => {
      emitPeer('u_hana');
      await flush();
    });
    expect(hook.result.current.usernames).toEqual(['u_hana']);

    await act(async () => {
      answer(codeResult());
      await flush();
    });
    expect(mockNative.start).toHaveBeenLastCalledWith('~abcdefg');
    expect(hook.result.current.hidden).toBe(false);
    // 앞 시작(username)의 경고가 늦게 와도 코드는 실을 수 있어 숨김이 아니다.
    await act(async () => emitState('listenOnlyName'));
    expect(hook.result.current.hidden).toBe(false);
    await hook.unmount();
  });

  it('짧은 username 은 첫 코드 답까지 시작하지 않는다 — 코드를 주는 서버에서는 username 이 전파를 타지 않는다', async () => {
    let answer: (r: CodeResult) => void = () => {};
    mockFetchCode.mockImplementationOnce(
      () =>
        new Promise<CodeResult>((resolve) => {
          answer = resolve;
        }),
    );
    const hook = await mount(true, 'hana');
    expect(mockNative.listeners.onPeer).toHaveLength(1);
    expect(mockNative.start).not.toHaveBeenCalled();
    expect(hook.result.current.hidden).toBe(false);

    await act(async () => {
      answer(codeResult());
      await flush();
    });
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith('~abcdefg');
    expect(hook.result.current.hidden).toBe(false);
    await hook.unmount();
  });

  it.each<[string, CodeResult]>([
    ['옛 서버(unsupported)', { kind: 'unsupported' }],
    ['잠깐 실패(transient)', { kind: 'transient' }],
  ])('짧은 username — %s 면 답을 받은 뒤 username 으로 시작한다', async (_label, result) => {
    mockFetchCode.mockResolvedValueOnce(result);
    const hook = await mount(true, 'hana');
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(mockNative.start).toHaveBeenCalledWith('hana');
    expect(hook.result.current.hidden).toBe(false);
    await hook.unmount();
  });

  it('첫 요청이 잠깐 실패하면(망) 5초 뒤 다시 묻고, 받으면 그 코드로 다시 시작한다', async () => {
    mockFetchCode.mockResolvedValueOnce({ kind: 'transient' });
    const hook = await mount();
    expect(mockNative.start).toHaveBeenLastCalledWith('uuf1asjez3n2z');
    expect(hook.result.current.hidden).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(NEARBY_CODE_RETRY_MS[0]);
      await flush();
    });
    expect(mockFetchCode).toHaveBeenCalledTimes(2);
    expect(mockNative.start).toHaveBeenLastCalledWith('~abcdefg');
    expect(hook.result.current.hidden).toBe(false);
    await hook.unmount();
  });

  it('잠깐 실패가 이어지면 5 · 15 · 30 · 30초 간격으로 계속 묻는다', async () => {
    mockFetchCode.mockResolvedValue({ kind: 'transient' });
    const hook = await mount();
    const waits = [...NEARBY_CODE_RETRY_MS, NEARBY_CODE_RETRY_MS[NEARBY_CODE_RETRY_MS.length - 1]];
    let calls = 1;
    for (const wait of waits) {
      await act(async () => {
        jest.advanceTimersByTime(wait - 1);
        await flush();
      });
      expect(mockFetchCode).toHaveBeenCalledTimes(calls);
      await act(async () => {
        jest.advanceTimersByTime(1);
        await flush();
      });
      calls += 1;
      expect(mockFetchCode).toHaveBeenCalledTimes(calls);
    }
    await hook.unmount();
  });

  it('화면이 열린 동안 75초마다 다시 묻는다 — 같은 코드면 그대로, 서버가 다시 켜져 새 코드면 다시 알린다', async () => {
    const hook = await mount();
    expect(mockNative.start).toHaveBeenCalledTimes(2); // username(듣기만) → 코드
    await act(async () => {
      jest.advanceTimersByTime(NEARBY_CODE_RECHECK_MS);
      await flush();
    });
    expect(mockFetchCode).toHaveBeenCalledTimes(2);
    expect(mockNative.start).toHaveBeenCalledTimes(2);

    mockFetchCode.mockResolvedValueOnce(codeResult('~hjkmnpq'));
    await act(async () => {
      jest.advanceTimersByTime(NEARBY_CODE_RECHECK_MS);
      await flush();
    });
    expect(mockFetchCode).toHaveBeenCalledTimes(3);
    expect(mockNative.start).toHaveBeenCalledTimes(3);
    expect(mockNative.start).toHaveBeenLastCalledWith('~hjkmnpq');
    await hook.unmount();
  });

  it('갱신이 계속 실패해 코드가 지나면 hidden, 새 코드를 받으면 다시 보인다', async () => {
    mockFetchCode.mockResolvedValueOnce(codeResult('~abcdefg', 60_000));
    mockFetchCode.mockResolvedValue({ kind: 'transient' });
    const hook = await mount();
    expect(hook.result.current.hidden).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(59_000);
      await flush();
    });
    // 갱신은 실패하고 있지만 코드는 아직 산다.
    expect(mockFetchCode.mock.calls.length).toBeGreaterThan(1);
    expect(hook.result.current.hidden).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(1_000);
      await flush();
    });
    expect(hook.result.current.hidden).toBe(true);

    mockFetchCode.mockResolvedValue(codeResult('~hjkmnpq'));
    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await flush();
    });
    expect(mockNative.start).toHaveBeenLastCalledWith('~hjkmnpq');
    expect(hook.result.current.hidden).toBe(false);
    await hook.unmount();
  });
});

describe('들은 임시 코드 풀기', () => {
  beforeEach(() => setPlatform('android'));

  it('코드는 서버에 물어 username 으로 · 못 푸는 코드는 뺀다 · username 은 그대로', async () => {
    mockResolve.mockResolvedValue({
      users: { '~aaaaaaa': 'u_hana' },
      ok: true,
      unsupported: false,
    });
    const hook = await mount();
    await act(async () => {
      emitPeer('~aaaaaaa');
      emitPeer('~bbbbbbb');
      emitPeer('u_jun');
      await flush();
    });
    expect(mockResolve).toHaveBeenCalledWith(['~aaaaaaa', '~bbbbbbb']);
    expect(hook.result.current.usernames).toEqual(['u_hana', 'u_jun']);
    await hook.unmount();
  });

  it('서버가 못 답하면 5초 뒤 다시 묻는다', async () => {
    mockResolve
      .mockResolvedValueOnce({ users: {}, ok: false, unsupported: false })
      .mockResolvedValueOnce({ users: { '~aaaaaaa': 'u_hana' }, ok: true, unsupported: false });
    const hook = await mount();
    await act(async () => {
      emitPeer('~aaaaaaa');
      await flush();
    });
    expect(hook.result.current.usernames).toEqual([]);
    await act(async () => {
      jest.advanceTimersByTime(5_000);
      await flush();
    });
    expect(mockResolve).toHaveBeenCalledTimes(2);
    expect(hook.result.current.usernames).toEqual(['u_hana']);
    await hook.unmount();
  });

  it('서버가 모른다고 한 코드는 45초 뒤 다시 묻는다 — 그 사이 풀리게 됐으면 선다', async () => {
    mockResolve
      .mockResolvedValueOnce({ users: {}, ok: true, unsupported: false })
      .mockResolvedValueOnce({ users: { '~aaaaaaa': 'u_hana' }, ok: true, unsupported: false });
    const hook = await mount();
    const hear = async (ms: number) => {
      // 그 사람은 계속 들린다(1초마다).
      for (let t = 0; t < ms; t += 1_000) {
        await act(async () => {
          emitPeer('~aaaaaaa');
          jest.advanceTimersByTime(1_000);
          await flush();
        });
      }
    };
    await hear(1_000);
    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(hook.result.current.usernames).toEqual([]);
    await hear(NEARBY_UNRESOLVED_RETRY_MS - 5_000);
    expect(mockResolve).toHaveBeenCalledTimes(1);
    await hear(NEARBY_UNRESOLVED_RETRY_MS / 3 + 5_000);
    expect(mockResolve).toHaveBeenCalledTimes(2);
    expect(hook.result.current.usernames).toEqual(['u_hana']);
    await hook.unmount();
  });
});

describe('forgetStaleUnresolved', () => {
  it('오래된 못 푼 코드만 잊는다 · 바뀐 게 없으면 같은 객체', () => {
    const map = {
      '~aaaaaaa': { username: null, at: 0 },
      '~bbbbbbb': { username: 'u_hana', at: 0 },
      '~ccccccc': { username: null, at: 10_000 },
    };
    expect(forgetStaleUnresolved(map, NEARBY_UNRESOLVED_RETRY_MS - 1)).toBe(map);
    expect(forgetStaleUnresolved(map, NEARBY_UNRESOLVED_RETRY_MS)).toEqual({
      '~bbbbbbb': { username: 'u_hana', at: 0 },
      '~ccccccc': { username: null, at: 10_000 },
    });
  });
});
