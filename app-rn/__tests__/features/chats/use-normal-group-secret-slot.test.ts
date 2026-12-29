/**
 * P2-E Step 3-G · use-normal-group · secretGroup slot 라우팅 · hook tests
 *
 * 왜 · 별도 파일:
 *   `use-normal-group.test.ts` 안 · sendMessage / retryMessage / leaveGroup · 테스트
 *   가 · 옵티미스틱 · append · async · fire-and-forget · store 갱신을 · 남긴다.
 *   그 잔여 · 이 파일의 · secretGroup slot · 테스트가 · renderHook 할 때 · React ·
 *   test scheduler 와 · 충돌 · result.current · null · 관측. auto-bootstrap 파일 ·
 *   분리 · 규율과 · 동일 이유.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn() },
  ApiRequestError: class ApiRequestError extends Error {},
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    disconnect: jest.fn(),
    send: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
  },
}));

const mockLeave = jest.fn();

jest.mock('@/features/chats/normal-group-lifecycle-client', () => {
  const actual = jest.requireActual('@/features/chats/normal-group-lifecycle-client');
  return {
    ...actual,
    leaveNormalGroup: (...args: unknown[]) => mockLeave(...args),
  };
});

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import { useNormalGroupWithDeps, type NormalGroupDeps } from '@/features/chats/use-normal-group';

async function bindFreshNormalStore(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
  return dao;
}

async function bindFreshSecretStore(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useSecretGroupMessageStore.getState().bind(dao);
  useSecretGroupMessageStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
  return dao;
}

function makeDeps(overrides: Partial<NormalGroupDeps> = {}): NormalGroupDeps {
  const sessionStore = new InMemorySessionStore();
  return {
    currentUserId: 'alice',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    identityPub: new Uint8Array(32).fill(0x11),
    sessionStore,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  mockLeave.mockReset();
});

describe('P2-E Step 3-G · secretGroup slot 라우팅', () => {
  it('secretGroup slot 주입 시 · optimistic append 는 · 정상 store 대신 · secret store 로', async () => {
    await bindFreshNormalStore();
    await bindFreshSecretStore();
    const deps = makeDeps({
      secretGroup: {
        groupId: 'sg-a',
        messageStore: useSecretGroupMessageStore,
      },
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps('sg-a', deps));

    await act(async () => {
      await result.current.sendMessage('secret hello');
    });

    // 정상 그룹 store · 오염 없음
    expect(useNormalGroupStore.getState().messagesByGroup.get('sg-a') ?? []).toHaveLength(0);
    // Secret 그룹 store · 옵티미스틱 · row · 존재
    await waitFor(() => {
      const rows = useSecretGroupMessageStore.getState().messagesByGroup.get('sg-a') ?? [];
      expect(rows).toHaveLength(1);
      expect(rows[0].bodyText).toBe('secret hello');
      expect(rows[0].senderId).toBe('alice');
    });
  });

  it('slot 미주입 시 · 기존 · 정상 store 라우팅 · 유지 (회귀 방어)', async () => {
    await bindFreshNormalStore();
    await bindFreshSecretStore();
    const deps = makeDeps(); // secretGroup 없음

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-b', deps));

    await act(async () => {
      await result.current.sendMessage('normal hello');
    });

    await waitFor(() => {
      const rows = useNormalGroupStore.getState().messagesByGroup.get('grp-b') ?? [];
      expect(rows).toHaveLength(1);
      expect(rows[0].bodyText).toBe('normal hello');
    });
    // Secret store · 오염 없음
    expect(useSecretGroupMessageStore.getState().messagesByGroup.get('grp-b') ?? []).toHaveLength(
      0,
    );
  });

  it('leaveGroup · secretGroup slot 있으면 · 정상 + 비밀 · 두 store · 모두 · deleteGroup', async () => {
    const normalDao = await bindFreshNormalStore();
    const secretDao = await bindFreshSecretStore();

    // 정상 그룹 · 메타 등록 (그룹 name/owner/member 는 · 여전히 · 정상 store 정본)
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'sg-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    // 비밀 store · 에 · 메시지 · 하나 · 저장
    await useSecretGroupMessageStore.getState().appendMessage({
      messageId: 's1',
      groupId: 'sg-a',
      senderId: 'alice',
      bodyText: 'secret past',
      timestamp: 1_700_000_000_000,
      status: 'sent',
    });

    const deps = makeDeps({
      secretGroup: {
        groupId: 'sg-a',
        messageStore: useSecretGroupMessageStore,
      },
    });
    mockLeave.mockResolvedValueOnce(undefined);

    const { result } = await renderHook(() => useNormalGroupWithDeps('sg-a', deps));
    await act(async () => {
      await result.current.leaveGroup();
    });

    expect(useNormalGroupStore.getState().groupSummaries).toEqual([]);
    expect(await normalDao.loadByGroup('sg-a')).toEqual([]);
    expect(await secretDao.loadByGroup('sg-a')).toEqual([]);
  });
});
