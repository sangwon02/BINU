/**
 * 친구 탭 배지 — 받은 요청(승인 대기) + 아직 안 본 "나를 추가한 사람" (2026-10-27).
 *
 * 공개 계정인 나를 누가 추가하면 승인할 일은 없지만, 처음 한 번은 배지로 알린다. 요청 화면을 열면
 * 그때 화면에 있던 사람을 "봤다" 로 적고(계정마다 따로 · MMKV) 배지에서 뺀다. 친구 탭 헤더와 하단
 * 탭이 같은 훅을 써서 두 숫자가 어긋나지 않는다.
 */
import { act, renderHook } from '@testing-library/react-native';

import type { FriendRequest } from '@/api/schemas/friends';
import {
  clearAllNewFollowerSeen,
  NEW_FOLLOWER_SEEN_LIMIT,
  useFriendsBadgeCount,
  useMarkFollowersSeen,
  useNewFollowerSeenStore,
} from '@/features/friends/new-follower-seen';
import { hasRowMark, requestRowKey } from '@/features/friends/request-row-marks';
import { useAuthStore } from '@/store/auth-store';

let mockReceived: FriendRequest[] | undefined = [];
jest.mock('@/api/hooks/useFriends', () => ({
  useFriendRequests: () => ({ data: mockReceived }),
}));

/** 서버 시각 — 줄(Follow 행)이 만들어진 때. 같은 사람이 다시 보내면 새 시각의 새 줄이다. */
const T_OLD = '2026-10-01T00:00:00.000000+00:00';
const T_NEW = '2026-10-27T12:00:00.000000+00:00';

function req(
  username: string,
  state: 'pending' | 'following',
  createdAt: string = T_OLD,
): FriendRequest {
  return {
    request_id: `follow-${username}-me`,
    username,
    nickname: username,
    status: 'pending',
    created_at: createdAt,
    follow_state: state,
  };
}

// 테스트마다 다른 계정 — 저장분(계정별 MMKV)이 테스트 사이에 새지 않게.
let account = 0;
beforeEach(() => {
  account += 1;
  useAuthStore.setState({ username: `u_seen_${account}` });
  useNewFollowerSeenStore.getState().reset();
  mockReceived = [];
});

describe('useFriendsBadgeCount', () => {
  it('받은 요청 + 안 본 나를 추가한 사람', async () => {
    mockReceived = [req('a', 'pending'), req('b', 'following'), req('c', 'following')];
    const { result } = await renderHook(() => useFriendsBadgeCount());
    expect(result.current).toBe(3);
  });

  it('옛 서버(줄이 전부 요청)면 받은 줄 수 그대로 — 예전 배지', async () => {
    mockReceived = [req('a', 'pending'), req('b', 'pending')];
    const { result } = await renderHook(() => useFriendsBadgeCount());
    expect(result.current).toBe(2);
  });

  it('요청 화면이 본 사람은 바로 배지에서 빠진다 — 요청은 그대로 남는다', async () => {
    mockReceived = [req('a', 'pending'), req('b', 'following'), req('c', 'following')];
    const badge = await renderHook(() => useFriendsBadgeCount());
    expect(badge.result.current).toBe(3);

    await renderHook(() => useMarkFollowersSeen([req('b', 'following'), req('c', 'following')]));
    await badge.rerender({});
    expect(badge.result.current).toBe(1);
  });

  it('이미 알던 사람이 승인 대기로 다시 오면(비공개로 바꿈 · 친구 삭제) 배지가 튀지 않는다', async () => {
    const me = `u_seen_${account}`;
    // 공개일 때 본 나를 추가한 사람 b · c — 비공개로 바꾸니 승인 대기로 돌아왔다. a 는 진짜 새 요청.
    useNewFollowerSeenStore
      .getState()
      .markSeen(me, [requestRowKey(req('b', 'following')), requestRowKey(req('c', 'following'))]);
    mockReceived = [req('a', 'pending'), req('b', 'pending'), req('c', 'pending')];
    const { result } = await renderHook(() => useFriendsBadgeCount());
    expect(result.current).toBe(1);
  });
});

/**
 * 표시는 그 줄(id + 만든 시각)에 달려, 줄보다 오래 살지 않는다 — 리뷰 지적(2026-10-27).
 * 요청 id 는 두 사람마다 고정이라, 예전에는 거절 · 상대의 추가 취소 뒤 같은 사람이 다시 보낸 진짜
 * 새 요청이 배지에 안 잡히고 받은 요청에만 조용히 쌓였다.
 */
describe('useFriendsBadgeCount · 같은 사람이 다시 보낸 요청', () => {
  it('비공개로 바꿀 때 있던 사람을 거절한 뒤 그 사람이 다시 요청하면 배지에 센다', async () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(req('c', 'following'))]);
    mockReceived = [req('c', 'pending')];
    const badge = await renderHook(() => useFriendsBadgeCount());
    expect(badge.result.current).toBe(0);

    // 받은 요청에서 거절 — 줄이 지워진 목록이 다시 온다.
    mockReceived = [];
    await badge.rerender({});
    expect(badge.result.current).toBe(0);

    // 몇 주 뒤 같은 사람이 다시 요청 — 같은 id, 새 줄.
    mockReceived = [req('c', 'pending', T_NEW)];
    await badge.rerender({});
    expect(badge.result.current).toBe(1);
  });

  it('친구 삭제한 사람이 나중에 추가를 취소했다가 다시 요청하면 배지에 센다', async () => {
    const me = `u_seen_${account}`;
    // 친구 삭제 성공 — 상대 줄은 서로 추가인 동안 목록에 없었다(받은 목록에 아직 없다).
    mockReceived = [];
    const badge = await renderHook(() => useFriendsBadgeCount());
    await act(async () => {
      useNewFollowerSeenStore.getState().markExisting(me, 'follow-b-me');
    });
    await badge.rerender({});

    // 삭제 뒤 다시 받은 목록에 남은 상대 줄이 승인 대기로 온다 — 새 요청이 아니다.
    mockReceived = [req('b', 'pending')];
    await badge.rerender({});
    expect(badge.result.current).toBe(0);

    // 상대가 추가를 취소 — 줄이 지워진다.
    mockReceived = [];
    await badge.rerender({});

    // 상대가 다시 요청 — 같은 id, 새 줄.
    mockReceived = [req('b', 'pending', new Date(Date.now() + 60 * 60 * 1000).toISOString())];
    await badge.rerender({});
    expect(badge.result.current).toBe(1);
  });

  it('미리 단 표시는 목록에 보일 때까지 남는다 — 그 사이 목록이 몇 번 와도', async () => {
    const me = `u_seen_${account}`;
    mockReceived = [req('a', 'pending')];
    const badge = await renderHook(() => useFriendsBadgeCount());
    await act(async () => {
      useNewFollowerSeenStore.getState().markExisting(me, 'follow-b-me');
    });
    // 삭제 전에 출발한 목록 — 상대 줄이 아직 없다.
    mockReceived = [req('a', 'pending', T_NEW)];
    await badge.rerender({});
    expect(badge.result.current).toBe(1);

    mockReceived = [req('a', 'pending', T_NEW), req('b', 'pending')];
    await badge.rerender({});
    expect(badge.result.current).toBe(1);
  });

  it('목록이 먼저 와 있었어도 미리 단 표시가 그 줄을 바로 거르고, 다음 목록에서 그 줄에 묶인다', async () => {
    const me = `u_seen_${account}`;
    mockReceived = [req('b', 'pending')];
    const badge = await renderHook(() => useFriendsBadgeCount());
    expect(badge.result.current).toBe(1);
    await act(async () => {
      useNewFollowerSeenStore.getState().markExisting(me, 'follow-b-me');
    });
    expect(badge.result.current).toBe(0);

    mockReceived = [req('b', 'pending')];
    await badge.rerender({});
    expect(badge.result.current).toBe(0);
    expect(useNewFollowerSeenStore.getState().seen.entries).toEqual([
      requestRowKey(req('b', 'pending')),
    ]);
  });

  it('표시를 적은 것만으로는 지금 목록에 맞춰 지우지 않는다 — 그 목록보다 나중에 본 줄일 수 있다', async () => {
    const me = `u_seen_${account}`;
    mockReceived = [];
    const badge = await renderHook(() => useFriendsBadgeCount());
    await act(async () => {
      useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(req('c', 'following'))]);
    });
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(1);

    mockReceived = [req('c', 'pending')];
    await badge.rerender({});
    expect(badge.result.current).toBe(0);
  });

  it('미리 단 표시가 목록에 한 번도 못 보고 줄이 지워졌어도, 그 뒤 다시 보낸 요청은 센다', async () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markExisting(me, 'follow-b-me');
    mockReceived = [req('b', 'pending', new Date(Date.now() + 60 * 60 * 1000).toISOString())];
    const { result } = await renderHook(() => useFriendsBadgeCount());
    expect(result.current).toBe(1);
  });

  it('나를 추가한 사람(공개)이 추가를 취소했다가 다시 추가하면 다시 한 번 센다', async () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(req('b', 'following'))]);
    mockReceived = [req('b', 'following')];
    const badge = await renderHook(() => useFriendsBadgeCount());
    expect(badge.result.current).toBe(0);

    mockReceived = [];
    await badge.rerender({});
    mockReceived = [req('b', 'following', T_NEW)];
    await badge.rerender({});
    expect(badge.result.current).toBe(1);
  });
});

describe('useNewFollowerSeenStore', () => {
  const b = req('b', 'following');

  it('본 기록은 저장돼 RAM 사본을 비워도(로그아웃) 같은 계정이면 이어진다', () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(b)]);
    useNewFollowerSeenStore.getState().reset();
    expect(useNewFollowerSeenStore.getState().account).toBeNull();

    useNewFollowerSeenStore.getState().hydrate(me);
    expect(hasRowMark(useNewFollowerSeenStore.getState().seen, b)).toBe(true);
  });

  it('계정마다 따로 센다', () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(b)]);
    useNewFollowerSeenStore.getState().hydrate(`${me}_other`);
    expect(hasRowMark(useNewFollowerSeenStore.getState().seen, b)).toBe(false);
  });

  it('전체 삭제(다른 계정 로그인)는 저장분까지 지운다', async () => {
    const me = `u_seen_${account}`;
    useNewFollowerSeenStore.getState().markSeen(me, [requestRowKey(b)]);
    await act(async () => clearAllNewFollowerSeen());
    useNewFollowerSeenStore.getState().hydrate(me);
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(0);
  });

  it('받은 목록에 맞춘 정리는 저장분에도 쓴다 — 다시 만든 줄로 바뀐 표시는 다시 읽어도 없다', () => {
    const me = `u_seen_${account}`;
    const store = useNewFollowerSeenStore.getState();
    store.markSeen(me, [requestRowKey(b)]);
    store.markExisting(me, 'follow-c-me');
    // b 는 지워졌다가 다시 보냈고(새 시각), c 의 줄이 처음 보였다.
    const bAgain = req('b', 'pending', T_NEW);
    store.reconcile(me, [bAgain, req('c', 'pending')]);
    store.reset();
    store.hydrate(me);
    const seen = useNewFollowerSeenStore.getState().seen;
    expect(seen.entries).toEqual([requestRowKey(req('c', 'pending'))]);
    expect(hasRowMark(seen, b)).toBe(false);
    expect(hasRowMark(seen, bAgain)).toBe(false);
  });

  it('친구 삭제를 다시 하면 같은 id 의 미리 단 표시는 새 것 하나만 남는다', () => {
    const me = `u_seen_${account}`;
    const store = useNewFollowerSeenStore.getState();
    store.markExisting(me, 'follow-b-me', 1_000);
    store.markExisting(me, 'follow-b-me', 2_000);
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(1);
    expect(useNewFollowerSeenStore.getState().seen.existing.get('follow-b-me')).toBe(2_000);
  });
});

/**
 * 저장 개수 상한 — 리뷰 지적(2026-10-29). 상한이 500 이고 본 줄을 다시 봐도 순서가 그대로라, 오래된
 * 나를 추가한 사람의 표시가 먼저 빠져 그 사람이 새 사람처럼 다시 떴고, 나를 추가한 사람이 500명을
 * 넘는 계정이 비공개로 바꾸면 나머지가 Contact Request 모달로 줄줄이 떴다.
 */
describe('useNewFollowerSeenStore · 저장 개수 상한', () => {
  const key = (name: string) => requestRowKey(req(name, 'following'));
  const many = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => key(`${prefix}${i}`));

  it('이미 적힌 줄도 다시 보면 맨 앞으로 올린다 — 바뀐 게 없으면 쓰지 않는다', () => {
    const me = `u_seen_${account}`;
    const store = useNewFollowerSeenStore.getState();
    store.markSeen(me, [key('a')]);
    store.markSeen(me, [key('b')]);
    expect(useNewFollowerSeenStore.getState().seen.entries).toEqual([key('b'), key('a')]);

    store.markSeen(me, [key('a')]);
    expect(useNewFollowerSeenStore.getState().seen.entries).toEqual([key('a'), key('b')]);

    const before = useNewFollowerSeenStore.getState().seen;
    store.markSeen(me, [key('a')]);
    store.markSeen(me, []);
    expect(useNewFollowerSeenStore.getState().seen).toBe(before);
  });

  it('비공개로 바꿀 때 나를 추가한 사람이 500명을 넘어도 전부 적는다', () => {
    const me = `u_seen_${account}`;
    const followers = many('f', 1200);
    useNewFollowerSeenStore.getState().markSeen(me, followers);
    useNewFollowerSeenStore.getState().reset();
    useNewFollowerSeenStore.getState().hydrate(me);
    const seen = useNewFollowerSeenStore.getState().seen;
    expect(seen.entries).toHaveLength(1200);
    expect(followers.every((k) => seen.keys.has(k))).toBe(true);
  });

  it('상한을 넘으면 목록에 없는 줄의 표시부터 빠진다 — 오래전에 본 나를 추가한 사람은 남는다', () => {
    const me = `u_seen_${account}`;
    const store = useNewFollowerSeenStore.getState();
    const b = req('b', 'following');
    // b 를 가장 먼저 봤다. 그 뒤 본 사람들은 지금 모두 서로 추가가 돼 목록에서 빠졌다.
    store.markSeen(me, [requestRowKey(b)]);
    store.markSeen(me, many('m', NEW_FOLLOWER_SEEN_LIMIT - 1));
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(NEW_FOLLOWER_SEEN_LIMIT);
    expect(useNewFollowerSeenStore.getState().seen.entries.at(-1)).toBe(requestRowKey(b));

    // 받은 목록에는 b 만 있다 — b 의 표시가 앞으로 온다.
    store.reconcile(me, [b]);
    expect(useNewFollowerSeenStore.getState().seen.entries[0]).toBe(requestRowKey(b));

    // 새 사람을 보면 뒤(숨은 줄)에서 하나가 빠진다 — b 는 그대로다.
    store.markSeen(me, [key('new')]);
    const seen = useNewFollowerSeenStore.getState().seen;
    expect(seen.entries).toHaveLength(NEW_FOLLOWER_SEEN_LIMIT);
    expect(hasRowMark(seen, b)).toBe(true);
    expect(hasRowMark(seen, req('new', 'following'))).toBe(true);
  });
});
