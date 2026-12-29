import { useEpochChatBootstrap } from '@/features/chats/epoch/use-epoch-conversation';
import { Redirect, Stack, usePathname, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, View } from 'react-native';

import { useMe } from '@/api/hooks/useProfile';
import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { checkPhoneDeviceSocket } from '@/features/linked-devices/phone-device-service';
import { chatSocket } from '@/api/ws/socket-client';
import { maybeRefreshSession } from '@/features/auth/session-refresh';
import { useAppBlastPurge } from '@/features/chats/app-blast-handler';
import { usePendingSecretBlastRetry } from '@/features/chats/pending-secret-blasts';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { useLeaveNoticeHandler } from '@/features/chats/app-leave-notice-handler';
import { useGkekRequestHandler } from '@/features/module/option-b/app-gkek-request-handler';
import { useGroupKAuthorRequestHandler } from '@/features/module/option-b/app-group-kauthor-request-handler';
import { useOfflinePeerSecretLock } from '@/features/module/option-b/offline-peer-secret-lock';
import { useAppMessageActionHandler } from '@/features/chats/app-message-action-handler';
import { useModuleGateOutbox } from '@/features/chats/module-gate-outbox';
import { usePeerModuleGateStore } from '@/features/chats/module-gate-peer';
import { useAppReadCursorHandler } from '@/features/chats/app-read-cursor-handler';
import { useSecretConversationStartedSignal } from '@/features/chats/secret-conversation-started-handler';
import { useRealtimeListSync } from '@/features/chats/use-realtime-list-sync';
import { useFriendRequestSync } from '@/features/friends/friend-realtime-sync';
import { PokeBanner } from '@/features/poke/components/poke-banner';
import { PokeReactSheet } from '@/features/poke/components/poke-react-sheet';
import { usePokeSync } from '@/features/poke/use-poke-sync';
import { useBlockedUsersSync } from '@/features/friends/use-blocked-users-sync';
import { useBackgroundModuleWatch } from '@/features/module/background-module-watch';
import { ModuleStatusOverlay } from '@/features/module/components/module-status-overlay';
import { registerModuleDeviceOnce } from '@/features/module/device-register-one-shot';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { InAppNotificationBanner } from '@/features/notifications/in-app-banner';
import { Toast } from '@/components/toast';
import { useModuleConnectionLogRecorder } from '@/features/module/module-connection-log';
import { useAppIconBadge } from '@/features/notifications/app-icon-badge';
import { useChatNotifications } from '@/features/notifications/chat-notifications';
import { useTypingEvents } from '@/features/chats/typing';
import { useContactAutoAdd } from '@/features/friends/use-contact-auto-add';
import { usePushTokenRegistration } from '@/features/notifications/push-registration';
import { useRemotePushSocketWake } from '@/features/notifications/remote-push-socket-wake';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { useShareIntake } from '@/features/share/use-share-intake';
import { useHomeWidgetSync } from '@/features/widget/use-home-widget-sync';
import { useClearLetterActivities } from '@/features/widget/use-live-activity-tokens';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

// 위젯 · 딥링크로 방(`/chat/…`)을 바로 열어도 그 아래에 탭(채팅 목록)을 깐다 (2026-10-27).
// 없으면 앱이 꺼진 상태에서 연 방은 스택에 혼자라 헤더 ‹ 가 아무것도 안 했고, 안드로이드 뒤로는
// 앱을 닫았다 — 다시 켜면 같은 방이 되살아나(expo-router 가 안드로이드에서 직전 화면을 복원한다)
// 목록으로 나갈 길이 없었다.
export const unstable_settings = { initialRouteName: '(tabs)' };

/**
 * Authed area guard + shell. Bounces unauthenticated users to welcome, and
 * mounts the module status overlay above the whole authed stack so attach/detach
 * is announced from any screen (legacy AppRoot). Also subscribes the app-level
 * room_blast purge so a blast wipes a closed room's persisted ciphertext too,
 * and the friend-request realtime sync so an incoming/accepted request refreshes
 * the friends views immediately (legacy RemoteFriendsRepository).
 */
export default function AppLayout() {
  const status = useAuthStore((state) => state.status);
  const username = useAuthStore((state) => state.username);
  // 로그인 · 성공 · 후 · 딱 · 한 · 번 · Device 서버 등록. `POST /devices/register` · 성공
  // 해야 · POST /conversations/direct · type=secret · 이 · "상대방 · 모듈 · 미등록" · 404 ·
  // 안 · 던진다. 이전 배선 · `SoftwareModuleSession.connect()` · 는 · 이 등록 · 외에 · 15초
  // WS heartbeat · 시작 · module store · setEnabled(true) · 등 · 부작용 · 많음. Option B ·
  // BLE Char 6 · Liveness Ping · 이 · 실 · 하드웨어 상태 · 반영 · 하므로 · WS heartbeat ·
  // 불필요. 새 `registerModuleDeviceOnce` · 는 · 순수 · Device 등록 · 만 · 수행.
  const deviceRegisteredRef = useRef(false);
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return;
    if (!username) return;
    if (deviceRegisteredRef.current) return;
    deviceRegisteredRef.current = true;
    void registerModuleDeviceOnce(username).catch((err) => {
      console.warn('[app-layout] registerModuleDeviceOnce · 실패', err);
      // Device 등록 · 실패 · 시 · 비밀 · 채팅 · 생성 · 서버 · 404. 재시도 · 위해
      // 플래그 · 되돌림 · 다음 · 렌더 · 트리거 · (드물게 · 발생).
      deviceRegisteredRef.current = false;
    });
  }, [status, username]);

  // chatSocket · /ws · 연결. `useAppBlastPurge` · `useFriendRequestSync` ·
  // `useChatNotifications` · 등 · signal 리스너 · 모두 · 이 소켓 · 의존. 이전에는 ·
  // `SoftwareModuleSession.connect()` · 안에 · 숨어있던 · `chatSocket.connect()` 가 ·
  // 이 역할 · 했지만 · #74 · Device 등록 · one-shot · 분리 · 하면서 · 사라짐 · 여기서
  // · 명시적 · 배선. 로그아웃 · 시 · sign-out-cleanup 이 · `chatSocket` · 닫음.
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return;
    if (!username) return;
    chatSocket.connect();
    // 메시지 소켓도 지금 연다 (2026-11-26) — 예전엔 수신 구독(`useNormalMessageSubscription`)이
    // 암호 저장소 준비를 기다렸다가 열어서, 알림을 눌러 앱을 켜면 저장소 준비(S21 0.85초)가 끝난
    // 뒤에야 연결 · 큐 받기(0.65초)가 시작됐다. 그 사이 온 봉투는 소켓이 들고 있다가 구독이 붙는
    // 대로 넘긴다(`normal-message-socket` 의 `early`). 구독은 같은 소켓을 그대로 쓴다.
    normalMessageSocket.connect();
  }, [status, username]);

  // 토큰 갱신 (2026-10-27) — 로그인된 껍데기가 뜰 때 한 번. 토큰이 하루 넘게 묵었거나 자기
  // 수명의 절반도 안 남았으면 같은 로그인의 새 토큰(30일)으로 바꾼다(`session-refresh.ts`).
  // 갱신이 없던 때는 로그인 7일째의 첫 요청이 401 → 로그아웃이었다. 앞으로 나올 때도
  // 아래에서 부른다.
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return;
    void maybeRefreshSession();
  }, [status]);

  /**
   * 앱이 다시 앞으로 나오면 **즉시** 소켓을 되살린다.
   *
   * ⚠️ 이 앱에는 네트워크 상태를 아는 수단이 없다(NetInfo 도, expo-network 도 안
   * 쓴다). 그래서 끊긴 뒤 복구는 오직 지수 백오프 타이머에만 의존했고, 인터넷이
   * 돌아와도 다음 타이머까지 끊긴 채였다 — 제보: "다시 연결했는데 앱은 연결된 걸
   * 인식 못 한다".
   *
   * 와이파이를 고치는 동안 사용자는 보통 앱을 벗어난다(설정 · 알림창). 돌아오는
   * 그 순간이 "기다릴 이유가 사라진" 가장 확실한 신호다. 백오프 상한도 함께
   * 낮췄으니, 앱을 안 벗어난 경우에도 최대 10초 안에 붙는다.
   */
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return undefined;
    if (!username) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      // 오래 백그라운드에 있다 돌아온 경우가 토큰이 묵는 대표적인 경우다 — 소켓 확인보다 먼저
      // 갱신을 띄운다. 기다리지 않는다: 소켓은 아직 유효한 옛 토큰으로 붙어도 되고, 다음
      // 재접속부터 새 토큰을 읽는다.
      //
      // 토큰이 실제로 바뀌었으면 끝난 뒤 소켓을 한 번 더 본다 (2026-11-26) — 서버가 묵은 토큰을
      // 1008 로 거절해 멈춰 있던 메시지 · K_author 소켓은 새 토큰이 생겨야 다시 붙는다.
      const tokenBeforeRefresh = useAuthStore.getState().token;
      void maybeRefreshSession().then(() => {
        if (useAuthStore.getState().token === tokenBeforeRefresh) return;
        normalMessageSocket.checkAlive();
        kauthorRelaySocket.checkAlive();
      });
      // 뒤에서 쉬던 소켓을 푼다(`background-module-watch`) — 붙는 것은 아래 확인이 한다.
      chatSocket.unpark();
      normalMessageSocket.unpark();
      // 닫혀 있으면 바로 붙고, 열려 있으면 ping 으로 확인한다 (2026-10-27 · `pingIntervalMs`).
      chatSocket.reconnectNow();
      // 메시지 · K_author 소켓도 같이 확인한다 (2026-10-20). 백그라운드에서 끊긴 소켓이
      // "열림" 으로 남아 있으면 그동안 온 메시지가 앱을 껐다 켤 때까지 안 들어왔다 —
      // 닫혀 있으면 바로 붙고, 열려 있으면 ping 으로 확인해 답이 없으면 새로 붙는다.
      normalMessageSocket.checkAlive();
      kauthorRelaySocket.checkAlive();
      checkPhoneDeviceSocket();
    });
    return () => sub.remove();
  }, [status, username]);
  // 앱이 뒤에 있어도 모듈 연결을 확인한다 — '모듈 없으면 가리기' 를 켠 방의 내 글이 계속 보이게.
  useBackgroundModuleWatch(status === AUTH_STATUS.authenticated);
  // Always subscribed (Rules of Hooks: before the auth early-return) so a blast
  // is honored regardless of which screen — or no room screen — is mounted.
  // 방별 로컬 설정(눌러서 보기 · 방 비밀번호)을 **로그인 직후** 한 번 읽어 둔다.
  // 예전엔 방 화면이 열릴 때 useRoomPolicy 가 hydrate 를 시작해서, 읽기 전에는
  // "미확정" 창이 생겼다 — 그 창을 메우려고 눌러서 보기를 켜진 것으로 취급했고,
  // 그래서 켠 적 없는 방까지 처음 열 때 가려졌다. 여기서 미리 끝내면 그 창이 없다.
  useEffect(() => {
    void useTapToRevealStore.getState().hydrate();
    // 상대의 '모듈 없으면 가리기' 기록 — 받은 글을 저장할 때 바로 쓰므로 미리 읽어 둔다(2026-11-03).
    void usePeerModuleGateStore.getState().hydrate();
    void useRoomLockStore.getState().hydrate();
    // 읽음 커서 — 방을 열기 전에 온 커서도 저장본과 병합해 남기고, 상대의 "네 커서도 알려 줘"
    // 에 방 밖에서도 답할 수 있게 (`app-read-cursor-handler`).
    void useReadReceiptStore.getState().hydrate();
    // 내 일정 — 말풍선 칩의 "등록됨" 과 보내기 전 겹침 확인이 첫 화면부터 맞게.
    void useScheduleStore.getState().hydrate();
  }, []);
  useAppBlastPurge();
  // 상대가 접속해 있지 않아 전달되지 못한 비밀 1:1 폭파 지시를 전달될 때까지 다시 보낸다.
  usePendingSecretBlastRetry();
  // 개별 메시지 · delete (모두에게 삭제) · edit (K_author 재봉인 body) · 시그널을 ·
  // 앱 전역에서 · 수신 · 방이 · 열려 있지 않아도 · 로컬 DB 를 · peer 와 · consistent
  // 하게 유지. blast (방 전체) 와 · 스코프 분리.
  useAppMessageActionHandler();
  // 내 '모듈 없으면 가리기' 를 켜거나 끄면 상대에게 알린다 — 전달될 때까지 다시 보낸다(2026-11-03).
  useModuleGateOutbox();
  // 읽음 커서 — 방이 열려 있지 않을 때 온 커서를 기록하고(서버 재생 프레임은 열린 방 것까지),
  // 1:1 상대의 "네 커서도 알려 줘" 에 답하고, 상대가 꺼져 있어 못 간 내 커서를 그 사람이
  // 접속하면 다시 보낸다 (2026-10-27).
  useAppReadCursorHandler(username);
  // 비밀 1:1 "방장 각자 생성" (task #14) — 상대가 비밀채팅을 시작하면 내 기기에도
  // 내 소유 방을 자동 기록해 목록에 세운다. 방 화면이 아직 없을 때 오는 신호라
  // blast 와 같은 이유로 앱 전역에서 받는다.
  useSecretConversationStartedSignal();
  useEpochChatBootstrap();
  // Same rationale: a friend.request.* push refreshes the friends views from any
  // screen, so a new request shows up without a manual pull-to-refresh.
  useFriendRequestSync();
  // 콕 찌르기(2026-11-11) — 받은 콕 · 열린 콕 채팅을 소켓으로 맞춘다.
  usePokeSync();
  // 차단 목록을 받아 두고 동기 사본에 옮긴다(2026-10-27) — 메시지 수신 경로가 어느 화면에서든
  // "차단한 사람" 을 물어볼 수 있게. 옛 서버면 묻지 않는다.
  useBlockedUsersSync();
  // 같은 규율의 대화 목록 축 — 상대가 만든 방 · 비밀 단톡 초대처럼 **메시지가 아직 없는**
  // 변화는 어떤 이벤트도 목록을 갱신하지 않아서, 당겨서 새로고침해야만 나타났다.
  useRealtimeListSync();
  // 상대가 방을 나가면 "OOO님이 나갔습니다" 를 그 방에 남긴다. blast 와 같은 이유로
  // 앱 전역에서 받는다 — 그 방을 열어 두지 않았어도 나중에 들어갔을 때 줄이 있어야 한다.
  useLeaveNoticeHandler(username);
  // 비밀 그룹 멤버가 "내 GKEK 가 없다" 고 신고하면 **방장이** 다시 뿌린다. 방 화면이
  // 열려 있든 아니든 반응해야 한다 — "방장이 그 방을 열었을 때만 재-fanout 이
  // 돈다" 는 것이 애초에 이 기능이 고치는 문제다 (2026-08-17).
  useGkekRequestHandler(username);
  // 앱을 다시 켠 멤버가 남의 비밀 그룹 키를 달라고 하면 내 키를 다시 뿌린다 (2026-10-21).
  useGroupKAuthorRequestHandler(username);
  // 상대가 앱을 강제종료하면 그 사람의 비밀 메시지를 바로 가린다 — 모듈을 뗐을 때와 같은
  // 잠금을 서버의 친구 연결 끊김 알림(presence_change)으로 돌린다. 방 화면과 상관없이 받는다.
  useOfflinePeerSecretLock(username);
  // Normal-chat OS notifications (secret rooms never notify). Also requests the
  // POST_NOTIFICATIONS permission on first authed mount.
  useChatNotifications();
  // '작성 중' 표시(2026-10-30) — WS `typing` 이벤트를 받아 두고, 메시지를 보낸 사람은 내린다.
  useTypingEvents();
  // 연락처로 친구 자동 추가(2026-10-30) — 처음 한 번 묻고, 켜 두면 하루 한 번 맞춘다(상대에게 알리지 않는다).
  useContactAutoAdd();
  // FCM token registration — the killed-app half of the same feature (#34). The
  // server pushes only to members with no live WS, so the two never double-fire.
  usePushTokenRegistration();
  // 메시지 알림(FCM)이 오면 메시지 소켓을 바로 확인한다 — 앱이 앞에 있을 때 온 알림 ·
  // 알림을 눌러 돌아온 순간 (`remote-push-socket-wake.ts`).
  useRemotePushSocketWake();
  // 아이폰 앱 아이콘 숫자(비밀채팅 제외) — 앱이 꺼져 있을 때는 서버가 알림에 싣는다.
  useAppIconBadge();
  // 안드로이드 홈 화면 위젯(마스티콘) — 아이콘 숫자와 같은 일반채팅 안읽음 수 · 읽은 방 · 알림 끈 방.
  useHomeWidgetSync();
  // 아이폰 편지 Live Activity(다이내믹 아일랜드) 토큰 — 앱이 꺼져 있을 때 서버가 띄운다.
  useClearLetterActivities();
  // 사진 앱에서 공유한 사진 — 받은 묶음을 찾아 보낼 방을 고르는 화면을 연다.
  useShareIntake();
  // ⚠️ Option B 이관 · 레거시 · useModuleAutoConnect · 제거. SoftwareModuleSession
  // 이 · 매 · 5초 · connect() · 로 · useModuleStore.status 를 · ready · 로 · 강제
  // 세팅해서 · 실제 · BLE · 죽어도 · UI · 가 · "연결됨" · 이라고 · 거짓말. Option B
  // 는 · useSecretModuleBootstrap · 이 · 자체 · liveness · 이벤트 · 로 · 재 · 연결
  // 시도 · 하고 · 그 · phase · 를 · useModuleStore.status · 로 · 브릿지. Phase 3
  // 롤백: 아래 · import + call 을 · 복원.
  // Record every connect/disconnect edge for the settings page's history list.

  // ── 미등록 모듈 게이트 ─────────────────────────────────────────────
  //
  // 새 펌웨어는 주인이 정해지기 전(NOT_BOUND)에는 K_seal 을 안 내준다. BLE 연결과
  // 상호 인증은 **성공**하므로 모듈 쪽 연결 LED 는 켜지는데, 앱은 세션을 못 열어
  // 계속 "연결 안 됨" 으로 남는다 — 사용자에겐 고장으로 보인다(2026-09-08 실기기).
  //
  // 풀리는 길은 재시도가 아니라 **모듈 번호로 최초 등록**뿐이라, 그 화면으로 직접
  // 데려간다. 등록 화면은 이미 완성돼 있었고 설정 안에만 있어서 아무도 못 찾았다.
  //
  // 한 번만 민다(`push`): 모듈 없이도 일반채팅은 되므로 가둬 두지 않는다. 대신
  // 등록이 끝나 `not_bound` 가 풀리면 ref 를 되돌려, 나중에 모듈을 초기화해 다시
  // 미등록이 되면 그때 또 안내한다.
  const moduleNotBound = useSecretModuleStore((s) => s.errorKind === 'not_bound');
  const enrollmentFlowActive = useSecretModuleStore((s) => s.enrollmentFlowActive);
  const moduleReady = useSecretModuleStore((s) => s.phase === 'ready');
  const pathname = usePathname();
  const router = useRouter();
  const sentToEnrollRef = useRef(false);
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return;
    // ⚠️ 재장전은 **등록이 실제로 성공했을 때**만 한다.
    //
    // 예전엔 `!moduleNotBound` 만 보고 풀었는데, 그 조건은 등록과 무관하게도 참이 된다:
    // 등록 화면을 열었다 닫으면 부트스트랩이 `clearError()` 로 판단을 지우기 때문이다
    // (등록 흐름이 끝났으니 한 번은 다시 물어보자는 취지다). 그러면
    //   화면 진입 → 사용자가 그냥 나감 → errorKind 초기화 → ref 재장전 →
    //   부트스트랩 재시도 → 여전히 미등록 → **다시 등록 화면으로 밀어넣기**
    // 가 끝없이 돈다. 모듈을 아직 등록하지 않은 사용자는 등록을 마치기 전까지 이
    // 화면을 빠져나갈 수 없다 — 바로 위 주석이 "가둬 두지 않는다" 고 적어 둔 것과
    // 정반대다. `phase==='ready'` 는 K_seal 을 실제로 받아 온 상태라 이 되돌이가 없다.
    if (moduleReady) {
      sentToEnrollRef.current = false;
      return;
    }
    if (!moduleNotBound) return;
    // 등록 화면이 스스로 연결하는 동안에는 끼어들지 않는다(그 화면이 켜 두는 플래그).
    if (enrollmentFlowActive) return;
    if (pathname === '/device-registration') return;
    if (sentToEnrollRef.current) return;
    sentToEnrollRef.current = true;
    router.push('/device-registration');
  }, [status, moduleNotBound, moduleReady, enrollmentFlowActive, pathname, router]);

  // 서버에 이 계정이 아직 있는지 **로그인된 껍데기에서 한 번은 확인한다.**
  //
  // 계정이 사라지면(운영 DB 초기화 · 계정 삭제) 서버는 401 이 아니라 `GET /me` 404 로
  // 답한다(client.ts 의 `isAccountGone` 주석). 그런데 이 조회는 친구·프로필·설정
  // 화면에서만 나가서, 채팅 목록만 보고 있는 사용자는 **계정이 없어졌는데도 로그인된
  // 채로 남고 폰에는 평문이 그대로** 있었다. 여기서 부르면 어느 화면에 있든 걸린다.
  //
  // 같은 queryKey 라 TanStack 이 합쳐 주므로 다른 화면과 중복 요청이 되지 않는다.
  useMe();

  useModuleConnectionLogRecorder();
  if (status !== AUTH_STATUS.authenticated) {
    return <Redirect href="/welcome" />;
  }
  return (
    <View style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false }}>
        {/* 'Start Conversation' 은 목록 **위에** 뜨는 바텀시트다(2026-08 목업). 보통
            push 로 밀면 목록이 사라져 시트만 남는데, 목업은 뒤 목록이 비친다 — 그래서
            이 라우트만 투명 모달로 띄운다. 나머지 라우트는 파일 기반 기본값 그대로다
            (여기 Screen 을 하나 선언해도 다른 라우트는 영향을 받지 않는다).
            애니메이션은 **화면이 아니라 시트 안에서** 그린다('none'): 어둠은 제자리에서
            짙어지고 시트만 아래에서 올라온다. slide_from_bottom 은 어둠까지 같이 밀려
            올라와 부자연스러웠다 — `useSheetEntrance` 주석 참조. */}
        <Stack.Screen
          name="new-conversation"
          options={{ presentation: 'transparentModal', animation: 'none' }}
        />
        {/* 마스티콘 만들기 — 밀어서 뒤로가기를 끈다. 판 위에서 긋다 화면이 닫히면 그리던 게 확인
            없이 사라진다. 뒤로는 화면의 ‹ · 취소 · 안드로이드 뒤로 버튼(한 단계씩)으로. */}
        <Stack.Screen name="masticon-maker" options={{ gestureEnabled: false }} />
        {/* 픽셀 캐릭터도 같은 이유 — 밀어서 나가면 저장 안 한 조합이 확인 없이 사라진다. */}
        <Stack.Screen name="character-maker" options={{ gestureEnabled: false }} />
        {/* 채팅방이 위에 열려 있는 동안 뒤의 탭(채팅 목록 · 친구)은 다시 그리지 않는다
            (2026-10-22 · 안드로이드 체감 속도). 메시지가 올 때마다 가려진 목록이 행을 전부 다시
            그렸다 — 줄마다 스와이프 제스처까지 붙어 있어 활발한 대화에서 그만큼 버벅였다. 돌아오면
            그때 한 번 최신 상태로 그린다(구독 · 알림은 그대로 돈다). */}
        <Stack.Screen name="(tabs)" options={{ freezeOnBlur: true }} />
      </Stack>
      <ModuleStatusOverlay />
      {/* 포그라운드 새 메시지 인앱 배너 — OS 알림은 백그라운드 전용. */}
      <InAppNotificationBanner />
      <PokeBanner />
      <PokeReactSheet />
      {/* ⚠️ 이게 여기 없어서 인증 후 화면의 토스트는 **한 번도 뜬 적이 없었다**.
          `(auth)/_layout.tsx` 에만 붙어 있었는데, 내 프로필의 고유번호 복사처럼
          로그인 뒤에 부르는 곳이 이미 있었다. */}
      <Toast />
    </View>
  );
}
