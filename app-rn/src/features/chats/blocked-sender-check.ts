import { blocksQuery } from '@/api/hooks/useFriends';
import {
  BLOCK_STATE,
  blockStateFor,
  isBlockedUser,
  useBlockedUsersStore,
} from '@/features/friends/blocked-users-store';
import { queryClient } from '@/lib/query-client';

/**
 * 저장분만 차단이라고 하는 사람의 메시지가 왔을 때 서버 차단 목록을 다시 받아 보는 시간 (2026-10-29).
 * 그동안 수신 대기열이 멈추므로 짧게 둔다 — 넘기면 버리지 않고 저장한다.
 */
export const BLOCKS_RECHECK_TIMEOUT_MS = 5_000;

/**
 * 다시 받기에 실패(실패 · 시간 초과)한 뒤 이만큼은 다시 묻지 않고 곧바로 저장으로 끝낸다 (2026-10-29).
 * 요청이 매달린 동안 그 사람 메시지마다 {@link BLOCKS_RECHECK_TIMEOUT_MS} 씩 1:1 수신 대기열 전체가
 * 멈추지 않게 한다.
 */
export const BLOCKS_RECHECK_BACKOFF_MS = 60_000;

/** 나가 있는 다시 받기 — 같은 순간의 메시지들은 한 요청을 같이 기다린다. */
let inflightRecheck: Promise<{ username: string }[] | null> | null = null;
/** 마지막으로 다시 받기에 실패한 시각(ms). */
let lastRecheckFailedAt = Number.NEGATIVE_INFINITY;

/** 테스트 사이에 다시 받기 상태(나가 있는 요청 · 실패 뒤 쉬는 시간)를 비운다. */
export function __resetBlocksRecheckForTest(): void {
  inflightRecheck = null;
  lastRecheckFailedAt = Number.NEGATIVE_INFINITY;
}

/**
 * 이 1:1 메시지를 "내가 차단한 사람" 이라 저장 없이 버리고 ACK 해도 되는가 (2026-10-29).
 *
 * 버리면 되돌릴 수 없다(서버 큐에서도 지워진다). 그래서 **확실할 때만** 버린다
 * (`blocked-users-store` 의 {@link BLOCK_STATE}):
 *   - 확실히 차단(이번 세션에 받은 서버 목록 · 이 기기에서 방금 차단) → 버린다.
 *   - 저장분만 차단 — 로그아웃 뒤 남은 계정별 저장분이라, 그 사이 다른 기기에서 풀고 다시 친구가
 *     됐을 수 있다. 서버 목록을 지금 한 번 받아 보고(최대 {@link BLOCKS_RECHECK_TIMEOUT_MS}) 그
 *     목록으로 다시 판정한다. 받지 못하면(오프라인 · 시간 초과 · 옛 서버 404) **저장한다** —
 *     모르는 채로 버리는 것보다 차단한 사람의 메시지 한 통이 남는 편이 낫다. NO-ACK 로 미루지
 *     않는다 — 이미 복호한 봉투라 다시 받아도 같은 세션으로는 다시 못 푼다.
 *   - 차단 아님 → 버리지 않는다.
 *
 * 받은 목록은 같은 캐시(`['friends','blocks']`)에 남고 동기 사본도 그걸로 갈아 끼운다 — 이후 메시지는
 * 확실한 판정으로 바로 끝난다.
 */
export async function shouldDropBlockedSender(
  senderId: string,
  timeoutMs: number = BLOCKS_RECHECK_TIMEOUT_MS,
): Promise<boolean> {
  const state = blockStateFor(senderId);
  if (state === BLOCK_STATE.confirmed) return true;
  if (state === BLOCK_STATE.none) return false;
  const fresh = await recheckBlocks(timeoutMs);
  if (fresh !== null) useBlockedUsersStore.getState().replaceAll(fresh);
  // 받지 못했어도 그 사이 다른 길(앱 셸의 `useBlocks`)이 서버 목록을 받았으면 그걸로 판정한다.
  if (!useBlockedUsersStore.getState().loaded) return false;
  return isBlockedUser(senderId);
}

/**
 * 서버 차단 목록을 다시 받는다 — 나가 있는 요청에 합류하고, 최근에 실패했으면 묻지 않고 null.
 */
async function recheckBlocks(timeoutMs: number): Promise<{ username: string }[] | null> {
  if (Date.now() - lastRecheckFailedAt < BLOCKS_RECHECK_BACKOFF_MS) return null;
  if (inflightRecheck === null) {
    inflightRecheck = fetchBlocksWithin(timeoutMs).finally(() => {
      inflightRecheck = null;
    });
  }
  const fresh = await inflightRecheck;
  if (fresh === null) lastRecheckFailedAt = Date.now();
  return fresh;
}

/**
 * 서버 차단 목록을 새로 받는다 — `timeoutMs` 안에 못 받으면 null. 이미 나가 있는 요청(앱 셸의
 * `useBlocks`)이 있으면 거기에 합류하는데, 그 요청은 시간 제한이 없을 수 있어 경주로도 끊는다.
 */
async function fetchBlocksWithin(timeoutMs: number): Promise<{ username: string }[] | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const fetched = queryClient
    .fetchQuery({ ...blocksQuery(timeoutMs), staleTime: 0, retry: false })
    .then(
      (list) => list,
      () => null,
    );
  try {
    return await Promise.race([fetched, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
