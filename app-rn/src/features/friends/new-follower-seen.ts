import { useEffect } from 'react';
import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';

import { useFriendRequests } from '@/api/hooks/useFriends';
import type { FriendRequest } from '@/api/schemas/friends';
import { createRecentIdStore, pushRecentId } from '@/lib/recent-ids';
import { useAuthStore } from '@/store/auth-store';

import { countPendingRequests, countUnseenFollowers } from './follow-model';
import {
  EMPTY_ROW_MARKS,
  existingRowMark,
  existingRowMarkId,
  reconcileRowMarks,
  requestRowKey,
  toRowMarks,
  type RequestRowRef,
  type RowMarks,
} from './request-row-marks';

/**
 * 이미 본 "나를 추가한 사람" — 친구 탭 배지에서 빼는 받은 줄 (2026-10-27).
 *
 * 공개 계정을 누가 추가하면 승인할 일이 없어 요청이 아니다. 그래도 누가 나를 추가했는지는 알아야
 * 하므로 배지에 **처음 한 번만** 센다 — 요청 화면을 열면 그때 화면에 있던 사람을 "봤다" 로 적고
 * 배지에서 뺀다. `contact-request-seen` 과 같은 틀(MMKV · 계정마다 따로)이다.
 *
 * 이미 알던 사람이 승인 대기로 다시 오는 경우도 여기 적는다 — 내가 친구 삭제한 사람(상대의 줄은
 * 남는다), 비공개로 바꿀 때 있던 나를 추가한 사람. 그 사람들은 받은 요청 화면에는 남지만 Contact
 * Request 모달(`use-contact-request-prompt`)과 배지가 새 요청으로 다시 알리지 않는다.
 *
 * ⚠️ 표시는 id 가 아니라 **그 줄**(id + 만든 시각)에 단다(`request-row-marks`). id 는 두 사람마다
 * 고정이라, 예전처럼 id 에 달면 거절 · 삭제 · 상대의 추가 취소 뒤 같은 사람이 다시 보낸 진짜 새
 * 요청이 모달도 배지도 없이 묻혔다. 받은 목록이 새로 올 때마다 표시를 그 목록에 맞춘다 — 같은
 * id 가 새 시각으로 보이면(줄이 지워지고 다시 만들어졌다) 예전 줄의 표시는 지운다.
 *
 * 저장 개수에는 상한이 있다(`NEW_FOLLOWER_SEEN_LIMIT`). 넘치면 뒤부터 빠지므로, 화면이 본 줄은 다시
 * 볼 때마다 맨 앞으로 올리고(`markSeen`) 목록을 맞출 때는 지금 목록에 있는 줄의 표시를 앞에 모은다
 * (`reconcileRowMarks`). 그래서 빠지는 것은 서로 추가로 숨은 줄 · 이미 없는 줄의 표시부터다.
 *
 * 배지(친구 탭 헤더 · 하단 탭)는 요청 화면이 적는 순간 바로 줄어야 해서 RAM 사본(zustand)을 같이
 * 둔다. 로그아웃하면 RAM 사본을 비우고(`sign-out-cleanup`), 다른 계정이 로그인할 때(전체 삭제)는
 * 저장분까지 지운다.
 */
const MMKV_ID = 'binu.new-follower';
/**
 * 저장하는 표시 수의 상한 — 넘치면 뒤(목록에 없는 줄 · 오래 안 본 줄)부터 빠진다.
 *
 * 2026-10-29 리뷰: 500 이었을 때는 나를 추가한 사람이 500명을 넘는 계정이 비공개로 바꾸면 500명만
 * 적히고 나머지가 새 요청처럼 Contact Request 모달로 줄줄이 떴다. 빠진 표시의 사람은 배지 · 모달로
 * 다시 뜨므로 넉넉히 잡는다(표시 하나는 수십 바이트라 5000개여도 수백 KB 다).
 */
export const NEW_FOLLOWER_SEEN_LIMIT = 5000;

function storeFor(username: string) {
  return createRecentIdStore({
    mmkvId: MMKV_ID,
    key: `new-follower.seen.${username}`,
    limit: NEW_FOLLOWER_SEEN_LIMIT,
  });
}

interface NewFollowerSeenState {
  /** 아래 `seen` 이 누구 것인가. 다른 계정이면 아직 안 읽은 것이다. */
  account: string | null;
  seen: RowMarks;
  hydrate(username: string): void;
  /**
   * 목록에서 본 줄을 적는다 — `requestRowKey` 로 만든 값. 그 줄에만 붙는다. 이미 적힌 줄도 맨 앞으로
   * 올린다 — 지금 화면에 있는 사람의 표시가 상한에 밀려 빠지지 않게. 바뀐 게 없으면 쓰지 않는다.
   */
  markSeen(username: string, rowKeys: readonly string[]): void;
  /**
   * 아직 받은 목록에 없는 줄을 미리 적는다 — 친구 삭제 직후 남는 상대 줄(서로 추가인 동안은 목록에서
   * 빠져 있다). **지금 이미 있는** 그 id 의 줄만 가리키고, 목록에 처음 보이면 그 줄 표시로 바뀐다.
   */
  markExisting(username: string, requestId: string, at?: number): void;
  /** 받은 목록을 새로 받았다 — 표시를 줄에 맞춘다(`reconcileRowMarks`). 바뀐 게 없으면 쓰지 않는다. */
  reconcile(username: string, received: readonly FriendRequest[]): void;
  reset(): void;
}

export const useNewFollowerSeenStore = create<NewFollowerSeenState>((set, get) => {
  /** 저장분을 바꿔 쓰고 RAM 사본도 맞춘다. */
  const write = (username: string, entries: string[]) => {
    storeFor(username).save(entries);
    set({ account: username, seen: toRowMarks(entries) });
  };
  return {
    account: null,
    seen: EMPTY_ROW_MARKS,
    hydrate: (username) => {
      if (username === '' || get().account === username) return;
      set({ account: username, seen: toRowMarks(storeFor(username).load()) });
    },
    markSeen: (username, rowKeys) => {
      if (username === '' || rowKeys.length === 0) return;
      get().hydrate(username);
      // 읽은 뒤에는 RAM 사본이 저장분과 같다(`write` 가 둘을 같이 바꾼다).
      const current = get().seen.entries;
      const next = moveToFront(current, rowKeys, NEW_FOLLOWER_SEEN_LIMIT);
      if (next.length === current.length && next.every((entry, i) => entry === current[i])) return;
      write(username, next);
    },
    markExisting: (username, requestId, at = Date.now()) => {
      if (username === '' || requestId === '') return;
      get().hydrate(username);
      // 같은 id 의 예전 미리 단 표시는 새 것으로 바꾼다 — 더 늦은 시각이 그 줄을 똑같이 가리킨다.
      const entries = storeFor(username)
        .load()
        .filter((entry) => existingRowMarkId(entry) !== requestId);
      write(
        username,
        pushRecentId(entries, existingRowMark(requestId, at), NEW_FOLLOWER_SEEN_LIMIT),
      );
    },
    reconcile: (username, received) => {
      if (username === '') return;
      get().hydrate(username);
      const next = reconcileRowMarks(get().seen.entries, received);
      if (next !== null) write(username, next);
    },
    reset: () => set({ account: null, seen: EMPTY_ROW_MARKS }),
  };
});

/** `keys` 를 주어진 순서대로 맨 앞에 두고(중복은 하나만) 나머지는 원래 순서로 뒤에 — 상한에서 자른다. */
function moveToFront(entries: readonly string[], keys: readonly string[], limit: number): string[] {
  const front = [...new Set(keys)];
  const moved = new Set(front);
  return [...front, ...entries.filter((entry) => !moved.has(entry))].slice(0, limit);
}

/** 전체 삭제(다른 계정 로그인) — 이 기기의 모든 계정 기록을 지운다. */
export function clearAllNewFollowerSeen(): void {
  createMMKV({ id: MMKV_ID }).clearAll();
  useNewFollowerSeenStore.getState().reset();
}

/**
 * 이 계정의 "이미 본" 표시 — 아직 못 읽었으면 null. 받은 목록이 새로 올 때마다 표시를 그 목록에
 * 맞춘다: 지워진 줄의 표시는 지우고, 미리 단 표시는 줄이 처음 보이면 그 줄에 묶는다. 그래서 같은
 * 사람이 나중에 다시 보낸 요청은 새 줄로 센다. 정리는 지금 목록의 결과를 바꾸지 않는다.
 *
 * 받은 목록은 계정마다 따로다 — 로그아웃 정리(`sign-out-cleanup`)가 쿼리 캐시를 비우므로 다른 계정의
 * 목록으로 이 계정의 표시를 정리하지 않는다.
 */
export function useNewFollowerSeen(
  received: readonly FriendRequest[] | undefined,
): RowMarks | null {
  const username = useAuthStore((state) => state.username);
  const seen = useNewFollowerSeenStore((state) => (state.account === username ? state.seen : null));
  useEffect(() => {
    if (username) useNewFollowerSeenStore.getState().hydrate(username);
  }, [username]);
  // **새 목록이 올 때만** 맞춘다 — 표시가 적힐 때마다 지금 목록에 맞추면, 그 목록보다 나중에 본
  // 줄(지금 목록엔 아직 없는 줄)의 표시를 지워 버릴 수 있다.
  useEffect(() => {
    if (username && received !== undefined) {
      useNewFollowerSeenStore.getState().reconcile(username, received);
    }
  }, [username, received]);
  return seen;
}

/**
 * 친구 탭 배지 수 = 받은 요청(승인 대기) + 아직 안 본 나를 추가한 사람. 친구 탭 헤더와 하단 탭이
 * **같은 훅**을 써서 두 배지가 어긋나지 않는다. 옛 서버면 받은 줄이 전부 요청이라 예전 배지와 같다.
 *
 * 여기 적힌 줄이 승인 대기로 다시 오면(비공개로 바꿈 · 내가 친구 삭제) 새 요청이 아니라 세지
 * 않는다(`countPendingRequests`) — 비공개로 바꾸자마자 배지가 나를 추가한 사람 수만큼 튀지 않게.
 * 그 줄이 지워진 뒤 같은 사람이 다시 보낸 요청은 새 줄이라 센다.
 */
export function useFriendsBadgeCount(): number {
  const received = useFriendRequests().data;
  const seen = useNewFollowerSeen(received);
  return countPendingRequests(received, seen) + countUnseenFollowers(received, seen);
}

/**
 * 요청 화면에 뜬 "나를 추가한 사람" 을 봤다고 적는다 — 화면에 있는 동안 새로 온 사람도 같이.
 * 친구 탭 배지가 그만큼 바로 줄어든다.
 */
export function useMarkFollowersSeen(followers: readonly RequestRowRef[]): void {
  const username = useAuthStore((state) => state.username);
  const key = followers.map(requestRowKey).join('\n');
  useEffect(() => {
    if (!username || key === '') return;
    useNewFollowerSeenStore.getState().markSeen(username, key.split('\n'));
  }, [username, key]);
}
