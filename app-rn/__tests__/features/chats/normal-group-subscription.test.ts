/**
 * normal-group-subscription · hook · lifecycle 검증 · Phase 1 M9 B3.
 *
 * `useNormalGroupSubscription` 가 · auth+crypto 조건이 · 만족될 때만 · WS 구독을
 * 열고 · username/logout 변화 시 · 언서브 하는지 · buildNormalGroupWsConfig 가
 * · onDecodedGroupMessage 콜백을 · store 로 · 라우팅하는지 확인.
 */

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: {} } },
}));

const mockConnect = jest.fn<boolean, []>(() => true);
const registeredHandlers: ((frame: unknown) => void)[] = [];

jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: () => mockConnect(),
    disconnect: jest.fn(),
    ack: jest.fn(),
    onDelivery: (handler: (frame: unknown) => void) => {
      registeredHandlers.push(handler);
      return () => {
        const at = registeredHandlers.indexOf(handler);
        if (at >= 0) registeredHandlers.splice(at, 1);
      };
    },
  },
}));

jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(async () => null),
}));

// P2-E Step 3-G · subscription 안의 · onDecodedGroupMessage · 라우팅 검증 위해
// · normal-group-ws 의 · subscribeNormalGroupMessages 를 mock · config 캡처 후
// · 테스트가 · 직접 · 콜백 · invoke. 실 함수처럼 · socket.connect + onDelivery 도
// · 호출해서 · gating 테스트 (mockConnect · registeredHandlers 검증) 통과 유지.
const capturedConfigs: unknown[] = [];
jest.mock('@/features/chats/normal-group-ws', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { normalMessageSocket } = require('@/api/ws/normal-message-socket');
  return {
    subscribeNormalGroupMessages: (config: unknown) => {
      capturedConfigs.push(config);
      normalMessageSocket.connect();
      const off = normalMessageSocket.onDelivery(() => {
        /* delivery handler · 실 크립토 파이프라인은 · mock 스코프 밖 · 테스트가 ·
         * capturedConfigs 로 · onDecodedGroupMessage 직접 호출. */
      });
      return () => {
        off();
      };
    },
  };
});

jest.mock('@/features/chats/respond-prekey-material', () => ({
  buildDefaultRespondPrekeyMaterial: () => ({}),
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';
// eslint-disable-next-line import/first
import { useCryptoStore } from '@/store/crypto-store';
// eslint-disable-next-line import/first
import {
  onIncomingNormalMessage,
  type IncomingNormalMessage,
} from '@/features/notifications/incoming-message-bus';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
// eslint-disable-next-line import/first
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
// eslint-disable-next-line import/first
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
// eslint-disable-next-line import/first
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
// eslint-disable-next-line import/first
import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';
// eslint-disable-next-line import/first
import {
  buildNormalGroupWsConfig,
  isGroupMessageAlreadyStored,
  useNormalGroupSubscription,
} from '@/features/chats/normal-group-subscription';

function primeAuthenticated(username: string): void {
  useAuthStore.setState({
    status: 'authenticated',
    username,
    nickname: username,
    handle: username,
    token: 'test-token',
    error: null,
    hydrated: true,
  });
}

function primeCryptoReady(
  overrides: { ready: boolean; identityRegistered: boolean } = {
    ready: true,
    identityRegistered: true,
  },
): void {
  useCryptoStore.setState({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {} as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessionStore: {} as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    identityPub: new Uint8Array(32),
    identityRegistered: overrides.identityRegistered,
    ready: overrides.ready,
    bootstrapping: false,
    error: null,
  });
}

async function bindFreshDao(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
  return dao;
}

beforeEach(() => {
  mockConnect.mockClear();
  registeredHandlers.length = 0;
  capturedConfigs.length = 0;
  useSelfSecretGroupsStore.getState().clear();
  useSecretGroupMessageStore.setState({
    dao: null,
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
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
});

describe('useNormalGroupSubscription · gating', () => {
  it('skips subscribe when unauthenticated', async () => {
    await renderHook(() => useNormalGroupSubscription());
    expect(mockConnect).not.toHaveBeenCalled();
    expect(registeredHandlers).toHaveLength(0);
  });

  it('skips subscribe when crypto is not ready', async () => {
    primeAuthenticated('alice');
    await renderHook(() => useNormalGroupSubscription());
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('opens exactly one subscription when all gates pass', async () => {
    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalGroupSubscription());
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(registeredHandlers).toHaveLength(1);
  });

  it('unsubscribes on unmount', async () => {
    primeAuthenticated('alice');
    primeCryptoReady();
    const { unmount } = await renderHook(() => useNormalGroupSubscription());
    expect(registeredHandlers).toHaveLength(1);
    await act(async () => {
      unmount();
    });
    expect(registeredHandlers).toHaveLength(0);
  });
});

describe('buildNormalGroupWsConfig · onDecodedGroupMessage → store', () => {
  it('routes a decoded group message into the group store via appendMessage', async () => {
    await bindFreshDao();

    const config = buildNormalGroupWsConfig({
      currentUserId: 'alice',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      identityProvider: {} as any,
      identityPub: new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      sessionStore: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prekeyStore: {} as any,
      onDecodedGroupMessage: (msg) => {
        void useNormalGroupStore.getState().appendMessage({
          messageId: msg.messageId,
          groupId: msg.groupId,
          senderId: msg.senderId,
          bodyText: new TextDecoder().decode(msg.plaintext),
          timestamp: msg.timestamp,
          status: 'delivered',
          senderChainMessageNumber: msg.senderChainMessageNumber,
        });
      },
    });

    // Also seed a group summary so appendMessage's map update runs.
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'grp-z',
      groupName: null,
      ownerId: 'bob',
      memberIds: ['bob', 'alice'],
    });
    await useNormalGroupStore.getState().loadGroup('grp-z');

    config.onDecodedGroupMessage({
      groupId: 'grp-z',
      senderId: 'bob',
      messageId: 'abcd1234',
      timestamp: 1_700_000_000_000,
      plaintext: new TextEncoder().encode('hi group'),
      senderChainMessageNumber: 7,
    });

    // flush the fire-and-forget append promise.
    await new Promise((r) => setTimeout(r, 0));

    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-z') ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.messageId).toBe('abcd1234');
    expect(msgs[0]?.bodyText).toBe('hi group');
    expect(msgs[0]?.senderChainMessageNumber).toBe(7);
    expect(msgs[0]?.status).toBe('delivered');
  });
});

describe('P2-E Step 3-G · useNormalGroupSubscription · 비밀 그룹 라우팅', () => {
  interface CapturedConfig {
    onDecodedGroupMessage: (msg: {
      groupId: string;
      senderId: string;
      messageId: string;
      timestamp: number;
      plaintext: Uint8Array;
      senderChainMessageNumber: number;
    }) => void;
  }

  async function bindSecretGroupInMemory(): Promise<void> {
    // secret group store · in-memory backend · 정상 그룹과 · 같은 factory 산출물이라
    // · InMemoryNormalGroupMessageDao 로 · bind 가능. 실제 K_author 봉인은 · secret-
    // group-message-db 골든 벡터에서 다루고 · 여기서는 · 라우팅 · 목적지만 검증.
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    useSecretGroupMessageStore.getState().bind(dao);
  }

  async function seedNormalGroup(groupId: string): Promise<void> {
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId,
      groupName: null,
      ownerId: 'bob',
      memberIds: ['bob', 'alice'],
    });
    await useNormalGroupStore.getState().loadGroup(groupId);
  }

  it('secret group · WS 프레임 · secret store 로 · 라우팅 · 정상 store 오염 없음', async () => {
    await bindFreshDao();
    await bindSecretGroupInMemory();
    await seedNormalGroup('sg_alpha');
    // Secret store · 도 · 그룹 · load 시켜야 · appendMessage 가 · messagesByGroup 갱신.
    // 정상 흐름에서는 · use-secret-group mount 시 · useNormalGroupWithDeps 내부
    // loadGroup(groupId) · 자동. 여기선 · 테스트 · 직접 seed.
    await useSecretGroupMessageStore.getState().loadGroup('sg_alpha');

    // self-secret-groups 에 · 등록 (use-secret-group mount 시뮬레이션)
    useSelfSecretGroupsStore.getState().addGroup('sg_alpha' as GroupId, ['alice', 'bob']);

    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalGroupSubscription());

    expect(capturedConfigs).toHaveLength(1);
    const config = capturedConfigs[0] as CapturedConfig;

    config.onDecodedGroupMessage({
      groupId: 'sg_alpha',
      senderId: 'bob',
      messageId: 'secret-abc',
      timestamp: 1_700_000_000_000,
      plaintext: new TextEncoder().encode('secret body'),
      senderChainMessageNumber: 1,
    });
    await new Promise((r) => setTimeout(r, 0));

    // Secret store · 저장
    const secretMsgs = useSecretGroupMessageStore.getState().messagesByGroup.get('sg_alpha') ?? [];
    expect(secretMsgs).toHaveLength(1);
    expect(secretMsgs[0]?.bodyText).toBe('secret body');
    expect(secretMsgs[0]?.messageId).toBe('secret-abc');

    // 정상 store · 오염 없음
    const normalMsgs = useNormalGroupStore.getState().messagesByGroup.get('sg_alpha') ?? [];
    expect(normalMsgs).toHaveLength(0);
  });

  it('정상 group · WS 프레임 · 여전히 · 정상 store 로 (회귀 방어)', async () => {
    await bindFreshDao();
    await bindSecretGroupInMemory();
    await seedNormalGroup('ng-beta');
    // self-secret-groups 에 · 등록 안 함 = 정상 그룹

    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalGroupSubscription());

    const config = capturedConfigs[0] as CapturedConfig;
    config.onDecodedGroupMessage({
      groupId: 'ng-beta',
      senderId: 'bob',
      messageId: 'normal-xyz',
      timestamp: 1_700_000_001_000,
      plaintext: new TextEncoder().encode('normal body'),
      senderChainMessageNumber: 1,
    });
    await new Promise((r) => setTimeout(r, 0));

    const normalMsgs = useNormalGroupStore.getState().messagesByGroup.get('ng-beta') ?? [];
    expect(normalMsgs).toHaveLength(1);
    expect(normalMsgs[0]?.bodyText).toBe('normal body');

    const secretMsgs = useSecretGroupMessageStore.getState().messagesByGroup.get('ng-beta') ?? [];
    expect(secretMsgs).toHaveLength(0);
  });

  it('일반 단톡 보호 글은 알림에 내용을 싣지 않는다 — 저장은 받은 원문 그대로 (2026-11-02)', async () => {
    await bindFreshDao();
    await bindSecretGroupInMemory();
    await seedNormalGroup('ng-gamma');
    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalGroupSubscription());
    const published: IncomingNormalMessage[] = [];
    const off = onIncomingNormalMessage((m) => published.push(m));
    try {
      const wire = sealNormalBody({
        authorId: 'bob',
        kind: 'msg',
        targetId: '',
        quoteSenderId: 'bob',
        inner: '비밀 아님',
      });
      const config = capturedConfigs[0] as CapturedConfig;
      config.onDecodedGroupMessage({
        groupId: 'ng-gamma',
        senderId: 'bob',
        messageId: 'protected-1',
        timestamp: 1_700_000_002_000,
        plaintext: new TextEncoder().encode(wire),
        senderChainMessageNumber: 1,
      });
      await new Promise((r) => setTimeout(r, 0));
      const stored = useNormalGroupStore.getState().messagesByGroup.get('ng-gamma') ?? [];
      expect(stored[0]?.bodyText).toBe(wire);
      expect(published).toHaveLength(1);
      expect(published[0]?.contentFree).toBe(true);
    } finally {
      off();
    }
  });
});

/**
 * 같은 메시지가 다시 오면(키를 잃은 멤버에게 발신자가 다시 보냄 · 발신자 재시도) 배지 · 알림을
 * 다시 올리지 않는다 (2026-10-21). 화면 캐시에 없더라도 저장소에 있으면 "이미 있다" 다.
 */
describe('isGroupMessageAlreadyStored', () => {
  it('화면 캐시나 저장소에 있으면 true, 어디에도 없으면 false', async () => {
    const dao = await bindFreshDao();
    await dao.insertMessage({
      messageId: 'in-db',
      groupId: 'grp-d',
      senderId: 'bob',
      bodyText: 'x',
      timestamp: 1,
      status: 'delivered',
    });
    useNormalGroupStore.setState({
      messagesByGroup: new Map([
        [
          'grp-d',
          [
            {
              messageId: 'in-ram',
              groupId: 'grp-d',
              senderId: 'bob',
              bodyText: 'y',
              timestamp: 2,
              status: 'delivered',
            },
          ],
        ],
      ]),
    });

    expect(await isGroupMessageAlreadyStored(useNormalGroupStore, 'grp-d', 'in-db')).toBe(true);
    expect(await isGroupMessageAlreadyStored(useNormalGroupStore, 'grp-d', 'in-ram')).toBe(true);
    expect(await isGroupMessageAlreadyStored(useNormalGroupStore, 'grp-d', 'new')).toBe(false);
    // 다른 방의 같은 id 는 아니다.
    expect(await isGroupMessageAlreadyStored(useNormalGroupStore, 'grp-other', 'in-db')).toBe(
      false,
    );
  });
});
