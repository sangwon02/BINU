/**
 * 비밀 1:1 방장 표시 · **두 기기 관점 일치** (2026-08-09).
 *
 * ## 고치는 결함
 *
 * 바로가기 카드는 "내 비밀방으로 와" 라는 초대라 **카드를 보낸 사람이 방장**이다.
 * 그런데 기록은 탭한 기기에만 생겼다 — 카드를 보낸 기기에는 아무 기록도 없다가,
 * 탭한 쪽의 첫 비밀 메시지가 도착하는 순간 A1 폴백이 `createdBy=보낸사람(=상대)`
 * 이라는 **추정**을 박았다. 결과적으로 A 는 "B 가 방장", B 는 "A 가 방장" 을 보는
 * 정반대 표시가 됐다.
 *
 * ## 이 스위트가 못으로 박는 것
 *
 * 한 프로세스에 스토어가 하나뿐이므로 기기 하나씩 순서대로 재현한다 —
 * `asDevice` 가 스토어/persist 를 리셋해 "다른 기기" 를 만들고, 그 기기가 겪는
 * 사건만 재생한 뒤 **그 기기가 보게 될 방장**을 돌려준다. 두 반환값이 같아야 한다.
 *
 *   1. 1:1 카드   — 발신 기기(로컬 기록) vs 탭 기기.
 *   2. 그룹 카드   — 발신 기기는 대상을 모른다 → 탭한 쪽의 소유권 통지가 유일한 축.
 *   3. 통지 유실   — 재연결 재발신이 **아직 기록이 없는** 기기에 방을 세운다.
 *
 * 통지 프레임은 서버 릴레이 모양 그대로 만든다 (`_queue_signal_for_peer`:
 * `peer_user_id=sender` + payload 를 top-level 로 splat) — 서버 변경 없이 도는
 * 경로임을 테스트에서도 같은 형태로 지킨다.
 *
 * ## 교정 기계가 없어도 어긋나지 않는다 (방장별 방 분리 · 6단계)
 *
 * 예전에는 레코드에 근거의 강도(`source`)를 남기고 "상대가 값으로 알려 준 소유자
 * (REMOTE)만 내 추정(INFERRED)을 교정한다" 는 규칙을 돌렸다. 그 기계 전체를
 * 걷어냈다 — 방 id 가 결정적이라 **방장을 방 id 에서 도출**할 수 있어 서로 알려
 * 줄 사실 자체가 없기 때문이다 (스토어 상단 "걷어낸 것").
 *
 * 3단계까지는 값이 아직 username 이라 "A1 추정이 먼저 박히면 통지가 뒤집지 못한다"
 * 는 ⏳ 상태가 남아 있었다. 6단계에서 실제 방 id 가 들어오며 그 상황 자체가
 * 성립하지 않게 됐다 — 두 사건이 애초에 **서로 다른 방**을 가리키므로 덮어쓸 일이
 * 없다. 그래서 그 ⏳ 테스트는 삭제했다.
 */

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
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), dismissTo: jest.fn() },
  // 맨 위 화면을 모르는 상태 — `openChatRoom` 은 목록까지 걷어낸 뒤 연다.
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
}));

const mockSignalRequest = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockSignalRequest(...args) },
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';

// eslint-disable-next-line import/first
import type { WsSignalEvent } from '@/api/ws/events';
// eslint-disable-next-line import/first
import type { SecretShortcutCardPayload } from '@/features/chats/chat-card';
// eslint-disable-next-line import/first
import {
  announceSecretConversationOwner,
  handleSecretConversationStartedSignal,
  reannounceSecretConversationOwnership,
} from '@/features/chats/secret-conversation-started-handler';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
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

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 방장별 방 id — `H(방장, 상대)`. 같은 두 사람 사이에도 방이 둘이다. */
const roomOf = (owner: string, peer: string): string => secretDirectRoomId(owner, peer);

/** 이 기기가 지금 보게 될 방장 (없으면 null). 인자는 **방 id** 다. */
function ownerOf(roomId: string): string | null {
  return useSecretPeerConversationsStore.getState().records[roomId]?.createdBy ?? null;
}

/**
 * "다른 기기" 로 갈아탄다 — 스토어 메모리 · persist 파일 · 로그인 계정을 모두
 * 갈아 끼우고, 그 기기가 겪는 사건만 재생한다.
 */
async function asDevice(username: string, run: () => Promise<void>): Promise<void> {
  __resetSecretPeerConversationsStore();
  mockStorage.clear();
  mockPush.mockClear();
  useAuthStore.setState({ username });
  await run();
  await flushAsync();
}

/** 마지막 `POST /signals` body (없으면 null). */
function lastSignalBody(): Record<string, unknown> | null {
  const call = mockSignalRequest.mock.calls.at(-1);
  if (call === undefined) return null;
  return (call[1] as { body: Record<string, unknown> }).body;
}

/** 통지 body → 수신 기기가 실제로 받는 WS 프레임 (서버 릴레이 모양 그대로). */
function relayed(body: Record<string, unknown>, sender: string): WsSignalEvent {
  const payload = (body.payload ?? {}) as Record<string, string>;
  return {
    type: 'signal',
    signal_type: body.type as string,
    local_message_id: body.local_message_id as string,
    // 서버가 발신자를 peer_user_id/sender 두 곳에 담는다.
    peer_user_id: sender,
    sender,
    ...payload,
  } as WsSignalEvent;
}

/** 이 기기가 신호를 수신 처리한다 (앱 루트 훅과 같은 배선). */
function receive(frame: WsSignalEvent, self: string): void {
  handleSecretConversationStartedSignal(frame, {
    currentUserId: self,
    noteStarted: (params) => useSecretPeerConversationsStore.getState().noteStarted(params),
    // K_author 확보는 이 스위트의 관심사가 아니다 (모듈 미부착과 같은 취급).
    acquireMyKAuthor: () => undefined,
  });
}

/**
 * 서로 추가한 친구 목록(`GET /friends` 캐시)을 채운다 (2026-10-27). 카드 탭은 이제 갈 곳의 상대가
 * 친구인지 먼저 본다(`secret-mutual-gate`) — 이 스위트의 관심사는 두 기기의 방장 일치라 카드를 주고받는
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

beforeEach(() => {
  mockSignalRequest.mockClear();
  mockSignalRequest.mockResolvedValue({});
  // 두 기기가 서로를 친구로 안다 — 한 캐시에 둘 다 둔다(내 이름이 섞여도 판정은 상대 기준이다).
  seedMutualFriends(['alice', 'bob']);
});

afterEach(() => {
  queryClient.clear();
});

describe('1:1 바로가기 카드 · 두 기기 방장 일치', () => {
  it('보낸 사람(alice)이 양쪽 기기에서 방장이다', async () => {
    // ── B 기기(bob): 카드를 탭한다. 통지가 나가는 것도 여기서 잡는다.
    let announce: Record<string, unknown> | null = null;
    let ownerOnBob: string | null = null;
    await asDevice('bob', async () => {
      const { result } = await renderHook(() => useSecretShortcut('alice'));
      await act(async () => {
        result.current.open(card(), 'alice');
        await flushAsync();
      });
      announce = lastSignalBody();
      // 두 기기가 **같은 방 id** 를 본다 — `H(alice, bob)` 는 관점과 무관한 값이다.
      ownerOnBob = ownerOf(roomOf('alice', 'bob'));
    });

    // ── A 기기(alice): 카드를 만들어 보냈고, 뒤이어 통지도 받는다.
    let ownerOnAlice: string | null = null;
    await asDevice('alice', async () => {
      const { result } = await renderHook(() => useSecretShortcut('bob'));
      await act(async () => {
        await result.current.buildCardBody();
        await flushAsync();
      });
      // 발신 직후 이미 내 방으로 서 있어야 한다.
      expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
      expect(announce).not.toBeNull();
      receive(relayed(announce as unknown as Record<string, unknown>, 'bob'), 'alice');
      await flushAsync();
      ownerOnAlice = ownerOf(roomOf('alice', 'bob'));
    });

    expect(ownerOnBob).toBe('alice');
    expect(ownerOnAlice).toBe('alice');
  });

  it('탭한 쪽이 먼저 말을 걸어도 (A1) 방장이 뒤집히지 않는다', async () => {
    // 결함의 실제 발현 순서 — 카드를 탭한 bob 이 첫 비밀 메시지를 보낸다.
    let ownerOnAlice: string | null = null;
    await asDevice('alice', async () => {
      const { result } = await renderHook(() => useSecretShortcut('bob'));
      await act(async () => {
        await result.current.buildCardBody();
        await flushAsync();
      });
      // A1 폴백(normal-message-subscription)이 하는 호출 그대로 — 다만 이제
      // 방장은 **방 id 에서 도출**되므로, bob 이 alice 의 방으로 보낸 첫 메시지는
      // `createdBy=alice` 로 기록된다 (추정이 아니라 도출이다).
      useSecretPeerConversationsStore
        .getState()
        .noteStarted({ roomId: roomOf('alice', 'bob'), peer: 'bob', createdBy: 'alice' });
      await flushAsync();
      ownerOnAlice = ownerOf(roomOf('alice', 'bob'));
    });

    expect(ownerOnAlice).toBe('alice');
  });
});

describe('그룹 바로가기 카드 · 두 기기 방장 일치', () => {
  it('탭한 쪽의 소유권 통지가 발신 기기에 같은 방장을 세운다', async () => {
    // ── B 기기(bob): 그룹 스레드에서 받은 카드를 탭한다 (peer 축이 없어 훅은 null).
    let announce: Record<string, unknown> | null = null;
    let ownerOnBob: string | null = null;
    await asDevice('bob', async () => {
      const { result } = await renderHook(() => useSecretShortcut(null));
      await act(async () => {
        result.current.open(card(), 'alice');
        await flushAsync();
      });
      announce = lastSignalBody();
      ownerOnBob = ownerOf(roomOf('alice', 'bob'));
    });

    expect(announce).toMatchObject({ peer_user_id: 'alice', payload: { created_by: 'alice' } });

    // ── A 기기(alice): 그룹에 뿌렸으니 누가 탭할지 몰라 로컬 기록이 없다. 통지가
    // 도착해야 비로소 방이 선다.
    let ownerOnAlice: string | null = null;
    await asDevice('alice', async () => {
      expect(ownerOf(roomOf('alice', 'bob'))).toBeNull();
      receive(relayed(announce as unknown as Record<string, unknown>, 'bob'), 'alice');
      await flushAsync();
      ownerOnAlice = ownerOf(roomOf('alice', 'bob'));
    });

    expect(ownerOnBob).toBe('alice');
    expect(ownerOnAlice).toBe('alice');
  });
});

describe('소유권 통지 유실 · 재발신 복구', () => {
  it('유실돼도 재연결 재발신이 아직 빈 기기에 같은 방장을 세운다', async () => {
    // ── B 기기(bob): 탭 시점 통지가 상대 오프라인으로 drop 된다 (peer 축은 서버
    // 오프라인 큐가 없다). 그 뒤 재연결에서 다시 알린다.
    let reannounced: Record<string, unknown> | null = null;
    let ownerOnBob: string | null = null;
    await asDevice('bob', async () => {
      mockSignalRequest.mockRejectedValueOnce(new Error('peer offline'));
      const { result } = await renderHook(() => useSecretShortcut(null));
      await act(async () => {
        result.current.open(card(), 'alice');
        await flushAsync();
      });
      mockSignalRequest.mockClear();

      // ws_open 훅이 부르는 재발신.
      reannounceSecretConversationOwnership();
      await flushAsync();
      reannounced = lastSignalBody();
      ownerOnBob = ownerOf(roomOf('alice', 'bob'));
    });

    expect(reannounced).toMatchObject({ peer_user_id: 'alice', payload: { created_by: 'alice' } });

    // ── A 기기(alice): 아직 아무 기록도 없다 (그룹 카드라 발신 시점에 대상을
    //    몰랐다). 재발신이 닿으면 그때 방이 선다.
    let ownerOnAlice: string | null = null;
    await asDevice('alice', async () => {
      expect(ownerOf(roomOf('alice', 'bob'))).toBeNull();
      receive(relayed(reannounced as unknown as Record<string, unknown>, 'bob'), 'alice');
      await flushAsync();
      // 뒤늦게 온 첫 메시지(A1)가 같은 방을 또 기록해도 방장이 흔들리지 않는다.
      useSecretPeerConversationsStore
        .getState()
        .noteStarted({ roomId: roomOf('alice', 'bob'), peer: 'bob', createdBy: 'alice' });
      await flushAsync();
      ownerOnAlice = ownerOf(roomOf('alice', 'bob'));
    });

    expect(ownerOnBob).toBe('alice');
    expect(ownerOnAlice).toBe('alice');
  });

  it('통지가 서버 관계 게이트에 막혀도(403) 조용히 사라지지 않는다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mockSignalRequest.mockRejectedValueOnce(
        Object.assign(new Error('API 403: Peer relation not established'), { status: 403 }),
      );
      const ok = await announceSecretConversationOwner({ peerId: 'alice', owner: 'alice' });
      // 호출자는 실패를 **알 수 있어야** 한다 — void 로 삼키면 진단이 불가능하다.
      expect(ok).toBe(false);
      const message = warn.mock.calls.map((call) => String(call[0])).join('\n');
      // 403 은 영구 실패라 재발신으로 안 풀린다 — 일반 실패와 구분해 남긴다.
      expect(message).toContain('403');
      expect(message).toContain('영구 실패');
    } finally {
      warn.mockRestore();
    }
  });

  it('통지로 세운 방장은 앱을 껐다 켜도 유지된다 (persist 왕복)', async () => {
    await asDevice('alice', async () => {
      receive(
        relayed(
          {
            type: 'secret_conversation_started',
            local_message_id: 'alice',
            payload: { created_by: 'alice' },
          },
          'bob',
        ),
        'alice',
      );
      await flushAsync();

      // 앱 재시작 — 메모리만 리셋, persist 파일은 유지.
      __resetSecretPeerConversationsStore();
      await useSecretPeerConversationsStore.getState().hydrate();
      expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
    });
  });
});

/**
 * ## 비친구 그룹 멤버 (2026-08-09)
 *
 * 그룹에는 초대 링크·QR 로 들어온 **비친구** 멤버가 섞인다. 소유권 통지는 peer 축
 * `POST /signals { peer_user_id }` 인데, 서버 게이트가 예전엔 친구(양방향 follow)만
 * 통과시켜서 그런 멤버가 카드를 탭하면 통지가 403 으로 버려졌다 — 카드 발신자 기기는
 * 방장을 영영 모른 채 남고, 탭한 쪽의 첫 비밀 메시지가 도착하면 A1 추정이 방장을
 * 정반대로 박았다. 재발신도 403 이라 복구축이 없었다.
 *
 * 고침은 **서버 게이트 완화** 다 — `_peer_signal_relation_ok`: "친구 **또는** 같은
 * 방 멤버". 카드를 받을 수 있는 경로가 1:1(친구)과 그룹(같은 방 멤버) 뿐이므로
 * **탭할 수 있었다면 통지도 허용된다** 는 것이 두 기기 일치의 보장이다.
 *
 * 방 축(`room_id`)으로 우회하지 **않은** 것도 함께 못으로 박는다: 이 타입의 방 축
 * 프레임은 유령 비밀 1:1 방 위조 회귀 때문에 수신 측이 명시적으로 거부한다. 그
 * 규율을 다시 열지 않았음을 아래 두 테스트가 지킨다.
 */
describe('비친구 그룹 멤버 · 관계 게이트', () => {
  it('통지는 peer 축으로만 나간다 — 방 축으로 우회하지 않는다', async () => {
    await asDevice('bob', async () => {
      const { result } = await renderHook(() => useSecretShortcut(null));
      await act(async () => {
        result.current.open(card(), 'alice');
        await flushAsync();
      });
      const body = lastSignalBody();
      expect(body).not.toBeNull();
      expect(body).toMatchObject({ peer_user_id: 'alice' });
      // 방 축 필드가 실리면 서버가 방 전원에게 fan-out 하고, 수신 측은 그 프레임을
      // (정당하게) 버린다 — 통지가 통째로 무의미해진다.
      expect(body?.room_id ?? null).toBeNull();
      expect(body?.conversation_id ?? null).toBeNull();
    });
  });

  it('방 축으로 위조한 소유권 통지는 여전히 거부된다', async () => {
    await asDevice('alice', async () => {
      // 같은 그룹에 있는 비친구(mallory)가 방 축으로 "네가 방장인 비밀 1:1" 을
      // 심으려 한다. 방 축은 방 멤버십만 검증하므로 서버는 릴레이해 준다.
      handleSecretConversationStartedSignal(
        {
          type: 'signal',
          signal_type: 'secret_conversation_started',
          local_message_id: 'x',
          room_id: 'g_group1',
          conversation_id: 'g_group1',
          sender: 'mallory',
          created_by: 'alice',
        } as unknown as WsSignalEvent,
        {
          currentUserId: 'alice',
          noteStarted: (params) => useSecretPeerConversationsStore.getState().noteStarted(params),
          acquireMyKAuthor: () => undefined,
        },
      );
      await flushAsync();
      // 유령 방이 생기면 안 된다 — 어떤 키로도.
      expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    });
  });

  it('게이트가 통지를 허용하면 비친구 멤버 시나리오도 두 기기 방장이 일치한다', async () => {
    // ── B 기기(bob · alice 와 친구 아님, 같은 그룹 멤버): 그룹 카드를 탭한다.
    //    옛 서버에서는 여기서 403 이 나 통지가 영구히 버려졌다.
    let announce: Record<string, unknown> | null = null;
    let ownerOnBob: string | null = null;
    await asDevice('bob', async () => {
      mockSignalRequest.mockRejectedValueOnce(
        Object.assign(new Error('API 403: Peer relation not established'), { status: 403 }),
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { result } = await renderHook(() => useSecretShortcut(null));
      await act(async () => {
        result.current.open(card(), 'alice');
        await flushAsync();
      });
      // 막혀도 내 쪽 사실(=카드 발신자가 방장)은 그대로 선다.
      expect(ownerOf(roomOf('alice', 'bob'))).toBe('alice');
      warn.mockRestore();

      // 게이트가 완화된 서버로 재연결 — 재발신이 이번엔 통과한다.
      mockSignalRequest.mockClear();
      reannounceSecretConversationOwnership();
      await flushAsync();
      announce = lastSignalBody();
      ownerOnBob = ownerOf(roomOf('alice', 'bob'));
    });

    expect(announce).toMatchObject({ peer_user_id: 'alice', payload: { created_by: 'alice' } });

    // ── A 기기(alice): 통지가 막혀 있는 동안에는 그룹 카드라 아무 기록도 없다.
    //    게이트가 완화된 뒤 재발신이 닿으면 그때 같은 방장이 선다.
    let ownerOnAlice: string | null = null;
    await asDevice('alice', async () => {
      expect(ownerOf(roomOf('alice', 'bob'))).toBeNull();
      receive(relayed(announce as unknown as Record<string, unknown>, 'bob'), 'alice');
      await flushAsync();
      ownerOnAlice = ownerOf(roomOf('alice', 'bob'));
    });

    expect(ownerOnBob).toBe('alice');
    expect(ownerOnAlice).toBe('alice');
  });
});
