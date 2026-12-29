/**
 * 비밀 1:1 헤더 점 — peer 축 재실 신호 (2026-10-24 · QA: 둘 다 방에 1분 넘게 있어도 회색).
 *
 * 채팅 소켓의 room_active 는 서버가 방 멤버에게 돌리는데 비밀 1:1(`sd_…`)은 서버에 방이 없어
 * 아무에게도 안 갔다. peer 축(`POST /signals`)으로 같은 신호를 보내고, 늦게 들어온 쪽이 먼저
 * 와 있던 상대를 알 수 있게 상대의 "들어왔다" 에 한 번 답한다.
 */

type Handler = (event: unknown) => void;

const mockPosts: { type: string; peer_user_id?: string; room_id?: string; payload?: unknown }[] =
  [];
const mockHandlers: Record<string, Handler[]> = {};

jest.mock('@/api/client', () => ({
  apiClient: {
    request: (_endpoint: string, init: { body: (typeof mockPosts)[number] }) => {
      mockPosts.push(init.body);
      return Promise.resolve({ status: 'ok' });
    },
  },
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    onType: (type: string, handler: Handler) => {
      (mockHandlers[type] ??= []).push(handler);
      return () => {
        const list = mockHandlers[type] ?? [];
        const at = list.indexOf(handler);
        if (at >= 0) list.splice(at, 1);
      };
    },
  },
}));

import { renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import type { WsSignalEvent } from '@/api/ws/events';
import { PEER_ACTIVITY, peerActivityUpdate } from '@/features/chats/peer-presence';
import {
  PRESENCE_REPLY_KEY,
  secretDirectPresenceBody,
  shouldAnswerPresence,
  useSecretDirectPresence,
} from '@/features/chats/use-secret-direct-presence';

const ROOM = `sd_${'a'.repeat(64)}`;
const OTHER_ROOM = `sd_${'b'.repeat(64)}`;
const ME = 'alice';
const PEER = 'bobb';

/** 서버 `_queue_signal_for_peer` 가 받는 쪽에 보내는 프레임 — payload 는 최상위로 펴진다. */
function relayed(
  signalType: string,
  over: Record<string, unknown> = {},
  room: string = ROOM,
): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: signalType,
    local_message_id: room,
    peer_user_id: PEER,
    sender: PEER,
    room_id: room,
    ...over,
  } as WsSignalEvent;
}

function emit(type: string, event?: unknown) {
  for (const h of [...(mockHandlers[type] ?? [])]) h(event);
}

let appHandlers: ((s: AppStateStatus) => void)[] = [];

beforeEach(() => {
  mockPosts.length = 0;
  for (const k of Object.keys(mockHandlers)) delete mockHandlers[k];
  appHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    appHandlers.push(handler as (s: AppStateStatus) => void);
    return { remove: () => (appHandlers = appHandlers.filter((h) => h !== handler)) };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function mount() {
  return renderHook(() =>
    useSecretDirectPresence({ roomId: ROOM, peerUserId: PEER, currentUser: ME }),
  );
}

describe('비밀 1:1 재실 신호 — peer 축', () => {
  it('방 id 는 payload 안에 싣는다 — 최상위에 두면 서버가 방 축으로 보내 아무에게도 안 간다', () => {
    const body = secretDirectPresenceBody('room_active', ROOM, PEER);
    expect(body).toEqual({
      type: 'room_active',
      local_message_id: ROOM,
      peer_user_id: PEER,
      payload: { room_id: ROOM },
    });
    expect(body.room_id).toBeUndefined();
  });

  it('받는 쪽(옛 앱도 같은 판정)은 이 프레임으로 "이 방에 있음" 이 된다', () => {
    expect(peerActivityUpdate(relayed('room_active'), ROOM, ME)).toBe(PEER_ACTIVITY.activeHere);
    expect(peerActivityUpdate(relayed('room_inactive'), ROOM, ME)).toBe(PEER_ACTIVITY.activeOther);
    // 다른 방(같은 상대와 방이 둘일 수 있다)의 신호는 이 방 점을 바꾸지 않는다.
    expect(peerActivityUpdate(relayed('room_active', {}, OTHER_ROOM), ROOM, ME)).toBeNull();
  });

  it('들어오면 "있다", 나가면 "없다" 를 상대에게 보내고 구독을 푼다', async () => {
    const view = await mount();
    expect(mockPosts).toEqual([
      expect.objectContaining({
        type: 'room_active',
        peer_user_id: PEER,
        payload: { room_id: ROOM },
      }),
    ]);
    mockPosts.length = 0;
    await view.unmount();
    expect(mockPosts).toEqual([
      expect.objectContaining({
        type: 'room_inactive',
        peer_user_id: PEER,
        payload: { room_id: ROOM },
      }),
    ]);
    expect(mockHandlers.signal ?? []).toHaveLength(0);
    expect(mockHandlers.ws_open ?? []).toHaveLength(0);
  });

  it('상대가 들어오면 한 번 답한다 — 늦게 온 쪽도 먼저 와 있던 사람을 안다', async () => {
    const view = await mount();
    mockPosts.length = 0;
    emit('signal', relayed('room_active'));
    expect(mockPosts).toEqual([
      expect.objectContaining({
        type: 'room_active',
        peer_user_id: PEER,
        payload: { room_id: ROOM, [PRESENCE_REPLY_KEY]: true },
      }),
    ]);
    await view.unmount();
  });

  it('답에는 답하지 않는다 — 주고받기가 끝없이 돌지 않는다', async () => {
    const view = await mount();
    mockPosts.length = 0;
    emit('signal', relayed('room_active', { [PRESENCE_REPLY_KEY]: true }));
    expect(mockPosts).toEqual([]);
    await view.unmount();
  });

  it('다른 방 · 내 신호 · 다른 사람 · 나감 신호에는 답하지 않는다', () => {
    expect(shouldAnswerPresence(relayed('room_active'), ROOM, PEER, ME)).toBe(true);
    expect(shouldAnswerPresence(relayed('room_active', {}, OTHER_ROOM), ROOM, PEER, ME)).toBe(
      false,
    );
    expect(shouldAnswerPresence(relayed('room_active', { sender: ME }), ROOM, PEER, ME)).toBe(
      false,
    );
    expect(shouldAnswerPresence(relayed('room_active', { sender: 'carol' }), ROOM, PEER, ME)).toBe(
      false,
    );
    expect(shouldAnswerPresence(relayed('room_inactive'), ROOM, PEER, ME)).toBe(false);
    // 대소문자만 다른 이름은 같은 사람이다.
    expect(shouldAnswerPresence(relayed('room_active', { sender: 'BOBB' }), ROOM, PEER, ME)).toBe(
      true,
    );
  });

  it('백그라운드면 "없다" 를 보내고, 그동안 온 "들어왔다" 에는 답하지 않는다. 돌아오면 다시 "있다"', async () => {
    const view = await mount();
    mockPosts.length = 0;
    for (const h of appHandlers) h('background');
    expect(mockPosts).toEqual([expect.objectContaining({ type: 'room_inactive' })]);
    mockPosts.length = 0;
    emit('signal', relayed('room_active'));
    expect(mockPosts).toEqual([]);
    for (const h of appHandlers) h('active');
    expect(mockPosts).toEqual([expect.objectContaining({ type: 'room_active' })]);
    await view.unmount();
  });

  it('소켓이 다시 열리면 다시 알린다 — 끊긴 사이 들어온 상대가 답할 수 있게', async () => {
    const view = await mount();
    mockPosts.length = 0;
    emit('ws_open');
    expect(mockPosts).toEqual([
      expect.objectContaining({ type: 'room_active', payload: { room_id: ROOM } }),
    ]);
    await view.unmount();
  });

  it('옛 형식 방 id(상대 username)면 보내지 않는다 — 받는 쪽이 일반 1:1 점으로 읽는다', async () => {
    const view = await renderHook(() =>
      useSecretDirectPresence({ roomId: PEER, peerUserId: PEER, currentUser: ME }),
    );
    emit('signal', relayed('room_active', {}, PEER));
    emit('ws_open');
    for (const h of appHandlers) h('active');
    await view.unmount();
    expect(mockPosts).toEqual([]);
    expect(mockHandlers.signal ?? []).toHaveLength(0);
  });
});
