// CSPRNG polyfill — MUST be the first import. Hermes has no `crypto.getRandomValues`,
// which @noble needs for secret-room key generation and AES-GCM nonces. This
// side-effect import installs it globally before any crypto code can run.
import 'react-native-get-random-values';

import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { chatSocket } from '@/api/ws/socket-client';
import { AppUpdatePrompt } from '@/features/app-update/app-update-prompt';
import { useNormalGroupSubscription } from '@/features/chats/normal-group-subscription';
import { useNormalMessageSubscription } from '@/features/chats/normal-message-subscription';
import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import { resendRecentGroupMessagesTo } from '@/features/chats/group-resend-on-key-request';
import {
  resendRecentDirectTo,
  setDirectResendDepsProvider,
} from '@/features/chats/direct-resend-on-session-reset';
import {
  senderKeyDistRequestHandler,
  setSenderKeyDistRequestDepsProvider,
} from '@/features/chats/sender-key-dist-request-handler';
import {
  sessionResetRequestHandler,
  setSessionResetDepsProvider,
} from '@/features/chats/session-reset-request-handler';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import {
  useGroupKAuthorSessionStore,
  type GroupId,
} from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import {
  bindNormalGroupDao,
  useNormalGroupStore,
} from '@/features/chats/normal-group-store-instance';
import {
  bindNormalSignalMessageDao,
  useNormalSignalMessageStore,
} from '@/features/chats/normal-signal-message-store-instance';
import {
  bindSecretGroupMessageDao,
  useSecretGroupMessageStore,
} from '@/features/chats/secret-group-message-store-instance';
import { bindSecretSignalMessageDao } from '@/features/chats/secret-signal-message-store-instance';
import { hydrateTtlSchedule } from '@/features/chats/ttl-schedule';
import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { bindMessageReactionsDao } from '@/features/chats/message-reactions-store-instance';
import { expireSilentAuthors } from '@/features/module/option-b/author-alive-tracker';
import { listMySecretGroups } from '@/features/module/option-b/group-kauthor-revoke';
import { initKAuthorBackgroundFlush } from '@/features/module/option-b/k-author-background-flush';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { kauthorRelayDispatcher } from '@/features/module/option-b/kauthor-relay-dispatcher';
import { retryAwaitingGroupKAuthorRequests } from '@/features/module/option-b/group-kauthor-request-signal';
import { useGroupKAuthorWsSubscriber } from '@/features/module/option-b/group-kauthor-ws-subscriber';
import { useSecretModuleBootstrap } from '@/features/module/option-b/use-secret-module-bootstrap';
import { sweepLargeMediaTempFiles } from '@/features/media/large-media-transfer';
import { installNavigateGuard } from '@/lib/navigate-once';
import { queryClient } from '@/lib/query-client';
import {
  AUTH_STATUS,
  forceSignOut,
  wireAuthClient,
  wireAccountSwitchCleanup,
  wireLocalDataWipe,
  wireSignOutCleanup,
} from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';
import { serverRegistrationUserId } from '@/store/crypto-user-id';
import {
  runAccountSwitchCleanup,
  runLocalDataWipe,
  runSignOutCleanup,
} from '@/store/sign-out-cleanup';
import { fontAssets } from '@/theme/fonts';
import { installDevPerfGuard } from '@/lib/dev-perf-guard';

// Hold the native splash until Pretendard is registered AND the persisted auth
// session is hydrated, so the first frame is neither in the system font nor a
// wrong-route flash (login screen flashing before a restored session resolves).
SplashScreen.preventAutoHideAsync();

// 같은 화면으로의 연속 이동(두 번 탭 → 화면 두 겹)을 앱 전체에서 한 번으로 접는다.
// 어떤 화면이 import 되기 전에 씌워야 해서 모듈 로드 시점에 부른다 — navigate-once.ts 참조.
installNavigateGuard();

// 개발 빌드 전용 — React 의 컴포넌트 성능 기록이 쌓여 앱 메모리가 GB 단위로 불던 것(dev-perf-guard.ts).
installDevPerfGuard();

// 부팅 분기점 표식 (dev 전용). "화면이 검은데 로그가 하나도 없다" 를 볼 때, 이 줄이
// 찍혔는지 아닌지가 원인을 반으로 가른다:
//   • 안 찍힘 → JS 가 아직 **번들 평가 중**이다 (앱 코드가 한 줄도 안 돌았다).
//     dev 번들은 3천 모듈이 넘어 느린 호스트/에뮬에서 분 단위가 걸린다.
//   • 찍힘, 그런데 그 뒤 `[option-b] provider …` 가 안 나옴 → 모듈 평가는 끝났고
//     **React 트리가 커밋되지 않는** 상태다 (렌더 단계 루프 · 예외).
if (__DEV__) {
  // eslint-disable-next-line no-console
  console.log('[boot] JS bundle evaluated · root layout module loaded');
}

// Wire the REST client's bearer source + 401 handler to the auth store once.
wireAuthClient(useAuthStore);
// signOut · 시점 · 크립토 · 소켓 · SecureStore · 정리 · 콜백 · 주입. 앱 · 모듈 · 계층 · 을 ·
// auth.ts · 가 · 직접 · import · 하면 · 순환 · 위험 · 있어 · 부팅 · 시점 · 한 번 · 주입.
wireSignOutCleanup(runSignOutCleanup);
// 이 기기 데이터 전체 삭제 — 다른 계정 로그인 · 서버에 계정 없음 (로그아웃은 남긴다).
wireLocalDataWipe(runLocalDataWipe);
wireAccountSwitchCleanup(runAccountSwitchCleanup);

// 단일 세션 정책(2026-09-08) — 다른 기기에서 로그인하면 서버가 이 기기의 소켓을 끊기
// 직전에 이 프레임을 한 번 보낸다.
//
// 401 만으로도 결국 로그아웃되지만, 그건 **다음 REST 요청이 나갈 때**다. 사용자가
// 채팅 목록을 켜 둔 채 가만히 있으면 그 사이 화면은 멀쩡히 로그인된 것처럼 보인다.
// 소켓 프레임은 즉시 오므로 여기서 바로 끊는다. (close code 만으로는 네트워크 단절과
// 구분되지 않아 소켓이 재접속을 시도해 버린다 — 그래서 서버가 프레임을 먼저 보낸다.)
//
// 401 경로와 같은 `forceSignOut` 을 탄다 — 프레임과 401 이 함께 와도 로그아웃 정리와
// 안내창이 한 번씩만 돈다(2026-10-27).
chatSocket.onType('session_superseded', () => {
  forceSignOut(useAuthStore, 'superseded');
});

/**
 * Root layout. Wires the providers every screen needs: gesture root, safe-area,
 * React Query, and the navigation theme driven by the OS color scheme (matching
 * the legacy `isSystemInDarkTheme()` default in Theme.kt). Routes are file-based
 * under src/app; the legacy AppNavGraph/AppDestinations enum maps to this tree.
 */
export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [fontsLoaded, fontError] = useFonts(fontAssets);
  const hydrated = useAuthStore((state) => state.hydrated);
  // crypto bootstrap · Phase 1 M8 · identity + session store + prekey lifecycle
  // 준비. ready 가 true 되면 · UI 는 · normal E2EE 파이프라인을 · 소비할 수 있다.
  // 실패해도 · fail-open (에러만 · state.error 로 노출 · 스플래시는 · gate 하지 않음).
  const cryptoReady = useCryptoStore((state) => state.ready);
  const cryptoBootstrapping = useCryptoStore((state) => state.bootstrapping);
  const cryptoError = useCryptoStore((state) => state.error);
  const identityRegistered = useCryptoStore((state) => state.identityRegistered);
  const authStatus = useAuthStore((state) => state.status);
  const username = useAuthStore((state) => state.username);
  // ⚠️ 토큰 **문자열**이 아니라 "토큰이 있나" 만 구독한다 (2026-10-27). 토큰 갱신
  //    (`replaceToken`)은 같은 로그인에서 문자열만 바꾸는데, 문자열을 deps 로 잡으면 갱신할
  //    때마다 아래 DB 바인딩 · 크립토 부트스트랩 · 서버 등록이 다시 돈다. 이 effect 들이
  //    토큰을 본 이유는 전부 "로그인이 끝나 토큰이 생겼나" 였으므로 불리언이면 충분하다.
  //    실제 토큰이 필요한 곳은 호출 시점에 store 에서 읽는다(`getUserId` · apiClient).
  const hasAuthToken = useAuthStore((state) => state.token !== null);
  const signingOut = useAuthStore((state) => state.signingOut);

  useEffect(() => {
    // K_author · Background 30s · 자동 flush · WS revoke_kauthor 폴백. Bob 앱 · 백그
    // 라운드 30초 이상 · K_author cache · 전량 zeroize · WS · 놓친 · 예외 케이스 · 방어.
    // 정본 · rule (`BINU_TEAM_OVERVIEW.md` § 2 특징 2) · 준수.
    const cleanup = initKAuthorBackgroundFlush();
    return cleanup;
  }, []);

  useEffect(() => {
    // 작성자 생존 만료 tick — **신호가 끊기면 잠근다** (fail-closed).
    //
    // 위 백그라운드 30초 flush 는 앱이 백그라운드로 가야 돈다. 그래서 상대가 앱을
    // 켜 둔 채 비행기 모드로 회수 신호를 피하면 아무 일도 일어나지 않았다. 이
    // tick 은 앱 상태와 무관하게 돌아, 모듈 생존 증명이 90초간 끊긴 작성자의
    // K_author 를 폐기한다.
    //
    // 1초 주기 — 하는 일은 작은 Map 순회뿐이라 비용이 없고 만료가 최대 1초만 늦다.
    const timer = setInterval(() => {
      for (const authorId of expireSilentAuthors()) {
        console.warn(`[K_author] 생존 증명 90초 침묵 · 폐기 · author=${authorId}`);
        // 화면에 이미 그려진 그 작성자의 평문을 잠긴 상태로 갈아끼운다. 대화 id
        // 는 authorId 다 (1:1 대화 id = 상대 이름) — revoke 경로와 같은 규율.
        void useSecretSignalMessageStore
          .getState()
          .loadConversation(authorId)
          .catch(() => {});
        // 비밀 그룹도 다시 그린다. 키만 버리면 **화면은 그대로다** — 이미 복호돼
        // Map 에 올라간 행이 다음 trigger 전까지 계속 읽힌다. 회수 프레임 경로에서
        // 같은 이유로 한 번 당했다 (`handleInboundGroupRevoked` 주석).
        //
        // 어느 그룹에 그 작성자가 있었는지 지금은 알 수 없다 (캐시를 이미 비웠다).
        // 참여 중인 비밀 그룹을 다 다시 읽는다 — 읽기만 하는 연산이고, 잠겨야 할
        // 방을 놓치는 것보다 몇 번 더 읽는 쪽이 싸다.
        for (const gid of listMySecretGroups()) {
          void useSecretGroupMessageStore
            .getState()
            .loadGroup(gid)
            .catch(() => {});
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    // Restore any persisted session from secure-store before the first redirect.
    void useAuthStore.getState().hydrate();
    // Hygiene: a crash mid large-video transfer can leave secret-large-* temp
    // files (ciphertext, or plaintext mid-decrypt) in the cache dir — remove
    // them before anything else runs. Best-effort, never blocks startup.
    void sweepLargeMediaTempFiles();
    // 채팅 DAO 는 인증 완료 후 아래 effect 에서만 연다. 마운트와 로그인 시점에
    // 같은 파일을 중복 open 하면 한쪽 close 가 공유 native handle 을 끊을 수 있다.
  }, []);

  useEffect(() => {
    // Option B Phase 2 · K_author 재봉인 DAO · selfUserId (=username) 확보 후 ·
    // auth hydrate 이전에는 skip. 인증 완료 뒤에만 현재 username 축으로 bind 한다.
    if (!hydrated) return;
    if (signingOut) return;
    if (authStatus !== AUTH_STATUS.authenticated) return;
    if (!hasAuthToken) return;
    if (username.length === 0) return;
    // 3초펑 예약 되살리기 — 앱이 꺼져 있던 사이에 만료된 메시지를 **먼저 지운다.**
    // 안 하면 사라졌어야 할 메시지가 되살아난 채로 보인다.
    void hydrateTtlSchedule().catch((err) => {
      console.warn('[ttl] 예약 복원 실패', err);
    });
    // "내 메시지 잠금" 복원. 비밀 그룹은 서버 정책 행이 없어 이 값이 정본이고,
    // 복원 전에 방을 나가면 회수 신호가 안 나가 잠금이 조용히 풀린 것처럼 된다.
    void useCopresenceStore.getState().hydrateMine();
    void bindSecretSignalMessageDao({ selfUserId: username }).catch((err) => {
      console.warn('[secret-option-b] bindSecretSignalMessageDao failed', err);
    });
    // P2-E Step 3-G · 비밀 그룹 · 메시지 SQLCipher + K_author 재봉인 DAO. 위
    // 1:1 DAO 와 같은 파일 (`binu-secret-signal-messages.db`) 이고 커넥션도
    // 하나다 — `secret-message-db-handle.ts` 가 참조 카운트로 관리한다. 각자
    // 열던 시절에는 한쪽 실패가 다른 쪽 핸들을 닫아 비밀채팅 전체가 죽었다
    // (2026-08-06). 실패 시 in-memory fallback · 잔존 lifecycle 은 위 1:1 purge
    // 훅이 파일 삭제로 두 세트 rows 를 함께 정리.
    void bindSecretGroupMessageDao({ selfUserId: username }).catch((err) => {
      console.warn('[secret-option-b] bindSecretGroupMessageDao failed', err);
    });
    void bindMessageReactionsDao().catch((err) => {
      console.warn('[message-reactions] bindMessageReactionsDao failed', err);
    });
    // 일반채팅 DAO 도 여기서 한 번만 bind 한다. instance 계층은 bind 와 purge 를
    // 직렬화하므로 빠른 로그아웃·재로그인에도 닫힌 핸들이 다시 꽂히지 않는다.
    void bindNormalSignalMessageDao().catch((err) => {
      console.warn('[normal-e2ee] bindNormalSignalMessageDao rebind failed', err);
    });
    void bindNormalGroupDao().catch((err) => {
      console.warn('[normal-e2ee] bindNormalGroupDao rebind failed', err);
    });
  }, [hydrated, authStatus, hasAuthToken, username, signingOut]);

  useEffect(() => {
    // Auth 하이드레이션 이후에만 crypto 부트. 유저 id 를 서버 identity 등록에
    // 사용해야 함. 미로그인 상태여도 identity/session/prekey store 는 열어둔다
    // (identity 는 device-scoped · 재로그인해도 이어 사용).
    //
    // ⚠️ 재로그인 재부팅: 앱 부팅 중 stale 세션이 401 → signOut → useCryptoStore.reset()
    // 으로 크립토가 null(ready=false, error=null)로 내려가면, 예전엔 이 effect 가
    // [hydrated] 에만 걸려 있어 같은 앱 세션에서 다시 로그인해도 bootstrap 이 다시 안
    // 돌았다. 그 결과 identityProvider/prekeyStore/sessionStore 가 영영 null → 일반·비밀
    // E2EE 전송이 모두 조용히 NOOP 됐다(2026-08-02 신규 회원가입 직후 첫 채팅 silent
    // 실패 · 2026-08-05 실기기 서버 재배포로 기존 토큰이 무효화되며 재발현).
    // ready=false 를 감지해 재부팅한다. bootstrap 은 내부에서도 ready/bootstrapping 을
    // 가드하므로 중복 호출은 안전하다.
    if (!hydrated) return;
    if (cryptoReady) return;
    if (cryptoBootstrapping) return;
    // 진짜 부팅 실패(error!=null)면 재부팅하지 않는다 — 지속 실패 시 tight 재시도 루프를
    // 피한다. reset(로그아웃)은 error 를 null 로 남기므로 재로그인 경로만 여기를 통과한다.
    if (cryptoError !== null) return;
    // ⚠️ 로그아웃 정리가 도는 동안은 기다린다. 정리 중간에 크립토가 reset 되면 이
    //    effect 가 바로 다시 도는데, 그때 아이디·토큰은 **아직 이전 계정의 것**이라
    //    이전 계정을 다시 등록해 버린다(`signingOut` 주석). 세션이 비워지는 set 에서
    //    이 값이 함께 내려가므로 그때 다시 평가된다 — 그땐 아이디가 없어 등록을 건너뛴다.
    if (signingOut) return;
    // ⚠️ username 만 보면 안 된다 — 로그인 중에는 그 자리에 전화번호가 들어 있다.
    //    토큰이 없으면 id 도 없다고 답해 서버 등록을 뒤(`registerServerSide`)로 미룬다.
    //    자세한 사고 경위는 `serverRegistrationUserId` 주석.
    //
    //    렌더 시점 값을 닫아 두지 않고 **호출 시점의 store 를 읽는다.** 부트스트랩이 만든
    //    deps 는 그 뒤 재시도·회전 타이머의 repairIdentity 가 계속 쓰므로, 렌더 값에
    //    묶이면 계정이 바뀐 뒤에도 옛 아이디를 돌려준다.
    void useCryptoStore.getState().bootstrap({
      getUserId: () => {
        const s = useAuthStore.getState();
        return serverRegistrationUserId(s.username, s.token);
      },
    });
  }, [hydrated, cryptoReady, cryptoBootstrapping, cryptoError, username, hasAuthToken, signingOut]);

  useEffect(() => {
    // 로그인/회원가입이 · bootstrap 이후에 · 일어난 경우 · identity + prekey 를
    // 지연 등록. bootstrap 자체는 · state.ready 게이트로 · 재실행 안 됨.
    //
    // ⚠️ 토큰 게이트: 가입 직후(registeredAwaitingLogin)는 username 만 있고 토큰이
    // 없어서, 여기서 POST 하면 401(Bearer token required)만 났다. deps 에 토큰 유무가
    // 있어 로그인 완료(토큰 발급) 즉시 이 effect 가 다시 돌아 등록된다. 토큰 갱신은 유무를
    // 바꾸지 않으므로 등록을 다시 부르지 않는다.
    if (!cryptoReady) return;
    if (identityRegistered) return;
    if (username.length === 0) return;
    if (!hasAuthToken) return;
    void useCryptoStore.getState().registerServerSide(username);
  }, [cryptoReady, identityRegistered, username, hasAuthToken]);

  useEffect(() => {
    // K_author 릴레이 · 소켓 + 디스패처 · 부트스트랩. auth · 하이드레이션 + crypto
    // 준비 후 · 한 번만 · mount. 디스패처는 · 인바운드 프레임 · 라우팅 (A 역할 ·
    // 자기 모듈 SERVE + R 역할 · 대기 · Promise resolve) · 소켓은 · Bearer 인증
    // 으로 · /kauthor/relay 열어둠. username 변화 시에도 · 소켓이 · 토큰 변경 감
    // 지 후 · 자동 재연결하므로 · effect 는 · hydrated + cryptoReady 만 · 감시.
    if (!hydrated) return;
    if (!cryptoReady) return;
    if (username.length === 0) return;
    kauthorRelayDispatcher.mount();
    kauthorRelaySocket.connect();
    // 소켓이 이미 열려 있었다면(먼저 붙는 경로가 있다) 열림 이벤트가 다시 오지 않는다 —
    // 디스패처가 붙은 지금 기다리던 비밀 단톡 키 요청을 보낸다.
    retryAwaitingGroupKAuthorRequests();
  }, [hydrated, cryptoReady, username]);

  useEffect(() => {
    // UnknownGroup · 자동 복구 · sender-side handler · 마운트. Bob 이 · 앱 재시작
    // 없이 · UnknownGroup 상태에서 · 회복하려면 · Alice 앱이 · 서버 · WS signal
    // (`sender_key_dist_request`) 를 · 받아 · Bob 에게 · 자기 · SKDM 을 · 재배포해
    // · 주어야 한다. deps provider 는 · crypto store 가 · 준비되면 · 매 · 호출마다
    // · 최신 · 상태를 · 반환해 · signOut 후 · 다른 · 계정 · 로그인해도 · 정합.
    if (!hydrated) return;
    if (!cryptoReady) return;
    if (username.length === 0) return;
    setSenderKeyDistRequestDepsProvider(() => {
      const s = useCryptoStore.getState();
      if (
        s.identityProvider === null ||
        s.identityPub === null ||
        s.sessionStore === null ||
        s.prekeyStore === null
      ) {
        return null;
      }
      const { identityProvider, identityPub, sessionStore } = s;
      return {
        currentUserId: username,
        identityProvider,
        identityPub,
        sessionStore,
        prekeyStore: s.prekeyStore,
        identityLookup: (userId: string) => fetchIdentityPub(userId),
        now: () => Date.now(),
        // 키를 다시 준 멤버에게 최근 내 메시지를 다시 보낸다 (`group-resend-on-key-request`).
        resendRecent: (groupId: string, requesterId: string) =>
          resendRecentGroupMessagesTo(groupId, requesterId, {
            currentUserId: username,
            identityProvider,
            identityPub,
            sessionStore,
            identityLookup: (userId: string) => fetchIdentityPub(userId),
            now: () => Date.now(),
            loadRows: async (gid) => {
              const store = gid.startsWith('sg_')
                ? useSecretGroupMessageStore
                : useNormalGroupStore;
              return (await store.getState().dao?.loadByGroup(gid, 200)) ?? [];
            },
            myGroupKAuthorBytes: (gid) =>
              useGroupKAuthorSessionStore.getState().peek(gid as GroupId, username as AuthorId)
                ?.bytes ?? null,
          }),
      };
    });
    senderKeyDistRequestHandler.mount();
    // 1:1 세션 재수립 요청 수신 (2026-08-16) — 상대가 자기 세션을 잃었다고 알려 오면
    // 내 세션을 버려 다음 발송이 X3DH init 을 타게 한다. 그룹 축의 SKDM 재요청과
    // 같은 자리·같은 수명이라 여기 함께 둔다.
    setSessionResetDepsProvider(() => {
      const s = useCryptoStore.getState();
      return {
        sessionStore: s.sessionStore,
        secretSessionStore: useSecretVaultStore.getState().sessionStore,
        knownGroupIds: () => [
          ...useNormalGroupStore.getState().groupSummaries.map((g) => g.groupId),
          ...useSecretGroupMessageStore.getState().groupSummaries.map((g) => g.groupId),
        ],
        // 세션을 새로 맺자는 상대에게 최근 내 1:1 메시지를 다시 보낸다
        // (`direct-resend-on-session-reset`).
        resendRecentDirect: resendRecentDirectTo,
      };
    });
    // 1:1 다시 보내기 재료 — 세션 재수립 요청 · 상대 identity 회전 때 쓴다.
    setDirectResendDepsProvider(() => {
      const c = useCryptoStore.getState();
      if (c.identityProvider === null || c.identityPub === null) return null;
      return {
        currentUserId: username,
        identityProvider: c.identityProvider,
        identityPub: c.identityPub,
        sessionStore: c.sessionStore,
        secretSessionStore: useSecretVaultStore.getState().sessionStore,
        identityLookup: (userId: string) => fetchIdentityPub(userId),
        now: () => Date.now(),
        loadRows: async (conversationId, secret) => {
          const store = secret ? useSecretSignalMessageStore : useNormalSignalMessageStore;
          return (await store.getState().dao?.loadByConversation(conversationId, 200)) ?? [];
        },
        myKAuthorBytes: (roomId) =>
          useKAuthorSessionStore.getState().peek(username as AuthorId, roomId as ConversationId)
            ?.bytes ?? null,
      };
    });
    sessionResetRequestHandler.mount();
    return () => {
      senderKeyDistRequestHandler.unmount();
      setSenderKeyDistRequestDepsProvider(null);
      sessionResetRequestHandler.unmount();
      setSessionResetDepsProvider(null);
      setDirectResendDepsProvider(null);
    };
  }, [hydrated, cryptoReady, username]);

  // Signal `/messages/subscribe` · 로그인 + 크립토 준비되면 · WS 하나만 열어두고 ·
  // inbound E2EE 봉투를 · 로컬 store 로 · append. username 변화 · 언마운트 시 ·
  // 자동 언서브 (훅 내부 effect cleanup).
  useNormalMessageSubscription();
  // 같은 WS 소켓을 · 공유하여 · 그룹 payload (group message · sender-key
  // distribution) 도 · peek & dispatch. 1:1 훅과 · 병렬로 · 실행.
  useNormalGroupSubscription();
  // Option B · 비밀 채팅 모듈 · 자동 부트스트랩. Client 주입 · runBootstrap ·
  // vault open (SessionStore + PrekeyStore) 까지 · idempotent. 정상 채팅과 · 병렬
  // · 독립.
  useSecretModuleBootstrap();

  // P2-E · 비밀 그룹 · WSS · (group_gkek_wrap_offered · group_kauthor_offered) ·
  // 앱-레벨 · 리스너. 개별 · sg_ · 화면 · mount · 여부 · 무관 · 프레임 · 도착 · 즉시
  // · installGkek · unwrapGroupKAuthorUnderGkek · + · DAO · flush + UI · reload.
  useGroupKAuthorWsSubscriber();

  const fontsResolved = fontsLoaded || fontError;
  useEffect(() => {
    // Reveal the app once fonts resolve AND auth is hydrated; on a font error,
    // fail open rather than trap the user behind the splash forever. crypto
    // bootstrap 실패는 · 스플래시를 · 가두지 않는다 (오프라인 · 서버 오류에
    // 앱이 · 아예 · 진입 못 하면 · UX 붕괴).
    if (fontsResolved && hydrated && (cryptoReady || !cryptoBootstrapping)) {
      SplashScreen.hideAsync();
    }
  }, [fontsResolved, hydrated, cryptoReady, cryptoBootstrapping]);

  if (!fontsResolved || !hydrated) {
    return null;
  }
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
            <Stack screenOptions={{ headerShown: false }} />
            <AppUpdatePrompt />
            {/* App shell is dark-first across the 2026-08 redesign (splash, onboarding,
                welcome are all permanently black) — force light status-bar content
                app-wide rather than following the OS light/dark setting. */}
            <StatusBar style="light" />
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
