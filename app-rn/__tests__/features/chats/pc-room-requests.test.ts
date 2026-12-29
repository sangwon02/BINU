/** 내 PC 가 부탁한 단톡 일 — 옛 앱 멤버에게 전달 · 만들기 · 초대 · 나가기 (2026-12-10). */

import { ApiRequestError } from '@/api/client';
import { toBase64 } from '@/crypto/encoding';
import { deriveGroupId } from '@/crypto/group/group-identity';

const mockRequest = jest.fn(async (..._a: unknown[]) => ({}));
jest.mock('@/api/client', () => {
  const real = jest.requireActual('@/api/client');
  return { ...real, apiClient: { request: (...a: unknown[]) => mockRequest(...a) } };
});
const mockSeal = jest.fn(async (..._a: unknown[]) => [] as { id: string; error: unknown }[]);
jest.mock('@/features/chats/group-resend-on-key-request', () => ({
  sealAndSendGroupRow: (...a: unknown[]) => mockSeal(...a),
}));
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: async (id: string) => (id === 'gone' ? null : new Uint8Array(32)),
}));
jest.mock('@/features/chats/normal-gate-outgoing', () => ({
  protectOutgoingIfRoomGated: async (t: string) => t,
}));
const mockJoin = jest.fn(async (i: { otherMemberIds: string[] }) => ({
  delivered: i.otherMemberIds,
}));
const mockDistribute = jest.fn(async (_g: string, ids: string[]) => ({
  delivered: ids,
  failed: [],
}));
const mockCreate = jest.fn(async (..._a: unknown[]) => ({}));
jest.mock('@/features/chats/normal-group-lifecycle-client', () => {
  class NormalGroupInviteError extends Error {
    stage: string;
    underlying: unknown;
    constructor(...[stage, , , underlying]: [string, string, string, unknown]) {
      super(stage);
      this.stage = stage;
      this.underlying = underlying;
    }
  }
  return {
    NormalGroupInviteError,
    joinNormalGroup: (i: { otherMemberIds: string[] }) => mockJoin(i),
    distributeSenderKeyToMembers: (g: string, ids: string[]) => mockDistribute(g, ids),
    createNormalGroup: (...a: unknown[]) => mockCreate(...a),
  };
});
const mockInvite = jest.fn(async (_g: string, id: string) => ({ delivered: [id] }));
jest.mock('@/features/chats/use-normal-group', () => ({
  inviteToNormalGroup: (g: string, id: string) => mockInvite(g, id),
}));
const mockNotice = jest.fn();
jest.mock('@/features/chats/invite-notice-signal', () => ({
  sendInviteNotice: (i: unknown) => mockNotice(i),
}));
const mockLeave = jest.fn(async (_i: unknown): Promise<unknown> => null);
jest.mock('@/features/chats/leave-conversation', () => ({
  leaveConversation: (i: unknown) => mockLeave(i),
}));
const mockKeys = new Map<string, Uint8Array>();
jest.mock('@/features/chats/group-master-key-store', () => ({
  saveGroupMasterKey: async (g: string, k: Uint8Array) => void mockKeys.set(g, k),
  getGroupMasterKey: async (g: string) => mockKeys.get(g) ?? null,
}));
let mockDirectRows: { timestamp: number }[] = [];
jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  useNormalSignalMessageStore: {
    getState: () => ({ dao: { loadByConversation: async () => mockDirectRows } }),
  },
}));
const mockKnown = new Map<string, Set<string>>();
jest.mock('@/features/chats/skdm-delivery-tracker', () => ({
  loadSkdmDelivered: async (g: string) => mockKnown.get(g),
  seedSkdmDelivered: async (g: string, ids: string[]) => {
    mockKnown.set(g, new Set(ids));
    return mockKnown.get(g);
  },
  persistSkdmDelivered: () => undefined,
}));

import { NormalGroupInviteError } from '@/features/chats/normal-group-lifecycle-client';
import {
  relayPcGroupText,
  runPcRoomCommand,
  savePcRoomKey,
} from '@/features/chats/pc-room-requests';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';

const KEY = new Uint8Array(32).fill(5);
const G = deriveGroupId(KEY, 'g');
const ID = 'ab'.repeat(16);

/** 내 단톡 체인 — null 이면 이 휴대폰에서 방을 연 적이 없다. */
function deps(chain: { messageNumber: number } | null) {
  return {
    currentUserId: 'me',
    sessionStore: {
      loadSenderChain: async () =>
        chain && { ownChain: { chainKey: new Uint8Array(32), ...chain }, otherChains: new Map() },
    },
    now: () => 1,
  } as never;
}
const relay = (to: string[], chain: { messageNumber: number } | null = { messageNumber: 3 }) =>
  relayPcGroupText({ groupId: G, messageId: ID, timestamp: 7, text: '글' }, to, deps(chain));
const command = (over: Record<string, unknown>) =>
  runPcRoomCommand(
    { v: 1, type: 'room_command', id: ID, ts: 100, room: G, ...over } as never,
    {
      ...(deps(null) as object),
    } as never,
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockKnown.clear();
  mockKeys.clear();
  mockDirectRows = [];
});

describe('relayPcGroupText', () => {
  it('부탁받은 사람에게만 원래 id · 시각으로 보내고, 내 열쇠가 없는 사람에게는 먼저 준다', async () => {
    mockKnown.set(G, new Set(['olda', 'newbie']));
    await relay(['olda', 'oldb', 'me', 'gone']);
    expect(mockDistribute).toHaveBeenCalledWith(G, ['oldb', 'gone']);
    // 암호화는 한 번 — 사람 수만큼 내 단톡 열쇠가 나아가지 않는다
    expect(mockSeal).toHaveBeenCalledTimes(1);
    expect(mockSeal.mock.calls[0]![2]).toMatchObject([{ id: 'olda' }, { id: 'oldb' }]);
    expect(mockSeal.mock.calls[0]![1]).toMatchObject({ timestamp: 7, body: '글', silent: false });
    expect([...mockKnown.get(G)!]).toEqual(['olda', 'newbie', 'oldb', 'gone']);
  });

  it('이 휴대폰에서 방을 연 적이 없으면 열쇠부터 만든다', async () => {
    await relay(['olda'], null);
    expect(mockJoin).toHaveBeenCalledWith({ groupId: G, otherMemberIds: ['olda'] });
    expect(mockSeal).toHaveBeenCalledTimes(1);
  });

  it('연결 문제로 못 보낸 사람만 돌려주고, 서버가 거절한 사람은 뺀다', async () => {
    mockSeal.mockResolvedValueOnce([
      { id: 'olda', error: new ApiRequestError(403, 'no') },
      { id: 'oldb', error: new ApiRequestError(0, 'timeout') },
    ]);
    expect(await relay(['olda', 'oldb', 'oldc'])).toEqual(['oldb']);
    mockJoin.mockRejectedValueOnce(new Error('offline')); // 열쇠부터 못 줬다
    expect(await relay(['olda', 'me'], null)).toEqual(['olda']);
    expect(mockSeal).toHaveBeenCalledTimes(1);
  });

  it('전달이 500번 쌓일 때마다 새 앱 멤버에게도 지금 열쇠를 준다', async () => {
    mockKnown.set(G, new Set(['olda', 'newbie']));
    await relay(['olda'], { messageNumber: 499 });
    expect(mockDistribute).not.toHaveBeenCalled();
    await relay(['olda'], { messageNumber: 500 });
    expect(mockDistribute.mock.calls).toEqual([[G, ['newbie']]]);
  });
});

describe('runPcRoomCommand', () => {
  const create = {
    op: 'create',
    title: '방',
    members: [{ id: 'bob', name: 'B' }],
  };

  it('PC 가 준 열쇠로 방을 만들고, 같은 부탁이 다시 와도(409) 이어서 끝낸다', async () => {
    await savePcRoomKey(G, toBase64(KEY));
    expect(await command(create)).toEqual({ ok: true });
    expect(mockRequest.mock.calls[0]![1]).toMatchObject({
      method: 'POST',
      body: { id: G, title: '방', member_usernames: ['bob'] },
    });
    mockRequest.mockRejectedValueOnce(new ApiRequestError(409, 'exists'));
    expect(await command(create)).toEqual({ ok: true });
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('방 id 가 열쇠와 안 맞으면 만들지 않는다 · 서버가 거절하면 실패, 연결 문제면 던진다', async () => {
    await savePcRoomKey(G, toBase64(new Uint8Array(32).fill(6)));
    expect(await command(create)).toEqual({ ok: false });
    expect(mockRequest).not.toHaveBeenCalled();
    await savePcRoomKey(G, toBase64(KEY));
    mockRequest.mockRejectedValueOnce(new ApiRequestError(403, 'not a friend'));
    expect(await command(create)).toEqual({ ok: false });
    mockRequest.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(command(create)).rejects.toThrow('Network');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('초대 — 못 들어간 사람만 실패로 알리고, 열쇠만 못 간 사람은 들어간 것으로 친다', async () => {
    mockInvite
      .mockRejectedValueOnce(
        new NormalGroupInviteError('server-invite', G, 'x', new ApiRequestError(403, 'no')),
      )
      .mockRejectedValueOnce(new NormalGroupInviteError('key-distribution', G, 'y', new Error()));
    const members = ['x', 'y', 'z'].map((id) => ({ id, name: id.toUpperCase() }));
    expect(await command({ op: 'invite', members })).toEqual({ ok: false, failed: ['x'] });
    expect(mockNotice.mock.calls).toEqual([[{ roomId: G, inviteeId: 'z', displayName: 'Z' }]]);
    const lines = useSystemNoticeStore.getState().byRoom[G] ?? [];
    expect(lines.map((l) => l.text)).toEqual(['Z님이 초대되었습니다.']);
  });

  it('1:1 나가기 — PC 에서 나간 뒤에 온 글이 있으면 지우지 않는다', async () => {
    mockDirectRows = [{ timestamp: 99 }, { timestamp: 101 }];
    expect(await command({ op: 'leave', room: 'bob' })).toEqual({ ok: true });
    expect(mockLeave).not.toHaveBeenCalled();
    mockDirectRows = [{ timestamp: 99 }];
    await command({ op: 'leave', room: 'bob' });
    expect(mockLeave.mock.calls[0]![0]).toMatchObject({
      roomId: 'bob',
      isGroup: false,
      peerUserId: 'bob',
    });
    await command({ op: 'leave' });
    expect(mockLeave.mock.calls[1]![0]).toMatchObject({ roomId: G, isGroup: true });
  });

  it('서버에서 못 나갔으면 다시 하고, 이미 멤버가 아니면 나간 것이다', async () => {
    mockLeave.mockResolvedValueOnce(new ApiRequestError(503, 'down'));
    await expect(command({ op: 'leave' })).rejects.toThrow('down');
    mockLeave.mockResolvedValueOnce(new ApiRequestError(404, 'gone'));
    expect(await command({ op: 'leave' })).toEqual({ ok: true });
  });
});
