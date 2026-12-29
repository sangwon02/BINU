import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';

import { createRecentIdStore } from '@/lib/recent-ids';

/**
 * 내가 차단한 사람 — **동기로** 물어볼 수 있는 앱 전역 사본 (2026-10-27).
 *
 * 정본은 서버 `GET /blocks` 이고 화면은 그 쿼리(`useBlocks`)를 읽는다. 그런데 메시지 수신
 * 경로(WS 구독 · 봉투 복호 뒤)는 React 밖이라 쿼리를 기다릴 수 없다 — 차단 직전에 서버 대기열에
 * 들어가 있던 1:1 봉투를 거기서 "이 사람은 차단했다" 로 걸러야 한다. 그 자리가 이 스토어를 읽는다.
 *
 * 채우는 곳:
 *   - `useBlocks` 의 응답 — 목록을 받을 때마다 통째로 갈아 끼운다(`replaceAll`).
 *   - 차단 · 차단 해제 성공 — 목록을 다시 받기 전에 바로 반영한다(`add` · `remove`).
 * 앱이 켜져 있는 동안 목록은 `useBlockedUsersSync`(앱 셸) 가 받아 둔다.
 *
 * **계정마다 MMKV 에 사본을 둔다**(`new-follower-seen` 과 같은 틀). 앱을 새로 켜면 메시지 소켓은
 * 로컬 키만 있으면 바로 열려 서버 대기열을 쏟아 내는데, 서버 목록은 `/me` → `/blocks` 두 번 왕복
 * 뒤에야 온다 — RAM 만 두면 그 사이 도착한 차단한 사람의 봉투가 걸러지지 않고 저장 · 알림 · ACK
 * 된다. 그래서 계정을 알게 되는 순간(`hydrate` — 메시지 구독이 소켓을 열기 직전, 앱 셸) 저장분을
 * **동기로** 읽어 두고, 서버 목록이 오면 그걸로 갈아 끼운다. 바뀔 때마다 저장분도 같이 고친다.
 * 비밀이 아니다(서버 username 뿐). 로그아웃은 RAM 사본만 비우고(`sign-out-cleanup`) — 같은 계정이
 * 다시 로그인하면 이어 쓴다 — 다른 계정이 로그인할 때(전체 삭제)는 저장분까지 지운다. RAM 을
 * 안 비우면 다음 계정이 이전 계정의 차단 목록으로 메시지를 버린다.
 *
 * **저장분은 낡았을 수 있다**(2026-10-29) — 로그아웃은 RAM 만 비우므로, 그 사이 다른 기기에서
 * 차단을 풀었어도 이 기기 저장분에는 그 사람이 남는다. 그래서 "차단했다" 를 둘로 나눈다
 * ({@link BLOCK_STATE}): 이번 세션에 서버 목록을 받았거나(`loaded`) 이번 세션에 이 기기에서 차단한
 * 사람은 **확실**(`confirmed`), 저장분만 그렇다고 하면 **저장분뿐**(`saved`). 되돌릴 수 없는 일 —
 * 메시지를 버리고 ACK 하기 — 은 확실할 때만 한다. 서버 목록을 받은 뒤에는 서버가 이긴다.
 *
 * 비교는 소문자로 한다(서버 username 은 소문자지만, 들어오는 값이 어디서 왔는지 모른다).
 */
interface BlockedUsersState {
  /** 아래 목록이 누구 것인가 — 저장분을 읽은 계정. null 이면 아직 안 읽었다(저장도 안 한다). */
  account: string | null;
  /** 차단한 사람의 username(소문자). */
  usernames: ReadonlySet<string>;
  /** 서버 목록을 한 번이라도 받았는가 — 받기 전의 빈 집합은 "아무도 안 막았다" 가 아니다. */
  loaded: boolean;
  /**
   * 이번 세션에 이 기기에서 차단한 사람(소문자) — 서버 목록을 받기 전에도 확실하다(서버가 방금
   * 차단을 받아들였다). 저장분에서 온 이름과 가르려고 따로 든다.
   */
  blockedThisSession: ReadonlySet<string>;
  /** 이 계정의 저장분을 RAM 에 올린다(동기). 같은 계정이면 아무것도 안 한다. */
  hydrate(account: string): void;
  replaceAll(users: readonly { username: string }[]): void;
  add(username: string): void;
  remove(username: string): void;
  reset(): void;
}

const EMPTY: ReadonlySet<string> = new Set();
const MMKV_ID = 'binu.blocked-users';
/** 차단을 이보다 많이 할 일은 없다 — 넘치면 오래된 차단부터 저장분에서 빠진다(서버 목록이 채운다). */
const SAVED_LIMIT = 1000;

function savedFor(account: string) {
  return createRecentIdStore({
    mmkvId: MMKV_ID,
    key: `blocked-users.${account}`,
    limit: SAVED_LIMIT,
  });
}

/** 저장분도 같이 고친다 — 계정을 아직 모르면(hydrate 전) RAM 만. */
function persist(account: string | null, usernames: ReadonlySet<string>): void {
  if (account !== null) savedFor(account).save([...usernames]);
}

function normalize(username: string): string {
  return username.trim().toLowerCase();
}

export const useBlockedUsersStore = create<BlockedUsersState>((set, get) => ({
  account: null,
  usernames: EMPTY,
  loaded: false,
  blockedThisSession: EMPTY,
  hydrate: (account) => {
    const state = get();
    if (account === '' || state.account === account) return;
    // 계정을 알기 전에 서버 목록을 이미 받았다면(드문 순서) 그게 더 새롭다 — 저장분으로 덮지 않고
    // 그 목록을 이 계정 것으로 저장한다.
    if (state.account === null && state.loaded) {
      set({ account });
      persist(account, state.usernames);
      return;
    }
    set({
      account,
      usernames: new Set(savedFor(account).load()),
      loaded: false,
      blockedThisSession: EMPTY,
    });
  },
  replaceAll: (users) => {
    const usernames = new Set(users.map((u) => normalize(u.username)));
    set({ usernames, loaded: true });
    persist(get().account, usernames);
  },
  add: (username) => {
    const state = get();
    const key = normalize(username);
    if (key === '') return;
    // 저장분에 이미 있어도 "이번 세션에 차단함" 은 남긴다 — 이제 확실하다.
    const blockedThisSession = state.blockedThisSession.has(key)
      ? state.blockedThisSession
      : new Set([...state.blockedThisSession, key]);
    if (state.usernames.has(key)) {
      if (blockedThisSession !== state.blockedThisSession) set({ blockedThisSession });
      return;
    }
    // 최근 차단이 먼저 — 저장분이 넘칠 때 오래된 것부터 빠지게(서버 목록 순서와 같다).
    const usernames = new Set([key, ...state.usernames]);
    set({ usernames, blockedThisSession });
    persist(state.account, usernames);
  },
  remove: (username) => {
    const state = get();
    const key = normalize(username);
    if (!state.usernames.has(key)) return;
    const usernames = new Set(state.usernames);
    usernames.delete(key);
    const blockedThisSession = new Set(state.blockedThisSession);
    blockedThisSession.delete(key);
    set({ usernames, blockedThisSession });
    persist(state.account, usernames);
  },
  // RAM 사본만 — 저장분은 같은 계정이 다시 로그인하면 이어 쓴다.
  reset: () => set({ account: null, usernames: EMPTY, loaded: false, blockedThisSession: EMPTY }),
}));

/** 전체 삭제(다른 계정 로그인) — 이 기기의 모든 계정 저장분까지 지운다. */
export function clearAllBlockedUsers(): void {
  createMMKV({ id: MMKV_ID }).clearAll();
  useBlockedUsersStore.getState().reset();
}

/** React 밖(메시지 수신 경로 등)에서 — 지금 이 사람을 차단해 두었는가. */
export function isBlockedUser(username: string | null | undefined): boolean {
  if (!username) return false;
  return useBlockedUsersStore.getState().usernames.has(normalize(username));
}

/** 컴포넌트용 — 차단 목록이 바뀌면 다시 그려진다. */
export function useIsBlockedUser(username: string | null | undefined): boolean {
  return useBlockedUsersStore((state) =>
    username ? state.usernames.has(normalize(username)) : false,
  );
}

/**
 * 한 사람의 차단 상태 (2026-10-29).
 *   - `none` — 차단하지 않았다(아는 한).
 *   - `saved` — **저장분만** 차단이라고 한다. 이번 세션에 서버 목록을 아직 못 받았고, 이 기기에서
 *     방금 차단한 것도 아니다. 다른 기기에서 풀었을 수 있다 — 되돌릴 수 없는 일의 근거로 쓰지 않는다.
 *   - `confirmed` — 확실히 차단했다(이번 세션에 받은 서버 목록 · 그 뒤 이 기기의 차단에 들어 있다).
 */
export const BLOCK_STATE = {
  none: 'none',
  saved: 'saved',
  confirmed: 'confirmed',
} as const;
export type BlockState = (typeof BLOCK_STATE)[keyof typeof BLOCK_STATE];

function blockStateOf(state: BlockedUsersState, username: string | null | undefined): BlockState {
  if (!username) return BLOCK_STATE.none;
  const key = normalize(username);
  if (!state.usernames.has(key)) return BLOCK_STATE.none;
  return state.loaded || state.blockedThisSession.has(key)
    ? BLOCK_STATE.confirmed
    : BLOCK_STATE.saved;
}

/** React 밖(메시지 수신 경로 등)에서 — 이 사람의 차단 상태({@link BLOCK_STATE}). */
export function blockStateFor(username: string | null | undefined): BlockState {
  return blockStateOf(useBlockedUsersStore.getState(), username);
}

/** 컴포넌트용 — 이 사람의 차단 상태({@link BLOCK_STATE}). 목록 · 서버 목록 도착에 다시 그려진다. */
export function useBlockState(username: string | null | undefined): BlockState {
  return useBlockedUsersStore((state) => blockStateOf(state, username));
}
