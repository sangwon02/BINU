/**
 * username → 프로필 사진 주소 — 친구가 아닌 사람까지 앱 전체에서 같은 사진을 쓰게 한다.
 *
 * 예전엔 아바타를 친구 목록 캐시에서만 찾아서(`useAvatarResolver`), 친구가 아닌 단톡 멤버 ·
 * 대화 상대는 사진을 올려 둬도 늘 이니셜로 보였다. 서버는 이미 친구 여부와 상관없이
 * 프로필을 돌려주고(`GET /friends/{username}`), 사진 파일도 공개 경로(`/static`)다 —
 * 막혀 있던 건 앱 쪽 조회뿐이었다.
 *
 * - 이미 받은 목록(단톡 멤버 명부 등)이 실어 온 주소는 `remember` 로 넣는다.
 * - 모르는 사람은 `request` 가 서버에 **한 번만** 묻는다(같은 사람 동시 요청은 하나로,
 *   실패하면 1분 뒤에야 다시). 받아 둔 주소는 10분이 지나면 다음에 쓰일 때 새로 받는다 —
 *   상대가 사진을 바꾸면 그쯤 반영된다.
 *
 * ## 닉네임 · @고유번호도 함께 남긴다 (2026-10-27)
 *
 * 단톡방에서 친구가 아닌 멤버의 이름은 방 멤버 명부(`GET /conversations/{id}/members`)에서만
 * 찾았다. 명부는 **지금 남아 있는 멤버**뿐이라, 나간 · 내보내진 사람의 옛 메시지나 방을 연
 * 사이에 들어온 사람은 내부 아이디("u" + 12자)로 보였다. 같은 응답(명부 · 프로필 조회)이 이미
 * 닉네임을 싣고 오는데 사진 주소만 남기고 버리고 있었다 — 그래서 이름도 여기 남긴다
 * (`useRoomDisplayName` 의 마지막 폴백).
 *
 * 이름은 만료돼도 지우지 않는다 — 다시 받기 전까지는 옛 이름이 아이디보다 낫다.
 */

import { AppState } from 'react-native';
import { create } from 'zustand';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { friendProfileSchema } from '@/api/schemas/friends';

/** 받아 둔 주소를 이만큼 쓰고 나면 새로 받는다. */
const REFRESH_MS = 10 * 60_000;
/** 못 받았으면 이만큼 지나서 다시 묻는다. */
const RETRY_MS = 60_000;
/** 서버 username 모양 — 표시 이름(닉네임)으로 서버를 두드리지 않는다. */
const USERNAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 서버가 만든 내부 아이디 모양 — 'u' + 12자 소문자·숫자(server `generate_unique_username`).
 * 사람이 못 읽는 값이라, 이 모양일 때만 이름을 서버에 따로 묻는다. 2026-08 전환 전에 사용자가
 * 직접 정한 옛 아이디는 그 자체로 읽히므로 묻지 않는다.
 */
export const INTERNAL_USERNAME = /^u[a-z0-9]{12}$/;

interface AvatarEntry {
  /** 서버가 준 그대로의 주소(상대 경로일 수 있다) · 사진 없음이면 null. */
  url: string | null;
  /** 마지막으로 알게 된 닉네임. 모르면 없다. */
  nickname?: string;
  /** 마지막으로 알게 된 @고유번호(`@` 없이). 모르면 없다. */
  handle?: string;
  /** 이 시각이 지나면 다시 받는다. */
  expiresAt: number;
}

interface UserAvatarState {
  known: Record<string, AvatarEntry>;
  /**
   * 다른 응답이 실어 온 주소 · 이름을 넣는다(이미 같은 값이면 다시 그리지 않는다).
   * 이름 · 고유번호는 기존 값과 **합친다** — 주소만 실어 온 응답이 이미 아는 이름을 지우지 않는다.
   */
  remember(
    entries: readonly {
      username: string;
      profile_image_url?: string | null;
      nickname?: string | null;
      handle?: string | null;
    }[],
  ): void;
  /** 모르거나 오래된 사람이면 서버에 묻는다. 렌더 중에 불러도 된다(상태는 응답 뒤에 바뀐다). */
  request(username: string): void;
  /** 로그아웃 · 계정 전환 — 이전 계정 화면에서 모은 것을 다음 세션에 남기지 않는다. */
  reset(): void;
}

const inflight = new Set<string>();
/**
 * `reset` 할 때마다 올라간다. 그 전에 보낸 요청의 답은 버린다 — 로그아웃 직전에 보낸 조회가
 * 다음 계정 세션의 저장소에 들어오지 않게.
 */
let generation = 0;

/** 비어 있거나 공백뿐이면 "모름" 이다. */
function textOrUndefined(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export const useUserAvatarStore = create<UserAvatarState>((set, get) => ({
  known: {},
  remember: (entries) =>
    set((state) => {
      const now = Date.now();
      const expiresAt = now + REFRESH_MS;
      let next: Record<string, AvatarEntry> | null = null;
      for (const entry of entries) {
        const { username } = entry;
        const url = entry.profile_image_url ?? null;
        const current = (next ?? state.known)[username];
        const nickname = textOrUndefined(entry.nickname) ?? current?.nickname;
        const handle = textOrUndefined(entry.handle) ?? current?.handle;
        if (
          current !== undefined &&
          current.url === url &&
          current.nickname === nickname &&
          current.handle === handle &&
          current.expiresAt > now
        )
          continue;
        next ??= { ...state.known };
        next[username] = {
          url,
          ...(nickname !== undefined && { nickname }),
          ...(handle !== undefined && { handle }),
          expiresAt,
        };
      }
      return next === null ? state : { known: next };
    }),
  request: (username) => {
    if (!USERNAME.test(username) || inflight.has(username)) return;
    const entry = get().known[username];
    if (entry !== undefined && entry.expiresAt > Date.now()) return;
    const requestedIn = generation;
    inflight.add(username);
    void apiClient
      .request(endpoints.friendProfile(username), { schema: friendProfileSchema })
      .then((profile) => {
        if (requestedIn !== generation) return;
        get().remember([
          {
            username,
            profile_image_url: profile.profile_image_url,
            // 서버는 그 username 이 없으면 @고유번호로도 찾는다(`get_friend_profile`) — 다른
            // 사람이 걸렸을 수 있으니 이름은 username 이 정확히 같을 때만 이 키에 넣는다.
            // 사진은 예전처럼 넣는다.
            ...(profile.username === username && {
              nickname: profile.nickname,
              handle: profile.handle,
            }),
          },
        ]);
      })
      .catch(() => {
        if (requestedIn !== generation) return;
        // 없는 사람 · 네트워크 실패 — 이니셜로 두고 1분 뒤에 다시 묻는다. 이미 아는 이름은
        // 남긴다(실패했다고 이름이 아이디로 돌아가면 안 된다).
        set((state) => {
          const current = state.known[username];
          return {
            known: {
              ...state.known,
              [username]: {
                ...current,
                url: current?.url ?? null,
                expiresAt: Date.now() + RETRY_MS,
              },
            },
          };
        });
      })
      .finally(() => {
        if (requestedIn === generation) inflight.delete(username);
      });
  },
  reset: () => {
    generation += 1;
    inflight.clear();
    set({ known: {} });
  },
}));

/**
 * 마지막으로 알게 된 닉네임 — 모르면 null. 만료와 상관없이 돌려준다(옛 이름이 아이디보다
 * 낫다). 훅이 아니라 React 밖(알림 줄 핸들러 등)에서도 부를 수 있다.
 */
export function knownNickname(username: string): string | null {
  return useUserAvatarStore.getState().known[username]?.nickname ?? null;
}

/** 마지막으로 알게 된 @고유번호 — 모르면 null. {@link knownNickname} 과 같은 규칙. */
export function knownHandle(username: string): string | null {
  return useUserAvatarStore.getState().known[username]?.handle ?? null;
}

/**
 * 이름을 잠깐 기다린다 (2026-10-27) — 알면 바로, 모르면 서버에 묻고(`request`) 최대 `timeoutMs`
 * 기다린다. 끝내 모르면 null.
 *
 * 알림 줄(React 밖)용이다. 친구 · 방 명부 캐시에 없는 사람은 배너 · 위젯에 내부 아이디가 떴다.
 *
 * ⚠️ 기다리는 사이 앱이 뒤로 가면 **그 자리에서** 아는 이름(없으면 null)으로 끝낸다. 안드로이드는 뒤에
 * 있는 동안 JS 타이머를 멈춰서, 조회가 실패하면 기다림이 앱을 다시 열 때까지 끝나지 않아 알림이 늦거나
 * 빠졌다. 아이폰의 잠깐 'inactive'(제어 센터 등)에서는 타이머가 돌므로 끊지 않는다.
 */
export function awaitNickname(username: string, timeoutMs: number): Promise<string | null> {
  const known = knownNickname(username);
  if (known !== null) return Promise.resolve(known);
  useUserAvatarStore.getState().request(username);
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    let appState: { remove(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      appState?.remove();
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(knownNickname(username)), timeoutMs);
    unsubscribe = useUserAvatarStore.subscribe((state) => {
      const nickname = state.known[username]?.nickname;
      if (nickname !== undefined) finish(nickname);
    });
    appState = AppState.addEventListener('change', (next) => {
      if (next === 'background') finish(knownNickname(username));
    });
  });
}
