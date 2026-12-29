/**
 * useNormalGroup · auto-bootstrap · Phase 1 M9 B3.
 *
 * 초대만 · 받은 · (owner 아님) 참가자가 · 그룹 진입 시 · 자기 · own Sender Chain
 * 을 · 자동 생성 · 다른 멤버들에게 · 배포하는지 확인. Production wrapper
 * (`useNormalGroup`) 는 · `useCryptoStore` / `useAuthStore` · 라이브 slice 를 ·
 * 읽으므로 · 격리를 위해 · 이 파일은 · `useNormalGroupWithDeps` 를 · 다루는 파일과
 * · 분리했다 (동일 파일 내 · `useNormalGroupWithDeps` 테스트 후 · async
 * fire-and-forget 상태 변경이 · 이 훅의 · 초기 effect scheduling 을 · 방해했다).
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

const mockCreate = jest.fn();
const mockInvite = jest.fn();
const mockLeave = jest.fn();
const mockJoin = jest.fn();

jest.mock('@/features/chats/normal-group-lifecycle-client', () => {
  const actual = jest.requireActual('@/features/chats/normal-group-lifecycle-client');
  return {
    ...actual,
    createNormalGroup: (...args: unknown[]) => mockCreate(...args),
    inviteNormalGroupMember: (...args: unknown[]) => mockInvite(...args),
    leaveNormalGroup: (...args: unknown[]) => mockLeave(...args),
    joinNormalGroup: (...args: unknown[]) => mockJoin(...args),
  };
});

const mockConversationsData: {
  data: { conversation_id: string; participant_user_ids: string[] }[] | undefined;
} = {
  data: [],
};
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({ data: mockConversationsData.data }),
}));

// P2-B Step 2 · useGroupInfo · useQuery 를 · 내부에서 호출하므로 · 이 테스트에는
// · QueryClient 컨텍스트가 · 없다. 봉인 GroupState · 배선은 · 이 파일에서 · 관심사가
// · 아니므로 · null payload · fallback 만 · 반환하는 mock 으로 · 대체.
jest.mock('@/features/chats/use-group-info', () => ({
  useGroupInfo: () => ({ server: null, payload: null, loading: false, refetch: async () => {} }),
}));

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { createIdentityUploadGuard } from '@/features/crypto/identity-takeover-check';
import { useNormalGroup } from '@/features/chats/use-normal-group';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

async function bindFreshInMemoryDao(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
  return dao;
}

function primeAuthCryptoReady(sessionStore: InMemorySessionStore): void {
  useAuthStore.setState({
    status: 'authenticated',
    username: 'alice',
    nickname: 'alice',
    handle: 'alice',
    token: 'test-token',
    error: null,
    hydrated: true,
  });
  useCryptoStore.setState({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    sessionStore,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    identityPub: new Uint8Array(32).fill(0x11),
    identityRegistered: true,
    ready: true,
    bootstrapping: false,
    error: null,
  });
}

function resetAuthCrypto(): void {
  useAuthStore.setState({
    status: 'unauthenticated',
    username: '',
    nickname: '',
    handle: '',
    token: null,
    error: null,
    hydrated: true,
  });
  useCryptoStore.setState({
    identityProvider: null,
    sessionStore: null,
    prekeyStore: null,
    identityPub: null,
    identityRegistered: false,
    ready: false,
    bootstrapping: false,
    error: null,
  });
}

beforeEach(() => {
  mockCreate.mockReset();
  mockInvite.mockReset();
  mockLeave.mockReset();
  mockJoin.mockReset();
  mockConversationsData.data = [];
  resetAuthCrypto();
});

afterEach(() => {
  resetAuthCrypto();
});

describe('useNormalGroup · auto-bootstrap', () => {
  it('fires joinNormalGroup when own chain is empty and other members are known', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    // Owner distribution 수신 상태 시뮬레이션 (otherChains 있음 · ownChain 없음).
    await sessionStore.saveSenderChain('grp-invited', {
      ownChain: {
        chainKey: new Uint8Array(0),
        signingPriv: new Uint8Array(0),
        signingPub: new Uint8Array(0),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32).fill(0xaa),
            signingPub: new Uint8Array(32).fill(0xbb),
            messageNumber: 0,
          },
        ],
      ]),
    });
    mockConversationsData.data = [
      { conversation_id: 'grp-invited', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockResolvedValueOnce({
      newState: {
        ownChain: {
          chainKey: new Uint8Array(32).fill(0xcc),
          signingPriv: new Uint8Array(32).fill(0xdd),
          signingPub: new Uint8Array(32).fill(0xee),
          messageNumber: 0,
        },
        otherChains: new Map(),
      },
      delivered: ['bob'],
    });

    primeAuthCryptoReady(sessionStore);
    const rendered = await renderHook(() => useNormalGroup('grp-invited'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    await waitFor(
      () => {
        expect(mockJoin).toHaveBeenCalledTimes(1);
      },
      { timeout: 3000 },
    );
    const [input] = mockJoin.mock.calls[0];
    expect(input).toEqual({ groupId: 'grp-invited', otherMemberIds: ['bob'] });
    rendered.unmount();
  });

  it('does NOT fire joinNormalGroup when own chain is already initialized (owner side)', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    await sessionStore.saveSenderChain('grp-mine', {
      ownChain: {
        chainKey: new Uint8Array(32).fill(0x01),
        signingPriv: new Uint8Array(32).fill(0x02),
        signingPub: new Uint8Array(32).fill(0x03),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });
    mockConversationsData.data = [
      { conversation_id: 'grp-mine', participant_user_ids: ['alice', 'bob'] },
    ];

    primeAuthCryptoReady(sessionStore);
    const rendered = await renderHook(() => useNormalGroup('grp-mine'));
    await new Promise((r) => setTimeout(r, 30));
    expect(mockJoin).not.toHaveBeenCalled();
    rendered.unmount();
  });

  it('이미 끝난 방도 내 체인이 비워지면 다시 만든다', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    await sessionStore.saveSenderChain('g_done', {
      ownChain: {
        chainKey: new Uint8Array(32).fill(0x01),
        signingPriv: new Uint8Array(32).fill(0x02),
        signingPub: new Uint8Array(32).fill(0x03),
        messageNumber: 5,
      },
      otherChains: new Map(),
    });
    mockConversationsData.data = [
      { conversation_id: 'g_done', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockResolvedValue({ newState: null, delivered: ['bob'] });

    primeAuthCryptoReady(sessionStore);
    const rendered = await renderHook(() => useNormalGroup('g_done'));
    await new Promise((r) => setTimeout(r, 30));
    expect(mockJoin).not.toHaveBeenCalled();

    await createIdentityUploadGuard({
      userId: 'alice',
      identityPub: new Uint8Array(32).fill(0x11),
      sessionStore,
      lookup: async () => new Uint8Array(32).fill(0x22),
    }).beforeUpload();

    // 5초 타이머 대신 SKDM 설치 신호로 effect 를 다시 돌린다 — 완료 표시만 시험한다.
    await act(async () => {
      useNormalGroupStore.setState({ senderKeyInstalledBumps: new Map([['g_done', 1]]) });
      await new Promise((r) => setTimeout(r, 0));
    });

    await waitFor(() => {
      expect(mockJoin).toHaveBeenCalledTimes(1);
    });
    rendered.unmount();
  });

  /**
   * ⚠️ 계약이 뒤집혔다 (2026-08-16). 예전 계약은 "state === null 이면 기다린다"
   * 였고, 그 한 줄이 초대받은 멤버의 **단일 실패점**이었다.
   *
   * 실측: 방장이 그 사람의 prekey 번들을 404 로 받아 SKDM 봉투를 **아예 만들지
   * 못했고**(방장 로그에는 `delivered=1/2` 만 남았다), 받는 쪽은 chain 이 없어
   * 발신이 `MissingGroupState` 로 죽었다. 기다림은 영원했다 — 올 것이 없었기
   * 때문이다.
   *
   * `joinNormalGroup` 은 원래부터 `prior === null` 을 정상 처리하도록 설계돼
   * 있었다(그 docstring 1번). 게이트만 닫혀 있었을 뿐이다.
   */
  it('fires joinNormalGroup even when owner distribution never arrived (state === null)', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    mockConversationsData.data = [
      { conversation_id: 'grp-empty', participant_user_ids: ['alice', 'bob'] },
    ];

    primeAuthCryptoReady(sessionStore);
    const rendered = await renderHook(() => useNormalGroup('grp-empty'));
    await waitFor(() => {
      expect(mockJoin).toHaveBeenCalled();
    });
    const [input] = mockJoin.mock.calls[0] as [{ groupId: string; otherMemberIds: string[] }];
    expect(input).toEqual({ groupId: 'grp-empty', otherMemberIds: ['bob'] });
    rendered.unmount();
  });

  /**
   * 다만 **멤버를 모를 때는 여전히 기다린다.** 배포 대상 0명인 채로 체인을 만들면
   * `doneFor` 가 찍혀 fan-out 0명 상태로 조용히 굳는다 — 옛 테스트가 지키려던
   * 진짜 불변식은 이쪽이고, 그건 그대로 유지한다.
   */
  it('still waits when no other member is known (fan-out would be nobody)', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    mockConversationsData.data = [{ conversation_id: 'grp-solo', participant_user_ids: ['alice'] }];

    primeAuthCryptoReady(sessionStore);
    const rendered = await renderHook(() => useNormalGroup('grp-solo'));
    await new Promise((r) => setTimeout(r, 30));
    expect(mockJoin).not.toHaveBeenCalled();
    rendered.unmount();
  });
});

describe('useNormalGroup · 보낼 준비', () => {
  const emptyOwnChain = {
    chainKey: new Uint8Array(0),
    signingPriv: new Uint8Array(0),
    signingPub: new Uint8Array(0),
    messageNumber: 0,
  };
  const readyOwnChain = {
    chainKey: new Uint8Array(32).fill(0xcc),
    signingPriv: new Uint8Array(32).fill(0xdd),
    signingPub: new Uint8Array(32).fill(0xee),
    messageNumber: 0,
  };
  const bobChain = {
    chainKey: new Uint8Array(32).fill(0xaa),
    signingPub: new Uint8Array(32).fill(0xbb),
    messageNumber: 0,
  };

  it('암호 저장소가 준비되기 전에는 sendReady 가 거짓이다', async () => {
    await bindFreshInMemoryDao();
    const { result } = await renderHook(() => useNormalGroup('grp-ready'));
    expect(result.current.sendReady).toBe(false);
    await expect(result.current.checkSendChain()).resolves.toBe(false);
  });

  it('체인이 없거나 내 체인이 비어 있으면 아직이다', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    primeAuthCryptoReady(sessionStore);
    const { result } = await renderHook(() => useNormalGroup('grp-ready'));
    expect(result.current.sendReady).toBe(true);
    await expect(result.current.checkSendChain()).resolves.toBe(false);

    await sessionStore.saveSenderChain('grp-ready', {
      ownChain: emptyOwnChain,
      otherChains: new Map([['bob', bobChain]]),
    });
    await expect(result.current.checkSendChain()).resolves.toBe(false);
  });

  it('내 체인이 있어도 받을 사람을 모르면 아직이고, 알게 되면 준비됐다', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    primeAuthCryptoReady(sessionStore);
    await sessionStore.saveSenderChain('grp-ready', {
      ownChain: readyOwnChain,
      otherChains: new Map(),
    });
    const { result } = await renderHook(() => useNormalGroup('grp-ready'));
    await expect(result.current.checkSendChain()).resolves.toBe(false);

    await sessionStore.saveSenderChain('grp-ready', {
      ownChain: readyOwnChain,
      otherChains: new Map([['bob', bobChain]]),
    });
    await expect(result.current.checkSendChain()).resolves.toBe(true);
  });
});
