/**
 * 방 나가기 · 로컬 정리 계약 테스트 (`leave-conversation.ts` + `secret-room-purge.ts`).
 *
 * ## 이 스위트가 막는 회귀
 *
 * "비밀방 나가기" 를 눌러도 비밀 **그룹** 대화가 기기에 그대로 남았다. 원인은
 * `purgeSecretRoomLocal` 이 비밀 **1:1** 저장소(옛 SQLite · SQLCipher · K_author)만
 * 지웠다는 것 — 라이브 비밀 그룹의 메시지는 Sender Keys 스택을 그대로 재사용하는
 * `useNormalGroupStore`(`binu-normal-groups.db`)에 산다. 두 파일 어디에도
 * `useNormalGroupStore` 참조가 없었다. 사용자는 지웠다고 믿는데 안 지워진 상태였고,
 * 비밀채팅에서 이건 특히 나쁘다.
 *
 * 타입체크로는 안 잡히는 종류의 누락이라(아무것도 안 부르는 게 컴파일 에러일 리 없다)
 * "나가면 그룹 저장소가 비워진다" 를 실제 store + in-memory DAO 로 못 박는다.
 * 그룹 store 는 진짜를 쓰고(그게 검증 대상이다), 비밀 1:1 저장소 · 모듈 · 소켓처럼
 * 이 테스트의 관심 밖인 경계만 mock 한다.
 */

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

// `mock` 접두사는 jest.mock 팩토리 호이스팅 규칙(babel-plugin-jest-hoist)이 요구한다.
const mockSocketSend = jest.fn();
const mockSendAuthorOffline = jest.fn();
const mockNormalClearRoom = jest.fn(async (..._args: unknown[]) => undefined);
const mockLegacyClearRoom = jest.fn(async (..._args: unknown[]) => undefined);
const mockDeleteConversation = jest.fn(async (..._args: unknown[]) => undefined);
// K_author RAM 캐시 축이 둘이다 — 내가 쓴 것(flushConversation) · 상대가 쓴 것(flushAuthor).
// 폭파/나가기는 **둘 다** 불러야 한다 (한쪽만 부르면 상대 키가 살아남는 회귀).
const mockFlushConversation = jest.fn();
const mockFlushAuthor = jest.fn();
const mockDestroyKAuthor = jest.fn(async (..._args: unknown[]) => undefined);
const mockDeleteSenderChain = jest.fn(async (..._args: unknown[]) => undefined);
const mockGlobalInvalidate = jest.fn();

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { send: (...args: unknown[]) => mockSocketSend(...args) },
}));
// 그룹 자진 나가기는 REST self-leave 를 탄다 (방장 승계가 그쪽에만 있다).
const mockApiRequest = jest.fn(async (..._args: unknown[]) => ({}) as unknown);
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockApiRequest(...args) },
}));
jest.mock('@/api/hooks/useMessages', () => ({
  messagesKeys: { persisted: (roomId: string) => ['messages', roomId, 'persisted'] },
}));
jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    sendAuthorOffline: (...args: unknown[]) => mockSendAuthorOffline(...args),
  },
}));
jest.mock('@/features/chats/normal-message-store', () => ({
  normalMessageStore: { clearRoom: (...args: unknown[]) => mockNormalClearRoom(...args) },
}));
jest.mock('@/features/chats/secret-message-store-instance', () => ({
  secretMessageStore: { clearRoom: (...args: unknown[]) => mockLegacyClearRoom(...args) },
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: {
    getState: () => ({
      deleteConversation: (...args: unknown[]) => mockDeleteConversation(...args),
    }),
  },
}));
// 라이브 일반 1:1 히스토리가 사는 곳 — 저장 키는 방 id 가 아니라 상대 user_id 다.
const mockNormalSignalDelete = jest.fn(async (..._args: unknown[]) => undefined);
const mockCacheLoadAll = jest.fn(async (..._args: unknown[]) => [] as unknown[]);
jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  useNormalSignalMessageStore: {
    getState: () => ({
      deleteConversation: (...args: unknown[]) => mockNormalSignalDelete(...args),
    }),
  },
}));
jest.mock('@/features/chats/conversations-cache-store', () => ({
  conversationsCacheStore: { loadAll: (...args: unknown[]) => mockCacheLoadAll(...args) },
}));
jest.mock('@/features/module/option-b/k-author-session-store', () => ({
  useKAuthorSessionStore: {
    getState: () => ({
      flushConversation: (...args: unknown[]) => mockFlushConversation(...args),
      flushAuthor: (...args: unknown[]) => mockFlushAuthor(...args),
    }),
  },
}));
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => ({
    destroyKAuthor: (...args: unknown[]) => mockDestroyKAuthor(...args),
  }),
}));
jest.mock('@/lib/query-client', () => ({
  queryClient: { invalidateQueries: (...args: unknown[]) => mockGlobalInvalidate(...args) },
}));
// Sender Chain 은 정상 세션 DB(`binu-normal-sessions.db`)에 산다 — crypto store 를
// 통째로 띄우지 않고 그 seam 만 갈아끼운다. E2EE 그룹 leave 배선(아래 describe)이
// deps 준비 여부를 이 store 로 판정하므로, 테스트별로 상태를 바꿀 수 있게 mutable
// 객체를 읽게 한다 (기본: 전 필드 준비됨).
let mockCryptoState: Record<string, unknown> = {};
jest.mock('@/store/crypto-store', () => ({
  useCryptoStore: {
    getState: () => mockCryptoState,
  },
}));
function readyCryptoState(): Record<string, unknown> {
  return {
    sessionStore: { deleteSenderChain: (...args: unknown[]) => mockDeleteSenderChain(...args) },
    identityProvider: { identityPub: async () => new Uint8Array(32) },
    prekeyStore: {},
    identityPub: new Uint8Array(32),
  };
}
// E2EE 그룹 leave(봉인 GroupState self-remove · master key 폐기)는 lifecycle client 의
// 계약이다 — 여기서는 **불리는지**(배선)만 고정하고, 내부 절차는 자기 스위트가 검증한다.
const mockE2eeLeaveGroup = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/features/chats/normal-group-lifecycle-client', () => ({
  leaveNormalGroup: (...args: unknown[]) => mockE2eeLeaveGroup(...args),
}));
// 라임이(AI) — 서비스는 지우는 호출만 본다(봉인 DB · 엔진은 이 스위트 관심 밖). 설정 store 는 진짜를 쓴다.
const mockForgetRoom = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: { forgetRoom: (...args: unknown[]) => mockForgetRoom(...args) },
}));

import type { QueryClient } from '@tanstack/react-query';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';

import {
  leaveConversation,
  resolveLeavePurgePlan,
  resolveLeaveRoomKind,
} from '@/features/chats/leave-conversation';
import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { purgeSecretRoomLocal } from '@/features/chats/secret-room-purge';

const SECRET_GROUP = 'conv_secret_group_1';
const OTHER_GROUP = 'conv_group_keep';

const mockRemoveQueries = jest.fn();
const mockInvalidateQueries = jest.fn();
const fakeQueryClient = {
  removeQueries: (...args: unknown[]) => mockRemoveQueries(...args),
  invalidateQueries: (...args: unknown[]) => mockInvalidateQueries(...args),
} as unknown as QueryClient;

function message(over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: 'gmsg-1',
    groupId: SECRET_GROUP,
    senderId: 'alice',
    bodyText: '비밀 그룹 한 줄',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...over,
  };
}

/**
 * 나가기는 로컬 정리를 fire-and-forget (`void`) 으로 던진다 — 화면을 막지 않으려는
 * 의도적 설계라, 단언 전에 마이크로태스크 큐를 비워 준다.
 */
async function flushPending(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 그룹 두 개(나갈 방 · 남을 방)를 심어 둔 라이브 store. */
async function seedGroups(): Promise<void> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.setState({ messagesByGroup: new Map(), groupSummaries: [] });
  useNormalGroupStore.getState().bind(dao);

  for (const groupId of [SECRET_GROUP, OTHER_GROUP]) {
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId,
      groupName: groupId,
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    await useNormalGroupStore
      .getState()
      .appendMessage(message({ messageId: `${groupId}-m1`, groupId }));
    await useNormalGroupStore.getState().loadGroup(groupId);
  }
}

function storedMessageIds(groupId: string): string[] {
  return (useNormalGroupStore.getState().messagesByGroup.get(groupId) ?? []).map(
    (m) => m.messageId,
  );
}

function summaryIds(): string[] {
  return useNormalGroupStore.getState().groupSummaries.map((s) => s.groupId);
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockCryptoState = readyCryptoState();
  await seedGroups();
});

describe('방 종류 표 (resolveLeaveRoomKind · resolveLeavePurgePlan)', () => {
  it('비밀/그룹 두 축을 네 가지 방 종류로 접는다', () => {
    expect(resolveLeaveRoomKind({ isSecret: true, isGroup: false })).toBe('secret_direct');
    expect(resolveLeaveRoomKind({ isSecret: true, isGroup: true })).toBe('secret_group');
    expect(resolveLeaveRoomKind({ isSecret: false, isGroup: false })).toBe('normal_direct');
    expect(resolveLeaveRoomKind({ isSecret: false, isGroup: true })).toBe('normal_group');
  });

  it('그룹 방만 그룹 저장소를 지우고, 비밀방만 author_offline 을 보낸다', () => {
    expect(resolveLeavePurgePlan('secret_direct')).toEqual({
      secretRoomLocal: true,
      normalDirectHistory: false,
      groupStores: false,
      authorOffline: true,
    });
    expect(resolveLeavePurgePlan('secret_group')).toEqual({
      secretRoomLocal: true,
      normalDirectHistory: false,
      groupStores: true,
      authorOffline: true,
    });
    expect(resolveLeavePurgePlan('normal_direct')).toEqual({
      secretRoomLocal: false,
      normalDirectHistory: true,
      groupStores: false,
      authorOffline: false,
    });
    // 일반 단톡방도 히스토리 캐시를 지운다 — 레거시 평문 저장소 + 메시지 쿼리 캐시를
    // 방 id 축으로 비우는 것뿐이다 (상대 1:1 히스토리는 아래 스위트가 지킨다).
    expect(resolveLeavePurgePlan('normal_group')).toEqual({
      secretRoomLocal: false,
      normalDirectHistory: true,
      groupStores: true,
      authorOffline: false,
    });
  });
});

describe('비밀 그룹 나가기 → 그룹 로컬 저장소가 비워진다 (회귀 방지 핵심)', () => {
  it('나간 방의 메시지·메타가 사라지고, 다른 그룹은 그대로 남는다', async () => {
    expect(storedMessageIds(SECRET_GROUP)).toHaveLength(1);

    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(storedMessageIds(SECRET_GROUP)).toEqual([]);
    expect(summaryIds()).not.toContain(SECRET_GROUP);
    // 옆방까지 날리면 정리가 아니라 사고다.
    expect(summaryIds()).toContain(OTHER_GROUP);
    expect(storedMessageIds(OTHER_GROUP)).toEqual([`${OTHER_GROUP}-m1`]);
  });

  it('그 방의 Sender Chain 도 함께 지운다 (메시지만 지우고 키를 남기지 않는다)', async () => {
    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockDeleteSenderChain).toHaveBeenCalledWith(SECRET_GROUP);
  });

  it('비밀 1:1 저장소 정리와 author_offline 은 그대로 유지된다', async () => {
    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockLegacyClearRoom).toHaveBeenCalledWith(SECRET_GROUP);
    expect(mockDeleteConversation).toHaveBeenCalledWith(SECRET_GROUP);
    // 두 축 모두 — flushConversation 만 불리면 상대가 쓴 메시지의 키가 RAM 에 살아남는다.
    expect(mockFlushConversation).toHaveBeenCalledWith(SECRET_GROUP);
    expect(mockFlushAuthor).toHaveBeenCalledWith(SECRET_GROUP);
    expect(mockDestroyKAuthor).toHaveBeenCalledWith(SECRET_GROUP);
    expect(mockSendAuthorOffline).toHaveBeenCalledWith('alice');
  });

  it('설정 시트 경로(skipLocalPurge)에서도 그룹 저장소는 비워진다', async () => {
    // skipLocalPurge 는 비밀 ciphertext 폐기를 시트의 seam 에 넘기는 플래그다.
    // 그 seam 이 빠지거나 바뀌어도 그룹 대화가 기기에 남으면 안 된다.
    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
      skipLocalPurge: true,
    });
    await flushPending();

    expect(mockLegacyClearRoom).not.toHaveBeenCalled();
    expect(storedMessageIds(SECRET_GROUP)).toEqual([]);
    expect(summaryIds()).not.toContain(SECRET_GROUP);
  });
});

describe('purgeSecretRoomLocal 단독 (폭파 · 설정 시트 clearRoom seam · WS blast 수신)', () => {
  // ⚠️ 이 함수는 **원격 `room_blast` 시그널로 트리거된다**(`app-blast-handler`). 대상 방
  // id 를 payload 에서 그대로 받고 방 종류·참여 여부·발신자가 방장인지 검증하지 않는다.
  // 그래서 그룹 저장소는 여기서 지우면 안 된다 — 한때 지우게 만들었다가, 아무나 프레임
  // 하나로 남의 일반 단톡방을 통째로 날릴 수 있다는 걸 알고 되돌렸다. 그룹 정리는
  // 사용자가 직접 나간 로컬 경로(`leaveConversation`)와, 방 종류를 확인한 blast 핸들러만
  // 한다. 이 테스트는 그 경계가 다시 무너지지 않게 고정한다.
  it('그룹 저장소는 건드리지 않는다 — 검증 없는 원격 blast 가 타는 경로다', async () => {
    await purgeSecretRoomLocal(SECRET_GROUP);

    expect(storedMessageIds(SECRET_GROUP)).not.toEqual([]);
    expect(summaryIds()).toContain(SECRET_GROUP);
    expect(mockDeleteSenderChain).not.toHaveBeenCalled();
    expect(summaryIds()).toContain(OTHER_GROUP);
  });

  it('한 단계가 실패해도 나머지 단계는 계속 진행한다', async () => {
    mockLegacyClearRoom.mockRejectedValueOnce(new Error('legacy store down'));

    await expect(purgeSecretRoomLocal(SECRET_GROUP)).resolves.toBeUndefined();
    expect(mockFlushConversation).toHaveBeenCalledWith(SECRET_GROUP);
    expect(mockFlushAuthor).toHaveBeenCalledWith(SECRET_GROUP);
  });
});

describe('일반방 나가기 경로는 그대로다', () => {
  it('일반방은 히스토리 캐시를 지우고 author_offline 을 보내지 않는다', async () => {
    leaveConversation({
      roomId: 'conv_normal_1',
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockNormalClearRoom).toHaveBeenCalledWith('conv_normal_1');
    expect(mockRemoveQueries).toHaveBeenCalledWith({
      queryKey: ['messages', 'conv_normal_1', 'persisted'],
    });
    expect(mockSendAuthorOffline).not.toHaveBeenCalled();
    expect(mockLegacyClearRoom).not.toHaveBeenCalled();
    // 일반 1:1 은 그룹 저장소에 지울 게 없다 — 옆 그룹들이 멀쩡해야 한다.
    expect(summaryIds()).toEqual(expect.arrayContaining([SECRET_GROUP, OTHER_GROUP]));
  });

  it('일반 단톡방을 목록에서 나가면 그룹 저장소도 함께 비워진다', async () => {
    leaveConversation({
      roomId: OTHER_GROUP,
      isSecret: false,
      isGroup: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(storedMessageIds(OTHER_GROUP)).toEqual([]);
    expect(summaryIds()).not.toContain(OTHER_GROUP);
    // 방 id 축 히스토리 캐시 정리는 그대로 (상대 1:1 삭제는 아래 스위트가 금지한다).
    expect(mockNormalClearRoom).toHaveBeenCalledWith(OTHER_GROUP);
    expect(mockSendAuthorOffline).not.toHaveBeenCalled();
  });
});

/**
 * 비밀 1:1 나가기 — author_offline 은 **그 방만** (2026-10-20).
 *
 * 같은 상대와 방이 둘(H(alice,bob) · H(bob,alice))일 수 있다. 범위 없는 author_offline
 * 은 상대가 내 키를 통째로 버리게 해 나가지 않은 다른 방까지 잠갔다.
 */
describe('비밀 1:1 나가기 · author_offline 범위', () => {
  const ROOM = secretDirectRoomId('alice', 'bob');

  it('상대를 알면 그 상대 · 그 방만 회수한다 — 같은 상대의 다른 방은 범위 밖', async () => {
    leaveConversation({
      roomId: ROOM,
      isSecret: true,
      username: 'alice',
      peerUserId: 'bob',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockSendAuthorOffline).toHaveBeenCalledTimes(1);
    expect(mockSendAuthorOffline).toHaveBeenCalledWith('alice', ['bob'], [ROOM]);
  });

  it('상대를 모르면 예전 그대로 범위 없이 보낸다', async () => {
    leaveConversation({
      roomId: ROOM,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockSendAuthorOffline).toHaveBeenCalledWith('alice');
  });
});

describe('나가기 공통', () => {
  it('WS leave 프레임과 대화 목록 무효화는 방 종류와 무관하게 항상 간다', async () => {
    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockSocketSend).toHaveBeenCalledWith({ type: 'leave', room_id: SECRET_GROUP });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });
});

/**
 * 그룹 자진 나가기는 **REST self-leave** 를 타야 한다.
 *
 * ⚠️ 회귀 (2026-08-16 감사): 두 경로가 하는 일이 다른데 앱은 WS 만 썼다.
 *   · WS `leave` (`services/rooms.py:172-210`) — RoomMember 삭제 + 마지막이면
 *     Room drop. **그게 전부다. 방장 승계가 없다.** 방장이 나가면 방장 없는 방이
 *     되어 남은 사람 누구도 강퇴·정보수정·폭파를 못 한다. 로그도 영문이다.
 *   · REST `DELETE /conversations/{id}/members/{me}`
 *     (`services/group_conversations.py:314-420`) — 자동 승계(admin 우선 →
 *     joined_at asc) · Room drop · 한글 시스템 로그. **이미 구현돼 있었는데
 *     자진 나가기가 안 타고 있었다.**
 */
describe('그룹 나가기 — 방장 승계가 있는 REST 경로를 탄다', () => {
  const NORMAL_E2EE_GROUP = 'g_' + 'ab'.repeat(32);

  it('그룹은 REST self-leave 를 부르고 WS leave 는 보내지 않는다', async () => {
    leaveConversation({
      roomId: NORMAL_E2EE_GROUP,
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockApiRequest).toHaveBeenCalledWith(
      `/conversations/${NORMAL_E2EE_GROUP}/members/alice`,
      { method: 'DELETE' },
    );
    expect(mockSocketSend).not.toHaveBeenCalledWith({
      type: 'leave',
      room_id: NORMAL_E2EE_GROUP,
    });
  });

  it('1:1 은 그대로 WS leave 다 — REST 는 그룹 전용 라우터고 승계 개념이 없다', async () => {
    leaveConversation({
      roomId: 'conv_normal_1',
      isSecret: false,
      isGroup: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockSocketSend).toHaveBeenCalledWith({ type: 'leave', room_id: 'conv_normal_1' });
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it('REST self-leave 가 실패해도 로컬 정리와 목록 무효화는 계속 간다', async () => {
    mockApiRequest.mockRejectedValueOnce(new Error('offline'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      leaveConversation({
        roomId: NORMAL_E2EE_GROUP,
        isSecret: false,
        username: 'alice',
        queryClient: fakeQueryClient,
      });
      await flushPending();
    } finally {
      warn.mockRestore();
    }

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });
});

/**
 * 회귀 (2026-08-08 머지 감사 major #1): UI 나가기가 E2EE 그룹 leave 를 안 탔다.
 *
 * 훅의 `leaveGroup`(`use-normal-group.ts`)은 반환만 되고 소비처 0건 — 설정 시트와
 * 목록 스와이프는 둘 다 `leaveConversation` 만 탔고, 그 안은 WS `leave` + 로컬
 * purge 뿐이었다. 그래서 그룹을 나가도 봉인 GroupState 멤버 목록에 내가 남고
 * (`deleteGroupMasterKey` 호출처는 코드베이스 전체에서 미호출 함수 내부 한 곳뿐),
 * 내 group master key 가 SecureStore 에 영구히 남았다. 남은 멤버들은 나간 사람에게
 * 봉투를 계속 보냈다.
 *
 * 이 스위트는 두 UI 경로가 공유하는 유일한 seam(`leaveConversation`)에서
 * `leaveNormalGroup` 이 실제로 불리는지를 고정한다. 내부 절차(self-remove · 키
 * 폐기)는 lifecycle client 자기 스위트의 몫이다.
 *
 * 그룹 판별은 id 접두다 — 오늘의 호출자는 `isGroup` 을 안 넘기므로(레거시 계약)
 * `g_`/`sg_` 접두가 유일한 신호다 (`crypto/group/group-identity.ts` `deriveGroupId`).
 */
describe('E2EE 그룹 leave 배선 — UI 나가기가 leaveNormalGroup 을 탄다', () => {
  const NORMAL_E2EE_GROUP = 'g_' + 'ab'.repeat(32);
  const SECRET_E2EE_GROUP = 'sg_' + 'cd'.repeat(32);

  it('일반 그룹(g_): isGroup 없이도(오늘의 실제 호출 형태) leaveNormalGroup 이 불린다', async () => {
    leaveConversation({
      roomId: NORMAL_E2EE_GROUP,
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockE2eeLeaveGroup).toHaveBeenCalledTimes(1);
    const [input, deps] = mockE2eeLeaveGroup.mock.calls[0] as [
      { groupId: string },
      { currentUserId: string },
    ];
    expect(input).toEqual({ groupId: NORMAL_E2EE_GROUP });
    expect(deps.currentUserId).toBe('alice');
  });

  it('비밀 그룹(sg_): 설정 시트 경로(skipLocalPurge=true)에서도 키 폐기는 반드시 간다', async () => {
    leaveConversation({
      roomId: SECRET_E2EE_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
      skipLocalPurge: true,
    });
    await flushPending();

    expect(mockE2eeLeaveGroup).toHaveBeenCalledTimes(1);
    expect((mockE2eeLeaveGroup.mock.calls[0] as [{ groupId: string }])[0]).toEqual({
      groupId: SECRET_E2EE_GROUP,
    });
  });

  it('1:1 방(접두 없음 · isGroup 미전달)은 E2EE 그룹 leave 를 타지 않는다', async () => {
    leaveConversation({
      roomId: 'r_direct_1',
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockE2eeLeaveGroup).not.toHaveBeenCalled();
  });

  it('crypto 미준비(부트스트랩 전)면 건너뛰고, 나머지 로컬 정리는 그대로 진행된다', async () => {
    mockCryptoState = {
      sessionStore: null,
      identityProvider: null,
      prekeyStore: null,
      identityPub: null,
    };
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      leaveConversation({
        roomId: NORMAL_E2EE_GROUP,
        isSecret: false,
        username: 'alice',
        queryClient: fakeQueryClient,
      });
      await flushPending();
    } finally {
      warn.mockRestore();
    }

    expect(mockE2eeLeaveGroup).not.toHaveBeenCalled();
    // 나가기 자체는 막히지 않는다 — 서버 self-leave 와 목록 무효화는 그대로 간다.
    // (그룹은 WS 가 아니라 REST 다 — 승계가 REST 쪽에만 있다.)
    expect(mockApiRequest).toHaveBeenCalledWith(
      `/conversations/${NORMAL_E2EE_GROUP}/members/alice`,
      { method: 'DELETE' },
    );
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });

  it('leaveNormalGroup 실패는 non-fatal — 나가기 나머지 단계가 계속 간다', async () => {
    mockE2eeLeaveGroup.mockRejectedValueOnce(new Error('server down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      leaveConversation({
        roomId: NORMAL_E2EE_GROUP,
        isSecret: false,
        username: 'alice',
        queryClient: fakeQueryClient,
      });
      await flushPending();
    } finally {
      warn.mockRestore();
    }

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });
});

/**
 * 회귀: 방을 나가고 같은 사람과 방을 새로 만들면 **옛 대화가 그대로 보였다.**
 *
 * 라이브 일반 1:1 메시지는 `useNormalSignalMessageStore` 에 **상대 user_id** 를 키로
 * 저장된다(스레드도 그 키로 읽는다). 그런데 나가기는 `normalMessageStore.clearRoom(roomId)`
 * — 레거시 평문 스레드가 쓰는 **다른 저장소**를 **방 id** 로 — 만 불렀다. 즉 일반 1:1
 * 히스토리는 한 줄도 안 지워졌고, 방을 새로 파도 같은 키를 읽어 옛 대화가 되살아났다.
 */
/** 나가기는 fire-and-forget 이라 마이크로태스크가 다 돌 때까지 기다린다. */
const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('일반 1:1 나가기 — 로컬 히스토리가 실제로 지워진다', () => {
  const ROOM = 'r_direct_1';

  beforeEach(() => {
    mockNormalSignalDelete.mockClear();
    mockCacheLoadAll.mockClear();
    mockCacheLoadAll.mockResolvedValue([]);
  });

  it('호출자가 상대를 알면(목록 스와이프) 그 키로 히스토리를 지운다', async () => {
    leaveConversation({
      roomId: ROOM,
      isSecret: false,
      isGroup: false,
      username: 'alice',
      peerUserId: 'bob',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).toHaveBeenCalledWith('bob');
    // 회귀 지점: 방 id 로 지우면 아무것도 안 지워진다.
    expect(mockNormalSignalDelete).not.toHaveBeenCalledWith(ROOM);
  });

  it('상대를 모르면(설정 시트) 대화 목록 캐시에서 되짚어 지운다', async () => {
    mockCacheLoadAll.mockResolvedValue([
      { conversation_id: ROOM, participant_user_ids: ['alice', 'bob'] },
    ]);

    leaveConversation({
      roomId: ROOM,
      isSecret: false,
      isGroup: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).toHaveBeenCalledWith('bob');
  });

  it('상대를 끝내 못 찾으면 조용히 넘어간다 (엉뚱한 키를 지우지 않는다)', async () => {
    leaveConversation({
      roomId: ROOM,
      isSecret: false,
      isGroup: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).not.toHaveBeenCalled();
  });
});

/**
 * ⚠️ 회귀 방지 · 비가역 데이터 손실 (2026-08-16 감사).
 *
 * 위 '되짚기' 는 1:1 방에서만 뜻이 있는데 그룹 방에서도 그대로 돌았다.
 * 참가자가 여럿인 방에서 `find(u => u !== me)` 는 **아무나 한 명**을 뽑고, 그
 * 사람과의 무관한 1:1 대화가 `deleteConversation(peer)` 로 통째로 삭제됐다.
 * 단톡방을 나갔을 뿐인데 그 방에 있던 누군가와의 개인 대화가 사라진다 —
 * 되돌릴 수 없다.
 *
 * 호출자가 `isGroup: true` 를 넘겨도 막히지 않았다는 점이 이 결함의 핵심이다:
 * purge 표의 `normal_group` 행도 `normalDirectHistory: true` 라 그대로 통과했다.
 */
describe('그룹 나가기 — 남의 1:1 대화를 지우지 않는다', () => {
  beforeEach(() => {
    mockNormalSignalDelete.mockClear();
    mockCacheLoadAll.mockClear();
    mockCacheLoadAll.mockResolvedValue([]);
  });

  it('일반 단톡방(g_)을 나가도 참가자와의 1:1 히스토리는 건드리지 않는다', async () => {
    mockCacheLoadAll.mockResolvedValue([
      { conversation_id: OTHER_GROUP, participant_user_ids: ['alice', 'bob', 'carol'] },
    ]);

    leaveConversation({
      roomId: OTHER_GROUP,
      isSecret: false,
      isGroup: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).not.toHaveBeenCalled();
    // 그룹 저장소 정리는 그대로 돌아야 한다 — 막는 게 아니라 축을 가르는 수정이다.
    expect(mockNormalClearRoom).toHaveBeenCalledWith(OTHER_GROUP);
  });

  it('호출자가 isGroup 을 안 넘겨도 방 id 접두(g_)로 막는다', async () => {
    // ⚠️ `isGroup` 없이 오면 방 종류는 'normal_direct' 로 접히고 되짚기가 실제로
    // 돈다 — 여기서 막는 건 오직 방 id 접두다. (이 스위트의 SECRET_GROUP/
    // OTHER_GROUP 상수는 접두가 없어서 이 경로를 못 태운다.)
    const PREFIXED = `g_${'a'.repeat(64)}`;
    mockCacheLoadAll.mockResolvedValue([
      { conversation_id: PREFIXED, participant_user_ids: ['alice', 'bob', 'carol'] },
    ]);

    leaveConversation({
      roomId: PREFIXED,
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).not.toHaveBeenCalled();
  });

  /**
   * 접두도 `isGroup` 도 없는 레거시 그룹 id 방어. 참가자 수가 정본이다 —
   * 나 말고 2명 이상이면 1:1 일 수 없으므로 한 명을 골라선 안 된다.
   */
  it('접두 없는 방이라도 참가자가 여럿이면 추론하지 않는다', async () => {
    mockCacheLoadAll.mockResolvedValue([
      { conversation_id: 'legacy_room_1', participant_user_ids: ['alice', 'bob', 'carol'] },
    ]);

    leaveConversation({
      roomId: 'legacy_room_1',
      isSecret: false,
      isGroup: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushAsync();

    expect(mockNormalSignalDelete).not.toHaveBeenCalled();
  });
});

/**
 * 라임이(AI) — 방 id 는 재사용된다(일반 1:1 은 상대 이름). 나가도 라임이 기억 · AI 켬 표시가 남으면 같은 상대와
 * 다시 만든 방이 AI 가 켜진 채 옛 약속 · 장소를 물려받았다.
 */
describe('나가기 — 라임이 기억 · AI 켬 표시를 버린다', () => {
  beforeEach(() => {
    mockForgetRoom.mockClear();
    useAssistantSettingsStore.setState({
      aiRooms: { 'normal:carol': true, 'group:g_team': true, 'normal:dave': true },
      aiRoomsSeen: {
        'normal:carol': true,
        'group:g_team': true,
        'normal:dave': true,
        'group:g_old': true,
      },
      hydrated: true,
    });
  });

  it('일반 1:1 을 나가면 그 방의 라임이 기록을 지우고 켬 · 켰던 방 표시를 모두 뺀다', async () => {
    leaveConversation({
      roomId: 'carol',
      isSecret: false,
      username: 'alice',
      peerUserId: 'carol',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockForgetRoom).toHaveBeenCalledWith('carol');
    const s = useAssistantSettingsStore.getState();
    expect(s.aiRooms).toEqual({ 'group:g_team': true, 'normal:dave': true });
    expect(s.aiRoomsSeen).toEqual({
      'group:g_team': true,
      'normal:dave': true,
      'group:g_old': true,
    });
  });

  it('단톡방을 목록에서 나가도(isGroup 미전달) group 행 키까지 뺀다', async () => {
    leaveConversation({
      roomId: 'g_team',
      isSecret: false,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockForgetRoom).toHaveBeenCalledWith('g_team');
    const s = useAssistantSettingsStore.getState();
    expect(s.aiRooms).toEqual({ 'normal:carol': true, 'normal:dave': true });
    expect(s.aiRoomsSeen).not.toHaveProperty('group:g_team');
  });

  it('AI 를 켠 적 없는 방은 라임이 DB 를 열지 않는다(봉인 DB 파일을 새로 만들지 않게)', async () => {
    leaveConversation({
      roomId: 'erin',
      isSecret: false,
      username: 'alice',
      peerUserId: 'erin',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockForgetRoom).not.toHaveBeenCalled();
  });

  it('비밀방은 라임이가 없으므로 건드리지 않는다', async () => {
    leaveConversation({
      roomId: SECRET_GROUP,
      isSecret: true,
      username: 'alice',
      queryClient: fakeQueryClient,
    });
    await flushPending();

    expect(mockForgetRoom).not.toHaveBeenCalled();
    expect(Object.keys(useAssistantSettingsStore.getState().aiRooms)).toHaveLength(3);
  });

  it('라임이 정리가 실패해도 나가기 나머지 단계는 그대로 간다', async () => {
    mockForgetRoom.mockRejectedValueOnce(new Error('db locked'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      leaveConversation({
        roomId: 'carol',
        isSecret: false,
        username: 'alice',
        peerUserId: 'carol',
        queryClient: fakeQueryClient,
      });
      await flushPending();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('라임이 정리 실패'),
        expect.any(Error),
      );
    } finally {
      warn.mockRestore();
    }

    expect(mockSocketSend).toHaveBeenCalled();
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });
});
