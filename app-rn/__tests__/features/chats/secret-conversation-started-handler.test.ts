/**
 * 비밀 1:1 · "방장 각자 생성" 시작 신호 핸들러 (task #14 · D2).
 *
 * A 가 비밀채팅을 시작하며 보낸 `secret_conversation_started` 신호를 B 가 받아
 * **자기 소유 방을 자동 기록**하고, 모듈이 붙어 있으면 자기 K_author 확보까지
 * 시도하는지 고정한다. peer 축 신호는 서버 오프라인 큐가 없어 이 신호만으로는
 * 부족하고 — 첫 메시지 수신 폴백(A1)이 따로 있다 — 여기서는 신호 경로 자체의
 * 계약만 본다 (`app-blast-handler` 테스트와 같은 deps 주입 스타일).
 *
 * 2026-08-09: 같은 신호가 `created_by` 로 **방장을 명시**할 수 있게 됐다. 바로가기
 * 카드를 탭한 쪽이 카드 발신자에게 "네가 이 방의 방장이다" 를 알리는 방향이라,
 * 옛 해석(발신자=방장)을 그대로 쓰면 정반대가 된다.
 */

const mockSignalRequest = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockSignalRequest(...args) },
  // auth-store(createAuthStore)가 import 시점에 배선하는 두 함수 — 없으면 크래시.
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
}));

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

// 앱 루트 훅(`useSecretConversationStartedSignal`)이 구독하는 소켓 — 프레임을 손으로 흘린다.
const mockSocketHandlers = new Map<string, Set<(event: unknown) => void>>();
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connected: false,
    send: jest.fn(),
    onType: (type: string, handler: (event: unknown) => void) => {
      const set = mockSocketHandlers.get(type) ?? new Set();
      set.add(handler);
      mockSocketHandlers.set(type, set);
      return () => set.delete(handler);
    },
  },
}));

// eslint-disable-next-line import/first
import { renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import type { WsSignalEvent } from '@/api/ws/events';
// eslint-disable-next-line import/first
import {
  announceSecretConversationOwner,
  handleSecretConversationStartedSignal,
  reannounceSecretConversationOwnership,
  SECRET_CONVERSATION_OWNER_FIELD,
  SECRET_CONVERSATION_STARTED_SIGNAL,
  tryAcquireMyKAuthorIfModuleReady,
  useSecretConversationStartedSignal,
} from '@/features/chats/secret-conversation-started-handler';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';
// eslint-disable-next-line import/first
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
// eslint-disable-next-line import/first
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
// eslint-disable-next-line import/first
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';

// eslint-disable-next-line import/first
import * as SecureStore from 'expo-secure-store';

function signal(over: Partial<WsSignalEvent>): WsSignalEvent {
  return { type: 'signal', signal_type: null, ...over };
}

/** 소유자 명시 프레임 — 서버가 payload 를 top-level 로 splat 한 모습 그대로. */
function ownerSignal(over: { sender: string; owner: string }): WsSignalEvent {
  return signal({
    signal_type: SECRET_CONVERSATION_STARTED_SIGNAL,
    peer_user_id: over.sender,
    [SECRET_CONVERSATION_OWNER_FIELD]: over.owner,
  } as Partial<WsSignalEvent>);
}

const mockStorage = (SecureStore as unknown as { __storage: Map<string, string> }).__storage;

/** 통지 POST 한 건의 body (없으면 null). */
function lastSignalBody(): Record<string, unknown> | null {
  const call = mockSignalRequest.mock.calls.at(-1);
  if (call === undefined) return null;
  return (call[1] as { body: Record<string, unknown> }).body;
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function makeDeps() {
  return {
    currentUserId: 'bobb',
    noteStarted: jest.fn(),
    acquireMyKAuthor: jest.fn(),
  };
}

describe('handleSecretConversationStartedSignal', () => {
  it('신호 수신 → 발신자를 축으로 방 기록 + K_author 확보 시도', () => {
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, peer_user_id: 'alice' }),
      deps,
    );

    expect(handled).toBe(true);
    // 상대가 시작했어도 "각자 자기 방" — 발신자가 방장이므로 방은 `H(alice, bobb)`.
    // 방 id 는 신호에 실려 오지 않는다: 참여자가 둘뿐이라 방장만 알면 도출된다.
    const room = secretDirectRoomId('alice', 'bobb');
    expect(deps.noteStarted).toHaveBeenCalledWith({
      roomId: room,
      peer: 'alice',
      createdBy: 'alice',
    });
    // K_author 축도 방 id 다 (mint/get/relay 가 전부 이 축).
    expect(deps.acquireMyKAuthor).toHaveBeenCalledWith(room);
  });

  it('peer_user_id 가 없으면 sender 폴백으로 발신자를 해석한다 (옛 서버 방어)', () => {
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, sender: 'alice' }),
      deps,
    );
    expect(handled).toBe(true);
    expect(deps.noteStarted).toHaveBeenCalledWith({
      roomId: secretDirectRoomId('alice', 'bobb'),
      peer: 'alice',
      createdBy: 'alice',
    });
  });

  it('created_by 가 나면 "내가 방장" 으로 기록한다 — 내 카드를 상대가 탭했다는 통지', () => {
    // 그룹에 뿌린 바로가기 카드를 상대가 탭한 경우. 옛 해석(발신자=방장)을 그대로
    // 쓰면 카드를 보낸 내 기기에만 방장이 정반대로 박힌다.
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      ownerSignal({ sender: 'alice', owner: 'bobb' }),
      deps,
    );

    expect(handled).toBe(true);
    // 내가 방장이므로 방은 `H(bobb, alice)` — 발신자가 방장인 방과 **다른 방**이다.
    const myRoom = secretDirectRoomId('bobb', 'alice');
    expect(deps.noteStarted).toHaveBeenCalledWith({
      roomId: myRoom,
      peer: 'alice',
      createdBy: 'bobb',
    });
    expect(deps.acquireMyKAuthor).toHaveBeenCalledWith(myRoom);
  });

  it('created_by 대소문자가 달라도 내 계정 표기로 정규화한다', () => {
    const deps = makeDeps();
    handleSecretConversationStartedSignal(ownerSignal({ sender: 'alice', owner: 'BOBB' }), deps);
    // 배지 비교가 이 값을 그대로 쓰므로 내 계정 표기(bobb)로 남아야 한다.
    expect(deps.noteStarted).toHaveBeenCalledWith({
      roomId: secretDirectRoomId('bobb', 'alice'),
      peer: 'alice',
      createdBy: 'bobb',
    });
  });

  it('created_by 가 발신자면 옛 해석과 같다 (발신자=방장)', () => {
    const deps = makeDeps();
    handleSecretConversationStartedSignal(ownerSignal({ sender: 'alice', owner: 'alice' }), deps);
    expect(deps.noteStarted).toHaveBeenCalledWith({
      roomId: secretDirectRoomId('alice', 'bobb'),
      peer: 'alice',
      createdBy: 'alice',
    });
  });

  it('같은 상대라도 방장이 다르면 **다른 방**이 기록된다 (핵심 회귀)', () => {
    const asPeerOwner = makeDeps();
    handleSecretConversationStartedSignal(
      ownerSignal({ sender: 'alice', owner: 'alice' }),
      asPeerOwner,
    );
    const asSelfOwner = makeDeps();
    handleSecretConversationStartedSignal(
      ownerSignal({ sender: 'alice', owner: 'bobb' }),
      asSelfOwner,
    );

    const peerRoom = (asPeerOwner.noteStarted.mock.calls[0]?.[0] as { roomId: string }).roomId;
    const selfRoom = (asSelfOwner.noteStarted.mock.calls[0]?.[0] as { roomId: string }).roomId;
    expect(peerRoom).not.toBe(selfRoom);
  });

  it('제3자를 방장으로 주장하는 프레임은 버린다', () => {
    // peer 축 신호로 만들 수 있는 사실이 아니다 — 통과시키면 "모르는 사람이 방장"
    // 인 행이 내 목록에 생긴다.
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      ownerSignal({ sender: 'alice', owner: 'mallory' }),
      deps,
    );
    expect(handled).toBe(false);
    expect(deps.noteStarted).not.toHaveBeenCalled();
    expect(deps.acquireMyKAuthor).not.toHaveBeenCalled();
  });

  it('내 신호 에코는 무시한다 — 내 방 기록은 개설 경로(D1)가 이미 했다', () => {
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, peer_user_id: 'bobb' }),
      deps,
    );
    expect(handled).toBe(false);
    expect(deps.noteStarted).not.toHaveBeenCalled();
  });

  it('room 축 프레임은 버린다 — 방 id 를 발신자로 오판해 유령 방을 만들면 안 된다', () => {
    // 서버 post_signal 은 room 축에서 signal_type 을 제한하지 않는다 — 방 하나만
    // 공유하면 친구가 아니어도 이 타입을 room 축으로 릴레이시킬 수 있다. 정상
    // D1 발신은 항상 peer 축이므로 방 필드가 실려 오면 위조/오배선이다.
    const deps = makeDeps();
    const forged: WsSignalEvent[] = [
      // 서버 room 릴레이 형태: conversation_id=room_id + sender=발신자.
      signal({
        signal_type: SECRET_CONVERSATION_STARTED_SIGNAL,
        conversation_id: 'g_deadbeef',
        sender: 'mallory',
      }),
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, room_id: 'g_deadbeef' }),
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, room: 'g_deadbeef' }),
      // 방 필드 + peer_user_id 동시 탑재(축 규율 위반 프레임)도 방 필드가 있으면 거부.
      signal({
        signal_type: SECRET_CONVERSATION_STARTED_SIGNAL,
        room_id: 'g_deadbeef',
        peer_user_id: 'mallory',
      }),
    ];
    for (const frame of forged) {
      expect(handleSecretConversationStartedSignal(frame, deps)).toBe(false);
    }
    expect(deps.noteStarted).not.toHaveBeenCalled();
    expect(deps.acquireMyKAuthor).not.toHaveBeenCalled();
  });

  it('다른 signal_type 은 건드리지 않는다', () => {
    const deps = makeDeps();
    for (const t of ['room_blast', 'delete', 'module_off', 'secret_read']) {
      expect(
        handleSecretConversationStartedSignal(
          signal({ signal_type: t, peer_user_id: 'alice' }),
          deps,
        ),
      ).toBe(false);
    }
    expect(deps.noteStarted).not.toHaveBeenCalled();
    expect(deps.acquireMyKAuthor).not.toHaveBeenCalled();
  });

  it('발신자를 못 찾으면 no-op', () => {
    const deps = makeDeps();
    const handled = handleSecretConversationStartedSignal(
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL }),
      deps,
    );
    expect(handled).toBe(false);
    expect(deps.noteStarted).not.toHaveBeenCalled();
  });

  it('내가 지운 방이면 키를 확보하지 않는다 (2026-10-20) — 지운 방의 키를 새로 MINT 하지 않게', () => {
    // 기록은 스토어 멱등이 막는다(지운 방 표식은 noteStarted 로 안 되살아난다). 여기서는
    // 키 확보가 빠지는지만 본다 — 확보가 unknown_room 폴백으로 MINT 까지 간다.
    const deps = { ...makeDeps(), isRoomDeleted: jest.fn(() => true) };
    const handled = handleSecretConversationStartedSignal(
      ownerSignal({ sender: 'alice', owner: 'bobb' }),
      deps,
    );

    expect(handled).toBe(true);
    expect(deps.isRoomDeleted).toHaveBeenCalledWith(secretDirectRoomId('bobb', 'alice'));
    expect(deps.acquireMyKAuthor).not.toHaveBeenCalled();
  });
});

/**
 * 2026-10-20 — "지우더라도 상대방이 메시지를 보내면 거기서부터 새로 생기도록". 지운 방이
 * **새 메시지 없이** 되살아나던 경로가 이 신호였다: 폭파를 못 받았거나 나가기만 본 손님이
 * 소켓을 열 때마다 "이 방의 방장은 너" 를 재발신하고, 방장 기기는 그걸 받아 지운 방을
 * 👑 빈 행으로 다시 세우고 키까지 새로 만들었다.
 */
describe('지운 방 · 소유권 재발신으로 되살아나지 않는다 (2026-10-20)', () => {
  beforeEach(() => {
    mockStorage.clear();
    __resetSecretPeerConversationsStore();
  });

  /** 앱 루트 훅과 같은 배선 — 실제 스토어로 받는다. */
  function receiveWithRealStore(frame: WsSignalEvent, self: string, acquire: jest.Mock): void {
    handleSecretConversationStartedSignal(frame, {
      currentUserId: self,
      noteStarted: (params) => useSecretPeerConversationsStore.getState().noteStarted(params),
      isRoomDeleted: (roomId) =>
        isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[roomId]),
      revive: (params) => useSecretPeerConversationsStore.getState().revive(params),
      acquireMyKAuthor: acquire,
    });
  }

  it('내가 지운 내 방 — 손님 재발신이 와도 목록에 행이 없고 키도 확보하지 않는다', async () => {
    const myRoom = secretDirectRoomId('bobb', 'alice');
    const store = useSecretPeerConversationsStore.getState();
    store.revive({ roomId: myRoom, peer: 'alice', createdBy: 'bobb' }); // 개설(D1).
    await flushAsync();
    store.markDeleted(myRoom); // 나가기/폭파 (purge).
    await flushAsync();

    // 손님(alice)의 재발신 — "이 방의 방장은 bobb".
    const acquire = jest.fn();
    receiveWithRealStore(ownerSignal({ sender: 'alice', owner: 'bobb' }), 'bobb', acquire);
    await flushAsync();

    const records = useSecretPeerConversationsStore.getState().records;
    expect(isSecretRoomDeleted(records[myRoom])).toBe(true);
    expect(acquire).not.toHaveBeenCalled();
    expect(mergeSecretConversations([], [], records, 'bobb').rows).toHaveLength(0);
  });

  it('손님 쪽 — 방장이 폭파한 방을 직접 다시 시작하면 새 방으로 되살린다 (첫 메시지 전에는 안 보인다)', async () => {
    // alice(방장)가 폭파 → 손님 bobb 기기에서 방이 지워졌다.
    const aliceRoom = secretDirectRoomId('alice', 'bobb');
    const store = useSecretPeerConversationsStore.getState();
    store.revive({ roomId: aliceRoom, peer: 'alice', createdBy: 'alice' });
    await flushAsync();
    store.markDeleted(aliceRoom);
    await flushAsync();

    // alice 가 프로필에서 비밀 대화를 다시 눌렀다 — 방장 = 발신자인 시작 신호.
    const acquire = jest.fn();
    receiveWithRealStore(
      signal({ signal_type: SECRET_CONVERSATION_STARTED_SIGNAL, peer_user_id: 'alice' }),
      'bobb',
      acquire,
    );
    await flushAsync();

    const records = useSecretPeerConversationsStore.getState().records;
    expect(isSecretRoomDeleted(records[aliceRoom])).toBe(false);
    expect(records[aliceRoom]?.createdBy).toBe('alice');
    // 상대가 만든 방은 첫 메시지 전에는 목록에 없다 — 빈 행이 생기지 않는다.
    expect(mergeSecretConversations([], [], records, 'bobb').rows).toHaveLength(0);
    // 키도 예전처럼 확보 — 이제 첫 메시지가 "지우기 전 메시지" 로 버려지지 않는다.
    expect(acquire).toHaveBeenCalledWith(aliceRoom);
  });

  it('내가 지운 내 방은 손님의 카드 탭 신호(방장 = 나)로도 되살아나지 않는다', async () => {
    const myRoom = secretDirectRoomId('bobb', 'alice');
    const store = useSecretPeerConversationsStore.getState();
    store.revive({ roomId: myRoom, peer: 'alice', createdBy: 'bobb' });
    await flushAsync();
    store.markDeleted(myRoom);
    await flushAsync();

    const acquire = jest.fn();
    receiveWithRealStore(ownerSignal({ sender: 'alice', owner: 'bobb' }), 'bobb', acquire);
    await flushAsync();

    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[myRoom])).toBe(
      true,
    );
    expect(acquire).not.toHaveBeenCalled();
  });

  it('지우지 않은 방은 예전처럼 기록 + 키 확보', async () => {
    const acquire = jest.fn();
    receiveWithRealStore(ownerSignal({ sender: 'alice', owner: 'bobb' }), 'bobb', acquire);
    await flushAsync();

    const myRoom = secretDirectRoomId('bobb', 'alice');
    expect(useSecretPeerConversationsStore.getState().records[myRoom]?.createdBy).toBe('bobb');
    expect(acquire).toHaveBeenCalledWith(myRoom);
  });
});

describe('useSecretConversationStartedSignal · 앱 루트 훅 (2026-10-20)', () => {
  afterEach(() => {
    useKAuthorSessionStore.getState().bindClient(null);
    useKAuthorSessionStore.getState().flushAll();
    useSecretModuleStore.setState({ phase: 'idle', error: null });
  });

  function emitSignal(event: WsSignalEvent): void {
    for (const handler of mockSocketHandlers.get('signal') ?? []) handler(event);
  }

  it('부트 직후(hydrate 전) 재발신이 먼저 와도 저장된 지운 방 표식을 보고 키를 만들지 않는다', async () => {
    const myRoom = secretDirectRoomId('bobb', 'alice');
    mockStorage.clear();
    mockStorage.set(
      'binu.chats.secret-peer-conversations.v2',
      JSON.stringify({
        [myRoom]: { createdBy: 'bobb', createdAt: 1, peer: 'alice', deletedAt: Date.now() },
      }),
    );
    __resetSecretPeerConversationsStore(); // 재시작 직후 — 메모리 빔 · hydrate 전.
    useAuthStore.setState({ username: 'bobb' });
    const getMine = jest.fn(async () => ({
      peerId: myRoom,
      authorId: 'bobb',
      bytes: new Uint8Array(32),
    }));
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'ready' });

    const { unmount } = await renderHook(() => useSecretConversationStartedSignal());
    emitSignal(ownerSignal({ sender: 'alice', owner: 'bobb' }));
    await flushAsync();

    expect(getMine).not.toHaveBeenCalled();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[myRoom])).toBe(
      true,
    );

    // 대조군 — 지우지 않은 방이면 같은 배선이 키를 확보한다.
    emitSignal(ownerSignal({ sender: 'carol', owner: 'bobb' }));
    await flushAsync();
    expect(getMine).toHaveBeenCalledWith(secretDirectRoomId('bobb', 'carol'));
    unmount();
  });
});

describe('announceSecretConversationOwner · 소유권 통지 발신', () => {
  beforeEach(() => {
    mockSignalRequest.mockClear();
    mockSignalRequest.mockResolvedValue({});
    // persist 파일까지 비운다 — 안 비우면 hydrate 가 앞 테스트의 방 기록을 되살려
    // "손님 방 없음" 같은 케이스가 성립하지 않는다.
    mockStorage.clear();
    __resetSecretPeerConversationsStore();
  });

  it('peer 축 신호에 created_by 를 실어 보낸다 (서버 변경 없이 top-level splat)', async () => {
    await announceSecretConversationOwner({ peerId: 'alice', owner: 'bobb' });

    expect(mockSignalRequest).toHaveBeenCalledTimes(1);
    expect(lastSignalBody()).toEqual({
      type: SECRET_CONVERSATION_STARTED_SIGNAL,
      local_message_id: 'alice',
      peer_user_id: 'alice',
      payload: { [SECRET_CONVERSATION_OWNER_FIELD]: 'bobb' },
    });
  });

  it('발신 실패는 던지지 않는다 — 카드 탭/진입 흐름을 막으면 안 된다', async () => {
    // 다만 **조용히** 삼키지는 않는다: 성공 여부를 false 로 돌려주고 __DEV__ 경고를
    // 남긴다 (서버 관계 게이트 403 진단이 여기에 걸린다).
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mockSignalRequest.mockRejectedValueOnce(new Error('offline'));
      await expect(
        announceSecretConversationOwner({ peerId: 'alice', owner: 'bobb' }),
      ).resolves.toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('성공은 true 로 돌려준다 — 호출자가 유실을 구분할 수 있어야 한다', async () => {
    await expect(announceSecretConversationOwner({ peerId: 'alice', owner: 'bobb' })).resolves.toBe(
      true,
    );
  });

  it('빈 값이면 아무것도 보내지 않는다', async () => {
    await expect(announceSecretConversationOwner({ peerId: '', owner: 'bobb' })).resolves.toBe(
      false,
    );
    await expect(announceSecretConversationOwner({ peerId: 'alice', owner: '' })).resolves.toBe(
      false,
    );
    expect(mockSignalRequest).not.toHaveBeenCalled();
  });
});

describe('reannounceSecretConversationOwnership · 재연결 재발신 (유실 복구)', () => {
  beforeEach(() => {
    mockSignalRequest.mockClear();
    mockSignalRequest.mockResolvedValue({});
    // persist 파일까지 비운다 — 안 비우면 hydrate 가 앞 테스트의 방 기록을 되살려
    // "손님 방 없음" 같은 케이스가 성립하지 않는다.
    mockStorage.clear();
    __resetSecretPeerConversationsStore();
  });

  it('상대가 방장인 방만 다시 알린다', async () => {
    const store = useSecretPeerConversationsStore.getState();
    // 상대가 방장인 방 (카드 탭 · 시작 신호 · 첫 메시지 폴백이 모두 이 모양).
    store.noteStarted({
      roomId: secretDirectRoomId('alice', 'bobb'),
      peer: 'alice',
      createdBy: 'alice',
    });
    // 내가 연 방 — 알려 줄 사실이 없다.
    store.noteStarted({
      roomId: secretDirectRoomId('bobb', 'carol'),
      peer: 'carol',
      createdBy: 'bobb',
    });
    await flushAsync();

    reannounceSecretConversationOwnership();
    await flushAsync();

    expect(mockSignalRequest).toHaveBeenCalledTimes(1);
    expect(lastSignalBody()).toMatchObject({
      peer_user_id: 'alice',
      payload: { [SECRET_CONVERSATION_OWNER_FIELD]: 'alice' },
    });
  });

  it('상대가 방장인 방이 없으면 아무것도 보내지 않는다', async () => {
    reannounceSecretConversationOwnership();
    await flushAsync();
    expect(mockSignalRequest).not.toHaveBeenCalled();
  });

  it('내가 지운 손님 방은 다시 알리지 않는다 (2026-10-20) — 방장 기기에 빈 방이 되살아난다', async () => {
    const guestRoom = secretDirectRoomId('alice', 'bobb');
    const store = useSecretPeerConversationsStore.getState();
    store.noteStarted({ roomId: guestRoom, peer: 'alice', createdBy: 'alice' });
    await flushAsync();
    store.markDeleted(guestRoom); // 손님이 나가기 · 방장 폭파 수신.
    await flushAsync();

    reannounceSecretConversationOwnership();
    await flushAsync();
    expect(mockSignalRequest).not.toHaveBeenCalled();
  });
});

describe('tryAcquireMyKAuthorIfModuleReady', () => {
  afterEach(() => {
    useKAuthorSessionStore.getState().bindClient(null);
    useKAuthorSessionStore.getState().flushAll();
    useSecretModuleStore.setState({ phase: 'idle', error: null });
  });

  it('모듈 ready 면 자기 K_author 를 확보한다 (BLE GET_KAUTHOR 왕복)', async () => {
    const getMine = jest.fn(async () => ({
      peerId: 'alice',
      authorId: 'bobb',
      bytes: new Uint8Array(32),
    }));
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'ready' });

    tryAcquireMyKAuthorIfModuleReady('alice', 'bobb');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getMine).toHaveBeenCalledWith('alice');
  });

  it('모듈 미부착(phase !== ready)이면 BLE 왕복 없이 조용히 skip', async () => {
    const getMine = jest.fn(async () => ({
      peerId: 'alice',
      authorId: 'bobb',
      bytes: new Uint8Array(32),
    }));
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'idle' });

    tryAcquireMyKAuthorIfModuleReady('alice', 'bobb');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getMine).not.toHaveBeenCalled();
  });

  it('획득 실패는 삼킨다 — 진입 시 unknown_room 폴백 mint 가 최종 안전망', async () => {
    const getMine = jest.fn(async () => {
      throw new Error('module offline');
    });
    useKAuthorSessionStore
      .getState()
      .bindClient({ getMyKAuthor: getMine } as unknown as SecretModuleClient);
    useSecretModuleStore.setState({ phase: 'ready' });

    // throw 없이 리턴해야 한다 — 신호 핸들러 경로가 죽으면 안 된다.
    expect(() => tryAcquireMyKAuthorIfModuleReady('alice', 'bobb')).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getMine).toHaveBeenCalled();
  });
});
