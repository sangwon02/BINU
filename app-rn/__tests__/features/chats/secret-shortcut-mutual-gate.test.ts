/**
 * 비밀 채팅 바로가기 카드 탭 — **서로 추가한 친구**만 들어간다 (2026-10-27).
 *
 * 카드는 친구가 아닌 단톡 멤버 · 한쪽 추가 방 · 옛 앱에서도 올 수 있다. 보내는 쪽이 메뉴를
 * 숨기는 것으로는 못 막으니 누르는 쪽(`useSecretShortcut.open`)이 확인한다.
 *
 *   (1) 갈 곳의 상대가 친구 목록(`GET /friends` 캐시)에 있으면 바로 들어간다.
 *   (2) 없으면 알림 '서로 친구일 때만 비밀 대화를 할 수 있어요' — 진입도, 방 기록도, 통지도 없다.
 *   (3) 판정 기준은 **갈 곳의 상대**다 — 내 카드를 내가 누르면 방장(나)이 아니라 이 방의 상대.
 *   (4) 캐시에 목록이 없으면 받아서 정한다. 끝내 못 받으면(오프라인) 막지 않는다.
 *   (6) 목록 요청이 매달려도(반쯤 끊긴 망) 4초만 기다리고 모름으로 쳐서 들여보낸다(2026-10-29).
 *   (5) handle 로만 맞아도 친구다(대소문자 무시).
 */

const mockRequest = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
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

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), dismissTo: jest.fn() },
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { Alert } from 'react-native';

// eslint-disable-next-line import/first
import { friendsKeys } from '@/api/hooks/useFriends';
// eslint-disable-next-line import/first
import type { SecretShortcutCardPayload } from '@/features/chats/chat-card';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  cachedMutualFriend,
  loadMutualFriend,
  MUTUAL_FRIEND_CHECK_TIMEOUT_MS,
} from '@/features/chats/secret-mutual-gate';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { useSecretShortcut } from '@/features/chats/use-secret-shortcut';
// eslint-disable-next-line import/first
import { useLanguageStore } from '@/features/i18n/language-store';
// eslint-disable-next-line import/first
import { queryClient } from '@/lib/query-client';
// eslint-disable-next-line import/first
import { resetNavigateGuard } from '@/lib/navigate-once';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

const card = (): SecretShortcutCardPayload => ({
  kind: 'secret_shortcut',
  label: '🔒 비밀채팅으로 이동',
});

function friend(username: string, handle: string = username) {
  return {
    user_id: username,
    username,
    handle,
    nickname: username,
    is_favorite: false,
    is_online: false,
  };
}

function seedFriends(list: ReturnType<typeof friend>[]): void {
  queryClient.setQueryData(friendsKeys.list(), list);
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** `/friends` 를 몇 번 물었나 — 신호(`/signals`) 호출과 가른다. */
function friendsFetches(): number {
  return mockRequest.mock.calls.filter((call) => call[0] === '/friends').length;
}

let alertSpy: jest.SpyInstance;

// 매달린 요청을 테스트 끝의 clear 가 취소하면 React Query 가 그 뒤에 기본 5분짜리 gc 타이머를 건다 —
// jest 가 끝나지 않는다. 친구 목록 키만 gc 를 끈다(앱 클라이언트 기본값은 그대로).
beforeAll(() => queryClient.setQueryDefaults(friendsKeys.list(), { gcTime: Infinity }));
afterAll(() => queryClient.setQueryDefaults(friendsKeys.list(), {}));

/** `/friends` 만 영영 답하지 않는다(반쯤 끊긴 망) — 나머지는 바로 빈 응답. */
function hangFriends(): void {
  mockRequest.mockImplementation((path: unknown) =>
    path === '/friends' ? new Promise(() => undefined) : Promise.resolve({}),
  );
}

beforeEach(() => {
  resetNavigateGuard();
  mockPush.mockReset();
  mockRequest.mockReset();
  mockRequest.mockResolvedValue({});
  __resetSecretPeerConversationsStore();
  queryClient.clear();
  // 나는 언제나 'bob' 이다.
  useAuthStore.setState({ username: 'bob' });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  alertSpy.mockRestore();
  queryClient.clear();
  jest.useRealTimers();
});

describe('바로가기 카드 탭 · 서로 추가한 친구만', () => {
  it('(1) 친구가 보낸 카드는 바로 들어간다 — 목록을 다시 묻지 않는다', async () => {
    seedFriends([friend('alice')]);
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(friendsFetches()).toBe(0);
  });

  it('(2) 친구가 아닌 단톡 멤버의 카드 — 알림만, 진입 · 기록 · 통지 없음', async () => {
    useLanguageStore.setState({ language: 'ko' });
    seedFriends([friend('alice')]);
    const { result } = await renderHook(() => useSecretShortcut(null));

    await act(async () => {
      result.current.open(card(), 'carol');
      await flushAsync();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(mockRequest).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [, message] = alertSpy.mock.calls[0] as [string, string];
    expect(message).toBe('서로 친구일 때만 비밀 대화를 할 수 있어요');
  });

  it('(3) 내 카드를 내가 누르면 이 방의 상대 기준으로 본다 — 상대가 친구가 아니면 막는다', async () => {
    // 한쪽 추가 방(친구 아님)에서 옛 앱으로 보낸 내 카드 — 방장은 나지만 갈 곳은 dave 다.
    seedFriends([friend('alice')]);
    const { result } = await renderHook(() => useSecretShortcut('dave'));

    await act(async () => {
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(
      useSecretPeerConversationsStore.getState().records[secretDirectRoomId('bob', 'dave')],
    ).toBe(undefined);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('(3) 같은 경우 상대가 친구면 내 방으로 들어간다', async () => {
    seedFriends([friend('alice')]);
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'bob');
      await flushAsync();
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(
      useSecretPeerConversationsStore.getState().records[secretDirectRoomId('bob', 'alice')]
        ?.createdBy,
    ).toBe('bob');
  });

  it('(4) 캐시에 목록이 없으면 받아서 정한다 — 친구면 들어간다', async () => {
    mockRequest.mockImplementation(async (path: unknown) =>
      path === '/friends' ? [friend('alice')] : {},
    );
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    expect(friendsFetches()).toBe(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
    // 받은 목록은 같은 캐시에 남는다 — 다음 판정은 동기로 끝난다.
    expect(cachedMutualFriend('alice')).toBe(true);
  });

  it('(4) 받아 보니 친구가 아니면 막는다', async () => {
    mockRequest.mockImplementation(async (path: unknown) =>
      path === '/friends' ? [friend('alice')] : {},
    );
    const { result } = await renderHook(() => useSecretShortcut(null));

    await act(async () => {
      result.current.open(card(), 'carol');
      await flushAsync();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('(4) 끝내 못 받으면(오프라인) 막지 않는다 — 서버가 따로 지킨다', async () => {
    mockRequest.mockImplementation(async (path: unknown) => {
      if (path === '/friends') throw new Error('API 0: network request failed');
      return {};
    });
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'alice');
      await flushAsync();
    });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
  });
});

describe('바로가기 카드 탭 · 친구 목록이 매달려도 (2026-10-29)', () => {
  it('(6) 4초 안에 답이 없으면 모름으로 쳐서 들어간다 — 그 전에는 기다린다', async () => {
    jest.useFakeTimers();
    hangFriends();
    const { result } = await renderHook(() => useSecretShortcut('alice'));

    await act(async () => {
      result.current.open(card(), 'alice');
      await jest.advanceTimersByTimeAsync(MUTUAL_FRIEND_CHECK_TIMEOUT_MS - 1);
    });
    expect(mockPush).not.toHaveBeenCalled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(friendsFetches()).toBe(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('(6) loadMutualFriend — 매달린 요청은 시간 제한 뒤 null(모름)', async () => {
    jest.useFakeTimers();
    hangFriends();
    let settled: boolean | null | undefined;
    void loadMutualFriend('alice').then((value) => {
      settled = value;
    });
    await jest.advanceTimersByTimeAsync(MUTUAL_FRIEND_CHECK_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBeNull();
  });

  it('(6) 시간 안에 오면 예전처럼 그 목록으로 판정한다', async () => {
    mockRequest.mockImplementation(async (path: unknown) =>
      path === '/friends' ? [friend('alice')] : {},
    );
    await expect(loadMutualFriend('carol', 50)).resolves.toBe(false);
    await expect(loadMutualFriend('alice', 50)).resolves.toBe(true);
  });
});

describe('secret-mutual-gate', () => {
  it('목록을 아직 못 받았으면 모른다(null)', () => {
    expect(cachedMutualFriend('alice')).toBeNull();
  });

  it('(5) handle 로만 맞아도 친구다 · 대소문자 무시', async () => {
    seedFriends([friend('u0alice00000', 'Alice_K')]);
    expect(cachedMutualFriend('alice_k')).toBe(true);
    expect(cachedMutualFriend('U0ALICE00000')).toBe(true);
    expect(cachedMutualFriend('carol')).toBe(false);
    await expect(loadMutualFriend('carol')).resolves.toBe(false);
    expect(friendsFetches()).toBe(0);
  });
});
