/**
 * 방장 기기가 봉인 GroupState 를 대신 고치는 배선 — 초대 쪽 (2026-10-21).
 *
 * 일반 단톡은 멤버 누구나, 비밀 단톡은 부방장이 초대할 수 있게 됐는데 봉인 state 는 방장
 * 키로만 서명된다. 방장 기기가 초대 알림을 받는 순간 서버 멤버 목록을 확인하고 넣는다.
 */

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

const mockGetGroupState = jest.fn();
const mockUpdateGroupState = jest.fn();
jest.mock('@/features/chats/group-api', () => ({
  getGroupState: (...args: unknown[]) => mockGetGroupState(...args),
  updateGroupState: (...args: unknown[]) => mockUpdateGroupState(...args),
}));

const mockOwnerPriv = jest.fn();
const mockMasterKey = jest.fn();
jest.mock('@/features/chats/group-master-key-store', () => ({
  getGroupOwnerPriv: (...args: unknown[]) => mockOwnerPriv(...args),
  getGroupMasterKey: (...args: unknown[]) => mockMasterKey(...args),
}));

const mockUnseal = jest.fn();
jest.mock('@/features/chats/group-state-crypto', () => ({
  unsealGroupState: (...args: unknown[]) => mockUnseal(...args),
  sealGroupState: (payload: unknown) => ({ encryptedBlob: payload }),
  signGroupState: () => new Uint8Array([9]),
}));

import {
  addMemberToGroupState,
  removeMemberFromGroupState,
} from '@/features/chats/group-membership-reconcile';

const G = 'g_' + 'a'.repeat(64);
const SG = 'sg_' + 'b'.repeat(64);

function member(username: string, role = 'member') {
  return { username, nickname: username, role };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockOwnerPriv.mockResolvedValue(new Uint8Array(32).fill(1));
  mockMasterKey.mockResolvedValue(new Uint8Array(32).fill(2));
  mockGetGroupState.mockResolvedValue({
    encryptedStateBlob: new Uint8Array([1]),
    pinnedOwnerPubKey: new Uint8Array([2]),
  });
  mockUnseal.mockReturnValue({ members: ['owner', 'bob'], epoch: 3, updatedAt: 'x' });
  mockUpdateGroupState.mockResolvedValue(undefined);
});

describe('addMemberToGroupState', () => {
  it('일반 단톡 — 멤버가 초대한 사람을 방장 기기가 봉인 state 에 넣는다 (epoch+1)', async () => {
    mockRequest.mockResolvedValue([member('owner', 'owner'), member('bob'), member('dave')]);

    const result = await addMemberToGroupState(G, 'dave', 'bob', () => 0);

    expect(result).toEqual({ updated: true, reason: 'updated' });
    const put = mockUpdateGroupState.mock.calls[0]![0] as { encryptedStateBlob: unknown };
    expect(put.encryptedStateBlob).toMatchObject({ members: ['owner', 'bob', 'dave'], epoch: 4 });
  });

  it('방장이 아니면 아무것도 안 한다', async () => {
    mockOwnerPriv.mockResolvedValue(null);
    const result = await addMemberToGroupState(G, 'dave', 'bob');
    expect(result.reason).toBe('not-owner');
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
  });

  it('서버 방 멤버가 아니면 넣지 않는다 (알림만으로는 못 넣는다)', async () => {
    mockRequest.mockResolvedValue([member('owner', 'owner'), member('bob')]);
    const result = await addMemberToGroupState(G, 'dave', 'bob');
    expect(result.reason).toBe('not-server-member');
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
  });

  it('이미 들어 있으면 다시 서명하지 않는다', async () => {
    mockRequest.mockResolvedValue([member('owner', 'owner'), member('bob')]);
    const result = await addMemberToGroupState(G, 'bob', 'owner');
    expect(result.reason).toBe('already-present');
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
  });

  it('비밀 단톡 — 부방장이 초대했으면 넣는다', async () => {
    mockRequest.mockResolvedValue([
      member('owner', 'owner'),
      member('bob', 'admin'),
      member('dave'),
    ]);
    const result = await addMemberToGroupState(SG, 'dave', 'bob');
    expect(result).toEqual({ updated: true, reason: 'updated' });
  });

  it('비밀 단톡 — 일반 멤버가 보낸 초대 알림으로는 넣지 않는다', async () => {
    mockRequest.mockResolvedValue([member('owner', 'owner'), member('bob'), member('dave')]);
    const result = await addMemberToGroupState(SG, 'dave', 'bob');
    expect(result.reason).toBe('inviter-not-allowed');
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
  });

  it('실패해도 던지지 않는다 — 알림 처리의 곁가지다', async () => {
    mockRequest.mockRejectedValue(new Error('network'));
    await expect(addMemberToGroupState(G, 'dave', 'bob')).resolves.toEqual({
      updated: false,
      reason: 'failed',
    });
  });
});

/**
 * 회귀 (2026-10-21 · 에뮬 실측): 나감 신호는 서버에 30일 남아 방장이 앱을 다시 켤 때마다
 * 재생된다. 그때마다 이미 재초대된 사람을 정본에서 다시 뺐고, 비밀 단톡에서 그 사람과
 * 서로의 메시지가 잠긴 채로 남았다.
 */
describe('removeMemberFromGroupState', () => {
  const LEFT_AT = Date.parse('2026-10-21T05:38:58.000Z');

  beforeEach(() => {
    mockUnseal.mockReturnValue({ members: ['owner', 'bob', 'carol'], epoch: 3, updatedAt: 'x' });
  });

  it('실시간 나감 — 그 전부터 있던 사람은 뺀다 (서버에서 아직 안 빠졌어도)', async () => {
    mockRequest.mockResolvedValue([
      { ...member('carol'), joined_at: '2026-10-21T04:21:42.367090+00:00' },
    ]);
    const result = await removeMemberFromGroupState(SG, 'carol', () => 0, LEFT_AT);
    expect(result.reason).toBe('updated');
    const put = mockUpdateGroupState.mock.calls[0]![0] as { encryptedStateBlob: unknown };
    expect(put.encryptedStateBlob).toMatchObject({ members: ['owner', 'bob'] });
  });

  it('재생된 옛 나감 — 그 뒤에 다시 들어온 사람은 빼지 않는다', async () => {
    mockRequest.mockResolvedValue([
      { ...member('carol'), joined_at: '2026-10-21T05:41:39.190203+00:00' },
    ]);
    const result = await removeMemberFromGroupState(SG, 'carol', () => 0, LEFT_AT);
    expect(result.reason).toBe('rejoined');
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
  });

  it('사건 시각을 모르거나 멤버 목록을 못 받으면 예전처럼 뺀다', async () => {
    expect((await removeMemberFromGroupState(SG, 'carol', () => 0)).reason).toBe('updated');
    mockRequest.mockRejectedValue(new Error('offline'));
    mockUnseal.mockReturnValue({ members: ['owner', 'bob', 'carol'], epoch: 3, updatedAt: 'x' });
    expect((await removeMemberFromGroupState(SG, 'carol', () => 0, LEFT_AT)).reason).toBe(
      'updated',
    );
  });
});
