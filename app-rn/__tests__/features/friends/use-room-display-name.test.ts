/**
 * `useRoomDisplayName` — 명부 · 친구 캐시로 못 찾는 단톡 멤버의 이름 (2026-10-27).
 *
 * 제보: "단톡방에서 친구 아닌 멤버 이름이 코드로 보인다." 명부(`GET /conversations/{id}/members`)
 * 는 **지금 남은 멤버**뿐이라, 친구가 아닌 사람 중 나간 · 내보내진 사람의 옛 메시지, 방을 연
 * 사이 들어온 사람, 명부 조회가 실패한 방은 내부 아이디("u" + 12자)로 떨어졌다.
 *
 * 여기서 못박는 것:
 *   - 명부 → 친구 캐시 다음에 앱 공용 저장소(`useUserAvatarStore`)의 닉네임을 본다
 *   - 명부가 오면 멤버 이름을 저장소에 남긴다 — 나간 뒤에도 그 이름이 남는다
 *   - 거기도 없고 내부 아이디 모양이면 친구 목록이 온 뒤에 한 번 묻는다
 *   - 사진 주소만 바뀌면 리졸버를 다시 만들지 않는다(메모 행 전체가 다시 그려지지 않게)
 */

const mockFriends = {
  data: undefined as { username: string; nickname: string }[] | undefined,
};
const mockMembers = {
  data: undefined as
    | {
        username: string;
        nickname: string;
        handle?: string | null;
        profile_image_url?: string | null;
      }[]
    | undefined,
};
const mockRequest = jest.fn();

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => mockFriends,
}));
jest.mock('@/api/hooks/useGroups', () => ({
  useGroupMembers: () => mockMembers,
}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { useRoomDisplayName } from '@/features/friends/use-display-name';
// eslint-disable-next-line import/first
import { knownNickname, useUserAvatarStore } from '@/features/friends/user-avatar-store';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

const ROOM = 'g_abc';
const ME = 'ume0000000001';
/** 친구가 아닌 단톡 멤버 — 서버가 만든 내부 아이디 모양. */
const LEFT = 'uleft0000001a';
const STRANGER = 'uabcdefgh1234';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockFriends.data = undefined;
  mockMembers.data = undefined;
  mockRequest.mockReset();
  useUserAvatarStore.getState().reset();
  useAuthStore.setState({ username: ME, nickname: '나' });
});

describe('useRoomDisplayName · 앱 공용 저장소 폴백', () => {
  it('명부에서 빠진(나간) 친구 아닌 멤버는 저장소의 닉네임으로 그린다', async () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: LEFT, nickname: '떠난이', profile_image_url: null }]);
    mockFriends.data = [];
    mockMembers.data = [{ username: 'bob', nickname: '밥' }];

    const view = await renderHook(() => useRoomDisplayName(ROOM));

    expect(view.result.current(LEFT)).toBe('떠난이');
    expect(view.result.current('bob')).toBe('밥');
    // 이미 이름을 알면 서버에 묻지 않는다.
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('명부가 오면 멤버 이름을 저장소에 남긴다 — 나가서 명부에서 빠져도 그 이름이다', async () => {
    mockFriends.data = [];
    mockMembers.data = [
      { username: LEFT, nickname: '떠난이', handle: 'left_01', profile_image_url: '/static/l.jpg' },
    ];
    const view = await renderHook(() => useRoomDisplayName(ROOM));
    expect(view.result.current(LEFT)).toBe('떠난이');
    expect(knownNickname(LEFT)).toBe('떠난이');
    expect(useUserAvatarStore.getState().known[LEFT]?.handle).toBe('left_01');
    expect(useUserAvatarStore.getState().known[LEFT]?.url).toBe('/static/l.jpg');

    // 그 사람이 나갔다 — 명부를 다시 받으니 빠져 있다.
    mockMembers.data = [];
    await view.rerender({});

    expect(view.result.current(LEFT)).toBe('떠난이');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('명부 · 친구가 저장소보다 먼저다', async () => {
    useUserAvatarStore.getState().remember([
      { username: 'bob', nickname: '저장소밥', profile_image_url: null },
      { username: 'carol', nickname: '저장소캐롤', profile_image_url: null },
    ]);
    mockMembers.data = [{ username: 'bob', nickname: '명부밥' }];
    mockFriends.data = [{ username: 'carol', nickname: '친구캐롤' }];

    const view = await renderHook(() => useRoomDisplayName(ROOM));

    expect(view.result.current('bob')).toBe('명부밥');
    expect(view.result.current('carol')).toBe('친구캐롤');
  });

  it('아무도 모르는 내부 아이디는 친구 목록이 온 뒤에만 묻고, 답이 오면 이름으로 바뀐다', async () => {
    mockRequest.mockResolvedValue({
      user_id: STRANGER,
      username: STRANGER,
      handle: 'stranger',
      nickname: '낯선이',
      profile_image_url: null,
    });
    mockMembers.data = [];

    // 친구 목록이 아직 없다 — 대부분은 곧 친구 목록에서 찾히므로 묻지 않는다.
    const view = await renderHook(() => useRoomDisplayName(ROOM));
    expect(view.result.current(STRANGER)).toBe(STRANGER);
    expect(mockRequest).not.toHaveBeenCalled();

    mockFriends.data = [];
    await view.rerender({});
    expect(view.result.current(STRANGER)).toBe(STRANGER);
    // 같은 사람을 여러 줄에서 불러도 요청은 하나다.
    view.result.current(STRANGER);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0]?.[0]).toBe(`/friends/${STRANGER}`);

    await act(async () => {
      await flush();
    });
    expect(view.result.current(STRANGER)).toBe('낯선이');
  });

  it('사람이 정한 옛 아이디(내부 아이디 모양이 아님)는 묻지 않는다', async () => {
    mockFriends.data = [];
    mockMembers.data = [];
    const view = await renderHook(() => useRoomDisplayName(ROOM));

    expect(view.result.current('alice_legacy')).toBe('alice_legacy');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ 비밀방 성능 작업이 이 리졸버의 안정성에 기댄다 — 리졸버가 다시 만들어지면 그것을 받는
   * 메모 행이 전부 다시 그려진다. 사진 주소는 이름과 상관없다.
   */
  it('사진 주소만 바뀌면 리졸버를 다시 만들지 않고, 닉네임이 바뀌면 다시 만든다', async () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: LEFT, nickname: '떠난이', profile_image_url: null }]);
    mockFriends.data = [];
    mockMembers.data = [{ username: 'bob', nickname: '밥' }];
    const view = await renderHook(() => useRoomDisplayName(ROOM));
    const first = view.result.current;

    await act(async () => {
      useUserAvatarStore.getState().remember([
        { username: LEFT, profile_image_url: '/static/new.jpg' },
        { username: STRANGER, profile_image_url: '/static/s.jpg' },
        // 명부로 이미 풀리는 사람의 저장소 값은 이 리졸버가 안 쓴다.
        { username: 'bob', nickname: '저장소밥', profile_image_url: '/static/b.jpg' },
      ]);
    });
    expect(view.result.current).toBe(first);

    await act(async () => {
      useUserAvatarStore
        .getState()
        .remember([{ username: LEFT, nickname: '새이름', profile_image_url: '/static/new.jpg' }]);
    });
    expect(view.result.current).not.toBe(first);
    expect(view.result.current(LEFT)).toBe('새이름');
  });
});
