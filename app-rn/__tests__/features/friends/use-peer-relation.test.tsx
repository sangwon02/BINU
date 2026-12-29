/**
 * `usePeerRelation` (2026-10-27) — 대화방이 쓰는 한 사람과의 관계. 앱 전역 목록(친구 · 두 요청
 * 목록 · 차단)만 보고, 프로필(5초 폴링)은 묻지 않는다.
 */
import { act, renderHook } from '@testing-library/react-native';

import { FRIEND_RELATION } from '@/features/friends/friend-relation';
import { usePeerRelation } from '@/features/friends/use-peer-relation';
import { useAuthStore } from '@/store/auth-store';

let mockFriends: unknown[] | undefined = [];
let mockSent: unknown[] | undefined = [];
let mockReceived: unknown[] | undefined = [];
let mockBlocks: unknown[] | undefined = [];
let mockCapable = true;
/** 목록마다 지금 다시 받는 중인가 — 관계가 바뀌면 넷을 한꺼번에 다시 받는다. */
const mockFetching = { friends: false, sent: false, received: false, blocks: false };
const mockProfile = jest.fn();
const mockBlocksOptions = jest.fn();
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriends, isFetching: mockFetching.friends }),
  useSentFriendRequests: () => ({ data: mockSent, isFetching: mockFetching.sent }),
  useFriendRequests: () => ({ data: mockReceived, isFetching: mockFetching.received }),
  useBlocks: (options: unknown) => {
    mockBlocksOptions(options);
    return { data: mockBlocks, isError: false, isFetching: mockFetching.blocks };
  },
  useFriendProfile: (...args: unknown[]) => mockProfile(...args),
}));
jest.mock('@/features/friends/use-social-capability', () => ({
  useSocialCapability: () => mockCapable,
}));

const PEER = 'u_peer';
const line = (state: 'pending' | 'following') => ({
  request_id: `follow-x-${PEER}`,
  username: PEER,
  nickname: 'Peer',
  status: 'pending',
  follow_state: state,
});

beforeEach(() => {
  useAuthStore.setState({ username: 'u_me' });
  mockFriends = [];
  mockSent = [];
  mockReceived = [];
  mockBlocks = [];
  mockCapable = true;
  Object.assign(mockFetching, { friends: false, sent: false, received: false, blocks: false });
  mockProfile.mockClear();
  mockBlocksOptions.mockClear();
});

async function relationOf(username: string | null) {
  const { result } = await renderHook(() => usePeerRelation(username));
  return result.current;
}

describe('usePeerRelation', () => {
  it('목록으로 관계를 가른다 — 친구 · 추가함 · 요청됨 · 나를 추가함 · 받은 요청 · 차단 · 없음', async () => {
    mockFriends = [{ user_id: PEER, username: PEER, nickname: 'Peer' }];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.friend);

    mockFriends = [];
    mockSent = [line('following')];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.following);
    mockSent = [line('pending')];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.requested);

    mockSent = [];
    mockReceived = [line('following')];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.follower);
    mockReceived = [line('pending')];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.incoming);

    mockReceived = [];
    mockBlocks = [{ user_id: PEER, username: PEER }];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.blocked);

    mockBlocks = [];
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.none);
  });

  it('나 자신 · 상대를 모르면 · 목록을 아직 못 받았으면', async () => {
    expect((await relationOf('u_me')).relation).toBe(FRIEND_RELATION.self);
    expect((await relationOf(null)).relation).toBe(FRIEND_RELATION.unknown);
    mockFriends = undefined;
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.unknown);
    mockFriends = [];
    mockBlocks = undefined; // 새 서버인데 차단 목록이 아직 안 왔다
    expect((await relationOf(PEER)).relation).toBe(FRIEND_RELATION.unknown);
  });

  it('서버가 한쪽 추가 · 차단을 아는지 같이 알려 주고, 옛 서버면 차단 목록을 묻지 않는다', async () => {
    expect((await relationOf(PEER)).capable).toBe(true);
    expect(mockBlocksOptions).toHaveBeenLastCalledWith({ enabled: true });

    mockCapable = false;
    mockBlocks = undefined;
    const old = await relationOf(PEER);
    expect(old.capable).toBe(false);
    // 옛 서버 — 차단을 모르므로 판정에서 빠진다(unknown 으로 막히지 않는다).
    expect(old.relation).toBe(FRIEND_RELATION.none);
    expect(mockBlocksOptions).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('프로필(폴링 쿼리)은 묻지 않는다', async () => {
    await relationOf(PEER);
    expect(mockProfile).not.toHaveBeenCalled();
  });

  /**
   * 2026-10-29 — 친구가 되는 순간 목록 넷을 한꺼번에 다시 받는데, 보낸 줄 · 받은 줄이 친구 목록보다
   * 먼저 오면 그 사이 어느 목록에도 상대가 없어 `none` 이 된다(방에 "친구가 아닌 사용자예요" 배너 ·
   * 비공개 잠금이 번쩍). 받는 중의 그 `none` 은 마지막으로 다 받은 관계로 가린다.
   */
  describe('다시 받는 사이의 none 은 가린다', () => {
    const friendRow = { user_id: PEER, username: PEER, nickname: 'Peer' };

    async function mount() {
      return renderHook(() => usePeerRelation(PEER));
    }
    async function refetching(view: Awaited<ReturnType<typeof mount>>, change: () => void) {
      await act(async () => {
        change();
        view.rerender({});
      });
    }

    it('승인 대기 → 상대가 수락: 보낸 줄이 먼저 와도 none 을 거치지 않고 친구가 된다', async () => {
      mockSent = [line('pending')];
      const view = await mount();
      expect(view.result.current.relation).toBe(FRIEND_RELATION.requested);

      // WS 수락 → 넷을 다시 받는다. 보낸 줄이 먼저 왔다(상대 없음), 친구 목록은 아직 옛것.
      await refetching(view, () => {
        Object.assign(mockFetching, { friends: true, sent: false, received: true, blocks: true });
        mockSent = [];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.requested);

      // 친구 목록까지 왔다.
      await refetching(view, () => {
        Object.assign(mockFetching, { friends: false, received: false, blocks: false });
        mockFriends = [friendRow];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.friend);
    });

    it('나를 추가한 사람 → 내가 맞추가: 받은 줄이 먼저 와도 none 을 거치지 않는다', async () => {
      mockReceived = [line('following')];
      const view = await mount();
      expect(view.result.current.relation).toBe(FRIEND_RELATION.follower);

      await refetching(view, () => {
        Object.assign(mockFetching, { friends: true, sent: true, received: false });
        mockReceived = [];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.follower);
      expect(view.result.current.incomingRequestId).toBe(`follow-x-${PEER}`);

      await refetching(view, () => {
        Object.assign(mockFetching, { friends: false, sent: false });
        mockFriends = [friendRow];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.friend);
      expect(view.result.current.incomingRequestId).toBeNull();
    });

    it('다 받고 나서도 none 이면 그때 none 이다(요청 취소 · 거절)', async () => {
      mockSent = [line('pending')];
      const view = await mount();

      await refetching(view, () => {
        Object.assign(mockFetching, { friends: true });
        mockSent = [];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.requested);

      await refetching(view, () => {
        mockFetching.friends = false;
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.none);
    });

    it('none 이 아닌 변화 · 친구 · 차단에서의 none 은 가리지 않는다', async () => {
      // 받는 중이라도 none 이 아닌 새 값은 바로 보인다.
      mockSent = [line('pending')];
      const view = await mount();
      await refetching(view, () => {
        mockFetching.received = true;
        mockSent = [line('following')];
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.following);

      // 차단 해제 직후(목록을 다시 받는 중) — 차단 화면을 붙들지 않는다.
      mockFetching.received = false;
      mockSent = [];
      mockBlocks = [{ user_id: PEER, username: PEER }];
      const unblocked = await mount();
      expect(unblocked.result.current.relation).toBe(FRIEND_RELATION.blocked);
      await refetching(unblocked, () => {
        Object.assign(mockFetching, { friends: true, blocks: true });
        mockBlocks = [];
      });
      expect(unblocked.result.current.relation).toBe(FRIEND_RELATION.none);
    });

    it('다른 사람의 관계를 가져다 쓰지 않는다', async () => {
      mockSent = [line('pending')];
      const view = await renderHook(({ u }: { u: string }) => usePeerRelation(u), {
        initialProps: { u: PEER },
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.requested);

      await act(async () => {
        mockFetching.friends = true;
        view.rerender({ u: 'u_someone_else' });
      });
      expect(view.result.current.relation).toBe(FRIEND_RELATION.none);
    });
  });
});
