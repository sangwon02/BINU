/**
 * 서버가 다시 주는 1:1 읽음 커서 (/ws 접속 때 · 2026-10-27) — 앱 전역 처리가 맞게 기록하는지.
 *
 * 서버는 받는 사람이 꺼져 있을 때 온 1:1 커서의 마지막 값을 (보낸 사람, 방 범위)마다 기억했다가
 * /ws 에 붙으면 라이브와 같은 모양으로, `req` 없이 재생 표시(`replay: true`)를 달아 다시 준다
 * (server `replay_peer_read_cursors`). 재접속마다 다시 오므로 같은 프레임을 여러 번 받아도 결과가
 * 같아야 하고, 일반 1:1 과 비밀 1:1 두 방이 섞이면 안 되고, 앱이 막 켜져 저장본을 읽기 전에 와도
 * 남아야 한다.
 *
 * ⚠️ 회귀 방어: 열린 비밀 1:1 방 화면은 방을 지목하지 않은 커서도 받는다(옛 발신 빌드 호환). 일반
 * 1:1 커서의 재생도 방을 지목하지 않아, 비밀 방을 연 채 재접속할 때마다 비밀 메시지의 "1" 이
 * 지워졌다. 이제 재생은 방 화면이 받지 않고 앱 전역 처리가 **열린 방까지** 엄격하게 기록한다.
 */

import * as SecureStore from 'expo-secure-store';
import { act, cleanup, renderHook } from '@testing-library/react-native';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import {
  createAppReadCursorHandler,
  resolveReplayedReadCursor,
  useAppReadCursorHandler,
} from '@/features/chats/app-read-cursor-handler';
import {
  __resetReadReceiptPersistForTest,
  useReadReceiptStore,
} from '@/features/chats/read-receipt-store';
import {
  __resetReadCursorOpenRoomsForTest,
  markReadCursorRoomOpen,
  READ_CURSOR_SIGNAL,
} from '@/features/chats/read-cursor-signal';
import { clearUndeliveredReadCursors } from '@/features/chats/read-cursor-undelivered';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { useReadReceipts } from '@/features/chats/use-read-receipts';
import { useAuthStore } from '@/store/auth-store';

// babel-jest 가 import 위로 끌어올린다 — 저장본을 읽기 전 · 후 병합을 보려고 Map 으로 받친다.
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

// 방 화면(`useReadReceipts`)의 전송 · 앱 전역 처리의 답 — 몇 번 나갔는지만 센다. 응답은 오지 않는다.
const mockSent: unknown[] = [];
jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: undefined }) }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({
    mutate: () => {},
    mutateAsync: (vars: unknown) => {
      mockSent.push(vars);
      return new Promise(() => {});
    },
  }),
  postSignalRequest: (vars: unknown) => {
    mockSent.push(vars);
    return new Promise(() => {});
  },
}));

const ME = 'alice';
const PEER = 'bob';
/** alice 가 방장인 비밀 1:1 방 · bob 이 방장인 방 — 같은 두 사람의 두 방. */
const MINE = secretDirectRoomId(ME, PEER);
const THEIRS = secretDirectRoomId(PEER, ME);

const KEY = 'binu.chats.read-cursors';
const backing = (SecureStore as unknown as { __store: Map<string, string> }).__store;

/**
 * 서버 `peer_read_cursor_frame` 이 만드는 프레임 — 라이브 peer 축 프레임과 같은 키 · 순서,
 * `req` 없음, 맨 뒤에 재생 표시, `ts` 는 서버가 받은 시각(며칠 전일 수 있다).
 */
function replayFrame(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    ts: '2026-10-20T03:00:00+00:00',
    signal_type: READ_CURSOR_SIGNAL,
    // 보낸 쪽(bob)의 일반 1:1 대화 id 는 'alice' 다.
    local_message_id: ME,
    peer_user_id: PEER,
    sender: PEER,
    up_to_ts: 1_000,
    replay: true,
    ...over,
  } as WsSignalEvent;
}

/** 같은 커서의 라이브 프레임 — 재생 표시가 없다. */
function liveFrame(over: Record<string, unknown> = {}): WsSignalEvent {
  const { replay: _replay, ts: _ts, ...live } = replayFrame(over) as Record<string, unknown>;
  return live as WsSignalEvent;
}

/** 새 앱이 보낸 비밀 1:1 커서의 재생 — payload 의 방 필드가 그대로 실린다. */
function secretReplay(roomId: string, upTo: number): WsSignalEvent {
  return replayFrame({ local_message_id: roomId, room_id: roomId, up_to_ts: upTo });
}

const post = jest.fn();

function makeHandler() {
  return createAppReadCursorHandler({ me: ME, post, now: () => 1_000_000 });
}

function cursors() {
  return useReadReceiptStore.getState().cursors;
}

beforeEach(() => {
  backing.clear();
  mockSent.length = 0;
  post.mockReset();
  post.mockResolvedValue({ status: 'ok', delivered: true });
  __resetReadCursorOpenRoomsForTest();
  __resetReadReceiptPersistForTest();
  clearUndeliveredReadCursors();
  useReadReceiptStore.setState({ cursors: {}, hydrated: true });
  useAuthStore.setState({ signingOut: false });
});

describe('서버 재생 프레임 · 앱 전역 처리', () => {
  it('접속 때 한꺼번에 온 프레임 — 일반 · 비밀 두 방이 각자 방에 · req 가 없으니 답하지 않는다', () => {
    // 내 커서가 있어도(답할 수 있어도) req 가 없으면 답하지 않는다.
    for (const room of [PEER, MINE, THEIRS]) useReadReceiptStore.getState().noteRead(room, ME, 50);
    const handler = makeHandler();

    handler.onSignal(replayFrame({ up_to_ts: 300 }));
    handler.onSignal(secretReplay(MINE, 70));
    // 방 필드를 안 싣는 옛 빌드의 커서 — 서버는 local_message_id 그대로 다시 준다.
    handler.onSignal(replayFrame({ local_message_id: THEIRS, up_to_ts: 900 }));

    expect(cursors()[PEER]).toEqual({ alice: 50, bob: 300 });
    expect(cursors()[MINE]).toEqual({ alice: 50, bob: 70 });
    expect(cursors()[THEIRS]).toEqual({ alice: 50, bob: 900 });
    expect(post).not.toHaveBeenCalled();
  });

  it('재접속마다 같은 프레임이 다시 와도 결과가 같다 · 라이브로 받은 더 큰 값을 내리지 않는다', () => {
    const handler = makeHandler();
    handler.onSignal(replayFrame({ up_to_ts: 5_000, ts: '2026-10-27T12:00:00+00:00' }));

    handler.onSignal(replayFrame({ up_to_ts: 3_000 }));
    handler.onSignal(replayFrame({ up_to_ts: 3_000 }));
    handler.onSignal(secretReplay(MINE, 70));
    handler.onSignal(secretReplay(MINE, 70));

    expect(cursors()[PEER]).toEqual({ bob: 5_000 });
    expect(cursors()[MINE]).toEqual({ bob: 70 });
    expect(post).not.toHaveBeenCalled();
  });

  it('⚠️ 열린 비밀 방 + 방을 지목하지 않은 재생 → 비밀 방은 그대로 · 일반 1:1 방에만 기록', () => {
    markReadCursorRoomOpen(MINE);
    markReadCursorRoomOpen(THEIRS);
    const handler = makeHandler();

    handler.onSignal(replayFrame({ up_to_ts: 300 }));

    expect(cursors()[MINE]).toBeUndefined();
    expect(cursors()[THEIRS]).toBeUndefined();
    expect(cursors()[PEER]).toEqual({ bob: 300 });
  });

  it('⚠️ 열린 일반 방 + 비밀 방 재생 → 일반 방은 그대로 · 그 비밀 방에만 기록', () => {
    markReadCursorRoomOpen(PEER);
    const handler = makeHandler();

    handler.onSignal(secretReplay(MINE, 70));
    // 방 필드를 안 싣는 옛 빌드의 커서 — local_message_id 가 방 id 다.
    handler.onSignal(replayFrame({ local_message_id: THEIRS, up_to_ts: 900 }));

    expect(cursors()[PEER]).toBeUndefined();
    expect(cursors()[MINE]).toEqual({ bob: 70 });
    expect(cursors()[THEIRS]).toEqual({ bob: 900 });
  });

  it('열린 방이어도 재생은 여기서 기록한다 — 방 화면은 재생을 받지 않는다', () => {
    markReadCursorRoomOpen(PEER);
    markReadCursorRoomOpen(MINE);
    const handler = makeHandler();

    handler.onSignal(replayFrame({ up_to_ts: 300 }));
    handler.onSignal(secretReplay(MINE, 70));

    expect(cursors()[PEER]).toEqual({ bob: 300 });
    expect(cursors()[MINE]).toEqual({ bob: 70 });
  });

  it('라이브 프레임은 예전 그대로 — 열린 방은 건너뛴다 (방 화면이 받고 답한다)', () => {
    markReadCursorRoomOpen(PEER);
    markReadCursorRoomOpen(MINE);
    const handler = makeHandler();

    handler.onSignal(liveFrame({ up_to_ts: 300, req: 1 }));
    handler.onSignal(liveFrame({ local_message_id: MINE, room_id: MINE, up_to_ts: 70 }));

    expect(cursors()).toEqual({});
    expect(post).not.toHaveBeenCalled();
  });

  it('재생에 req 가 달려 와도 답하지 않는다 · 열려 있지 않은 방이어도', () => {
    for (const room of [PEER, MINE]) useReadReceiptStore.getState().noteRead(room, ME, 50);
    const handler = makeHandler();

    handler.onSignal(replayFrame({ up_to_ts: 300, req: 1 }));
    handler.onSignal(secretReplay(MINE, 70));
    handler.onSignal(replayFrame({ local_message_id: MINE, room_id: MINE, req: 1 }));

    expect(cursors()[PEER]).toEqual({ alice: 50, bob: 300 });
    expect(cursors()[MINE]).toEqual({ alice: 50, bob: 1_000 });
    expect(post).not.toHaveBeenCalled();
  });

  it('엄격한 판정 — 남의 비밀 방 · 비밀 방이 아닌 방 지목 · 방 축 · 내 것은 어디에도 기록하지 않는다', () => {
    const handler = makeHandler();
    const foreign = secretDirectRoomId(PEER, 'carol');

    handler.onSignal(replayFrame({ local_message_id: foreign, room_id: foreign }));
    handler.onSignal(replayFrame({ local_message_id: foreign }));
    // 서버는 비밀 방이 아닌 방 필드를 기억하지 않는다 — 이런 재생은 만들지 않는다.
    handler.onSignal(replayFrame({ room_id: 'g_' + 'c'.repeat(64) }));
    // 재생은 1:1(peer 축)뿐이다.
    handler.onSignal(replayFrame({ peer_user_id: undefined }));
    handler.onSignal(replayFrame({ sender: ME, peer_user_id: ME }));

    expect(cursors()).toEqual({});
  });
});

describe('resolveReplayedReadCursor', () => {
  it('방을 지목하지 않았으면 일반 1:1 방 · 비밀 방을 지목했으면 그 방 · req 는 늘 false', () => {
    expect(resolveReplayedReadCursor(replayFrame({ req: 1 }), ME)).toMatchObject({
      roomId: PEER,
      req: false,
    });
    expect(resolveReplayedReadCursor(secretReplay(THEIRS, 5), ME)).toMatchObject({
      roomId: THEIRS,
      upTo: 5,
      req: false,
    });
    expect(resolveReplayedReadCursor(replayFrame({ conversation_id: 'r_other' }), ME)).toBeNull();
  });
});

describe('서버 재생 프레임 · 정리 · 저장본', () => {
  it('로그아웃 정리 중 · 계정 전환 정리 뒤에는 기록하지 않는다 (열린 방도)', async () => {
    markReadCursorRoomOpen(PEER);
    useAuthStore.setState({ signingOut: true });
    makeHandler().onSignal(replayFrame());
    expect(cursors()).toEqual({});

    useAuthStore.setState({ signingOut: false });
    const before = makeHandler();
    await useReadReceiptStore.getState().clearAll();
    before.onSignal(replayFrame());
    expect(cursors()).toEqual({});
  });

  it('저장본을 읽기 전에 온 프레임도 hydrate 뒤에 남는다 — 저장본의 더 큰 값은 그대로', async () => {
    backing.set(KEY, JSON.stringify({ [PEER]: { bob: 200 }, [MINE]: { bob: 9_000 } }));
    useReadReceiptStore.setState({ cursors: {}, hydrated: false });
    const handler = makeHandler();

    // /ws 재생이 앱 시작 때 hydrate 보다 먼저 도착했다.
    handler.onSignal(replayFrame({ up_to_ts: 300 }));
    handler.onSignal(secretReplay(MINE, 70));
    await useReadReceiptStore.getState().hydrate();

    expect(cursors()[PEER]).toEqual({ bob: 300 });
    expect(cursors()[MINE]).toEqual({ bob: 9_000 });
  });
});

/**
 * 열린 방 화면은 재생을 받지 않는다 — 앱 전역 처리가 저장소에 기록하고, 방 화면은 그 저장소를
 * 구독하므로(`useReadReceiptStore((s) => s.cursors[방])`) 다시 그린다. 실제처럼 두 구독이 같은
 * 소켓에서 같은 프레임을 받는다.
 */
describe('열린 방 화면 · 재생은 앱 전역 처리의 기록으로 다시 그린다', () => {
  function fakeSocket() {
    const handlers: Record<string, Set<(e: unknown) => void>> = {};
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      (handlers[type] ??= new Set()).add(cb);
      return () => handlers[type]?.delete(cb);
    }) as never);
    return (event: WsSignalEvent) => {
      for (const cb of handlers.signal ?? []) cb(event);
    };
  }

  /** `(app)/_layout` 의 앱 전역 처리 + 열린 1:1 방 화면 하나. */
  function renderOpenRoom(roomId: string) {
    return renderHook(() => {
      useAppReadCursorHandler(ME);
      return useReadReceipts({
        conversationId: roomId,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
        signalTargetId: PEER,
      });
    });
  }

  const myMessage = { timestamp: 1_000, senderId: ME };

  afterEach(async () => {
    await cleanup();
    jest.restoreAllMocks();
  });

  it('⚠️ 열린 비밀 방 + 방을 지목하지 않은 재생 → 비밀 메시지의 "1" 은 그대로 · 일반 방에 기록', async () => {
    const emit = fakeSocket();
    const { result } = await renderOpenRoom(MINE);
    expect(result.current(myMessage)).toBe(1);

    await act(async () => {
      emit(replayFrame({ up_to_ts: 5_000 }));
    });

    expect(result.current(myMessage)).toBe(1);
    expect(cursors()[MINE]?.[PEER]).toBeUndefined();
    expect(cursors()[PEER]).toEqual({ bob: 5_000 });
  });

  it('열린 비밀 방 + 그 방을 지목한 재생 → 앱 전역 처리가 기록하고 방 화면이 다시 그린다', async () => {
    const emit = fakeSocket();
    const { result } = await renderOpenRoom(MINE);

    await act(async () => {
      emit(secretReplay(THEIRS, 5_000));
    });
    expect(result.current(myMessage)).toBe(1);

    await act(async () => {
      emit(secretReplay(MINE, 1_000));
    });
    expect(result.current(myMessage)).toBe(0);
    expect(cursors()[MINE]?.[PEER]).toBe(1_000);
  });

  it('⚠️ 열린 일반 방 + 비밀 방 재생 → 일반 방 "1" 그대로 · 일반 재생이면 사라진다', async () => {
    const emit = fakeSocket();
    const { result } = await renderOpenRoom(PEER);

    await act(async () => {
      emit(secretReplay(MINE, 5_000));
      emit(replayFrame({ local_message_id: THEIRS, up_to_ts: 5_000 }));
    });
    expect(result.current(myMessage)).toBe(1);
    expect(cursors()[MINE]).toEqual({ bob: 5_000 });
    expect(cursors()[THEIRS]).toEqual({ bob: 5_000 });

    await act(async () => {
      emit(replayFrame({ up_to_ts: 1_000 }));
    });
    expect(result.current(myMessage)).toBe(0);
  });

  it('재생의 req 에는 방 화면도 앱 전역 처리도 답하지 않는다 · 라이브 req 에는 방 화면이 한 번 답한다', async () => {
    const emit = fakeSocket();
    await renderOpenRoom(PEER);
    // 방에 들어가며 보내는 첫 커서(req 포함).
    expect(mockSent).toHaveLength(1);

    await act(async () => {
      emit(replayFrame({ req: 1 }));
    });
    expect(mockSent).toHaveLength(1);

    await act(async () => {
      emit(liveFrame({ req: 1 }));
    });
    expect(mockSent).toHaveLength(2);
  });

  it('라이브 프레임은 예전 그대로 — 열린 비밀 방은 방을 지목하지 않은 옛 커서를 받는다', async () => {
    const emit = fakeSocket();
    const { result } = await renderOpenRoom(MINE);

    await act(async () => {
      emit(liveFrame({ up_to_ts: 1_000 }));
    });

    expect(result.current(myMessage)).toBe(0);
    // 앱 전역 처리도 예전처럼 같은 프레임을 일반 1:1 방(열려 있지 않다)에 기록한다.
    expect(cursors()[PEER]).toEqual({ bob: 1_000 });
  });
});
