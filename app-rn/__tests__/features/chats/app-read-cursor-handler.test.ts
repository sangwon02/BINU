/**
 * 앱 전역 읽음 커서 처리 — 방이 열려 있지 않을 때 온 커서 (2026-10-27).
 *
 * ⚠️ 회귀 방어: 커서는 방 화면 안에서만 받아서, 채팅 목록에 있을 때 온 커서는 버려졌고 상대의
 * `req` 도 같은 방을 열어 둔 순간에만 답을 받았다 — 읽음 "1" 이 방을 다시 열 때까지 남았다.
 *
 * 방 판정은 방 화면을 따르되 **교차 누수는 따라 하지 않는다**: 같은 상대의 비밀 1:1 방에서 읽은
 * 커서가 일반 1:1 방 숫자를 내리면 안 된다.
 */

import { act, cleanup, renderHook } from '@testing-library/react-native';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import {
  createAppReadCursorHandler,
  READ_CURSOR_ANSWER_THROTTLE_MS,
  READ_CURSOR_ROOM_KIND,
  resolveAppReadCursor,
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
import {
  __undeliveredReadCursorsForTest,
  clearUndeliveredReadCursors,
  noteReadCursorDelivery,
} from '@/features/chats/read-cursor-undelivered';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import * as roomPolicy from '@/features/chats/use-room-policy';
import { useAuthStore } from '@/store/auth-store';

const ME = 'alice';
const PEER = 'bob';
/** alice 가 방장인 비밀 1:1 방 · bob 이 방장인 방 — 같은 두 사람의 두 방. */
const MINE = secretDirectRoomId(ME, PEER);
const THEIRS = secretDirectRoomId(PEER, ME);
/** bob 과 carol 사이의 방 — alice 와는 상관없다. */
const FOREIGN = secretDirectRoomId(PEER, 'carol');
const GROUP = 'g_' + 'c'.repeat(64);

/** 서버 `_queue_signal_for_peer` 프레임 — payload 가 top-level 로 펴진다. */
function peerFrame(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: READ_CURSOR_SIGNAL,
    // 보낸 쪽(bob)의 일반 1:1 대화 id 는 'alice' 다.
    local_message_id: ME,
    peer_user_id: PEER,
    sender: PEER,
    up_to_ts: 1_000,
    ...over,
  } as WsSignalEvent;
}

/** 서버 `_queue_signal_for_room` 프레임. */
function groupFrame(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: READ_CURSOR_SIGNAL,
    local_message_id: GROUP,
    room_id: GROUP,
    conversation_id: GROUP,
    sender: PEER,
    up_to_ts: 1_000,
    ...over,
  } as WsSignalEvent;
}

function onlineFrame(user: string, status = 'online') {
  return { type: 'presence_change', scope: 'friends', user, name: user, status };
}

const post = jest.fn();
let clock = 1_000_000;

function makeHandler() {
  return createAppReadCursorHandler({ me: ME, post, now: () => clock });
}

function cursorsOf(roomId: string) {
  return useReadReceiptStore.getState().cursors[roomId];
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ status: 'ok', delivered: true });
  clock = 1_000_000;
  __resetReadCursorOpenRoomsForTest();
  __resetReadReceiptPersistForTest();
  clearUndeliveredReadCursors();
  useReadReceiptStore.setState({ cursors: {}, hydrated: true });
  useAuthStore.setState({ signingOut: false });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

describe('resolveAppReadCursor · 방 판정', () => {
  it('방을 지목하지 않은 1:1 프레임은 일반 1:1 방(= 보낸 사람)', () => {
    expect(resolveAppReadCursor(peerFrame(), ME)).toEqual({
      roomId: PEER,
      kind: READ_CURSOR_ROOM_KIND.direct,
      sender: PEER,
      upTo: 1_000,
      req: false,
    });
  });

  it('비밀 1:1 방을 지목하면 그 방 — 나와 보낸 사람 사이의 두 방 모두', () => {
    expect(
      resolveAppReadCursor(peerFrame({ room_id: MINE, local_message_id: MINE }), ME),
    ).toMatchObject({
      roomId: MINE,
      kind: READ_CURSOR_ROOM_KIND.secretDirect,
    });
    expect(resolveAppReadCursor(peerFrame({ room_id: THEIRS }), ME)?.roomId).toBe(THEIRS);
  });

  it('방 필드를 안 싣는 옛 빌드도 local_message_id(방 id) 로 가린다', () => {
    expect(resolveAppReadCursor(peerFrame({ local_message_id: THEIRS }), ME)?.roomId).toBe(THEIRS);
  });

  it('나와 상관없는 비밀 방을 지목하면 받지 않는다 (방 id 는 누구나 계산할 수 있다)', () => {
    expect(resolveAppReadCursor(peerFrame({ room_id: FOREIGN }), ME)).toBeNull();
    expect(resolveAppReadCursor(peerFrame({ local_message_id: FOREIGN }), ME)).toBeNull();
  });

  it('그룹(방 축) 프레임은 서버가 실어 준 방', () => {
    expect(resolveAppReadCursor(groupFrame({ req: 1 }), ME)).toMatchObject({
      roomId: GROUP,
      kind: READ_CURSOR_ROOM_KIND.group,
      req: true,
    });
  });

  it('peer_user_id 를 안 싣던 옛 서버의 1:1 프레임도 보낸 사람 방으로', () => {
    const frame = peerFrame();
    delete (frame as { peer_user_id?: unknown }).peer_user_id;
    expect(resolveAppReadCursor(frame, ME)?.roomId).toBe(PEER);
  });

  it('내 커서 · 다른 신호 · 값이 없는 커서는 받지 않는다', () => {
    expect(
      resolveAppReadCursor(peerFrame({ sender: 'Alice', peer_user_id: 'Alice' }), ME),
    ).toBeNull();
    expect(resolveAppReadCursor(peerFrame({ signal_type: 'delete' }), ME)).toBeNull();
    expect(resolveAppReadCursor(peerFrame({ up_to_ts: 'x' }), ME)).toBeNull();
    expect(resolveAppReadCursor(peerFrame({ up_to_ts: 0 }), ME)).toBeNull();
    expect(resolveAppReadCursor(peerFrame({ sender: '' }), ME)).toBeNull();
  });
});

describe('앱 전역 · 기록', () => {
  it('열려 있지 않은 방의 커서를 기록한다 (단조 증가)', () => {
    const handler = makeHandler();
    handler.onSignal(peerFrame({ up_to_ts: 2_000 }));
    handler.onSignal(peerFrame({ up_to_ts: 1_500 }));
    handler.onSignal(groupFrame({ up_to_ts: 700 }));

    expect(cursorsOf(PEER)).toEqual({ bob: 2_000 });
    expect(cursorsOf(GROUP)).toEqual({ bob: 700 });
  });

  it('⚠️ 같은 상대의 비밀 방 커서는 그 비밀 방에만 — 일반 1:1 방 숫자를 내리지 않는다', () => {
    const handler = makeHandler();
    handler.onSignal(peerFrame({ room_id: MINE, local_message_id: MINE, up_to_ts: 9_000 }));

    expect(cursorsOf(MINE)).toEqual({ bob: 9_000 });
    expect(cursorsOf(PEER)).toBeUndefined();
    expect(cursorsOf(THEIRS)).toBeUndefined();

    handler.onSignal(peerFrame({ up_to_ts: 1_000 }));
    expect(cursorsOf(PEER)).toEqual({ bob: 1_000 });
    expect(cursorsOf(MINE)).toEqual({ bob: 9_000 });
  });

  it('나와 상관없는 비밀 방을 지목한 커서는 어디에도 기록하지 않는다', () => {
    makeHandler().onSignal(peerFrame({ room_id: FOREIGN }));
    expect(useReadReceiptStore.getState().cursors).toEqual({});
  });

  it('열린 방은 건너뛴다 — 방 화면이 받는다', () => {
    const close = markReadCursorRoomOpen(PEER);
    const handler = makeHandler();
    handler.onSignal(peerFrame());
    expect(cursorsOf(PEER)).toBeUndefined();

    close();
    handler.onSignal(peerFrame());
    expect(cursorsOf(PEER)).toEqual({ bob: 1_000 });
  });

  it('저장본을 읽기 전에도 기록한다 — hydrate 가 병합한다', () => {
    useReadReceiptStore.setState({ hydrated: false });
    makeHandler().onSignal(peerFrame());
    expect(cursorsOf(PEER)).toEqual({ bob: 1_000 });
  });

  it('로그아웃 정리 중에는 받지 않는다', () => {
    useAuthStore.setState({ signingOut: true });
    makeHandler().onSignal(peerFrame());
    expect(useReadReceiptStore.getState().cursors).toEqual({});
  });

  it('clearAll(계정 전환 정리) 뒤에는 그 전에 만든 처리기가 아무것도 하지 않는다', async () => {
    const handler = makeHandler();
    await useReadReceiptStore.getState().clearAll();

    handler.onSignal(peerFrame({ req: 1 }));

    expect(useReadReceiptStore.getState().cursors).toEqual({});
    expect(post).not.toHaveBeenCalled();
  });
});

describe('앱 전역 · req 에 답하기', () => {
  it('열려 있지 않은 일반 1:1 방의 req 에 저장된 내 커서로 답한다 (방 화면과 같은 모양 · req 없이)', () => {
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    makeHandler().onSignal(peerFrame({ req: 1 }));

    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toEqual({
      type: READ_CURSOR_SIGNAL,
      localMessageId: PEER,
      peerUserId: PEER,
      payload: { up_to_ts: 5_000 },
    });
  });

  it('비밀 1:1 은 peer 축으로 보내고 방 id 를 payload 에 싣는다', () => {
    useReadReceiptStore.getState().noteRead(MINE, ME, 6_000);
    makeHandler().onSignal(peerFrame({ room_id: MINE, local_message_id: MINE, req: 1 }));

    expect(post.mock.calls[0]![0]).toEqual({
      type: READ_CURSOR_SIGNAL,
      localMessageId: MINE,
      peerUserId: PEER,
      payload: { up_to_ts: 6_000, room_id: MINE },
    });
  });

  it('같은 방에는 10초에 한 번만 답한다 · 다른 방은 따로 센다', () => {
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    useReadReceiptStore.getState().noteRead(MINE, ME, 6_000);
    const handler = makeHandler();

    handler.onSignal(peerFrame({ req: 1 }));
    clock += READ_CURSOR_ANSWER_THROTTLE_MS - 1;
    handler.onSignal(peerFrame({ req: 1 }));
    handler.onSignal(peerFrame({ room_id: MINE, req: 1 }));
    expect(post).toHaveBeenCalledTimes(2);

    clock += 1;
    handler.onSignal(peerFrame({ req: 1 }));
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('기기 시계가 뒤로 가도 다음 req 에 답한다 — 되돌린 시간만큼 막히지 않는다', () => {
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    const handler = makeHandler();

    handler.onSignal(peerFrame({ req: 1 }));
    clock -= 60 * 60 * 1_000; // 한 시간 되돌림.
    handler.onSignal(peerFrame({ req: 1 }));
    expect(post).toHaveBeenCalledTimes(2);

    // 되돌린 뒤로는 다시 10초 제한을 센다.
    handler.onSignal(peerFrame({ req: 1 }));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('저장본을 읽기 전에는 답하지 않는다 (내 커서를 아직 모른다)', () => {
    useReadReceiptStore.setState({ cursors: { [PEER]: { [ME]: 5_000 } }, hydrated: false });
    makeHandler().onSignal(peerFrame({ req: 1 }));
    expect(post).not.toHaveBeenCalled();
  });

  it('내 커서가 없으면 답하지 않는다', () => {
    makeHandler().onSignal(peerFrame({ req: 1 }));
    expect(post).not.toHaveBeenCalled();
    // 상대 커서는 그대로 기록한다.
    expect(cursorsOf(PEER)).toEqual({ bob: 1_000 });
  });

  it('방 정책이 읽음 알림을 막으면 답하지 않는다 (방 화면과 같은 규칙)', () => {
    jest.spyOn(roomPolicy, 'roomReadReceiptEnabled').mockReturnValue(false);
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    makeHandler().onSignal(peerFrame({ req: 1 }));
    expect(post).not.toHaveBeenCalled();
  });

  it('그룹의 req 에는 답하지 않는다', () => {
    useReadReceiptStore.getState().noteRead(GROUP, ME, 5_000);
    makeHandler().onSignal(groupFrame({ req: 1 }));
    expect(post).not.toHaveBeenCalled();
  });

  it('열린 방의 req 에는 답하지 않는다 — 방 화면이 답한다', () => {
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    markReadCursorRoomOpen(PEER);
    makeHandler().onSignal(peerFrame({ req: 1 }));
    expect(post).not.toHaveBeenCalled();
  });

  it('프레임 시각이 기기 시계와 크게 어긋나도 답한다', () => {
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    makeHandler().onSignal(peerFrame({ req: 1, ts: '2001-01-01T00:00:00Z' }));
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('앱 전역 · 상대가 접속하면 못 간 커서를 다시 보낸다', () => {
  it('답이 delivered:false 면 기억했다가 그 사람이 접속할 때 한 번 다시 보낸다', async () => {
    post.mockResolvedValueOnce({ status: 'ok', delivered: false });
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    const handler = makeHandler();
    handler.onSignal(peerFrame({ req: 1 }));
    await settle();
    expect(__undeliveredReadCursorsForTest()).toEqual([{ roomId: PEER, peer: PEER, upTo: 5_000 }]);

    handler.onPresence(onlineFrame(PEER));
    await settle();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]![0]).toEqual({
      type: READ_CURSOR_SIGNAL,
      localMessageId: PEER,
      peerUserId: PEER,
      payload: { up_to_ts: 5_000 },
    });

    // 한 번만 — 전달됐으니 다음 접속에는 보내지 않는다.
    handler.onPresence(onlineFrame(PEER));
    await settle();
    expect(post).toHaveBeenCalledTimes(2);
    expect(__undeliveredReadCursorsForTest()).toEqual([]);
  });

  it('방 화면이 기억한 비밀 1:1 커서도 방 id 를 실어 다시 보낸다 · 그 사이 더 읽었으면 그 값까지', async () => {
    noteReadCursorDelivery({ roomId: MINE, peer: PEER, upTo: 3_000 }, { delivered: false });
    useReadReceiptStore.getState().noteRead(MINE, ME, 4_000);

    makeHandler().onPresence(onlineFrame(PEER));
    await settle();

    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toEqual({
      type: READ_CURSOR_SIGNAL,
      localMessageId: MINE,
      peerUserId: PEER,
      payload: { up_to_ts: 4_000, room_id: MINE },
    });
  });

  it('다른 사람의 접속 · 끊김 알림에는 보내지 않는다', async () => {
    noteReadCursorDelivery({ roomId: PEER, peer: PEER, upTo: 3_000 }, { delivered: false });
    const handler = makeHandler();

    handler.onPresence(onlineFrame('carol'));
    handler.onPresence(onlineFrame(PEER, 'offline'));
    await settle();

    expect(post).not.toHaveBeenCalled();
    expect(__undeliveredReadCursorsForTest()).toHaveLength(1);
  });

  it('응답에 delivered 칸이 없으면(옛 서버) 기억하지 않는다', async () => {
    post.mockResolvedValueOnce({ status: 'ok' });
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    makeHandler().onSignal(peerFrame({ req: 1 }));
    await settle();
    expect(__undeliveredReadCursorsForTest()).toEqual([]);
  });

  it('전송 실패는 조용히 넘긴다 (다음 req · 접속이 안전망)', async () => {
    post.mockRejectedValueOnce(new TypeError('Network request failed'));
    useReadReceiptStore.getState().noteRead(PEER, ME, 5_000);
    makeHandler().onSignal(peerFrame({ req: 1 }));
    await settle();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe('useAppReadCursorHandler', () => {
  function captureSocket() {
    const handlers: Record<string, Set<(e: unknown) => void>> = {};
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      (handlers[type] ??= new Set()).add(cb);
      return () => handlers[type]?.delete(cb);
    }) as never);
    return {
      emit(type: string, event: unknown) {
        for (const cb of handlers[type] ?? []) cb(event);
      },
      count(type: string) {
        return handlers[type]?.size ?? 0;
      },
    };
  }

  it('signal · presence_change 를 구독해 처리하고, 로그아웃하면 떼고 기억을 지운다', async () => {
    const socket = captureSocket();
    const view = await renderHook(
      (props: { name: string }) => useAppReadCursorHandler(props.name),
      {
        initialProps: { name: ME },
      },
    );
    expect(socket.count('signal')).toBe(1);
    expect(socket.count('presence_change')).toBe(1);

    socket.emit('signal', peerFrame({ up_to_ts: 2_000 }));
    expect(cursorsOf(PEER)).toEqual({ bob: 2_000 });

    noteReadCursorDelivery({ roomId: PEER, peer: PEER, upTo: 1 }, { delivered: false });
    await view.rerender({ name: '' });

    expect(socket.count('signal')).toBe(0);
    expect(socket.count('presence_change')).toBe(0);
    expect(__undeliveredReadCursorsForTest()).toEqual([]);
  });
});
