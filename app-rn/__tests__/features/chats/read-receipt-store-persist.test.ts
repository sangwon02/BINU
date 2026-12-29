/**
 * 읽음 커서 저장 — **언제** SecureStore 에 쓰는가 (2026-10-27).
 *
 * ⚠️ 회귀 방어 두 가지:
 *   1. 저장본을 읽기 전에 쓰면, 이번 세션에 받은 커서 몇 개가 저장본 전체(다른 방들의 읽음
 *      정보)를 덮어쓴다 — 읽음 표시가 되살아나는 원인이다. 읽고 병합한 뒤 한 번 쓴다.
 *   2. 커서가 오를 때마다 바로 쓰면 쌓인 메시지를 풀 때 같은 JSON 을 수십 번 쓴다 — 마지막
 *      변경 뒤 500ms 에 한 번 쓴다. `clearAll`(계정 전환) 뒤에는 이전 계정 커서를 쓰지 않는다.
 */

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

import * as SecureStore from 'expo-secure-store';

import {
  __flushReadReceiptPersistForTest,
  __resetReadReceiptPersistForTest,
  PERSIST_DEBOUNCE_MS,
  PERSIST_MAX_WAIT_MS,
  readReceiptStorageGeneration,
  useReadReceiptStore,
} from '@/features/chats/read-receipt-store';

const KEY = 'binu.chats.read-cursors';
const backing = (SecureStore as unknown as { __store: Map<string, string> }).__store;
const setItem = SecureStore.setItemAsync as jest.Mock;
const getItem = SecureStore.getItemAsync as jest.Mock;
const deleteItem = SecureStore.deleteItemAsync as jest.Mock;

function stored(): Record<string, Record<string, number>> {
  const raw = backing.get(KEY);
  return raw ? (JSON.parse(raw) as Record<string, Record<string, number>>) : {};
}

beforeEach(() => {
  jest.useFakeTimers();
  backing.clear();
  setItem.mockClear();
  getItem.mockClear();
  deleteItem.mockClear();
  __resetReadReceiptPersistForTest();
  useReadReceiptStore.setState({ cursors: {}, hydrated: false });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('읽음 커서 저장 · hydrate 순서', () => {
  it('저장본을 읽기 전에는 쓰지 않는다 — 읽고 병합한 뒤 한 번 쓴다', async () => {
    backing.set(KEY, JSON.stringify({ room_old: { bob: 500 } }));
    const { noteRead, hydrate } = useReadReceiptStore.getState();

    noteRead('room_new', 'carol', 900);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 4);
    expect(setItem).not.toHaveBeenCalled();

    await hydrate();
    // 병합 — 저장본의 다른 방도, 읽기 전에 받은 커서도 남는다.
    expect(useReadReceiptStore.getState().cursors).toEqual({
      room_old: { bob: 500 },
      room_new: { carol: 900 },
    });
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ room_old: { bob: 500 }, room_new: { carol: 900 } });
  });

  it('읽기 전에 받은 커서가 저장본보다 오래됐으면 저장본 값이 남는다', async () => {
    backing.set(KEY, JSON.stringify({ r: { bob: 2_000 } }));
    useReadReceiptStore.getState().noteRead('r', 'bob', 1_000);

    await useReadReceiptStore.getState().hydrate();

    expect(useReadReceiptStore.getState().cursors.r?.bob).toBe(2_000);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);
    // 바뀐 것이 없으니 쓰지 않는다.
    expect(setItem).not.toHaveBeenCalled();
  });

  it('동시에 여러 곳에서 hydrate 해도 한 번만 읽는다', async () => {
    const { hydrate } = useReadReceiptStore.getState();
    await Promise.all([hydrate(), hydrate(), hydrate()]);
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(useReadReceiptStore.getState().hydrated).toBe(true);
  });

  it('읽기 전에 비운 방(나가기 · 폭파)은 저장본의 옛 커서로 되살아나지 않는다', async () => {
    backing.set(KEY, JSON.stringify({ gone: { bob: 500 }, kept: { bob: 700 } }));
    useReadReceiptStore.getState().clearRoom('gone');

    await useReadReceiptStore.getState().hydrate();

    expect(useReadReceiptStore.getState().cursors.gone).toBeUndefined();
    expect(useReadReceiptStore.getState().cursors.kept?.bob).toBe(700);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);
    expect(stored()).toEqual({ kept: { bob: 700 } });
  });
});

describe('읽음 커서 저장 · 모아서 한 번', () => {
  beforeEach(async () => {
    await useReadReceiptStore.getState().hydrate();
  });

  it('잇단 변경은 마지막 변경 뒤 500ms 에 한 번만 쓴다', async () => {
    const { noteRead } = useReadReceiptStore.getState();
    for (let i = 1; i <= 20; i += 1) noteRead('r', 'bob', i * 100);

    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS - 1);
    expect(setItem).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ r: { bob: 2_000 } });
  });

  it('변경이 끊이지 않아도 최대 대기 시간 안에는 쓴다', async () => {
    const { noteRead } = useReadReceiptStore.getState();
    let ts = 1;
    for (let elapsed = 0; elapsed < PERSIST_MAX_WAIT_MS; elapsed += 300) {
      noteRead('r', 'bob', ts++);
      await jest.advanceTimersByTimeAsync(300);
    }
    expect(setItem).toHaveBeenCalled();
  });

  it('바뀌지 않는 커서(옛 값)는 저장을 예약하지 않는다', async () => {
    const { noteRead } = useReadReceiptStore.getState();
    noteRead('r', 'bob', 1_000);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);
    setItem.mockClear();

    noteRead('r', 'bob', 500);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 2);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('방 수 상한은 그대로 50 이다', async () => {
    const { noteRead } = useReadReceiptStore.getState();
    for (let i = 1; i <= 60; i += 1) noteRead(`r${i}`, 'bob', i);
    const rooms = Object.keys(useReadReceiptStore.getState().cursors);
    expect(rooms).toHaveLength(50);
    // 가장 최근에 읽힌 방부터 남는다.
    expect(rooms).toContain('r60');
    expect(rooms).not.toContain('r1');
  });
});

describe('읽음 커서 저장 · clearAll (계정 전환)', () => {
  beforeEach(async () => {
    await useReadReceiptStore.getState().hydrate();
  });

  it('예약된 저장을 버리고 세대를 올린다 — 이전 계정 커서를 다시 쓰지 않는다', async () => {
    useReadReceiptStore.getState().noteRead('r', 'bob', 1_000);
    const before = readReceiptStorageGeneration();

    await useReadReceiptStore.getState().clearAll();
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 4);

    expect(readReceiptStorageGeneration()).toBe(before + 1);
    expect(setItem).not.toHaveBeenCalled();
    expect(deleteItem).toHaveBeenCalledWith(KEY);
    expect(backing.has(KEY)).toBe(false);
    expect(useReadReceiptStore.getState().cursors).toEqual({});
  });

  it('쓰는 중이던 저장이 끝난 뒤에 지운다 — 늦게 끝난 쓰기가 저장본을 되살리지 않는다', async () => {
    let releaseWrite: () => void = () => {};
    setItem.mockImplementationOnce(
      (k: string, v: string) =>
        new Promise<void>((resolve) => {
          releaseWrite = () => {
            backing.set(k, v);
            resolve();
          };
        }),
    );
    useReadReceiptStore.getState().noteRead('r', 'bob', 1_000);
    await jest.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS); // 쓰기 시작 — 아직 안 끝남.
    expect(setItem).toHaveBeenCalledTimes(1);

    const cleared = useReadReceiptStore.getState().clearAll();
    releaseWrite();
    await cleared;

    expect(backing.has(KEY)).toBe(false);
  });

  it('clearAll 전에 시작된 hydrate 는 결과를 버린다', async () => {
    useReadReceiptStore.setState({ cursors: {}, hydrated: false });
    __resetReadReceiptPersistForTest();
    backing.set(KEY, JSON.stringify({ r: { bob: 500 } }));

    const hydrating = useReadReceiptStore.getState().hydrate();
    await useReadReceiptStore.getState().clearAll();
    await hydrating;

    expect(useReadReceiptStore.getState().cursors).toEqual({});
  });

  it('clearAll 뒤 새 계정의 커서는 다시 저장된다', async () => {
    await useReadReceiptStore.getState().clearAll();
    useReadReceiptStore.getState().noteRead('r2', 'dave', 42);
    await __flushReadReceiptPersistForTest();
    expect(stored()).toEqual({ r2: { dave: 42 } });
  });
});
