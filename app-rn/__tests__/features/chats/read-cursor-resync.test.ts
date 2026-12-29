/**
 * 읽음 표시가 **되살아나지 않는지** — 끊김·재진입 이후의 회복 경로.
 *
 * ⚠️ 회귀 방어: 커서는 값이 전진할 때만 나간다. 그래서 한쪽이 읽음 상태를 잃으면
 * (네트워크가 끊겼다 붙거나, 방을 나갔다 들어오거나, 앱을 다시 켜거나) 상대는 보낼 것이
 * 없다 — 이미 읽었기 때문이다. 처음 구현은 커서를 메모리에만 두고 방을 나갈 때 지우기까지
 * 해서, 그 순간 안읽음 1 이 영영 되살아났다(2026-07-28 실기기 제보).
 *
 * 두 겹으로 막는다:
 *   1. 기기에 저장 — 다시 들어와도, 앱을 다시 켜도 남아 있다.
 *   2. 재동기화 요청(`req`) — 방에 들어가거나 재연결되면 내 커서를 요청과 함께 보내고,
 *      받은 쪽이 자기 커서를 한 번 되쏜다.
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

// 방 화면은 전송마다 `mutateAsync` 의 promise 로 결과를 받는다 — 이 스위트는 보낸 모양만 본다.
const mockMutate = jest.fn((_vars: unknown) => new Promise(() => {}));
jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: undefined }) }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutateAsync: mockMutate }),
}));

import { act, cleanup, renderHook } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';

import { chatSocket } from '@/api/ws/socket-client';
import {
  __flushReadReceiptPersistForTest,
  __resetReadReceiptPersistForTest,
  useReadReceiptStore,
} from '@/features/chats/read-receipt-store';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { READ_CURSOR_SIGNAL, useReadReceipts } from '@/features/chats/use-read-receipts';

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;

const ROOM = 'r_aaaaaaaaaaaaaaaa';
const ME = 'alice';
const PEER = 'bob';

function frame(over: Record<string, unknown> = {}) {
  return {
    type: 'signal',
    signal_type: READ_CURSOR_SIGNAL,
    local_message_id: ROOM,
    room_id: ROOM,
    conversation_id: ROOM,
    sender: PEER,
    up_to_ts: 1_000,
    ...over,
  };
}

/** 소켓 구독을 가로채 핸들러를 잡아 둔다(신호를 직접 흘리기 위해). */
function captureSocket() {
  const handlers: Record<string, ((e: unknown) => void)[]> = {};
  jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
  jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: (e: unknown) => void) => {
    (handlers[type] ??= []).push(cb);
    return () => {};
  }) as never);
  return {
    emit(type: string, event: unknown) {
      for (const cb of handlers[type] ?? []) cb(event);
    },
  };
}

function renderReceipts(latestSeenTs: number) {
  return renderHook(() =>
    useReadReceipts({
      conversationId: ROOM,
      currentUser: ME,
      latestSeenTs,
      expectedReaders: 1,
      peerMessages: [],
    }),
  );
}

beforeEach(() => {
  store.clear();
  mockMutate.mockClear();
  __resetReadReceiptPersistForTest();
  useReadReceiptStore.setState({ cursors: {}, hydrated: false });
});

afterEach(() => {
  // 이 레포는 RNTL 자동 cleanup 을 쓰지 않는다 — 남겨 두면 다음 테스트의 렌더가
  // 이전 트리 위에서 돌아 result.current 가 비는 등 이상하게 깨진다.
  cleanup();
  jest.restoreAllMocks();
});

describe('읽음 커서 · 기기 저장', () => {
  it('방을 나가도(언마운트) 그 방 커서를 버리지 않는다', async () => {
    const socket = captureSocket();
    const view = await renderReceipts(1_000);

    await act(async () => {
      socket.emit('signal', frame({ up_to_ts: 1_000 }));
    });
    expect(view.result.current({ timestamp: 1_000, senderId: ME })).toBe(0);

    // 방을 나간다. 예전에는 여기서 clearRoom 이 돌아 다시 들어오면 1 로 되살아났다.
    view.unmount();
    expect(useReadReceiptStore.getState().cursors[ROOM]?.[PEER]).toBe(1_000);
  });

  it('앱을 다시 켜도(메모리 비움) 저장본으로 복구된다', async () => {
    // 저장은 저장본을 읽은 뒤에만, 잠깐 모았다가 한 번 한다 (2026-10-27 · 저장 debounce).
    await useReadReceiptStore.getState().hydrate();
    useReadReceiptStore.getState().noteRead(ROOM, PEER, 1_000);
    await act(async () => {
      await __flushReadReceiptPersistForTest();
    });
    expect(store.get('binu.chats.read-cursors')).toContain(String(1_000));

    // 앱 재시작 — 메모리는 비었고 hydrate 만으로 되살아나야 한다.
    useReadReceiptStore.setState({ cursors: {}, hydrated: false });
    await useReadReceiptStore.getState().hydrate();
    expect(useReadReceiptStore.getState().cursors[ROOM]?.[PEER]).toBe(1_000);
  });
});

describe('읽음 커서 · 재동기화', () => {
  it('방에 들어가면 첫 커서에 "네 것도 알려 줘"(req) 를 붙여 보낸다', async () => {
    captureSocket();
    await renderReceipts(1_000);

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const payload = (mockMutate.mock.calls[0]?.[0] as { payload: Record<string, unknown> }).payload;
    expect(payload.up_to_ts).toBe(1_000);
    expect(payload.req).toBe(1);
  });

  it('상대의 req 요청에는 내 커서를 요청 없이 되쏜다(무한 왕복 방지)', async () => {
    const socket = captureSocket();
    await renderReceipts(1_000);
    mockMutate.mockClear();

    await act(async () => {
      socket.emit('signal', frame({ up_to_ts: 500, req: 1 }));
    });

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const payload = (mockMutate.mock.calls[0]?.[0] as { payload: Record<string, unknown> }).payload;
    expect(payload.up_to_ts).toBe(1_000);
    expect(payload.req).toBeUndefined();
  });

  it('요청 없는(req 없는) 커서에는 되쏘지 않는다', async () => {
    const socket = captureSocket();
    await renderReceipts(1_000);
    mockMutate.mockClear();

    await act(async () => {
      socket.emit('signal', frame({ up_to_ts: 500 }));
    });

    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('재연결(ws_open) 되면 커서를 요청과 함께 다시 보낸다', async () => {
    const socket = captureSocket();
    await renderReceipts(1_000);
    mockMutate.mockClear();

    await act(async () => {
      socket.emit('ws_open', { type: 'ws_open' });
    });

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const payload = (mockMutate.mock.calls[0]?.[0] as { payload: Record<string, unknown> }).payload;
    expect(payload.req).toBe(1);
  });

  it('"읽음 알림" 을 끈 방에서는 요청에도 답하지 않는다', async () => {
    const socket = captureSocket();
    await renderHook(() =>
      useReadReceipts({
        conversationId: ROOM,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        sendReadReceipts: false,
      }),
    );
    mockMutate.mockClear();

    await act(async () => {
      socket.emit('signal', frame({ up_to_ts: 500, req: 1 }));
    });

    expect(mockMutate).not.toHaveBeenCalled();
  });
});

/**
 * 비밀 1:1 발신 — 커서에 **방 id** 를 싣는다 (2026-10-20).
 *
 * 같은 상대와 방이 둘(H(나,상대) · H(상대,나))일 수 있어 받는 쪽이 어느 방 커서인지
 * 알아야 한다. 라우팅은 그대로 peer 축이고(서버는 `sd_` 방을 모른다), 방 id 는 payload
 * 안에 둔다 — 최상위 `room_id` 로 실으면 서버가 방 축으로 라우팅해 아무에게도 안 간다.
 */
describe('읽음 커서 · 비밀 1:1 방 지목', () => {
  const MINE = secretDirectRoomId(ME, PEER);
  const THEIRS = secretDirectRoomId(PEER, ME);

  function renderSecretRoom(roomId: string) {
    return renderHook(() =>
      useReadReceipts({
        conversationId: roomId,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
        signalTargetId: PEER,
      }),
    );
  }

  function sentVars(index = 0): Record<string, unknown> {
    return mockMutate.mock.calls[index]?.[0] as Record<string, unknown>;
  }

  it('peer 축으로 보내고 방 id 는 payload 에 싣는다', async () => {
    captureSocket();
    await renderSecretRoom(MINE);

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const vars = sentVars();
    expect(vars.peerUserId).toBe(PEER);
    expect(vars.roomId).toBeUndefined();
    expect(vars.localMessageId).toBe(MINE);
    expect((vars.payload as Record<string, unknown>).room_id).toBe(MINE);
  });

  it('일반 1:1 · 그룹은 방 id 를 싣지 않는다 (예전 그대로)', async () => {
    captureSocket();
    await renderHook(() =>
      useReadReceipts({
        conversationId: PEER,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
      }),
    );
    await renderReceipts(1_000);

    expect(mockMutate).toHaveBeenCalledTimes(2);
    expect((sentVars(0).payload as Record<string, unknown>).room_id).toBeUndefined();
    expect((sentVars(1).payload as Record<string, unknown>).room_id).toBeUndefined();
  });

  it('다른 방에서 온 재동기화 요청에는 이 방 커서를 되쏘지 않는다', async () => {
    const socket = captureSocket();
    await renderSecretRoom(MINE);
    mockMutate.mockClear();

    await act(async () => {
      socket.emit('signal', {
        type: 'signal',
        signal_type: READ_CURSOR_SIGNAL,
        local_message_id: THEIRS,
        room_id: THEIRS,
        peer_user_id: PEER,
        sender: PEER,
        up_to_ts: 500,
        req: 1,
      });
    });

    expect(mockMutate).not.toHaveBeenCalled();
  });
});
