/**
 * 폭파를 **누른 사람 본인 기기**도 깨끗해지는가.
 *
 * ⚠️ 회귀 (2026-08-16 감사): 비대칭이 있었다.
 *   - 폭파 신호를 **받은** 기기 → `app-blast-handler` 가
 *     `purgeSecretRoomLocal` + `purgeGroupRoomLocal` 을 둘 다 돌려 깨끗해진다.
 *   - 폭파를 **누른** 기기 → `purgeSecretRoomLocal` 만 돌았다.
 *
 * 그룹 메시지·요약·Sender Chain 은 `purgeSecretRoomLocal` 이 보는 1:1 저장소가
 * 아니라 `useNormalGroupStore`(`binu-normal-groups.db`) 에 산다. 그래서 방을 없앤
 * 사람 폰에 그 방 흔적이 제일 오래 남았다.
 *
 * 이 스위트는 `blastSecretConversation` 이 **두 저장소를 모두** 정리하는지, 그리고
 * 순서 계약(릴레이 → 서버 row 삭제 → 로컬 폐기)이 유지되는지를 고정한다.
 */

const mockRequest = jest.fn(async (..._args: unknown[]) => ({}) as unknown);
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

const mockPurgeSecret = jest.fn(async (..._args: unknown[]) => undefined);
const mockPurgeGroup = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/features/chats/secret-room-purge', () => ({
  purgeSecretRoomLocal: (...args: unknown[]) => mockPurgeSecret(...args),
  purgeGroupRoomLocal: (...args: unknown[]) => mockPurgeGroup(...args),
}));

const mockSendAuthorOffline = jest.fn();
jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    sendAuthorOffline: (...args: unknown[]) => mockSendAuthorOffline(...args),
  },
}));

// 그룹 폭파는 방장 서명키로 서버에 인가받는다 — 키 조회와 서명만 대역으로 세운다.
jest.mock('@/features/chats/group-master-key-store', () => ({
  getGroupOwnerPriv: async () => new Uint8Array(32).fill(7),
}));
jest.mock('@/features/chats/group-state-crypto', () => ({
  signGroupState: () => new Uint8Array(64).fill(9),
}));

import { blastSecretConversation } from '@/features/chats/secret-blast';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';

const SECRET_GROUP = `sg_${'a'.repeat(64)}`;
const NORMAL_GROUP = `g_${'b'.repeat(64)}`;

beforeEach(() => {
  mockRequest.mockClear();
  mockRequest.mockResolvedValue({});
  mockPurgeSecret.mockClear();
  mockPurgeGroup.mockClear();
  mockSendAuthorOffline.mockClear();
});

describe('폭파 실행자 본인 기기 정리', () => {
  it('비밀 그룹을 폭파하면 그룹 저장소도 함께 지운다', async () => {
    await blastSecretConversation({ conversationId: SECRET_GROUP, username: 'alice' });

    expect(mockPurgeSecret).toHaveBeenCalledWith(SECRET_GROUP);
    // 회귀 지점: 예전에는 이 줄이 없어서 방장 폰에만 그룹 데이터가 남았다.
    expect(mockPurgeGroup).toHaveBeenCalledWith(SECRET_GROUP);
  });

  it('일반 단톡방(g_)도 같은 규칙이다', async () => {
    await blastSecretConversation({ conversationId: NORMAL_GROUP, username: 'alice' });

    expect(mockPurgeGroup).toHaveBeenCalledWith(NORMAL_GROUP);
  });

  it('비밀 1:1 은 그룹 저장소를 건드리지 않는다', async () => {
    const room = secretDirectRoomId('alice', 'bob');
    await blastSecretConversation({ conversationId: room, username: 'alice', peerUserId: 'bob' });

    expect(mockPurgeSecret).toHaveBeenCalledWith(room);
    expect(mockPurgeGroup).not.toHaveBeenCalled();
  });

  it('순서 계약 유지 — 릴레이가 로컬 폐기보다 먼저다', async () => {
    // 먼저 지우면 서버가 릴레이 대상(멤버)을 못 찾아 아무에게도 지시가 안 간다.
    const order: string[] = [];
    mockRequest.mockImplementation(async (path: unknown) => {
      order.push(String(path));
      return {};
    });
    mockPurgeSecret.mockImplementation(async () => {
      order.push('purge:secret');
    });
    mockPurgeGroup.mockImplementation(async () => {
      order.push('purge:group');
    });

    await blastSecretConversation({ conversationId: SECRET_GROUP, username: 'alice' });

    const firstPurge = order.findIndex((s) => s.startsWith('purge:'));
    const signalAt = order.findIndex((s) => s.includes('signal'));
    expect(signalAt).toBeGreaterThanOrEqual(0);
    expect(signalAt).toBeLessThan(firstPurge);
  });

  it('릴레이가 실패하면 로컬을 지우지 않는다 (내 것만 날아가는 최악 방지)', async () => {
    mockRequest.mockRejectedValueOnce(new Error('network'));

    await expect(
      blastSecretConversation({ conversationId: SECRET_GROUP, username: 'alice' }),
    ).rejects.toThrow();

    expect(mockPurgeSecret).not.toHaveBeenCalled();
    expect(mockPurgeGroup).not.toHaveBeenCalled();
  });
});

/**
 * 폭파 뒤 author_offline 의 범위 (2026-10-20).
 *
 * 같은 상대와 방이 둘(H(alice,bob) · H(bob,alice))일 수 있다. 범위 없는 author_offline
 * 은 상대가 내 키를 통째로 버리게 해(`flushAuthor`) 폭파하지 않은 다른 방까지 잠갔다.
 * 비밀 1:1 은 그 상대 · 그 방으로 좁혀 보낸다 — 받는 쪽은 그 방 키만 놓는다.
 */
describe('폭파 · author_offline 범위', () => {
  it('비밀 1:1 은 그 상대 · 그 방만 회수한다', async () => {
    const room = secretDirectRoomId('alice', 'bob');
    await blastSecretConversation({ conversationId: room, username: 'alice', peerUserId: 'bob' });

    expect(mockSendAuthorOffline).toHaveBeenCalledTimes(1);
    expect(mockSendAuthorOffline).toHaveBeenCalledWith('alice', ['bob'], [room]);
    // 같은 상대의 다른 방(bob 이 방장)은 범위에 없다.
    const [, , rooms] = mockSendAuthorOffline.mock.calls[0] as [string, string[], string[]];
    expect(rooms).not.toContain(secretDirectRoomId('bob', 'alice'));
  });

  it('그룹 · 상대를 모르는 옛 id 는 예전 그대로 범위 없이 보낸다', async () => {
    await blastSecretConversation({ conversationId: SECRET_GROUP, username: 'alice' });
    await blastSecretConversation({
      conversationId: secretDirectRoomId('alice', 'bob'),
      username: 'alice',
    });

    expect(mockSendAuthorOffline).toHaveBeenNthCalledWith(1, 'alice');
    expect(mockSendAuthorOffline).toHaveBeenNthCalledWith(2, 'alice');
  });
});
