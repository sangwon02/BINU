import { AppState } from 'react-native';
import { create } from 'zustand';
import type { StoreApi, UseBoundStore } from 'zustand';

import {
  SESSION_SUPERSEDED_DETAIL,
  TOKEN_EXPIRED_DETAIL,
  setAccountGoneHandler,
  setAuthTokenGetter,
  setUnauthorizedHandler,
} from '@/api/client';
import {
  showAccountGoneNotice,
  showSessionExpiredNotice,
  showSessionSupersededNotice,
} from '@/features/auth/forced-logout-notice';

/**
 * signOut · 시점 · 앱 전역 · 크립토 · 세션 · 소켓 · SecureStore · 정리 콜백.
 * `_layout.tsx` 부팅 시 · `wireSignOutCleanup(runSignOutCleanup)` 로 · 주입.
 * 미주입 시 · noop (테스트 · 인증 게이팅 · 그 자체 · 검증 등에서 · 편의).
 *
 * auth.ts · 가 · module/crypto/db 계층 · 을 · 직접 · import · 하면 · 순환 · 위험 · 있어 ·
 * 콜백 · 주입 · 패턴 · 유지.
 */
let signOutCleanup: () => Promise<void> = async () => {};

/**
 * `signOut()` · 호출 · 시 · session storage · clear · 하기 · 전에 · 실행할 · 정리 · 콜백 ·
 * 주입. 여러 번 호출 · 마지막 · 값으로 · 덮어씀. `wireAuthClient` 와 · 동일 · 규율.
 */
export function wireSignOutCleanup(fn: () => Promise<void>): void {
  signOutCleanup = fn;
}

/**
 * 이 기기의 로컬 데이터 **전체 삭제** 콜백 — 다른 계정이 로그인할 때 · 서버에 계정이 없을
 * 때만 돈다 (2026-10-20). 일반 로그아웃(`signOutCleanup`)은 대화 · 키를 남겨 같은 계정이
 * 다시 로그인하면 그대로 쓴다. `_layout.tsx` 가 `wireLocalDataWipe(runLocalDataWipe)` 로
 * 주입한다. 미주입 시 noop.
 */
type LocalDataWipe = (options?: { keepPendingShares?: boolean }) => Promise<void>;
let localDataWipe: LocalDataWipe = async () => {};

export function wireLocalDataWipe(fn: LocalDataWipe): void {
  localDataWipe = fn;
}

/**
 * 다른 계정으로 로그인할 때만 전체 삭제(`localDataWipe`) 다음에 추가로 돌리는 정리. 같은
 * 계정의 재로그인에서는 돌지 않는다. `_layout.tsx` 가 `wireAccountSwitchCleanup(runAccountSwitchCleanup)`
 * 로 주입한다. 미주입 시 noop.
 */
let accountSwitchCleanup: () => Promise<void> = async () => {};

export function wireAccountSwitchCleanup(fn: () => Promise<void>): void {
  accountSwitchCleanup = fn;
}

/**
 * Auth session store, ported from the legacy `RemoteAuthRepository` /
 * `AuthSessionState`. The bearer token is sensitive and is persisted through an
 * injectable `SessionStorage` port (expo-secure-store in the app; an in-memory
 * fake in tests) — never to AsyncStorage/MMKV in plaintext (CLAUDE.md §5).
 */

export const AUTH_STATUS = {
  unauthenticated: 'unauthenticated',
  authenticating: 'authenticating',
  authenticated: 'authenticated',
} as const;
export type AuthStatus = (typeof AUTH_STATUS)[keyof typeof AUTH_STATUS];

export interface PersistedSession {
  token: string;
  username: string;
  nickname: string;
  /** 프로필 handle(@username). 서버가 항상 채워 주지만 legacy 세션에는 빠져 있을 수 있어 optional. */
  handle?: string;
}

/** Durable, secure store for the session. */
export interface SessionStorage {
  load(): Promise<PersistedSession | null>;
  save(session: PersistedSession): Promise<void>;
  clear(): Promise<void>;
}

/**
 * 이 기기의 로컬 데이터(대화 DB · 키 · 방별 설정)가 **어느 계정의 것인지** 기록한다.
 *
 * 세션과 달리 로그아웃해도 지우지 않는다 — 다음 로그인이 같은 계정인지 비교하는 기준이라
 * 로그아웃 뒤에도 남아 있어야 한다. 값이 없으면(이 기록이 생기기 전 버전에서 올라온
 * 설치 등) 주인을 모르는 것으로 본다.
 */
export interface LocalDataOwnerStorage {
  load(): Promise<string | null>;
  save(username: string): Promise<void>;
}

/** 서버는 아이디를 대소문자 구분 없이 조회한다 — 같은 계정 판정도 그 규칙을 따른다. */
function isSameAccount(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

export interface AuthState {
  status: AuthStatus;
  username: string;
  nickname: string;
  /** 프로필 handle(@username). 서버 응답 기준 최신값. legacy 세션은 '' 로 시작. */
  handle: string;
  token: string | null;
  error: string | null;
  /** True once initial storage hydration has completed (gates the first redirect). */
  hydrated: boolean;
  /**
   * `signOut()` 이 정리를 도는 동안 true — **아이디와 토큰은 아직 이전 계정의 것**이다.
   *
   * 정리(크립토 reset 포함)를 먼저 하고 세션을 나중에 지우는 순서라, reset 이 되는 순간
   * 크립토 부트스트랩이 다시 도는데 그때는 토큰이 아직 살아 있다. 그 부트스트랩이
   * 이전 계정을 서버에 다시 등록하고, 그 재시도 클로저가 남은 채 다른 계정으로
   * 로그인하면 새 계정은 영영 등록되지 않는다(2026-09-16 리뷰). 부트스트랩은 이 값이
   * true 인 동안 기다렸다가, 세션이 완전히 비워진 뒤(같은 set 에서 false 로 내려간다)
   * 다시 평가한다.
   */
  signingOut: boolean;

  beginAuth(username: string, nickname: string): void;
  authenticated(session: PersistedSession): Promise<void>;
  /**
   * 이 계정으로 로그인하면 이 기기에 있는 **다른 계정의** 대화를 지우게 되는가 (2026-10-23).
   * 로그인 화면이 세션을 열기 전에 물어볼지 정하는 데 쓴다. 주인 기록이 없으면(처음 설치 등)
   * 지울 대화가 없다고 보고 false.
   */
  isAccountSwitch(username: string): Promise<boolean>;
  failed(username: string, nickname: string, error: string): Promise<void>;
  /**
   * 회원가입 성공 후 **바로 로그인시키지 않고** 로그인 화면으로 보내는 경우에 쓴다.
   * `failed` 는 에러를 남겨 화면에 빨간 문구가 뜨므로 부적절하고, `authenticated` 는
   * 앱으로 들어가 버린다. 여기서는 에러 없이 상태만 미인증으로 되돌린다(만들어진
   * 세션이 없으니 storage 는 건드리지 않는다). 아이디는 남겨 로그인 화면이 그대로
   * 이어 쓸 수 있게 한다.
   */
  registeredAwaitingLogin(username: string): void;
  hydrate(): Promise<void>;
  /**
   * 세션을 지우고 미인증으로 되돌린다.
   *
   * @param reason 로그인 화면에 띄울 사유. 사용자가 직접 누른 로그아웃은 비워 두고,
   *   서버가 세션을 끊어 **쫓겨난** 경우(단일 세션 정책 등)에만 문구를 준다 — 아무
   *   설명 없이 로그인 화면으로 튕기면 사용자는 앱이 고장 난 줄로 읽는다.
   */
  /**
   * 로그아웃. 대화 · 키는 남긴다 — `wipeLocalData` 면 이 기기의 로컬 데이터를 전부 지운다
   * (서버에 계정이 없을 때).
   */
  signOut(reason?: string | null, options?: { wipeLocalData?: boolean }): Promise<void>;
  getToken(): string | null;
  /**
   * 같은 로그인의 새 토큰으로 바꿔 끼운다 — 토큰 갱신(`features/auth/session-refresh.ts`) 전용.
   *
   * 로그인 상태이고, 지금 토큰이 `prev` 이고, 로그아웃 중이 아닐 때만 바꾼다. 갱신 요청이 도는
   * 사이 로그아웃했거나 다른 계정으로 바뀌었으면 그 응답은 버린다. 바꿨으면 true.
   *
   * 아이디 · 상태는 그대로이고 토큰 문자열만 바뀐다. 토큰을 deps 로 잡던 곳(DB 바인딩 · 크립토
   * 부트스트랩 · 서버 등록 · 소켓)은 "토큰이 있나" 나 "같은 로그인인가" 로 바꿔 두었으므로
   * 이 교체로 다시 돌지 않는다.
   */
  replaceToken(prev: string, next: string): Promise<boolean>;
  /**
   * 프로필 편집(닉네임/핸들 변경) 성공 시 호출 — 화면 상단의 이름/@handle 표시가 즉시
   * 반영되도록 하고, secure-store 도 최신 값으로 갱신한다.
   */
  updateProfile(patch: { nickname?: string; handle?: string }): Promise<void>;
}

export type AuthStore = UseBoundStore<StoreApi<AuthState>>;

/**
 * @param ownerStorage 로컬 데이터 주인 기록. 주면 다른 계정으로 로그인할 때 이전 계정의
 *   로컬 데이터를 먼저 정리한다(`authenticated` 주석). 안 주면 그 판정을 하지 않는다
 *   (기존 테스트용 store 들의 동작 유지).
 */
export function createAuthStore(
  storage: SessionStorage,
  ownerStorage?: LocalDataOwnerStorage,
): AuthStore {
  /**
   * 이 로그인 직전에 이전 계정의 로컬 데이터를 정리한다 — 주인 기록이 이번 계정과 다르거나
   * 없을 때만. 정리를 했으면 true.
   *
   * 로그아웃은 대화 · 키를 남긴다(2026-10-20 · 같은 계정이 다시 로그인하면 그대로 쓴다).
   * 그래서 **다른 계정이 로그인하는 이 순간**이 이전 계정 데이터를 지우는 자리다 — 지우지
   * 않으면 이전 계정의 대화가 새 계정 화면에 그대로 보인다. 같은 계정이면 건드리지 않는다.
   */
  async function wipeLocalDataIfAccountChanged(
    set: StoreApi<AuthState>['setState'],
    username: string,
  ): Promise<boolean> {
    if (!ownerStorage) return false;
    // 기록을 못 읽으면 주인을 모르는 것으로 본다 — 남기는 쪽보다 지우는 쪽이 안전하다.
    const owner = await ownerStorage.load().catch(() => null);
    const changed = !isSameAccount(owner, username);
    if (changed) {
      // 로그아웃과 같은 이유로 정리 중에는 크립토 부트스트랩을 세운다(`signingOut` 주석).
      set({ signingOut: true });
      try {
        await localDataWipe({ keepPendingShares: true });
      } catch (err) {
        console.warn('[auth] 계정 전환 정리 · unexpected throw · continuing login', err);
      }
      // 이전 계정의 그룹 서명키처럼, 같은 계정의 재로그인이라면 남겨야 하는 것들.
      try {
        await accountSwitchCleanup();
      } catch (err) {
        console.warn('[auth] 계정 전환 추가 정리 · unexpected throw · continuing login', err);
      }
    }
    // 세션보다 **먼저** 기록한다. 그 사이 앱이 죽으면 세션 없이 주인만 바뀐 상태로 남는데,
    // 이미 정리를 마쳤으므로 안전하다. 반대 순서면 정리 없이 새 계정 세션만 남을 수 있다.
    try {
      await ownerStorage.save(username);
    } catch (err) {
      // 다음 부팅의 `hydrate` 가 세션 기준으로 다시 맞춘다.
      console.warn('[auth] 로컬 데이터 주인 기록 실패', err);
    }
    return changed;
  }

  /**
   * 토큰 교체(`replaceToken`)가 로그아웃 · 다른 교체 · 프로필 저장(`updateProfile`)과 엇갈렸을 때
   * 저장소를 지금 메모리 상태에 맞춘다. 로그인 상태면 지금 세션을 다시 쓰고, 로그아웃(중)이면
   * 지운다. 로그인 진행 중이면 곧 그 로그인이 자기 세션을 쓰므로 건드리지 않는다.
   */
  async function resyncStoredSession(state: AuthState): Promise<void> {
    try {
      if (state.signingOut || state.status === AUTH_STATUS.unauthenticated) {
        await storage.clear();
      } else if (state.status === AUTH_STATUS.authenticated && state.token) {
        await storage.save({
          token: state.token,
          username: state.username,
          nickname: state.nickname,
          handle: state.handle,
        });
      }
    } catch (err) {
      console.warn('[auth] 토큰 교체 뒤 세션 저장소 맞추기 실패', err);
    }
  }

  /** 백그라운드에서 실패한 하이드레이션을 앞으로 나올 때 한 번 다시 돌린다 (중복 등록 없음). */
  let hydrateRetry: { remove(): void } | null = null;
  function retryHydrateWhenActive(): void {
    if (hydrateRetry !== null) return;
    hydrateRetry = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      hydrateRetry?.remove();
      hydrateRetry = null;
      // 그 사이 다른 경로로 하이드레이션이 끝났으면 다시 읽지 않는다 — 그 뒤의 로그인 ·
      // 로그아웃을 저장소 값으로 덮어쓰지 않게.
      if (store.getState().hydrated) return;
      void store.getState().hydrate();
    });
  }

  const store = create<AuthState>()((set, get) => ({
    status: AUTH_STATUS.unauthenticated,
    username: '',
    nickname: '',
    handle: '',
    token: null,
    error: null,
    hydrated: false,
    signingOut: false,

    beginAuth: (username, nickname) =>
      set({ status: AUTH_STATUS.authenticating, username, nickname, error: null }),

    registeredAwaitingLogin: (username) =>
      set({ status: AUTH_STATUS.unauthenticated, username, token: null, error: null }),

    authenticated: async (session) => {
      // 다른 계정으로 로그인하면 이전 계정의 로컬 데이터부터 비운다 — 새 세션이 열리기
      // 전에 끝나야 새 계정 화면이 이전 계정의 DB·설정을 한 번도 읽지 않는다.
      const wiped = await wipeLocalDataIfAccountChanged(set, session.username);
      try {
        await storage.save(session);
      } catch (err) {
        // 세션을 못 열었으면 정리 중 세운 부트스트랩 대기를 풀어 둔다.
        if (wiped) set({ signingOut: false });
        throw err;
      }
      set({
        status: AUTH_STATUS.authenticated,
        username: session.username,
        nickname: session.nickname,
        handle: session.handle ?? '',
        token: session.token,
        error: null,
        // ⚠️ 세션을 여는 것과 `signingOut` 을 내리는 것은 같은 set 이어야 한다(`signOut` 과
        //    같은 이유). 정리를 안 했으면 이미 false 라 바뀌는 것이 없다.
        signingOut: false,
      });
    },

    isAccountSwitch: async (username) => {
      if (!ownerStorage) return false;
      const owner = await ownerStorage.load().catch(() => null);
      return owner !== null && !isSameAccount(owner, username);
    },

    failed: async (username, nickname, error) => {
      await storage.clear();
      set({
        status: AUTH_STATUS.unauthenticated,
        username,
        nickname,
        handle: '',
        token: null,
        error,
      });
    },

    hydrate: async () => {
      try {
        const session = await storage.load();
        if (session && session.token && session.username) {
          set({
            status: AUTH_STATUS.authenticated,
            username: session.username,
            nickname: session.nickname || session.username,
            handle: session.handle ?? '',
            token: session.token,
            hydrated: true,
          });
          // 지금 로컬 데이터는 이 세션 계정의 것이다. 주인 기록이 없거나(기록이 생기기 전
          // 버전에서 업데이트) 어긋나 있으면 맞춰 둔다 — 다음 계정 전환 판정의 기준이다.
          // 부팅을 늦추지 않도록 기다리지 않는다.
          if (ownerStorage) {
            const username = session.username;
            void ownerStorage
              .load()
              .then((owner) =>
                isSameAccount(owner, username) ? undefined : ownerStorage.save(username),
              )
              .catch(() => {
                // best-effort — 실패하면 다음 로그인이 주인을 모르는 것으로 보고 정리한다.
              });
          }
          return;
        }
      } catch (err) {
        // ⚠️ 백그라운드에서 깨어난 경우(위젯 갱신 · 푸시 등)는 미인증으로 확정하지 않는다.
        //    기기가 잠겨 있으면 키체인/키스토어 읽기가 실패할 수 있는데, 여기서 fail-open
        //    하면 저장된 세션이 멀쩡한데도 미인증으로 굳는다 — 이 루트는 한 번만
        //    하이드레이트하므로 사용자가 앱을 열었을 때 이유 없이 로그아웃돼 있었다.
        //    앞으로 나올 때 한 번 더 읽는다. 그 밖의 상태는 예전처럼 fail-open 이다.
        if (AppState.currentState === 'background') {
          console.warn('[auth] 백그라운드에서 세션 읽기 실패 · 앞으로 나올 때 다시 읽는다', err);
          retryHydrateWhenActive();
          return;
        }
        // secure-store 가 거부/실패해도(예: 키스토어 미가용 에뮬) 스플래시에 영영
        // 가두지 않는다 — fonts 경로와 동일하게 fail-open 으로 미인증 진입시킨다.
      }
      set({ hydrated: true });
    },

    signOut: async (reason = null, options) => {
      // 정리가 도는 동안 아이디·토큰은 아직 이전 계정의 것이다 — 그 사이 크립토
      // 부트스트랩이 돌면 이전 계정을 다시 등록해 버린다(`signingOut` 주석 참고).
      set({ signingOut: true });
      // 세션 지우기 · 전에 · 실행. 일반 로그아웃은 소켓 · RAM 비밀만 정리하고 대화 · 키는
      // 남긴다(2026-10-20). 서버에 계정이 없을 때만 전체 삭제한다.
      // best-effort · 여기 · 실패해도 · session · clear · 는 · 그대로 · 진행 (사용자 · 로그아웃
      // 자체 · 못 · 하는 · 상황 · 회피). 부분 실패 · 다음 · 부팅 · self-heal · 로 · 복구.
      try {
        if (options?.wipeLocalData === true) {
          await localDataWipe();
          await accountSwitchCleanup();
        } else {
          await signOutCleanup();
        }
      } catch (err) {
        console.warn('[auth] signOutCleanup · unexpected throw · continuing signOut', err);
      }
      await storage.clear();
      // ⚠️ 세션을 비우는 것과 `signingOut` 을 내리는 것은 **같은 set** 이어야 한다.
      //    따로 하면 그 사이 렌더에서 부트스트랩이 이전 계정으로 돈다.
      set({
        status: AUTH_STATUS.unauthenticated,
        username: '',
        nickname: '',
        handle: '',
        token: null,
        signingOut: false,
        // 쫓겨난 경우에만 사유가 남아 로그인 화면((auth)/login.tsx)이 그대로 보여 준다.
        error: reason,
      });
    },

    getToken: () => get().token,

    replaceToken: async (prev, next) => {
      const canReplace = () => {
        const s = get();
        return s.status === AUTH_STATUS.authenticated && s.token === prev && !s.signingOut;
      };
      if (!next || next === prev || !canReplace()) return false;
      const s = get();
      // 저장을 먼저 한다 — `updateProfile` 과 같은 이유다. 메모리만 바뀐 채 저장이 실패하면
      // 다음 부팅에 옛 토큰이 살아나 두 소스가 어긋난다. 저장이 실패하면 던지고 메모리는
      // 옛 토큰(아직 유효하다) 그대로 둔다.
      await storage.save({
        token: next,
        username: s.username,
        nickname: s.nickname,
        handle: s.handle,
      });
      if (!canReplace()) {
        // 저장하는 사이 로그아웃했거나 세션이 바뀌었다. 방금 쓴 값이 로그아웃이 지운 자리에
        // 다시 들어가면 **로그아웃했는데 다음 부팅에 로그인돼 있다.** 지금 상태로 되돌려 쓴다.
        await resyncStoredSession(get());
        return false;
      }
      set({ token: next });
      // 저장하는 사이 `updateProfile` 이 표시명 · 고유번호를 바꾸고 **먼저** 저장을 끝냈으면,
      // 방금 내려앉은 값은 새 토큰 + 옛 이름이다. 지금 메모리로 다시 쓴다. (반대 순서 — 그쪽
      // 저장이 나중에 끝나 옛 토큰이 남는 경우 — 는 `updateProfile` 이 맞춘다.)
      const cur = get();
      if (cur.nickname !== s.nickname || cur.handle !== s.handle) {
        await resyncStoredSession(cur);
      }
      return true;
    },

    updateProfile: async (patch) => {
      const state = get();
      if (!state.token || !state.username) return;
      const nextNickname = patch.nickname ?? state.nickname;
      const nextHandle = patch.handle ?? state.handle;
      // Persist FIRST, then flip Zustand — 순서를 바꾼 이유: SecureStore 저장이 실패
      // 하면 in-memory 는 새 값, 다음 재시작엔 storage 의 옛 값이 복원돼 상태가 조용히
      // 롤백되는 버그가 있었다. 저장이 성공한 뒤에만 set 을 호출해 두 소스가 항상
      // 일치하도록 만든다 (mutation onError 에서 원인 detail 을 사용자에게 노출할
      // 수 있도록 실패를 던진다).
      await storage.save({
        token: state.token,
        username: state.username,
        nickname: nextNickname,
        handle: nextHandle,
      });
      set({ nickname: nextNickname, handle: nextHandle });
      // 저장하는 사이 토큰 갱신(`replaceToken`)이 먼저 끝났으면, 방금 내려앉은 값은 **옛 토큰**
      // 이다. (앱이 뜰 때 /me 동기화와 갱신이 함께 돈다.) 그대로 두면 메모리는 새 토큰, 저장소는
      // 옛 토큰으로 남아, 다음 갱신 전에 옛 토큰이 만료된 뒤 콜드 스타트하면 401 로 강제
      // 로그아웃된다 — 갱신이 막으려던 증상이다. 지금 메모리로 다시 쓴다.
      const cur = get();
      if (
        cur.status === AUTH_STATUS.authenticated &&
        !cur.signingOut &&
        cur.token !== null &&
        cur.token !== state.token
      ) {
        await resyncStoredSession(cur);
      }
    },
  }));
  return store;
}

/**
 * Wire the REST client's bearer source + 401 handler to an auth store. Called
 * once at app init so the client stays decoupled from the store.
 */
/**
 * 다른 기기에서 로그인해 이 기기가 쫓겨났을 때 로그인 화면에 띄우는 문구.
 *
 * 401 경로(아래 `wireAuthClient`)와 WS 경로(`app/_layout.tsx` 의
 * `session_superseded` 구독)가 같은 문장을 써야 한다 — 어느 쪽이 먼저 도착하느냐는
 * 타이밍 문제라, 문구가 갈리면 같은 사건이 두 가지로 보인다.
 */
export const SESSION_SUPERSEDED_MESSAGE = '다른 기기에서 로그인되어 이 기기는 로그아웃되었습니다.';

/**
 * 서버에 이 계정이 더 이상 없을 때 보여 줄 문구.
 *
 * "로그아웃되었습니다" 만 띄우면 사용자는 자기가 뭘 잘못했나 싶어 다시 로그인해 보는데,
 * 그 계정은 이제 없으므로 실패한다. 무슨 일이 있었는지 말해 주는 편이 낫다.
 */
export const ACCOUNT_GONE_MESSAGE = '서버에서 계정을 찾을 수 없어 이 기기의 데이터를 지웠습니다.';

/** 서버가 세션을 끊은 이유 — 안내창과 로그인 화면 사유를 고른다. */
export type ForcedSignOutCause = 'expired' | 'superseded' | 'other';

/**
 * 서버가 이 기기의 세션을 끊었을 때(401 · WS `session_superseded`) 로그아웃하고 이유를 알린다.
 *
 * 로그인 상태이고 로그아웃 중이 아닐 때만 시작한다. 같은 순간 여러 요청이 401 을 받거나 WS
 * 프레임과 401 이 함께 와도 로그아웃 정리와 안내창은 한 번씩이다 — 예전엔 401 마다 signOut 을
 * 새로 불러 정리가 겹쳐 돌았다. `signingOut` 은 signOut 이 첫 줄에서 세우므로 정리가 끝나기
 * 전에 온 401 도 걸러진다(계정 없음 핸들러와 같은 규율).
 *
 * 로그인 화면 사유는 예전 그대로다 — 다른 기기 로그인만 남기고, 만료는 남기지 않는다.
 * 대신 둘 다 안내창을 띄운다. 강제 로그아웃 뒤에는 시작 화면으로 가서 로그인 화면 문구를
 * 못 보기 때문이다(`forced-logout-notice.ts`).
 */
export function forceSignOut(store: AuthStore, cause: ForcedSignOutCause): void {
  const current = store.getState();
  if (current.status !== AUTH_STATUS.authenticated || current.signingOut) return;
  const superseded = cause === 'superseded';
  void current
    .signOut(superseded ? SESSION_SUPERSEDED_MESSAGE : null)
    .then(() => {
      if (superseded) showSessionSupersededNotice();
      else if (cause === 'expired') showSessionExpiredNotice();
    })
    .catch((err: unknown) => {
      console.warn('[auth] 강제 로그아웃 실패', err);
    });
}

export function wireAuthClient(store: AuthStore): void {
  setAuthTokenGetter(() => store.getState().token);
  // 서버에 계정이 없다 — 남겨 둘 이유가 하나도 없다.
  //
  // 이 폰의 데이터는 그 계정의 것인데 계정 자체가 사라졌으므로, 주인이 다시 열
  // 방법이 없다. 그런데 **폰에는 평문이 남아 있다** — 채팅 기록도, 캐시된 사진도.
  // 로그아웃 정리는 이미 그걸 전부 지우는 일을 하므로 그대로 태운다.
  //
  // `signOut` 이 `runSignOutCleanup` 을 먼저 돌리고 세션을 지우므로, 여기서는
  // 따로 정리를 부르지 않는다 — 두 번 부르면 같은 핸들을 두 번 닫는다.
  setAccountGoneHandler(() => {
    // 로그인 중일 때 한 번만 — 같은 순간 여러 요청이 404 를 받아도 창은 하나만 뜬다.
    // `signingOut` 은 signOut 이 첫 줄에서 세우므로, 정리가 끝나기 전에 온 404 도 걸러진다.
    const current = store.getState();
    if (current.status !== AUTH_STATUS.authenticated || current.signingOut) return;
    console.warn('[auth] 서버에 계정 없음(GET /me 404) · 로컬 데이터 전면 삭제 후 로그아웃');
    void store
      .getState()
      .signOut(ACCOUNT_GONE_MESSAGE, { wipeLocalData: true })
      .then(showAccountGoneNotice);
  });
  setUnauthorizedHandler((detail, attachedToken) => {
    // 그 요청에 붙였던 토큰이 지금 토큰과 다르면 지금 세션의 401 이 아니다 — 응답이 오는
    // 사이 토큰을 갱신했다(옛 토큰이 그새 만료됐을 수 있다). 지금 토큰이 정말 죽었으면 다음
    // 요청이 지금 토큰으로 401 을 받아 여기로 다시 온다. 토큰을 안 넘기는 호출은 예전처럼 본다.
    if (attachedToken !== undefined && attachedToken !== store.getState().token) return;
    // 단일 세션 정책(2026-09-08): 다른 기기에서 로그인하면 서버가 이 토큰을 무효화한다.
    // 만료와 같은 401 이지만 사용자에게는 전혀 다른 사건이라 문구를 나눠 준다.
    forceSignOut(
      store,
      detail === SESSION_SUPERSEDED_DETAIL
        ? 'superseded'
        : detail === TOKEN_EXPIRED_DETAIL
          ? 'expired'
          : 'other',
    );
  });
}
