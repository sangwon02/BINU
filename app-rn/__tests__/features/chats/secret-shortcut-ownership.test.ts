/**
 * 비밀채팅 바로가기 카드 탭 = **그 대화의 상대와의 방** 진입 · 방장은 카드 발신자
 * (task #14 · D3).
 *
 * ## 지키는 계약
 *
 * A 가 B 에게 바로가기 카드를 보내면, B 가 탭해서 들어가는 대화의 방장은 **A** 다.
 * 카드는 "내 비밀방으로 와" 라는 초대이므로 탭한 쪽(B)은 손님이지 방을 만든 사람이
 * 아니다. 진입 경로가 `noteStarted(peer, createdBy=self)` 로 기록하면 B 의 목록에
 * 👑 가 뜨는, 사실과 정반대인 표시가 된다.
 *
 * 다만 **갈 곳(peer)** 은 방장과 다른 축이다 — 그 카드가 놓인 대화의 상대다. A 가
 * 보낸 카드에서는 두 값이 겹치지만(A 가 곧 상대), **A 가 자기 카드를 자기가 탭하면**
 * 갈라진다: peer=B(그 스레드의 상대), owner=A. 옛 코드는 두 값을 카드 발신자 하나로
 * 묶어 이 흐름을 "자기 자신과의 비밀채팅" 으로 튕겼다 (2026-08-09 결함).
 *
 * ## 회귀 방어
 *
 *   (a) 카드 탭 → 발신자가 createdBy 로 기록된다.
 *   (b) 내가 먼저 개설한 방(D1 · createdBy=self)이면 내 소유가 유지된다(멱등).
 *   (c) 그룹에서 받은 카드도 같은 규칙 — 그룹 메시지의 발신자가 방장.
 *   (d) 갈 곳이 없으면(발신자 미상 · 내가 그룹에 뿌린 카드) 진입도 기록도 없다.
 *       그룹 쪽 문구는 "상대가 여러 명" 이어야 한다 — "자기 자신과의 비밀채팅" 은
 *       막히는 이유의 설명이 아니다.
 *   (e) **기록이 router.push 보다 먼저** 일어난다 — 진입 화면이 나중에 소유권을
 *       건드리게 되더라도 "첫 기록이 이긴다" 멱등 규율로 방장이 보존되는 순서.
 *       (지금 `useSecretConversation` 은 noteStarted 를 부르지 않지만, 그 사실에
 *       기대는 대신 순서 자체를 못으로 박는다.)
 *   (f) 카드를 **보낸** 기기에도 같은 방장(=나)이 기록된다 — 안 그러면 상대의 첫
 *       메시지가 도착하는 순간 A1 추정이 방장을 정반대로 박는다 (2026-08-09 결함).
 *   (g) 탭하면 상대에게 소유권 통지가 나간다 — 상대가 보낸 카드면 발신자에게 "네가
 *       방장" 을 되돌리는 신호(그룹에 뿌린 카드는 발신 기기가 대상을 몰라 이게 유일한
 *       대칭 경로), 내 카드를 내가 탭한 경우엔 "내가 방을 열었다" 는 D1 모양이다.
 *   (h) 내가 1:1 에 보낸 카드를 내가 탭하면 **그 상대** 방으로 가고 방장은 나다
 *       — peer(갈 곳)와 owner(방장)가 갈라지는 유일한 경우.
 */

// 소유권 통지(POST /signals)가 실 네트워크로 새면 안 된다.
const mockSignalRequest = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockSignalRequest(...args) },
  // auth-store(createAuthStore)가 import 시점에 배선하는 두 함수 — 없으면 크래시.
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
}));

// 스토어 persist 가 native SecureStore 로 새지 않게 — 방 기록 스토어 스위트와 같은
// 인메모리 스텁.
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

const mockPush = jest.fn();
// `router.push` 는 화살표 안에서 늦게 읽는다 — factory 는 hoist 되므로 여기서 바로
// `mockPush` 를 참조하면 TDZ 다 (chat-route-dispatch 스위트와 같은 규율).
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), dismissTo: jest.fn() },
  // 맨 위 화면을 모르는 상태 — `openChatRoom` 은 목록까지 걷어낸 뒤 연다.
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { Alert } from 'react-native';

// eslint-disable-next-line import/first
import type { SecretShortcutCardPayload } from '@/features/chats/chat-card';
// eslint-disable-next-line import/first
import { useBlastedRoomsStore } from '@/features/chats/blasted-rooms-store';
// eslint-disable-next-line import/first
import { resetNavigateGuard } from '@/lib/navigate-once';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import { useSecretShortcut } from '@/features/chats/use-secret-shortcut';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';
// eslint-disable-next-line import/first
import { friendsKeys } from '@/api/hooks/useFriends';
// eslint-disable-next-line import/first
import { queryClient } from '@/lib/query-client';

// eslint-disable-next-line import/first
import * as SecureStore from 'expo-secure-store';

const mockStorage = (SecureStore as unknown as { __storage: Map<string, string> }).__storage;

const card = (): SecretShortcutCardPayload => ({
  kind: 'secret_shortcut',
  label: '🔒 비밀채팅으로 이동',
});

/**
 * 방장별 방 (6단계) — 나는 언제나 'bob' 이다. `roomOf(방장, 상대)` 로 방 id 를 만든다.
 * 같은 상대라도 방장이 다르면 **다른 방**이라는 것이 이 스위트의 핵심 축이다.
 */
const roomOf = (owner: string, peer: string): string => secretDirectRoomId(owner, peer);

/** 지금 기록된 방장(없으면 null). 인자는 이제 **방 id** 다. */
function ownerOf(roomId: string): string | null {
  return useSecretPeerConversationsStore.getState().records[roomId]?.createdBy ?? null;
}

/** persist 체인(hydrate await + setItemAsync)이 정착할 때까지 태스크 큐를 비운다. */
async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * 서로 추가한 친구 목록(`GET /friends` 캐시)을 채운다 (2026-10-27). 카드 탭은 이제 갈 곳의 상대가
 * 친구인지 먼저 본다(`secret-mutual-gate`) — 이 스위트의 관심사는 소유권이라 카드를 주고받는
 * 사람은 모두 친구로 둔다. 비워 두면 탭이 친구 목록을 받으러 나가서(`/friends`) 신호 호출
 * 순서가 섞인다. 친구가 아닐 때의 막힘은 `secret-shortcut-mutual-gate.test.ts` 가 본다.
 */
function seedMutualFriends(usernames: readonly string[]): void {
  queryClient.setQueryData(
    friendsKeys.list(),
    usernames.map((username) => ({
      user_id: username,
      username,
      handle: username,
      nickname: username,
      is_favorite: false,
      is_online: false,
    })),
  );
}

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  // 같은 방을 연달아 여는 테스트가 800ms 연타 가드에 걸리지 않게(`openChatRoom`).
  resetNavigateGuard();
  mockStorage.clear();
  mockPush.mockReset();
  mockSignalRequest.mockClear();
  mockSignalRequest.mockResolvedValue({});
  __resetSecretPeerConversationsStore();
  useAuthStore.setState({ username: 'bob' });
  seedMutualFriends(['alice', 'carol']);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  alertSpy.mockRestore();
  queryClient.clear();
});

describe('바로가기 카드 탭 · 소유권 (task #14 · D3)', () => {
  it('(a) 카드를 보낸 사람이 방장으로 기록된다 (탭한 내가 아니라)', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    // 여기서 'bob'(탭한 나)이 나오면 상대 목록/내 목록의 👑 가 뒤집힌다.
    // 방도 **alice 가 방장인 방** 이어야 한다 — 내 방(H(bob,alice))이 아니다.
    expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
    expect(ownerOf(roomOf('bob', 'alice'))).toBeNull();
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('(b) 내가 먼저 개설한 방이면 내 소유가 유지된다 (멱등)', async () => {
    // D1 · 개설 경로가 이미 createdBy=self 로 기록해 둔 상태.
    useSecretPeerConversationsStore
      .getState()
      .noteStarted({ roomId: roomOf('bob', 'alice'), peer: 'alice', createdBy: 'bob' });
    await flushAsync();

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    // 상대가 보낸 카드를 눌렀다고 내 방의 방장이 상대로 넘어가면 안 된다.
    // (방이 갈렸으므로 두 방이 나란히 서고 각자 방장이 옳다.)
    expect(ownerOf(roomOf('bob', 'alice'))).toBe('bob');
    expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('(c) 그룹에서 받은 카드도 발신자가 방장이다', async () => {
    // 그룹 스레드는 단일 peer 가 없어 훅을 null 로 세운다 (secret/normal 그룹 모두).
    // 그래도 축은 카드 발신자이므로 1:1 과 결과가 같아야 한다.
    const { result } = await renderHook(() => useSecretShortcut(null));

    await act(async () => {
      result.current.open(card(), 'carol');
      await flushAsync();
    });

    expect(ownerOf(roomOf('carol', 'bob'))).toBe('carol');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('(h) 내가 1:1 에 보낸 카드를 내가 탭하면 그 상대 방으로 간다 · 방장은 나', async () => {
    // 사용자가 실제로 막혀 있다고 지적한 흐름 (2026-08-09). 옛 로직은 peer 를 카드
    // 발신자(=나)로 잡아 "자기 자신과의 비밀채팅" alert 로 튕겼다.
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
    // 갈 곳은 상대(alice) — 나 자신이 아니다. (route 는 객체라 통째로 훑는다.)
    const route = JSON.stringify(mockPush.mock.calls[0][0]);
    expect(route).toContain('alice');
    expect(route).not.toContain('bob');
    // 방장은 나 — 내가 쓴 초대장이다. 그러니 **내가 방장인 방**으로 간다.
    expect(ownerOf(roomOf('bob', 'alice'))).toBe('bob');
    expect(ownerOf(roomOf('alice', 'bob'))).toBeNull();
    expect(route).toContain(roomOf('bob', 'alice'));
  });

  it('(h) 내가 보낸 카드 탭 · 통지는 상대에게 owner=나 로 나간다', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    const [, options] = mockSignalRequest.mock.calls[0] as [
      string,
      { body: Record<string, unknown> },
    ];
    // 수신 핸들러는 created_by 가 신호 발신자이거나 수신자일 때만 받는다 — 여기선
    // 발신자(=나)라 D1("내가 방을 열었다")과 같은 모양으로 통과한다.
    expect(options.body).toMatchObject({
      peer_user_id: 'alice',
      payload: { created_by: 'bob' },
    });
  });

  it('(h) 내가 보낸 카드 탭은 발신 시점 기록과 멱등하다', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      await result.current.buildCardBody();
      await flushAsync();
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    expect(ownerOf(roomOf('bob', 'alice'))).toBe('bob');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('(d) 내가 그룹에 뿌린 카드는 갈 곳이 없다 · 문구가 "상대가 여러 명" 이다', async () => {
    const { result } = await renderHook(() => useSecretShortcut(null));

    await act(async () => {
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(mockSignalRequest).not.toHaveBeenCalled();
    const [, message] = alertSpy.mock.calls[0] as [string, string];
    expect(message).toContain('several recipients');
    expect(message).not.toContain('yourself');
  });

  it('(d) 발신자 미상 카드도 진입도 기록도 없다', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), null);
      await flushAsync();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(alertSpy).toHaveBeenCalled();
  });

  it('(e) 소유권 기록이 router.push 보다 먼저 일어난다', async () => {
    let ownerAtPush: string | null = 'NOT-CALLED';
    mockPush.mockImplementation(() => {
      ownerAtPush = ownerOf(roomOf('alice', 'bob'));
    });

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    // push 시점에 이미 기록이 있어야 한다 — 진입 화면이 만들어 낼 어떤 기록보다
    // 먼저이므로 멱등 규율이 방장을 지켜 준다.
    expect(ownerAtPush).toBe('alice');
  });

  it('(g) 탭하면 카드 발신자에게 소유권 통지가 나간다', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    expect(mockSignalRequest).toHaveBeenCalledTimes(1);
    const [path, options] = mockSignalRequest.mock.calls[0] as [
      string,
      { body: Record<string, unknown> },
    ];
    expect(path).toBe('/signals');
    // 통지가 가리키는 방장은 **카드 발신자** — 이게 뒤집히면 발신 기기에서 방장이
    // 정반대로 뜬다 (신호를 보낸 쪽이 방장이라는 옛 해석).
    expect(options.body).toMatchObject({
      peer_user_id: 'alice',
      payload: { created_by: 'alice' },
    });
  });

  it('(g) 통지 실패는 진입을 막지 않는다', async () => {
    mockSignalRequest.mockRejectedValue(new Error('offline'));

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
  });
});

describe('바로가기 카드 발신 · 소유권 (2026-08-09 · D3 대칭)', () => {
  it('(f) 카드를 만들면 발신 기기에 내가 방장으로 기록된다', async () => {
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    let body: string | null = null;
    await act(async () => {
      body = await result.current.buildCardBody();
      await flushAsync();
    });

    expect(body).not.toBeNull();
    // 카드는 "내 비밀방으로 와" 라는 초대다 — 보낸 내가 방장.
    expect(ownerOf(roomOf('bob', 'alice'))).toBe('bob');
    // 발신 시점엔 신호를 쏘지 않는다 — 카드 자체가 초대고, 탭이 수락이다.
    expect(mockSignalRequest).not.toHaveBeenCalled();
  });

  it('(f) 상대를 모르는(그룹) 카드 요청은 기록도 전송도 없다', async () => {
    const { result } = await renderHook(() => useSecretShortcut(null));

    let body: string | null = 'x';
    await act(async () => {
      body = await result.current.buildCardBody();
      await flushAsync();
    });

    expect(body).toBeNull();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(alertSpy).toHaveBeenCalled();
  });

  it('(f) 이미 상대가 방장인 방이면 카드 발신이 방장을 뺏지 않는다 (멱등)', async () => {
    // 상대가 보낸 카드를 눌러 들어간 손님 방에서 내가 카드를 되보내는 흐름.
    useSecretPeerConversationsStore
      .getState()
      .noteStarted({ roomId: roomOf('alice', 'bob'), peer: 'alice', createdBy: 'alice' });
    await flushAsync();

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      await result.current.buildCardBody();
      await flushAsync();
    });

    // 손님 방(alice 방장)은 그대로 · 카드 발신은 **내 방**을 따로 세운다.
    expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
    expect(ownerOf(roomOf('bob', 'alice'))).toBe('bob');
  });
});

/**
 * 2026-10-20 — 카드를 보내거나 눌러 들어가는 건 **내가 직접 다시 여는 것**이다. 지운 방
 * 표식은 신호·재발신으로는 안 되살아나지만, 이 두 경로는 지운 방을 새 방으로 되살린다.
 * 상대가 폭파했던 방이면 폭파 표식도 함께 거둬, 들어가자마자 "폭파된 방" 으로 튕기지 않는다.
 */
describe('바로가기 카드 · 지운 방 다시 열기 (2026-10-20)', () => {
  beforeEach(() => {
    useBlastedRoomsStore.getState().reset();
  });

  it('상대가 폭파했던 방도 카드를 탭하면 되살아나고 폭파 표식이 풀린다', async () => {
    const ownerRoom = roomOf('alice', 'bob');
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [ownerRoom]: { createdBy: 'alice', createdAt: 1, peer: 'alice', deletedAt: 2 } },
    });
    useBlastedRoomsStore.getState().mark(ownerRoom);

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    const record = useSecretPeerConversationsStore.getState().records[ownerRoom];
    expect(isSecretRoomDeleted(record)).toBe(false);
    expect(record?.createdBy).toBe('alice');
    expect(useBlastedRoomsStore.getState().isBlasted(ownerRoom)).toBe(false);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('내가 지운 내 방도 카드를 다시 보내면 되살아난다', async () => {
    const myRoom = roomOf('bob', 'alice');
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [myRoom]: { createdBy: 'bob', createdAt: 1, peer: 'alice', deletedAt: 2 } },
    });

    const { result } = await renderHook(() => useSecretShortcut('alice'));
    await act(async () => {
      await result.current.buildCardBody();
      await flushAsync();
    });

    const record = useSecretPeerConversationsStore.getState().records[myRoom];
    expect(isSecretRoomDeleted(record)).toBe(false);
    expect(record?.createdBy).toBe('bob');
  });
});
