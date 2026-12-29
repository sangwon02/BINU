/**
 * normal-message-subscription · hook · lifecycle 검증 · Phase 1 M9 B2.
 *
 * `useNormalMessageSubscription` 이 · auth+crypto 조건이 · 만족될 때만 · WS 구독을
 * 열고 · username/logout 변화 시 · 언서브 하는지 확인. 실 크립토 파이프라인은
 * `use-normal-conversation.test.ts` 가 · 이미 처리 · 여기선 · 게이팅 · onDelivery
 * 배선 · store append 계약만 · 검증.
 */

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: {} } },
}));

const mockConnect = jest.fn<boolean, []>(() => true);
const registeredHandlers: ((frame: unknown) => void)[] = [];

// PC 비누 기기 서비스는 따로 시험한다(`linked-devices/phone-device-service.test.ts`).
jest.mock('@/features/linked-devices/phone-device-service', () => ({
  startPhoneDevices: () => () => undefined,
  queuePcSync: jest.fn(),
  syncPcSettings: jest.fn(),
  pcCopyOf: () => ({ plain: false }),
}));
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

// 방 기록(지운 방 표식) persist — "재시작 직후 hydrate 전" 을 재현하려고 인메모리로 둔다.
jest.mock('expo-secure-store', () => {
  const storage = new Map<string, string>();
  return {
    __storage: storage,
    getItemAsync: jest.fn(async (key: string) => storage.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      storage.delete(key);
    }),
  };
});

// 훅이 조립한 config 를 꺼내 `onDecodedMessage` 를 직접 부른다 — 실 봉투를 만들지 않고
// 수신 콜백의 저장/ACK 계약만 본다. 구독 자체는 진짜를 그대로 태운다.
interface CapturedWsConfig {
  onDecodedMessage: (msg: unknown) => Promise<void> | void;
}
let mockCapturedConfig: CapturedWsConfig | null = null;
jest.mock('@/features/chats/normal-message-ws', () => {
  const actual = jest.requireActual('@/features/chats/normal-message-ws');
  return {
    ...actual,
    subscribeNormalMessages: (config: { onDecodedMessage: (msg: unknown) => void }) => {
      mockCapturedConfig = config;
      return actual.subscribeNormalMessages(config);
    },
  };
});

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';
// eslint-disable-next-line import/first
import { useCryptoStore } from '@/store/crypto-store';
// eslint-disable-next-line import/first
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
// eslint-disable-next-line import/first
import { InMemoryNormalMessageDao } from '@/features/chats/normal-message-db';
// eslint-disable-next-line import/first
import {
  autoRegisterSecretPeerConversation,
  buildNormalMessageWsConfig,
  reloadSecretRoomsLockedBy,
  useNormalMessageSubscription,
} from '@/features/chats/normal-message-subscription';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  SECRET_ROOM_DELETION_SKEW_MS,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { useBlastedRoomsStore } from '@/features/chats/blasted-rooms-store';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
// eslint-disable-next-line import/first
import { onIncomingNormalMessage } from '@/features/notifications/incoming-message-bus';
// eslint-disable-next-line import/first
import { clearAllBlockedUsers, useBlockedUsersStore } from '@/features/friends/blocked-users-store';
// eslint-disable-next-line import/first
import { queryClient } from '@/lib/query-client';
// eslint-disable-next-line import/first
import * as SecureStore from 'expo-secure-store';
// eslint-disable-next-line import/first
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
// eslint-disable-next-line import/first
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
// eslint-disable-next-line import/first
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';
// eslint-disable-next-line import/first
import { defaultKAuthorLookup } from '@/features/chats/secret-signal-message-store-instance';
// eslint-disable-next-line import/first
import { InMemorySecretSignalMessageDao } from '@/features/chats/secret-signal-message-db';
// eslint-disable-next-line import/first
import { ROOM_PAGE_SIZE } from '@/features/chats/message-page';
// eslint-disable-next-line import/first
import type { NormalMessage } from '@/features/chats/normal-message-db';
// eslint-disable-next-line import/first
import { __resetKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
// eslint-disable-next-line import/first
import {
  notifyKAuthorArrived,
  resetCtDoublePendingStore,
} from '@/features/module/option-b/ct-double-pending-store';

const mockSecureStorage = (SecureStore as unknown as { __storage: Map<string, string> }).__storage;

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

async function bindFreshDao(): Promise<InMemoryNormalMessageDao> {
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  useNormalSignalMessageStore.getState().bind(dao);
  return dao;
}

beforeEach(() => {
  mockConnect.mockClear();
  registeredHandlers.length = 0;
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
  useNormalSignalMessageStore.setState({
    dao: null,
    messagesByConversation: new Map(),
    conversationSummaries: [],
  });
});

describe('useNormalMessageSubscription · gating', () => {
  it('skips subscribe when unauthenticated', async () => {
    await renderHook(() => useNormalMessageSubscription());
    expect(mockConnect).not.toHaveBeenCalled();
    expect(registeredHandlers).toHaveLength(0);
  });

  it('skips subscribe when crypto is not ready', async () => {
    primeAuthenticated('alice');
    await renderHook(() => useNormalMessageSubscription());
    expect(mockConnect).not.toHaveBeenCalled();
  });

  // ⚠️ 규칙이 바뀐 자리다. 예전에는 서버 identity 등록 전이면 구독을 열지 않았는데,
  // 그 탓에 부트 때 등록이 한 번 실패하면(오프라인 · 5xx) **수신 채널이 아예 안 열린
  // 채로 굳었다** — 보내기는 되는데 받기만 안 되고, 앱을 껐다 켜야 나았다(2026-07-28
  // 실기기: 서버 큐에 밀려 있던 6건이 재시작 직후 쏟아져 들어왔다). 수신·복호는 로컬
  // 키만 있으면 되므로 등록 여부와 무관하게 연다. 등록 실패는 crypto-store 가 백오프로
  // 재시도한다(receive-channel-resilience.test.ts).
  it('subscribes even before the server-side identity upload succeeds', async () => {
    primeAuthenticated('alice');
    primeCryptoReady({ ready: true, identityRegistered: false });
    await renderHook(() => useNormalMessageSubscription());
    expect(mockConnect).toHaveBeenCalled();
  });

  it('opens exactly one subscription when all gates pass', async () => {
    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalMessageSubscription());
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(registeredHandlers).toHaveLength(1);
  });

  it('unsubscribes on unmount', async () => {
    primeAuthenticated('alice');
    primeCryptoReady();
    const { unmount } = await renderHook(() => useNormalMessageSubscription());
    expect(registeredHandlers).toHaveLength(1);
    await act(async () => {
      unmount();
    });
    expect(registeredHandlers).toHaveLength(0);
  });

  it('resubscribes when username changes and unsubscribes on logout', async () => {
    primeAuthenticated('alice');
    primeCryptoReady();
    await renderHook(() => useNormalMessageSubscription());
    expect(registeredHandlers).toHaveLength(1);
    const initialCalls = mockConnect.mock.calls.length;

    // Different user (relogin) — previous handler torn down · new one added.
    await act(async () => {
      useAuthStore.setState({ username: 'bob' });
    });
    expect(registeredHandlers).toHaveLength(1);
    expect(mockConnect.mock.calls.length).toBeGreaterThan(initialCalls);

    // Logout — handler goes away.
    await act(async () => {
      useAuthStore.setState({ username: '' });
    });
    expect(registeredHandlers).toHaveLength(0);
  });
});

describe('useNormalMessageSubscription · buildNormalMessageWsConfig', () => {
  it('maps DecodedNormalMessage into a delivered store row via appendMessage', async () => {
    await bindFreshDao();

    const config = buildNormalMessageWsConfig({
      currentUserId: 'alice',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      identityProvider: {} as any,
      identityPub: new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      sessionStore: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prekeyStore: {} as any,
      onDecodedMessage: (msg) => {
        void useNormalSignalMessageStore.getState().appendMessage({
          messageId: msg.messageId,
          conversationId: msg.conversationId,
          senderId: msg.senderId,
          recipientId: 'alice',
          bodyText: new TextDecoder().decode(msg.plaintext),
          timestamp: msg.timestamp,
          status: 'delivered',
        });
      },
    });

    config.onDecodedMessage({
      conversationId: 'bob',
      senderId: 'bob',
      messageId: 'abcd1234',
      timestamp: 1_700_000_000_000,
      plaintext: new TextEncoder().encode('hi from bob'),
      // Slice 9 · Option B · 정상 채팅 경로 (서버 · null relay).
      serverConversationId: null,
      // P2-CD Step 9 · 정상 채팅은 · kind null.
      serverMessageKind: null,
    });

    // flush the fire-and-forget append promise.
    await new Promise((r) => setTimeout(r, 0));

    const summaries = useNormalSignalMessageStore.getState().conversationSummaries;
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.conversationId).toBe('bob');
    expect(summaries[0]?.lastMessagePreview).toBe('hi from bob');
  });

  it('default respondPrekeyMaterial throws until the prekey store has a signed prekey', async () => {
    const emptyPrekeyStore = {
      loadCurrentSignedPrekey: async () => null,
    };
    const config = buildNormalMessageWsConfig({
      currentUserId: 'alice',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      identityProvider: {} as any,
      identityPub: new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      sessionStore: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prekeyStore: emptyPrekeyStore as any,
      onDecodedMessage: () => {},
    });

    await expect(config.respondPrekeyMaterial.loadRespondMaterial()).rejects.toThrow(
      /no current signed prekey/,
    );
  });
});

/**
 * 방장 각자 생성 (task #14 · A1) · 첫 비밀 메시지 수신 폴백.
 *
 * 시작 신호(secret_conversation_started)는 peer 축이라 서버 오프라인 큐가 없어
 * 수신자가 오프라인이었으면 유실된다 — append 성공 직후 이 헬퍼가 방 기록 +
 * 자기 K_author 확보를 보장한다. onDecodedMessage 의 try 안에서 돌기 때문에
 * **절대 throw 하면 안 된다** (throw = NO-ACK = 서버 재전송 루프).
 */
describe('autoRegisterSecretPeerConversation · 수신 폴백 (task #14)', () => {
  afterEach(() => {
    useKAuthorSessionStore.getState().bindClient(null);
    useKAuthorSessionStore.getState().flushAll();
    useSecretModuleStore.setState({ phase: 'idle', error: null });
    __resetSecretPeerConversationsStore();
  });

  it('첫 비밀 메시지 수신 → 발신자 축으로 방 기록이 남는다', () => {
    __resetSecretPeerConversationsStore();
    autoRegisterSecretPeerConversation('bob', 'bob', 'alice');
    const record = useSecretPeerConversationsStore.getState().records['bob'];
    expect(record?.createdBy).toBe('bob');
  });

  it('모듈 ready 면 자기 K_author 확보(BLE GET_KAUTHOR)를 함께 시도한다', async () => {
    __resetSecretPeerConversationsStore();
    const getMine = jest.fn(async () => ({
      peerId: 'bob',
      authorId: 'alice',
      bytes: new Uint8Array(32),
    }));
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'ready' });

    autoRegisterSecretPeerConversation('bob', 'bob', 'alice');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getMine).toHaveBeenCalledWith('bob');
  });

  it('모듈 미부착이면 BLE 왕복 없이 조용히 skip — 진입 시 mint 폴백이 안전망', async () => {
    __resetSecretPeerConversationsStore();
    const getMine = jest.fn(async () => ({
      peerId: 'bob',
      authorId: 'alice',
      bytes: new Uint8Array(32),
    }));
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'idle' });

    autoRegisterSecretPeerConversation('bob', 'bob', 'alice');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getMine).not.toHaveBeenCalled();
    // 기록 자체는 모듈과 무관하게 남는다 — 목록 노출이 먼저다.
    expect(useSecretPeerConversationsStore.getState().records['bob']).toBeDefined();
  });

  it('지운 방에 새 메시지가 오면 되살리고 폭파 표식도 거둔다 (2026-10-20)', () => {
    __resetSecretPeerConversationsStore();
    const room = secretDirectRoomId('bob', 'alice');
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [room]: { createdBy: 'bob', createdAt: 1, peer: 'bob', deletedAt: 2 } },
    });
    useBlastedRoomsStore.getState().mark(room);

    autoRegisterSecretPeerConversation(room, 'bob', 'alice');

    const record = useSecretPeerConversationsStore.getState().records[room];
    expect(isSecretRoomDeleted(record)).toBe(false);
    expect(record).toMatchObject({ createdBy: 'bob', peer: 'bob' });
    expect(useBlastedRoomsStore.getState().isBlasted(room)).toBe(false);
  });
});

/**
 * 2026-10-20 — "지우더라도 상대방이 메세지를 보내면 거기서부터 새로 생기도록".
 *
 * 수신 콜백(`onDecodedMessage`)이 지키는 계약:
 *   - 지운 방에 **지우기 전에 보낸** 메시지가 늦게 오면(서버 큐 · 재전송) 저장하지 않고
 *     정상 반환한다 — 정상 반환이 곧 ACK 라 서버 큐가 빈다(throw 는 NO-ACK · 재전송 루프).
 *   - 지운 **뒤에** 보낸 새 메시지는 저장되고 방이 그 메시지부터 되살아난다.
 *   - 재시작 직후 hydrate 전이어도 저장된 표식으로 판정한다.
 */
describe('useNormalMessageSubscription · 지운 비밀방 수신 (2026-10-20)', () => {
  const ME = 'alice';
  const PEER = 'bob';
  /** 상대(bob)가 방장인 방 — 폭파를 받은 손님 쪽 시나리오. */
  const ROOM = secretDirectRoomId(PEER, ME);
  /** 한 시간 전에 지웠다 — 보관 기한(30일) 안이라 hydrate 가 표식을 버리지 않는다. */
  const DELETED_AT = Date.now() - 60 * 60 * 1000;
  const originalAppend = useSecretSignalMessageStore.getState().appendMessage;
  let appendSecret: jest.Mock;
  let published: unknown[];
  let offPublish: () => void;

  function secretMsg(timestamp: number) {
    return {
      conversationId: ROOM,
      senderId: PEER,
      messageId: `m${timestamp}`,
      timestamp,
      plaintext: new TextEncoder().encode('다시 안녕'),
      serverConversationId: null,
      serverMessageKind: 'secret' as const,
    };
  }

  async function mountSubscription(): Promise<(msg: unknown) => Promise<void> | void> {
    primeAuthenticated(ME);
    primeCryptoReady();
    mockCapturedConfig = null;
    await renderHook(() => useNormalMessageSubscription());
    // 훅 안에서 채워지므로 TS 흐름 분석은 여기서도 null 로 본다 — 타입을 다시 넓힌다.
    const captured = mockCapturedConfig as CapturedWsConfig | null;
    if (captured === null) throw new Error('구독이 열리지 않았다');
    return captured.onDecodedMessage;
  }

  beforeEach(() => {
    mockSecureStorage.clear();
    __resetSecretPeerConversationsStore();
    useBlastedRoomsStore.getState().reset();
    appendSecret = jest.fn(async () => undefined);
    useSecretSignalMessageStore.setState({ appendMessage: appendSecret });
    published = [];
    offPublish = onIncomingNormalMessage((m) => {
      published.push(m);
    });
  });

  afterEach(() => {
    offPublish();
    useSecretSignalMessageStore.setState({ appendMessage: originalAppend });
    __resetSecretPeerConversationsStore();
  });

  function seedTombstone(): void {
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [ROOM]: { createdBy: PEER, createdAt: 1, peer: PEER, deletedAt: DELETED_AT } },
    });
  }

  it('지우기 전에 보낸 옛 메시지는 저장하지 않고 정상 반환(ACK) — 방도 안 되살아난다', async () => {
    seedTombstone();
    const onDecoded = await mountSubscription();

    await expect(onDecoded(secretMsg(DELETED_AT - 60_000))).resolves.toBeUndefined();
    // 시계 차이 여유 안쪽(보낸 기기 시계가 몇 초 빠른 경우)도 옛 메시지다.
    await expect(
      onDecoded(secretMsg(DELETED_AT + SECRET_ROOM_DELETION_SKEW_MS)),
    ).resolves.toBeUndefined();

    expect(appendSecret).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[ROOM])).toBe(
      true,
    );
  });

  it('지운 뒤에 보낸 새 메시지는 저장되고 방이 그 메시지부터 되살아난다', async () => {
    seedTombstone();
    useBlastedRoomsStore.getState().mark(ROOM); // 손님 쪽 — 원격 폭파를 받아 둔 상태.
    const onDecoded = await mountSubscription();

    await onDecoded(secretMsg(DELETED_AT + SECRET_ROOM_DELETION_SKEW_MS + 1_000));

    expect(appendSecret).toHaveBeenCalledTimes(1);
    expect(appendSecret.mock.calls[0]?.[0]).toMatchObject({
      conversationId: ROOM,
      senderId: PEER,
      bodyText: '다시 안녕',
    });
    expect(published).toHaveLength(1);
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[ROOM])).toBe(
      false,
    );
    // 되살아난 방을 처음 열어도 "폭파된 방" 으로 튕기지 않는다 (`use-exit-on-blast`).
    expect(useBlastedRoomsStore.getState().isBlasted(ROOM)).toBe(false);
  });

  it('재시작 직후 hydrate 전에 옛 메시지가 먼저 와도 저장된 표식으로 버린다', async () => {
    mockSecureStorage.set(
      'binu.chats.secret-peer-conversations.v2',
      JSON.stringify({
        [ROOM]: { createdBy: PEER, createdAt: 1, peer: PEER, deletedAt: DELETED_AT },
      }),
    );
    const onDecoded = await mountSubscription();
    expect(useSecretPeerConversationsStore.getState().hydrated).toBe(false);

    await expect(onDecoded(secretMsg(DELETED_AT - 1_000))).resolves.toBeUndefined();

    expect(appendSecret).not.toHaveBeenCalled();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[ROOM])).toBe(
      true,
    );
  });

  it('지우지 않은 방은 예전과 같다 — 시각과 무관하게 저장', async () => {
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [ROOM]: { createdBy: PEER, createdAt: 1, peer: PEER } },
    });
    const onDecoded = await mountSubscription();

    await onDecoded(secretMsg(1));

    expect(appendSecret).toHaveBeenCalledTimes(1);
  });

  it('서버가 다이내믹 아일랜드로 알린 메시지면 알림 쪽에 그 표시를 싣는다 (2026-10-27)', async () => {
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [ROOM]: { createdBy: PEER, createdAt: 1, peer: PEER } },
    });
    const onDecoded = await mountSubscription();

    await onDecoded({ ...secretMsg(1), liveActivityAlerted: true });
    await onDecoded(secretMsg(2));

    expect(
      published.map((m) => (m as { liveActivityAlerted?: boolean }).liveActivityAlerted),
    ).toEqual([true, undefined]);
  });
});

/**
 * 2026-10-22 실기기 — 상대가 잠깐 백그라운드에 다녀온 뒤 열린 비밀 1:1 방이 🔒 로 굳었다.
 *
 * 키는 캐시에 들어와 있었다(DB 를 다시 읽으면 11통 중 0통 잠김). 화면이 들고 있던 행은 키가
 * 없던 때 읽은 그대로였다(11통 중 9통 잠김) — 잠김은 읽는 순간 정해지는데, 키를 넣은 길
 * (restore 스윕이 실패한 뒤의 즉석 획득 등)이 방을 다시 읽지 않았다.
 *
 * 지키는 계약:
 *   - 어느 길로 키가 들어오든(`notifyKAuthorArrived`) 그 작성자 때문에 잠긴 행을 들고 있는 방은
 *     다시 읽혀 🔒 가 풀린다.
 *   - 다시 읽기는 들고 있는 만큼만 — 쪽 규칙 그대로, 방 전체를 풀지 않는다.
 *   - 상관없는 방(다른 작성자 · 키가 안 온 축)은 다시 읽지 않고, 다 풀린 뒤에는 되풀이하지 않는다.
 */
describe('K_author 도착 → 잠긴 채 들고 있는 비밀 1:1 방 다시 읽기 (2026-10-23)', () => {
  const ME = 'alice';
  const PEER = 'bob';
  const OTHER = 'carol';
  /** 상대(bob)가 방장인 방 — 실기기에서 잠긴 채 굳은 쪽. */
  const ROOM = secretDirectRoomId(PEER, ME);
  /** 같은 상대와의 다른 방(내가 방장) — 키는 방마다 따로다. */
  const MY_ROOM = secretDirectRoomId(ME, PEER);
  const OTHER_ROOM = secretDirectRoomId(OTHER, ME);
  const KEYS: Record<string, Uint8Array> = {
    [ROOM]: new Uint8Array(32).fill(7),
    [MY_ROOM]: new Uint8Array(32).fill(8),
    [OTHER_ROOM]: new Uint8Array(32).fill(9),
  };

  /** K_author 캐시에 (작성자, 방) 키를 넣는다 — flush 가 zeroize 하므로 늘 사본을 넣는다. */
  function putKey(authorId: string, roomId: string): void {
    const cache = new Map(useKAuthorSessionStore.getState().cache);
    const inner = new Map(cache.get(authorId) ?? []);
    inner.set(roomId, { conversationId: roomId, authorId, bytes: KEYS[roomId]!.slice() });
    cache.set(authorId, inner);
    useKAuthorSessionStore.setState({ cache });
  }

  function peerRow(roomId: string, senderId: string, n: number): NormalMessage {
    return {
      messageId: `${roomId.slice(3, 11)}${n.toString(16).padStart(24, '0')}`,
      conversationId: roomId,
      senderId,
      recipientId: ME,
      bodyText: `m${n}`,
      timestamp: 1_700_000_000_000 + n,
      status: 'delivered',
    };
  }

  async function bindSecretDao(): Promise<InMemorySecretSignalMessageDao> {
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: ME,
      lookupKAuthor: defaultKAuthorLookup,
    });
    await dao.open();
    useSecretSignalMessageStore.getState().bind(dao);
    return dao;
  }

  /** 키가 있을 때 받은 메시지를 저장해 두고, 키를 잃은 뒤(자리 비움 · revoke) 방을 읽는다. */
  async function seedLockedRoom(
    dao: InMemorySecretSignalMessageDao,
    roomId: string,
    senderId: string,
    count: number,
  ): Promise<void> {
    putKey(senderId, roomId);
    for (let i = 0; i < count; i++) await dao.insertMessage(peerRow(roomId, senderId, i));
    useKAuthorSessionStore.getState().flushAuthor(senderId);
    await useSecretSignalMessageStore.getState().loadConversation(roomId);
  }

  const held = (roomId: string) =>
    useSecretSignalMessageStore.getState().messagesByConversation.get(roomId) ?? [];
  const lockedCount = (roomId: string) =>
    held(roomId).filter((m) => m.lockedByAuthorId !== undefined).length;

  async function mountSubscription(): Promise<void> {
    primeAuthenticated(ME);
    primeCryptoReady();
    await renderHook(() => useNormalMessageSubscription());
  }

  beforeEach(() => {
    __resetKAuthorSessionStore();
    resetCtDoublePendingStore();
    useSecretSignalMessageStore.setState({
      dao: null,
      messagesByConversation: new Map(),
      conversationSummaries: [],
      olderByConversation: new Map(),
    });
  });

  afterEach(() => {
    __resetKAuthorSessionStore();
    resetCtDoublePendingStore();
    useSecretSignalMessageStore.setState({
      dao: null,
      messagesByConversation: new Map(),
      conversationSummaries: [],
      olderByConversation: new Map(),
    });
  });

  it('다시 읽지 않던 길(키 없는 프레임의 즉석 획득 등)로 키가 와도 열린 방의 🔒 가 풀린다', async () => {
    const dao = await bindSecretDao();
    await seedLockedRoom(dao, ROOM, PEER, 3);
    expect(lockedCount(ROOM)).toBe(3);
    await mountSubscription();

    // 획득한 쪽은 방을 다시 읽지 않는다 — `acquireRemoteKAuthorViaRelay` 를 부르는 길과 같다.
    useKAuthorSessionStore.getState().bindClient({
      kauthorInit: async () => ({
        ephemeralPub: new Uint8Array(32),
        nonce: new Uint8Array(16),
        timestamp: 1,
      }),
      kauthorAccept: async () => ({
        conversationId: ROOM,
        authorId: PEER,
        bytes: KEYS[ROOM]!.slice(),
      }),
    } as unknown as SecretModuleClient);
    await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: PEER,
      conversationId: ROOM,
      authorIkPub: new Uint8Array(32),
      sendToServer: async () => ({
        ephemeralPub: new Uint8Array(32),
        wrapped: new Uint8Array(48),
        signature: new Uint8Array(64),
      }),
    });
    // 도착 알림은 획득과 따로 돈다 (`void notifyKAuthorArrived`).
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

    expect(lockedCount(ROOM)).toBe(0);
    expect(held(ROOM).map((m) => m.bodyText)).toEqual(['m0', 'm1', 'm2']);
  });

  it('들고 있는 만큼만 다시 읽는다 — 쪽 규칙 그대로, 방 전체를 풀지 않는다', async () => {
    const dao = await bindSecretDao();
    await seedLockedRoom(dao, ROOM, PEER, ROOM_PAGE_SIZE + 5);
    expect(held(ROOM)).toHaveLength(ROOM_PAGE_SIZE);
    await mountSubscription();
    const reads = jest.spyOn(dao, 'loadByConversation');

    putKey(PEER, ROOM);
    await notifyKAuthorArrived(PEER);

    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledWith(ROOM, ROOM_PAGE_SIZE);
    expect(held(ROOM)).toHaveLength(ROOM_PAGE_SIZE);
    expect(lockedCount(ROOM)).toBe(0);
    // 아직 안 읽은 옛 쪽이 남았다는 표시도 그대로다.
    expect(useSecretSignalMessageStore.getState().olderByConversation.get(ROOM)).toBe(true);
  });

  it('그 작성자 때문에 잠겼고 그 방 축의 키가 실제로 온 방만 다시 읽고, 다 풀리면 되풀이하지 않는다', async () => {
    const dao = await bindSecretDao();
    await seedLockedRoom(dao, ROOM, PEER, 2);
    await seedLockedRoom(dao, MY_ROOM, PEER, 2);
    await seedLockedRoom(dao, OTHER_ROOM, OTHER, 2);
    const reads = jest.spyOn(dao, 'loadByConversation');

    // bob 의 키가 ROOM 축으로만 들어왔다 — MY_ROOM 은 다른 키, OTHER_ROOM 은 다른 작성자다.
    putKey(PEER, ROOM);
    await expect(reloadSecretRoomsLockedBy(PEER, ME)).resolves.toBe(1);

    expect(reads.mock.calls.map((c) => c[0])).toEqual([ROOM]);
    expect(lockedCount(ROOM)).toBe(0);
    expect(lockedCount(MY_ROOM)).toBe(2);
    expect(lockedCount(OTHER_ROOM)).toBe(2);

    // 같은 도착이 다시 와도(합류 · 재획득) 이미 풀린 방은 다시 읽지 않는다.
    await expect(reloadSecretRoomsLockedBy(PEER, ME)).resolves.toBe(0);
    expect(reads).toHaveBeenCalledTimes(1);
  });
});

/**
 * 2026-10-27 — 내가 차단한 사람의 1:1 메시지는 저장 · 알림 없이 ACK 하고 버린다.
 *
 * 새 서버는 차단한 사람의 1:1 을 큐에 넣지 않는다. 여기서 걸리는 것은 차단하기 **전에** 큐에
 * 들어가 있던 봉투(또는 차단을 모르는 서버)다. 정상 반환이 곧 ACK 라 서버 큐가 빈다.
 *   - 일반 1:1 · 비밀 1:1 모두 버린다.
 *   - 그룹 프레임(`serverConversationId` 가 있는 것)은 건드리지 않는다.
 *   - 차단하지 않은 사람 · 내 메시지는 예전 그대로 저장한다.
 */
describe('useNormalMessageSubscription · 차단한 사용자의 1:1 (2026-10-27)', () => {
  const ME = 'alice';
  const BLOCKED = 'mallory';
  const originalNormalAppend = useNormalSignalMessageStore.getState().appendMessage;
  const originalSecretAppend = useSecretSignalMessageStore.getState().appendMessage;
  let appendNormal: jest.Mock;
  let appendSecret: jest.Mock;
  let published: unknown[];
  let offPublish: () => void;

  function directMsg(senderId: string, over: Record<string, unknown> = {}) {
    return {
      conversationId: senderId,
      senderId,
      messageId: `m-${senderId}-${String(over.serverMessageKind ?? 'normal')}`,
      timestamp: 1_700_000_000_000,
      plaintext: new TextEncoder().encode('hello'),
      serverConversationId: null,
      serverMessageKind: null,
      ...over,
    };
  }

  async function mountSubscription(): Promise<(msg: unknown) => Promise<void> | void> {
    primeAuthenticated(ME);
    primeCryptoReady();
    mockCapturedConfig = null;
    await renderHook(() => useNormalMessageSubscription());
    const captured = mockCapturedConfig as CapturedWsConfig | null;
    if (captured === null) throw new Error('구독이 열리지 않았다');
    return captured.onDecodedMessage;
  }

  beforeEach(async () => {
    mockSecureStorage.clear();
    __resetSecretPeerConversationsStore();
    appendNormal = jest.fn(async () => undefined);
    appendSecret = jest.fn(async () => undefined);
    // 중복 확인(`isDirectMessageAlreadyStored`)이 DAO 를 찾는다 — 빈 DAO 를 물려 둔다.
    await bindFreshDao();
    useNormalSignalMessageStore.setState({ appendMessage: appendNormal });
    useSecretSignalMessageStore.setState({ appendMessage: appendSecret });
    useBlockedUsersStore.getState().replaceAll([{ username: BLOCKED }]);
    published = [];
    offPublish = onIncomingNormalMessage((m) => {
      published.push(m);
    });
  });

  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  /** 서버 `GET /blocks` 응답을 정한다 — 배열이면 그 목록, Error 면 네트워크 실패. */
  function serverBlocks(answer: string[] | Error): void {
    fetchMock = jest.fn(async () => {
      if (answer instanceof Error) throw answer;
      return {
        ok: true,
        status: 200,
        json: async () =>
          answer.map((u) => ({ user_id: u, username: u, nickname: u, blocked_at: 'x' })),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  }
  function blocksFetches(): number {
    return fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/blocks')).length;
  }
  /** 지난 실행에서 이 계정으로 받은 차단 목록이 저장분에만 남아 있는 새 실행(RAM 은 비어 있다). */
  function savedOnly(usernames: string[]): void {
    clearAllBlockedUsers();
    useBlockedUsersStore.getState().hydrate(ME);
    useBlockedUsersStore.getState().replaceAll(usernames.map((username) => ({ username })));
    useBlockedUsersStore.getState().reset();
    expect(useBlockedUsersStore.getState().usernames.size).toBe(0);
  }

  afterEach(() => {
    offPublish();
    useNormalSignalMessageStore.setState({ appendMessage: originalNormalAppend });
    useSecretSignalMessageStore.setState({ appendMessage: originalSecretAppend });
    // 저장분(계정별 MMKV)까지 — 다음 테스트에 이 테스트의 차단 목록이 새지 않게.
    clearAllBlockedUsers();
    __resetSecretPeerConversationsStore();
    queryClient.clear();
    global.fetch = originalFetch;
  });

  it('일반 1:1 — 저장 · 알림 없이 정상 반환(ACK)', async () => {
    serverBlocks([BLOCKED]);
    const onDecoded = await mountSubscription();

    await expect(onDecoded(directMsg(BLOCKED))).resolves.toBeUndefined();

    expect(appendNormal).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
    // 이번 세션에 받은 서버 목록이라 확실하다 — 다시 묻지 않는다.
    expect(blocksFetches()).toBe(0);
  });

  it('비밀 1:1 도 버린다 — 방 기록도 세우지 않는다', async () => {
    const onDecoded = await mountSubscription();

    await expect(
      onDecoded(directMsg(BLOCKED, { serverMessageKind: 'secret' })),
    ).resolves.toBeUndefined();

    expect(appendSecret).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
    expect(useSecretPeerConversationsStore.getState().records[BLOCKED]).toBeUndefined();
  });

  it('대소문자가 달라도 같은 사람이다', async () => {
    const onDecoded = await mountSubscription();

    await onDecoded(directMsg('Mallory'));

    expect(appendNormal).not.toHaveBeenCalled();
  });

  it('차단하지 않은 사람은 예전 그대로 저장 · 알림', async () => {
    const onDecoded = await mountSubscription();

    await onDecoded(directMsg('bob'));

    expect(appendNormal).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(1);
  });

  it('그룹 프레임(serverConversationId 있음)은 차단과 무관하다', async () => {
    const onDecoded = await mountSubscription();

    await onDecoded(directMsg(BLOCKED, { serverConversationId: 'g_0123456789abcdef' }));

    expect(appendNormal).toHaveBeenCalledTimes(1);
  });

  it('차단 목록을 아직 못 받았고 저장분도 없으면 아무것도 버리지 않는다', async () => {
    clearAllBlockedUsers();
    const onDecoded = await mountSubscription();

    await onDecoded(directMsg(BLOCKED));

    expect(appendNormal).toHaveBeenCalledTimes(1);
  });

  /**
   * 앱을 새로 켜면 소켓은 로컬 키만 있으면 바로 열려 서버 대기열을 쏟아 내는데, 서버 차단 목록은
   * `/me` → `/blocks` 두 번 왕복 뒤에야 온다. 그 사이에도 거르도록 계정별 저장분을 소켓을 열기 전에
   * 동기로 올린다.
   *
   * 2026-10-29 — 단 저장분만으로는 버리지 않는다. 로그아웃은 RAM 만 비워서, 그 사이 다른 기기에서
   * 풀고 다시 친구가 된 사람이 저장분에 남는다 — 그 사람의 메시지를 버리고 ACK 하면 영영 사라진다.
   * 저장분만 차단이라고 하면 서버 목록을 그 자리에서 한 번 받아 보고 그걸로 판정한다.
   */
  it('앱을 새로 켜서 서버 목록이 오기 전 — 저장분에 있으면 서버 목록을 받아 확인하고 버린다', async () => {
    savedOnly([BLOCKED]);
    serverBlocks([BLOCKED]);

    const onDecoded = await mountSubscription();
    await expect(onDecoded(directMsg(BLOCKED))).resolves.toBeUndefined();

    expect(blocksFetches()).toBe(1);
    expect(appendNormal).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
    // 받은 서버 목록으로 갈아 끼웠다 — 다음 메시지는 다시 묻지 않고 바로 버린다.
    expect(useBlockedUsersStore.getState().loaded).toBe(true);
    await onDecoded(directMsg(BLOCKED, { messageId: 'm-second' }));
    expect(blocksFetches()).toBe(1);
    expect(appendNormal).not.toHaveBeenCalled();
  });

  it('저장분에만 남은 사람(다른 기기에서 차단 해제)의 메시지는 서버 목록대로 저장 · 알림한다', async () => {
    savedOnly([BLOCKED]);
    serverBlocks([]);

    const onDecoded = await mountSubscription();
    await onDecoded(directMsg(BLOCKED));
    await onDecoded(directMsg(BLOCKED, { serverMessageKind: 'secret' }));

    expect(appendNormal).toHaveBeenCalledTimes(1);
    expect(appendSecret).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(2);
    expect(useBlockedUsersStore.getState().usernames.has(BLOCKED)).toBe(false);
    // 첫 메시지에서 받은 목록으로 끝났다 — 둘째는 다시 묻지 않는다.
    expect(blocksFetches()).toBe(1);
  });

  it('저장분에만 있고 서버 목록을 못 받으면(오프라인 · 옛 서버) 버리지 않고 저장한다', async () => {
    savedOnly([BLOCKED]);
    serverBlocks(new Error('Network request failed'));

    const onDecoded = await mountSubscription();
    await expect(onDecoded(directMsg(BLOCKED))).resolves.toBeUndefined();

    expect(blocksFetches()).toBe(1);
    expect(appendNormal).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(1);
    expect(useBlockedUsersStore.getState().loaded).toBe(false);
  });

  it('이 기기에서 이번 세션에 차단한 사람은 서버 목록을 받기 전이라도 확실하다 — 묻지 않고 버린다', async () => {
    savedOnly([]);
    serverBlocks([]);
    useBlockedUsersStore.getState().hydrate(ME);
    useBlockedUsersStore.getState().add(BLOCKED);

    const onDecoded = await mountSubscription();
    await onDecoded(directMsg(BLOCKED));

    expect(blocksFetches()).toBe(0);
    expect(appendNormal).not.toHaveBeenCalled();
  });

  it('다른 계정의 저장분으로는 거르지 않는다', async () => {
    clearAllBlockedUsers();
    useBlockedUsersStore.getState().hydrate('someone_else');
    useBlockedUsersStore.getState().replaceAll([{ username: BLOCKED }]);
    useBlockedUsersStore.getState().reset();

    const onDecoded = await mountSubscription();
    await onDecoded(directMsg(BLOCKED));

    expect(appendNormal).toHaveBeenCalledTimes(1);
  });
});
