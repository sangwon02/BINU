/**
 * 일반 채팅 모듈 보호 · '모듈 없으면 가리기' 를 켜면 **이전 글도** 가린다 (2026-11-03 · 사용자 결정).
 *
 * 보내는 쪽이 켜거나 끄면 그 방에 신호(`module_gate`)를 보낸다. 받는 쪽은 그 시각 이전의 보낸 사람 글을 켰으면
 * 보호 표시로 싸서, 껐으면 풀어서 다시 저장한다. 신호보다 늦게 온 그 이전 글도 같은 규칙으로 저장한다.
 */
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockSecure.delete(k);
  },
}));

const mockPostSignal = jest.fn();
jest.mock('@/api/hooks/useMessages', () => ({
  ...jest.requireActual('@/api/hooks/useMessages'),
  postSignalRequest: (...args: unknown[]) => mockPostSignal(...args),
}));

import { ApiRequestError } from '@/api/client';
import type { WsSignalEvent } from '@/api/ws/events';
import { handleMessageActionSignal } from '@/features/chats/app-message-action-handler';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { InMemoryNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
import { isSealedBodyText } from '@/features/chats/normal-sealed-envelope';
import { presentNormalRow } from '@/features/chats/normal-sealed-present';
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
import {
  adjustIncomingBody,
  peerGateOf,
  usePeerModuleGateStore,
} from '@/features/chats/module-gate-peer';
import { applyPeerModuleGate } from '@/features/chats/module-gate-peer-apply';
import {
  __pendingModuleGateSignals,
  clearModuleGateOutbox,
  dropModuleGateSignal,
  flushModuleGateOutbox,
  queueModuleGateSignal,
  queueModuleGateSignals,
} from '@/features/chats/module-gate-outbox';
import {
  configureModuleGateEffects,
  useModuleGateRoomStore,
} from '@/features/chats/module-gate-room-store';
import { protectOutgoingBody } from '@/features/chats/normal-gate-outgoing';
import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import { useAuthStore } from '@/store/auth-store';

function dm(id: string, senderId: string, bodyText: string, timestamp: number): NormalMessage {
  return {
    messageId: id,
    conversationId: 'bob',
    senderId,
    recipientId: senderId === 'bob' ? 'me' : 'bob',
    bodyText,
    timestamp,
    status: 'delivered',
  };
}

const bodiesOf = async (room: string) =>
  Object.fromEntries(
    (await useNormalSignalMessageStore.getState().dao!.loadByConversation(room)).map((m) => [
      m.messageId,
      m.bodyText,
    ]),
  );

beforeEach(async () => {
  mockSecure.clear();
  mockPostSignal.mockReset();
  await usePeerModuleGateStore.getState().clearAll();
  await clearModuleGateOutbox();
  configureModuleGateEffects(null);
  useAuthStore.setState({ username: 'me' });
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  useNormalSignalMessageStore.getState().bind(dao);
  const gdao = new InMemoryNormalGroupMessageDao();
  await gdao.open();
  useNormalGroupStore.getState().bind(gdao);
});

describe('받는 쪽 · 1:1', () => {
  beforeEach(async () => {
    const dao = useNormalSignalMessageStore.getState().dao!;
    await dao.insertMessage(dm('b1', 'bob', '예전 글', 1_000));
    await dao.insertMessage(dm('m1', 'me', '내 글', 1_500));
    await dao.insertMessage(dm('b2', 'bob', '켠 뒤 글', 3_000));
  });

  it('켜면 그 시각 이전의 상대 글만 보호 표시로 싼다 — 내 글 · 그 뒤 글은 그대로', async () => {
    expect(await applyPeerModuleGate('bob', 'bob', true, 2_000)).toBe(1);
    const bodies = await bodiesOf('bob');
    expect(isSealedBodyText(bodies.b1)).toBe(true);
    expect(bodies.m1).toBe('내 글');
    expect(bodies.b2).toBe('켠 뒤 글');
    // 화면은 평소처럼 — 상대 모듈이 없으면 가리고, 붙어 있으면 원래 글.
    const row = dm('b1', 'bob', bodies.b1 as string, 1_000);
    expect(presentNormalRow(row, () => false).row.lockedByAuthorId).toBe('bob');
    expect(presentNormalRow(row, () => true).row.bodyText).toBe('예전 글');
  });

  it('끄면 그 시각 이전의 상대 보호 글을 모두 푼다 — 켜 있는 동안 보낸 글도', async () => {
    const dao = useNormalSignalMessageStore.getState().dao!;
    await dao.insertMessage(dm('b3', 'bob', protectOutgoingBody('켜 있을 때', 'bob'), 4_000));
    await applyPeerModuleGate('bob', 'bob', true, 2_000);
    expect(await applyPeerModuleGate('bob', 'bob', false, 5_000)).toBe(2);
    const bodies = await bodiesOf('bob');
    expect(bodies.b1).toBe('예전 글');
    expect(bodies.b3).toBe('켜 있을 때');
  });

  it('같은 신호가 다시 오거나 옛 신호가 늦게 오면 아무것도 안 한다', async () => {
    await applyPeerModuleGate('bob', 'bob', false, 5_000);
    expect(await applyPeerModuleGate('bob', 'bob', true, 2_000)).toBe(0);
    expect((await bodiesOf('bob')).b1).toBe('예전 글');
  });

  it('켬 · 끔 신호가 겹쳐 와도(재접속 때 연달아 재생) 마지막 신호대로 된다', async () => {
    await Promise.all([
      applyPeerModuleGate('bob', 'bob', true, 2_000),
      applyPeerModuleGate('bob', 'bob', false, 2_500),
    ]);
    expect((await bodiesOf('bob')).b1).toBe('예전 글');
    await Promise.all([
      applyPeerModuleGate('bob', 'bob', false, 2_600),
      applyPeerModuleGate('bob', 'bob', true, 2_700),
    ]);
    expect(isSealedBodyText((await bodiesOf('bob')).b1)).toBe(true);
  });

  it('저장소가 아직 안 열렸으면 기다렸다가 적용한다 (앱을 막 켰을 때)', async () => {
    const dao = useNormalSignalMessageStore.getState().dao!;
    useNormalSignalMessageStore.setState({ dao: null });
    const pendingApply = applyPeerModuleGate('bob', 'bob', true, 2_000);
    await new Promise((r) => setTimeout(r, 10));
    useNormalSignalMessageStore.getState().bind(dao);
    expect(await pendingApply).toBe(1);
  });

  it('다시 쓰기에 실패하면 기록을 되돌린다 — 같은 신호가 다시 오면 다시 적용된다', async () => {
    const spy = jest
      .spyOn(useNormalSignalMessageStore.getState(), 'rewriteAuthorRows')
      .mockRejectedValueOnce(new Error('disk'));
    await expect(applyPeerModuleGate('bob', 'bob', true, 2_000)).rejects.toThrow('disk');
    expect(peerGateOf('bob', 'bob')).toBeUndefined();
    spy.mockRestore();
    expect(await applyPeerModuleGate('bob', 'bob', true, 2_000)).toBe(1);
  });

  it('신호보다 늦게 도착한 그 이전 글도 같은 규칙으로 저장한다', async () => {
    await applyPeerModuleGate('bob', 'bob', true, 2_000);
    expect(isSealedBodyText(adjustIncomingBody('bob', 'bob', 1_200, '늦게 온 예전 글'))).toBe(true);
    expect(adjustIncomingBody('bob', 'bob', 2_500, '그 뒤 글')).toBe('그 뒤 글');
    expect(adjustIncomingBody('bob', 'carol', 1_200, '다른 사람')).toBe('다른 사람');
  });

  it('신호로 받는다 — 보낸 사람 글에만 적용하고, 내가 보낸 신호 · 깨진 신호는 무시한다', async () => {
    const signal = (over: Partial<Record<string, unknown>>) =>
      ({
        type: 'signal',
        signal_type: 'module_gate',
        local_message_id: 'module_gate',
        sender: 'bob',
        peer_user_id: 'bob',
        gate_on: true,
        gate_at: 2_000,
        ...over,
      }) as unknown as WsSignalEvent;
    await handleMessageActionSignal(signal({ gate_on: 'yes' }));
    expect((await bodiesOf('bob')).b1).toBe('예전 글');
    await handleMessageActionSignal(signal({}));
    expect(isSealedBodyText((await bodiesOf('bob')).b1)).toBe(true);
  });
});

describe('받는 쪽 · 단톡', () => {
  it('켜면 그 사람의 이전 글만 싼다 — 다른 멤버 글은 그대로', async () => {
    const G = 'g_' + 'a'.repeat(64);
    const dao = useNormalGroupStore.getState().dao!;
    const row = (id: string, senderId: string, bodyText: string, timestamp: number) => ({
      messageId: id,
      groupId: G,
      senderId,
      bodyText,
      timestamp,
      status: 'delivered' as const,
    });
    await dao.insertMessage(row('g1', 'bob', '밥 예전 글', 1_000));
    await dao.insertMessage(row('g2', 'carol', '캐럴 글', 1_100));
    expect(await applyPeerModuleGate(G, 'bob', true, 2_000)).toBe(1);
    const bodies = Object.fromEntries(
      (await dao.loadByGroup(G)).map((m) => [m.messageId, m.bodyText]),
    );
    expect(isSealedBodyText(bodies.g1)).toBe(true);
    expect(bodies.g2).toBe('캐럴 글');
  });

  it('비밀 단톡은 건드리지 않는다', async () => {
    expect(await applyPeerModuleGate('sg_' + 'b'.repeat(64), 'bob', true, 2_000)).toBe(0);
  });
});

describe('보내는 쪽 · 신호 줄', () => {
  it('1:1 은 상대가 받을 때까지 다시 보낸다 — 간격을 늘려 가며, 단톡은 방 축으로 한 번', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      // 상대가 접속해 있지 않다 — 서버가 버린다.
      mockPostSignal.mockResolvedValue({ delivered: false });
      queueModuleGateSignal('bob', true, 2_000);
      await flushModuleGateOutbox();
      expect(__pendingModuleGateSignals().bob).toMatchObject({ on: true, at: 2_000, tries: 1 });
      expect(mockPostSignal).toHaveBeenCalledTimes(1);
      expect(mockPostSignal).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'module_gate',
          peerUserId: 'bob',
          payload: { gate_on: true, gate_at: 2_000 },
        }),
      );
      // 다음 시도 시각 전에는 다시 보내지 않는다.
      await flushModuleGateOutbox();
      expect(mockPostSignal).toHaveBeenCalledTimes(1);
      // 1분 뒤 · 상대가 들어왔다.
      now.mockReturnValue(10_000 + 61_000);
      mockPostSignal.mockResolvedValue({ delivered: true });
      await flushModuleGateOutbox();
      expect(__pendingModuleGateSignals().bob).toBeUndefined();

      const G = 'g_' + 'c'.repeat(64);
      queueModuleGateSignal(G, false, 3_000);
      await flushModuleGateOutbox();
      expect(mockPostSignal).toHaveBeenLastCalledWith(expect.objectContaining({ roomId: G }));
      expect(__pendingModuleGateSignals()[G]).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('여러 방을 한 번에 바꿔도 방마다 한 번씩만 보낸다', async () => {
    mockPostSignal.mockResolvedValue({ delivered: false });
    queueModuleGateSignals([
      { room: 'bob', on: true },
      { room: 'carol', on: true },
      { room: 'dave', on: true },
    ]);
    await flushModuleGateOutbox();
    expect(mockPostSignal).toHaveBeenCalledTimes(3);
  });

  it('서버가 거절(403)하면 버리고, 7일이 지나도 못 보내면 버리고, 내가 차단한 상대는 올리지 않는다', async () => {
    mockPostSignal.mockRejectedValue(new ApiRequestError(403, 'Peer relation not established'));
    queueModuleGateSignal('bob', true);
    await flushModuleGateOutbox();
    expect(__pendingModuleGateSignals().bob).toBeUndefined();

    mockPostSignal.mockReset();
    mockPostSignal.mockResolvedValue({ delivered: false });
    const now = jest.spyOn(Date, 'now').mockReturnValue(8 * 24 * 60 * 60_000);
    try {
      queueModuleGateSignal('carol', true, 1_000);
      await flushModuleGateOutbox();
      expect(__pendingModuleGateSignals().carol).toBeUndefined();
      expect(mockPostSignal).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }

    useBlockedUsersStore.setState({ usernames: new Set(['dave']) });
    try {
      queueModuleGateSignal('dave', true);
      expect(__pendingModuleGateSignals().dave).toBeUndefined();
    } finally {
      useBlockedUsersStore.setState({ usernames: new Set() });
    }
  });

  it('방을 나가면 그 방으로 보낼 신호를 버린다', async () => {
    mockPostSignal.mockResolvedValue({ delivered: false });
    queueModuleGateSignal('bob', true);
    await flushModuleGateOutbox();
    dropModuleGateSignal('bob');
    expect(__pendingModuleGateSignals().bob).toBeUndefined();
  });

  it('설정이 실제로 바뀐 방에만 알린다 — 전체 스위치는 방에서 따로 정하지 않은 방만', async () => {
    const changes: { room: string; on: boolean }[] = [];
    configureModuleGateEffects({
      knownRooms: () => ['bob', 'carol', 'dave'],
      onChange: (c) => changes.push(...c),
    });
    await useModuleGateRoomStore.getState().clearAll();
    useModuleGateRoomStore.getState().setRoom('carol', true);
    useModuleGateRoomStore.getState().setRoom('carol', true);
    useModuleGateRoomStore.getState().setAll(true);
    expect(changes).toEqual([
      { room: 'carol', on: true },
      { room: 'bob', on: true },
      { room: 'dave', on: true },
    ]);
  });
});
