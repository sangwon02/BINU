/**
 * `shouldDropBlockedSender` (2026-10-29) — 1:1 메시지를 "내가 차단한 사람" 이라 저장 없이 버리고
 * ACK 해도 되는가.
 *
 * 버리면 되돌릴 수 없다(서버 큐도 빈다). 그래서 확실할 때만 버린다:
 *   - 이번 세션에 받은 서버 목록 · 이 기기에서 방금 차단 → 버린다(묻지 않는다).
 *   - 저장분(로그아웃 뒤 남은 계정별 사본)만 차단 → 서버 목록을 최대 5초 받아 보고 그걸로 판정.
 *     못 받으면(실패 · 시간 초과) 버리지 않는다(저장한다).
 *   - 차단 아님 → 버리지 않는다(묻지 않는다).
 */
import { ApiRequestError, apiClient } from '@/api/client';
import { friendsKeys } from '@/api/hooks/useFriends';
import {
  BLOCKS_RECHECK_BACKOFF_MS,
  BLOCKS_RECHECK_TIMEOUT_MS,
  __resetBlocksRecheckForTest,
  shouldDropBlockedSender,
} from '@/features/chats/blocked-sender-check';
import {
  BLOCK_STATE,
  blockStateFor,
  clearAllBlockedUsers,
  useBlockedUsersStore,
} from '@/features/friends/blocked-users-store';
import { queryClient } from '@/lib/query-client';

const ME = 'u_me';
const PEER = 'u_peer';

const blocked = (username: string) => ({
  user_id: username,
  username,
  nickname: username,
  blocked_at: 'x',
});

let request: jest.SpyInstance;
/** 서버 `GET /blocks` 의 답 — 목록 · 실패 · 영영 안 옴. */
function serverAnswers(answer: string[] | Error | 'hang'): void {
  request.mockImplementation(((
    _path: string,
    options: { schema: { parse: (v: unknown) => unknown } },
  ) => {
    if (answer === 'hang') return new Promise(() => undefined);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(options.schema.parse(answer.map(blocked)));
  }) as never);
}

/** 지난 실행에서 받은 목록이 이 계정 저장분에만 남은 새 실행 — 서버 목록은 아직. */
function savedOnly(usernames: string[]): void {
  useBlockedUsersStore.getState().hydrate(ME);
  useBlockedUsersStore.getState().replaceAll(usernames.map((username) => ({ username })));
  useBlockedUsersStore.getState().reset();
  useBlockedUsersStore.getState().hydrate(ME);
}

// 매달린 요청을 테스트 끝의 clear 가 취소하면 React Query 가 그 뒤에 기본 5분짜리 gc 타이머를 건다 —
// jest 가 끝나지 않는다. 이 키만 gc 를 끈다(앱 클라이언트 기본값은 그대로).
beforeAll(() => queryClient.setQueryDefaults(friendsKeys.blocks(), { gcTime: Infinity }));
afterAll(() => queryClient.setQueryDefaults(friendsKeys.blocks(), {}));

beforeEach(() => {
  __resetBlocksRecheckForTest();
  clearAllBlockedUsers();
  queryClient.clear();
  request = jest.spyOn(apiClient, 'request');
});

afterEach(() => {
  request.mockRestore();
  queryClient.clear();
  clearAllBlockedUsers();
  jest.useRealTimers();
});

describe('shouldDropBlockedSender', () => {
  it('이번 세션에 받은 서버 목록에 있으면 묻지 않고 버린다', async () => {
    useBlockedUsersStore.getState().hydrate(ME);
    useBlockedUsersStore.getState().replaceAll([{ username: PEER }]);

    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(true);
    await expect(shouldDropBlockedSender('U_PEER')).resolves.toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it('차단하지 않은 사람은 묻지 않고 버리지 않는다', async () => {
    savedOnly([PEER]);
    await expect(shouldDropBlockedSender('u_other')).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('이 기기에서 이번 세션에 차단했으면 서버 목록 전이라도 확실하다', async () => {
    savedOnly([]);
    useBlockedUsersStore.getState().add(PEER);

    expect(blockStateFor(PEER)).toBe(BLOCK_STATE.confirmed);
    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it('저장분만 차단 — 서버 목록을 받아 보고 여전히 차단이면 버린다', async () => {
    savedOnly([PEER]);
    serverAnswers([PEER]);

    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      '/blocks',
      expect.objectContaining({ timeoutMs: BLOCKS_RECHECK_TIMEOUT_MS }),
    );
    // 받은 목록은 같은 캐시 · 동기 사본에 남는다 — 이제 확실하다.
    expect(queryClient.getQueryData(friendsKeys.blocks())).toEqual([blocked(PEER)]);
    expect(blockStateFor(PEER)).toBe(BLOCK_STATE.confirmed);
  });

  it('저장분만 차단 — 서버가 아니라고 하면(다른 기기에서 해제) 버리지 않는다', async () => {
    savedOnly([PEER]);
    serverAnswers([]);

    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(false);
    expect(blockStateFor(PEER)).toBe(BLOCK_STATE.none);
    expect(useBlockedUsersStore.getState().loaded).toBe(true);
  });

  it('저장분만 차단 — 서버 목록을 못 받으면(오프라인 · 옛 서버 404) 버리지 않는다', async () => {
    savedOnly([PEER]);
    serverAnswers(new ApiRequestError(404, 'Not Found'));

    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(false);
    // 모르는 채로 남는다 — 저장분은 그대로, 서버 목록은 아직.
    expect(blockStateFor(PEER)).toBe(BLOCK_STATE.saved);
  });

  it('저장분만 차단 — 서버가 답하지 않으면 5초 뒤 버리지 않는 쪽으로 끝난다', async () => {
    jest.useFakeTimers();
    savedOnly([PEER]);
    serverAnswers('hang');

    let settled: boolean | null = null;
    void shouldDropBlockedSender(PEER).then((drop) => {
      settled = drop;
    });
    await jest.advanceTimersByTimeAsync(BLOCKS_RECHECK_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(false);
  });

  it('이미 나가 있는(시간 제한 없는) 요청에 합류해도 시간 안에 끝난다', async () => {
    savedOnly([PEER]);
    // 앱 셸의 useBlocks 가 먼저 물었는데 망이 반쯤 끊겨 돌아오지 않는다.
    // (테스트 끝의 clear 가 이 요청을 취소한다 — 그 거절은 삼킨다.)
    queryClient
      .fetchQuery({
        queryKey: friendsKeys.blocks(),
        queryFn: () => new Promise<never>(() => undefined),
      })
      .catch(() => undefined);

    await expect(shouldDropBlockedSender(PEER, 20)).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it('다시 받기에 실패하면 한동안은 묻지 않고 바로 저장한다 — 메시지마다 5초씩 멈추지 않는다', async () => {
    savedOnly([PEER]);
    serverAnswers(new ApiRequestError(500, 'down'));
    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(1);

    // 쉬는 동안의 다음 메시지는 서버에 묻지 않는다.
    serverAnswers([PEER]);
    await expect(shouldDropBlockedSender(PEER)).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(1);

    // 쉬는 시간이 지나면 다시 묻는다 — 이번엔 서버가 여전히 차단이라고 하니 버린다.
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + BLOCKS_RECHECK_BACKOFF_MS + 1);
    try {
      await expect(shouldDropBlockedSender(PEER)).resolves.toBe(true);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('같은 순간의 메시지들은 한 요청을 같이 기다린다', async () => {
    savedOnly([PEER]);
    serverAnswers([PEER]);
    await expect(
      Promise.all([shouldDropBlockedSender(PEER), shouldDropBlockedSender(PEER)]),
    ).resolves.toEqual([true, true]);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
