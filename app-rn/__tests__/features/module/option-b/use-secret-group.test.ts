/**
 * useSecretGroup · React hook · unit tests.
 *
 * 두 갈래를 본다.
 *   1) noop 계약 (vault 가 안 열렸을 때) — 기존 2개.
 *   2) 2026-08-05 회귀 방지 — "비밀 그룹은 메시지를 보낼 수 없다" 를 만든 두 effect
 *      (서버 멤버 sync · Sender Chain 자동 부트스트랩) 가 이 훅 안에 살아 있는지,
 *      그리고 그 부트스트랩이 **vault 가 아니라 정상 SessionStore** 로 도는지.
 *
 * ⚠️ 스토어 선택이 왜 테스트할 값어치가 있냐면: sender key seed 배포 봉투는 그룹
 * 봉투가 아니라 1:1 Signal 봉투라서, 봉인(`sealSenderKeyDistributionFor`)만 vault
 * 로 하면 개봉(`normal-group-ws.ts` 는 `useCryptoStore.sessionStore` 로 고정)과
 * 금고가 어긋나 seed 가 설치되지 않는다. 그 실패는 통째로 삼켜져서 로그 한 줄 없이
 * "보냈는데 상대에게 안 뜬다" 가 되고, 봉인이 vault 에 그 상대의 1:1 세션을 새로
 * 써버려 비밀 1:1 채팅까지 NO-ACK 로 영구히 막는다. 그래서 아래 테스트들은 vault
 * 쪽에도 **똑같이 부트스트랩 가능한** SenderChain 을 심어 둔다 — 훅이 vault 를 봐도
 * joinNormalGroup 은 어차피 불리므로, 오직 `deps.sessionStore` 의 **인스턴스 동일성**
 * 만이 두 구현을 갈라낸다.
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

const mockJoin = jest.fn();

jest.mock('@/features/chats/normal-group-lifecycle-client', () => {
  const actual = jest.requireActual('@/features/chats/normal-group-lifecycle-client');
  return {
    ...actual,
    joinNormalGroup: (...args: unknown[]) => mockJoin(...args),
  };
});

// useSecretGroup 이 서버 참여자 목록을 보려고 `useConversations()`(React Query)를
// 쓴다. 이 스위트는 QueryClientProvider 를 일부러 안 씌우므로 mock 이 없으면
// 'No QueryClient set' 으로 렌더 단계에서 통째로 죽는다.
const mockConversationsData: {
  data: { conversation_id: string; participant_user_ids: string[] }[] | undefined;
} = { data: undefined };
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({ data: mockConversationsData.data }),
  conversationsQueryKey: (type?: string) => ['conversations', type ?? 'all'],
}));

import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { SenderChainState, SessionStore } from '@/crypto/normal/session-store';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { useSecretGroup } from '@/features/module/option-b/use-secret-group';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { deriveAllVaultKeys } from '@/features/module/option-b/k-seal-vault';

import { createQueryWrapper } from '../../../api/hooks/test-query-client';

// 훅이 봉인 GroupState 를 조회한다 (fan-out 멤버 폴백 · 2026-08-06). TanStack
// Query 를 쓰므로 provider 없이는 렌더 자체가 실패한다.
const wrapper = createQueryWrapper();

const K_SEAL = new Uint8Array(32).fill(0x71);

const fakeOpener: SecretVaultOpener = async () => ({
  sessionStore: {
    loadSession: jest.fn(async () => null),
    saveSession: jest.fn(),
    deleteSession: jest.fn(),
    loadSenderChain: jest.fn(async () => null),
    saveSenderChain: jest.fn(),
    deleteSenderChain: jest.fn(),
    clear: jest.fn(),
  } as unknown as SessionStore,
  prekeyStore: new InMemoryPrekeyStore() as PrekeyStore,
  async close(): Promise<void> {
    // noop
  },
});

/** 주어진 스토어를 그대로 게시하는 opener — vault 인스턴스를 테스트가 쥐고 있기 위함. */
function openerFor(sessionStore: SessionStore, prekeyStore: PrekeyStore): SecretVaultOpener {
  return async () => ({
    sessionStore,
    prekeyStore,
    async close(): Promise<void> {
      // noop
    },
  });
}

/** owner 배포 seed 는 왔고(otherChains) 내 체인만 없는 상태 — 부트스트랩 대상. */
function chainAwaitingOwnBootstrap(): SenderChainState {
  return {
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
  };
}

/** 이미 내 체인이 있는 상태 — 재배포하면 안 된다. */
function chainAlreadyBootstrapped(): SenderChainState {
  return {
    ownChain: {
      chainKey: new Uint8Array(32).fill(0x01),
      signingPriv: new Uint8Array(32).fill(0x02),
      signingPub: new Uint8Array(32).fill(0x03),
      messageNumber: 0,
    },
    otherChains: new Map(),
  };
}

async function bindFreshInMemoryDao(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
    senderKeyInstalledBumps: new Map(),
  });
  return dao;
}

/** auth · crypto 를 ready 로. sessionStore 는 **정상(crypto) 스토어** 자리에 꽂힌다. */
function primeAuthCryptoReady(sessionStore: SessionStore, prekeyStore: PrekeyStore): void {
  useAuthStore.setState({
    status: 'authenticated',
    username: 'alice',
    nickname: 'alice',
    handle: 'alice',
    token: 'test-token',
    error: null,
    hydrated: true,
  } as never);
  useCryptoStore.setState({
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
    } as unknown as IdentityKeyProvider,
    sessionStore,
    prekeyStore,
    identityPub: new Uint8Array(32).fill(0x11),
    identityRegistered: true,
    ready: true,
    bootstrapping: false,
    error: null,
  } as never);
}

/** 실제 구현을 그대로 태우면서 인자만 훔쳐보는 spy (계약 = 인자 + 결과 둘 다 검증). */
function spyOnUpsertGroupMeta(): jest.Mock {
  const real = useNormalGroupStore.getState().upsertGroupMeta;
  const spy = jest.fn(real);
  useNormalGroupStore.setState({ upsertGroupMeta: spy as never });
  return spy;
}

/** effect 안의 async 체인(loadSenderChain → join)이 한 바퀴 돌 시간을 준다. */
async function flush(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

beforeEach(async () => {
  mockJoin.mockReset();
  mockConversationsData.data = undefined;
  await useSecretVaultStore.getState().close();
  useAuthStore.setState({ username: '' } as never);
  useCryptoStore.setState({
    identityProvider: null,
    identityPub: null,
    sessionStore: null,
    prekeyStore: null,
    ready: false,
    identityRegistered: false,
  } as never);
});

afterEach(async () => {
  await useSecretVaultStore.getState().close();
});

describe('useSecretGroup · noop when vault closed', () => {
  it('returns empty · noops', async () => {
    const { result } = await renderHook(() => useSecretGroup('g_1'), { wrapper });
    expect(result.current.messages).toEqual([]);
    expect(result.current.members).toEqual([]);
    // sendMessage 계약이 Promise<string>(messageId) 로 바뀌었다 — 사라지는 메시지
    // 타이머가 반환된 id 로 대상을 지정하기 때문. 미준비 fallback 은 빈 id.
    await expect(result.current.sendMessage('hi')).resolves.toBe('');
  });
});

describe('useSecretGroup · delegates when ready', () => {
  it('returns full hook shape when auth · crypto · vault all ready', async () => {
    useAuthStore.setState({ username: 'alice' } as never);
    useCryptoStore.setState({
      identityProvider: {} as unknown as IdentityKeyProvider,
      identityPub: new Uint8Array(32).fill(0x02),
      ready: true,
      identityRegistered: true,
    } as never);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const { result } = await renderHook(() => useSecretGroup('g_1'), { wrapper });
    expect(Array.isArray(result.current.messages)).toBe(true);
    expect(Array.isArray(result.current.members)).toBe(true);
    expect(typeof result.current.sendMessage).toBe('function');
    expect(typeof result.current.sendMediaMessage).toBe('function');
    expect(typeof result.current.retryMessage).toBe('function');
    expect(typeof result.current.inviteMember).toBe('function');
    expect(typeof result.current.leaveGroup).toBe('function');
    expect(typeof result.current.markRead).toBe('function');
  });
});

describe('useSecretGroup · Sender Chain 자동 부트스트랩', () => {
  /**
   * 이 훅이 알맹이(`useNormalGroupWithDeps`)만 직접 호출하던 시절엔 이 effect 가
   * 래퍼 `useNormalGroup` 에만 있어서 비밀 그룹에는 아예 없었다 → 내 sender chain 이
   * 영원히 안 생겨 send 가 MissingGroupState 로 죽었다.
   *
   * 그리고 **어떤 스토어로** 부르는지가 이 파일에서 제일 중요한 단언이다.
   * vault 쪽에도 동일한 "부트스트랩 대기" 체인을 심어 두었으므로, 훅이 vault 를 봐도
   * join 은 불린다 — 오직 deps.sessionStore 인스턴스가 어느 쪽이냐만 다르다.
   */
  it('joins with the NORMAL (useCryptoStore) SessionStore instance · not the vault one', async () => {
    await bindFreshInMemoryDao();
    const cryptoSessionStore = new InMemorySessionStore();
    const vaultSessionStore = new InMemorySessionStore();
    await cryptoSessionStore.saveSenderChain('sg-1', chainAwaitingOwnBootstrap());
    await vaultSessionStore.saveSenderChain('sg-1', chainAwaitingOwnBootstrap());
    const cryptoPrekeyStore = new InMemoryPrekeyStore() as PrekeyStore;
    const vaultPrekeyStore = new InMemoryPrekeyStore() as PrekeyStore;

    mockConversationsData.data = [
      { conversation_id: 'sg-1', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockResolvedValue({ newState: chainAlreadyBootstrapped(), delivered: ['bob'] });

    primeAuthCryptoReady(cryptoSessionStore, cryptoPrekeyStore);
    await useSecretVaultStore
      .getState()
      .open(deriveAllVaultKeys(K_SEAL), openerFor(vaultSessionStore, vaultPrekeyStore));

    const rendered = await renderHook(() => useSecretGroup('sg-1'), { wrapper });
    await flush();
    await waitFor(() => {
      expect(mockJoin).toHaveBeenCalled();
    });

    const [input, deps] = mockJoin.mock.calls[0] as [
      { groupId: string; otherMemberIds: string[] },
      { sessionStore: SessionStore; prekeyStore: PrekeyStore; currentUserId: string },
    ];
    expect(input).toEqual({ groupId: 'sg-1', otherMemberIds: ['bob'] });
    // 봉인·개봉 대칭. 이게 vault 인스턴스면 seed 가 설치되지 않는다.
    expect(deps.sessionStore).toBe(cryptoSessionStore);
    expect(deps.sessionStore).not.toBe(vaultSessionStore);
    expect(deps.prekeyStore).toBe(cryptoPrekeyStore);
    expect(deps.prekeyStore).not.toBe(vaultPrekeyStore);
    expect(deps.currentUserId).toBe('alice');
    rendered.unmount();
  });

  /**
   * ⚠️ 계약이 뒤집혔다 (2026-08-16). 옛 계약은 "loadSenderChain === null 이면
   * owner seed 를 기다린다" 였다. 실측에서 그 기다림은 영원했다 — 방장이 이
   * 사람의 prekey 번들을 404 로 받아 SKDM 봉투를 **애초에 만들지 못했기**
   * 때문이다(방장 로그: `delivered=1/2`). 받는 쪽은 발신이 `MissingGroupState`
   * 로 죽는데 스스로 회복할 경로가 전혀 없었다.
   *
   * 지금은 멤버를 알면 곧바로 자기 chain 을 만들고(joinNormalGroup 은 원래부터
   * `prior === null` 을 정상 처리한다) 동시에 남들에게 SKDM 재요청을 보낸다.
   * '배포 대상 0명 방지' 라는 원래 의도는 `others.length === 0` 가드로 남아 있다.
   */
  it('joins immediately when loadSenderChain is null but members are known', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    mockConversationsData.data = [
      { conversation_id: 'sg-2', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockResolvedValue({ newState: chainAlreadyBootstrapped(), delivered: ['bob'] });

    primeAuthCryptoReady(sessionStore, new InMemoryPrekeyStore() as PrekeyStore);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const rendered = await renderHook(() => useSecretGroup('sg-2'), { wrapper });
    await flush();

    await waitFor(() => {
      expect(mockJoin).toHaveBeenCalled();
    });
    const [input] = mockJoin.mock.calls[0] as [{ groupId: string; otherMemberIds: string[] }];
    expect(input).toEqual({ groupId: 'sg-2', otherMemberIds: ['bob'] });
    rendered.unmount();
  });

  /**
   * seed 가 뒤늦게 도착해도(WS SKDM 설치 → `markSenderKeyInstalled` bump) 중복
   * join 이 나가지 않는다 — `doneFor` 가 이미 찍혀 있다.
   */
  it('does not re-join when the owner seed lands after self-bootstrap', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    mockConversationsData.data = [
      { conversation_id: 'sg-2b', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockImplementation(async () => {
      await sessionStore.saveSenderChain('sg-2b', chainAlreadyBootstrapped());
      return { newState: chainAlreadyBootstrapped(), delivered: ['bob'] };
    });

    primeAuthCryptoReady(sessionStore, new InMemoryPrekeyStore() as PrekeyStore);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const rendered = await renderHook(() => useSecretGroup('sg-2b'), { wrapper });
    await waitFor(() => {
      expect(mockJoin).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      useNormalGroupStore.getState().markSenderKeyInstalled('sg-2b');
    });
    await flush();

    expect(mockJoin).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  /** 이미 내 체인이 있으면 재배포 금지 (중복 배포 · 체인 리셋 방지). */
  it('does NOT join when ownChain already exists', async () => {
    await bindFreshInMemoryDao();
    const sessionStore = new InMemorySessionStore();
    await sessionStore.saveSenderChain('sg-3', chainAlreadyBootstrapped());
    mockConversationsData.data = [
      { conversation_id: 'sg-3', participant_user_ids: ['alice', 'bob'] },
    ];

    primeAuthCryptoReady(sessionStore, new InMemoryPrekeyStore() as PrekeyStore);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const rendered = await renderHook(() => useSecretGroup('sg-3'), { wrapper });
    await flush();
    expect(mockJoin).not.toHaveBeenCalled();
    rendered.unmount();
  });
});

describe('useSecretGroup · 서버 멤버 sync', () => {
  /**
   * 파이프라인은 fan-out 대상을 **로컬 store 에서만** 읽는다. 이 sync 가 없으면
   * memberIds=[] 로 아무에게도 안 보내고 조용히 'sent' 로 승격된다 — 초대받은 쪽에서
   * "보냈는데 상대에게 안 뜬다" 의 두 번째 원인이었다.
   */
  it('upserts local group meta with the server participant list when local meta is empty', async () => {
    await bindFreshInMemoryDao();
    const upsertSpy = spyOnUpsertGroupMeta();
    mockConversationsData.data = [
      { conversation_id: 'sg-4', participant_user_ids: ['alice', 'bob', 'carol'] },
    ];

    primeAuthCryptoReady(new InMemorySessionStore(), new InMemoryPrekeyStore() as PrekeyStore);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const rendered = await renderHook(() => useSecretGroup('sg-4'), { wrapper });
    await flush();

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalled();
    });
    expect(upsertSpy).toHaveBeenCalledWith({
      groupId: 'sg-4',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob', 'carol'],
    });
    // 인자뿐 아니라 실제 결과(로컬 store 가 fan-out 가능한 상태가 됐는지)까지 본다.
    const summary = useNormalGroupStore.getState().groupSummaries.find((s) => s.groupId === 'sg-4');
    expect(summary?.memberIds).toEqual(['alice', 'bob', 'carol']);
    rendered.unmount();
  });

  /** 이미 로컬 멤버가 있으면 서버 값으로 덮어쓰지 않는다 (초대·탈퇴 로컬 상태 보존). */
  it('does NOT upsert when local meta already has memberIds', async () => {
    await bindFreshInMemoryDao();
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'sg-5',
      groupName: 'local',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    const upsertSpy = spyOnUpsertGroupMeta();
    mockConversationsData.data = [
      { conversation_id: 'sg-5', participant_user_ids: ['alice', 'bob', 'carol'] },
    ];

    primeAuthCryptoReady(new InMemorySessionStore(), new InMemoryPrekeyStore() as PrekeyStore);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    const rendered = await renderHook(() => useSecretGroup('sg-5'), { wrapper });
    await flush();

    expect(upsertSpy).not.toHaveBeenCalled();
    const summary = useNormalGroupStore.getState().groupSummaries.find((s) => s.groupId === 'sg-5');
    expect(summary?.memberIds).toEqual(['alice', 'bob']);
    rendered.unmount();
  });
});

describe('useSecretGroup · 모듈 게이트 (vaultPhase)', () => {
  /**
   * vault 가 안 열렸으면 비밀 그룹은 아예 동작하면 안 된다 — 여기서 부트스트랩이
   * 돌면 모듈 OFF/PIN 잠금 상태에서 sender key 배포가 나가버린다.
   * 아래는 vault 만 빼고 전부(auth · crypto · 서버 멤버 · 대기 중인 체인) ready 다.
   */
  it('returns noops and runs no effect while vaultPhase !== open', async () => {
    await bindFreshInMemoryDao();
    const upsertSpy = spyOnUpsertGroupMeta();
    const sessionStore = new InMemorySessionStore();
    await sessionStore.saveSenderChain('sg-6', chainAwaitingOwnBootstrap());
    mockConversationsData.data = [
      { conversation_id: 'sg-6', participant_user_ids: ['alice', 'bob'] },
    ];
    mockJoin.mockResolvedValue({ newState: chainAlreadyBootstrapped(), delivered: ['bob'] });

    primeAuthCryptoReady(sessionStore, new InMemoryPrekeyStore() as PrekeyStore);
    // vault 는 열지 않는다 (phase = 'closed').
    expect(useSecretVaultStore.getState().phase).toBe('closed');

    const { result, unmount } = await renderHook(() => useSecretGroup('sg-6'), { wrapper });
    await flush();

    expect(mockJoin).not.toHaveBeenCalled();
    expect(upsertSpy).not.toHaveBeenCalled();
    // 미준비 fallback 도 헤더 "N명" 용으로 서버 멤버는 보여 준다 (2026-08-06 —
    // 빈 값은 방이 깨진 것처럼 보인다). 잠긴 건 effect·send 쪽이지 표시가 아니다.
    expect(result.current.members).toEqual(['alice', 'bob']);
    await expect(result.current.sendMessage('hi')).resolves.toBe('');
    unmount();
  });
});
