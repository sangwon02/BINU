import type { Href } from 'expo-router';

import { allowNavigate, hrefKey } from '@/lib/navigate-once';

import { conversationRoute } from './new-conversation';

/**
 * Conversation-entry routes — the single source of truth for where the chats
 * "새 대화" button and the FriendProfile actions navigate. Pure + unit-tested so
 * the wiring stays consistent with the NewConversation flow (#34/#36).
 */

/** chats header "새 대화" → the NewConversation modal. */
export const NEW_CONVERSATION_ROUTE = '/new-conversation';

/** 채팅 탭(대화 목록) — 방에서 뒤로가기 했을 때 도착해야 하는 곳. */
export const CHATS_LIST_ROUTE: Href = '/chats';

/** `openConversationFromProfile` 이 쓰는 만큼만 추린 라우터(테스트에서 대역 주입). */
export interface ProfileNavigator {
  dismissTo: (href: Href) => void;
  push: (href: Href) => void;
}

/**
 * 친구 프로필의 [일반 대화] · [비밀 대화] 로 방에 들어갈 때 쓴다.
 *
 * 그냥 `push` 하면 방 위에 프로필이 그대로 깔려 있어서, 대화를 하고 뒤로가기를
 * 누르면 대화 목록이 아니라 **프로필로 되돌아간다**. 방금 말을 걸어 놓고 상대
 * 프로필로 튕기는 흐름을 원하는 사람은 없다.
 *
 * 프로필은 친구 탭에서도, 채팅방 말풍선(아바타·친구 카드)에서도 열린다. 어느
 * 쪽에서 들어왔든 결과가 같아야 하므로, 채팅 목록까지 스택을 걷어낸 뒤
 * (`dismissTo`) 그 위에 방 하나만 올린다. 결과 스택은 항상 [채팅 목록, 방] 이라
 * 뒤로가기는 목록으로 간다.
 *
 * ⚠️ `dismissAll()` + `navigate('/chats')` 조합은 쓰지 않는다 — 실기(시뮬레이터)에서
 * 확인해 보면 `navigate` 가 **탭을 바꾸지 못해서**, 친구 탭에서 출발한 경우 뒤로가기가
 * 채팅 목록이 아니라 친구 탭으로 떨어진다. `dismissTo` 는 대상이 스택에 없으면
 * 현재 화면을 그것으로 교체하므로 두 진입 경로 모두에서 목록에 도달한다.
 */
export function openConversationFromProfile(nav: ProfileNavigator, href: Href): void {
  // 같은 방으로 연달아 두 번 들어오면(비밀 대화 개설 중 재탭, 닫히는 시트 행 연타) 두 번째는
  // 통째로 버린다. 전역 가드(navigate-once)는 push 만 막아서, 그대로 두면 두 번째 dismissTo
  // 가 방금 올린 방을 걷어내 대화 목록으로 떨어진다.
  if (!allowNavigate(`profile-open:${hrefKey(href)}`)) return;
  nav.dismissTo(CHATS_LIST_ROUTE);
  nav.push(href);
}

/** 대화 목록 탭의 route 이름(`navigationRef.getCurrentRoute().name`). */
const CHATS_TAB_ROUTE_NAME = 'chats';
/** 대화 목록이 아닌 탭들 — 여기서 출발하면 탭부터 바꾼다(아래 `openChatRoom`). 탭을 늘리면 여기도. */
const OTHER_TAB_ROUTE_NAMES: readonly string[] = ['friends', 'calendar'];
/** 채팅방 화면의 route 이름 — 일반 · 비밀 · 단톡 모두 이 하나다. */
const CHAT_ROOM_ROUTE_NAME = 'chat/[conversationId]';
const CHAT_ROOM_PATHNAME = '/chat/[conversationId]';

/** `openChatRoom` 이 쓰는 만큼만 추린 라우터(테스트에서 대역 주입). */
export interface ChatRoomNavigator extends ProfileNavigator {
  navigate: (href: Href) => void;
}

/** 지금 맨 위 화면 — `navigationRef.getCurrentRoute()` 가 돌려주는 모양만 추렸다. */
export interface FocusedRouteLike {
  name?: string;
  params?: object;
}

/**
 * 맨 위 화면이 탭(친구 · 채팅 · 캘린더) 자체인가. 탭끼리는 `navigate` 로 바꾸고, 탭 위 화면(방 · 설정 …)에서는
 * `dismissTo` 로 탭 셸까지 걷어낸다 — 탭이 맨 위면 `dismissTo` 가 할 일이 없어 탭이 안 바뀐다(`openChatRoom`).
 */
export function isTabRoute(route: FocusedRouteLike | undefined): boolean {
  const name = route?.name;
  if (name === undefined) return false;
  return name === CHATS_TAB_ROUTE_NAME || OTHER_TAB_ROUTE_NAMES.includes(name);
}

function roomKey(conversationId: unknown, secret: unknown): string | null {
  if (typeof conversationId !== 'string' || conversationId === '') return null;
  // `conversationOpenRoute` 와 같은 판정 — 접두가 비밀이면 비밀이다. `peer` 같은 부가 칸은
  // 뺀다: 목록은 `peer` 를 싣고 알림 · 배너는 안 싣는데, 같은 방이다.
  const isSecret = secret === '1' || /^s[deg]_/.test(conversationId);
  return `${isSecret ? 's' : 'n'}:${conversationId}`;
}

/** 이 href 가 가리키는 방의 비교용 키 — 방이 아니면 null. 일반/비밀 1:1 은 id 가 같아도 다른 방이다. */
export function chatRoomKeyOf(href: Href): string | null {
  if (typeof href === 'string') {
    const m = /^\/chat\/([^/?#]+)(?:\?(.*))?$/.exec(href);
    if (m === null) return null;
    const secret = new URLSearchParams(m[2] ?? '').get('secret');
    return roomKey(decodeURIComponent(m[1]!), secret);
  }
  const obj = href as { pathname?: unknown; params?: Record<string, unknown> };
  if (obj.pathname !== CHAT_ROOM_PATHNAME) return null;
  return roomKey(obj.params?.conversationId, obj.params?.secret);
}

/** 맨 위 화면이 채팅방이면 그 방의 키, 아니면 null. */
export function focusedChatRoomKey(route: FocusedRouteLike | undefined): string | null {
  if (route?.name !== CHAT_ROOM_ROUTE_NAME) return null;
  const params = (route.params ?? {}) as Record<string, unknown>;
  return roomKey(params.conversationId, params.secret);
}

/**
 * 방에 들어가는 **모든** 입구가 지나가는 곳 (2026-10-21).
 *
 * ## 무엇을 보장하나
 *
 * 1. **이미 그 방이 맨 위면 아무것도 안 한다.** 그 방을 보다가 홈으로 나가 그 방 알림을
 *    누르면, 예전엔 같은 방이 한 겹 더 쌓였다 — 뒤로가기를 눌러도 같은 방이 다시 나오고
 *    비밀방은 비밀번호를 또 물었다("같은 창이 두 번 열린다" 제보). 화면이 느려 연타가
 *    800ms 가드를 넘겨 늦게 처리될 때도 이걸로 막힌다 — 그 시점엔 방이 이미 맨 위다.
 * 2. **스택은 언제나 [대화 목록, 방]** 이다. 검색 · 알림 · 다른 방의 비밀대화 카드 ·
 *    그룹 정보 · 친구 탭 어디서 들어왔든 뒤로가기는 대화 목록으로 간다. 목록에서 누른
 *    거면 이미 그 모양이라 `push` 만 한다.
 *
 * `dismissTo` 를 쓰는 이유는 `openConversationFromProfile` 주석과 같다(친구 탭 위의
 * 화면에서 출발해도 대화 목록 탭으로 바뀐다). 단 **친구 탭 자체**가 맨 위면 `dismissTo`
 * 가 할 일이 없어 탭이 그대로였다 — 친구 탭에서 알림을 눌러 들어간 방에서 뒤로가기하면
 * 친구 탭으로 떨어졌다(에뮬 실측). 그때는 `navigate` 로 탭을 바꾼다(탭이 맨 위면 바뀐다).
 * 캘린더 탭(일정 카드 · 알림 · 배너)도 같다.
 *
 * @returns 실제로 연 경우 `'opened'`, 이미 열려 있으면 `'already-open'`, 연타로 버렸으면 `'dropped'`.
 */
export function openChatRoom(
  nav: ChatRoomNavigator,
  href: Href,
  focused: FocusedRouteLike | undefined,
): 'opened' | 'already-open' | 'dropped' {
  const key = chatRoomKeyOf(href);
  if (key !== null && key === focusedChatRoomKey(focused)) return 'already-open';
  if (!allowNavigate(`chat-open:${key ?? hrefKey(href)}`)) return 'dropped';
  const at = focused?.name;
  if (at !== undefined && OTHER_TAB_ROUTE_NAMES.includes(at)) nav.navigate(CHATS_LIST_ROUTE);
  else if (at !== CHATS_TAB_ROUTE_NAME) nav.dismissTo(CHATS_LIST_ROUTE);
  nav.push(href);
  return 'opened';
}

/**
 * FriendProfile "일반 대화 시작": peerUserId 로 바로 진입.
 *
 * P2-CD Step 4 · 정상 1:1 방 개념 폐기 이후 · 서버 방을 만들지 않고 · 라우트
 * param `conversationId` 는 실제로는 상대 user_id 를 담는다. `chat/[conversationId]`
 * 는 그룹이 아니면 이 값을 그대로 peerUserId 로 소비 · `useNormalConversation` 이
 * storage key 로 · 대화 세션 · 로컬 이력을 재개한다.
 */
export function friendNormalChatRoute(peerUserId: string): Href {
  return conversationRoute('normal', peerUserId);
}

// "비밀 대화 시작" no longer has a pure route helper: the secret room must be
// CREATED first (room key + per-recipient ECIES wraps) and entered with the real
// conversation_id — see `useStartSecretConversation` + `conversationRoute('secret', …)`.

/**
 * Open an EXISTING conversation from the chats list / search. A secret room must
 * carry `secret: '1'` — entering `/chat` without it renders the NORMAL thread,
 * which cannot decrypt E2EE (you'd see locked placeholders or nothing).
 * SecretModuleGate (mounted by `/chat?secret=1`) re-provisions the room's keys
 * on re-entry; the legacy `/gate/[id]` screen that used to do this is now a
 * redirect stub to this same route. Normal rooms open the thread directly.
 *
 * `isSecretGroup` 파라미터는 legacy MLS-lite 시절 · `/secret-group/[id]` 로 우회하는
 * 용도였다. P2-E 착수 시 legacy 라우트가 삭제되었으므로 · 이 파라미터는 무시되고
 * 정상 그룹과 동일한 `/chat/[id]` 로 열린다. (P2-E 로 K_author 재봉인 층이 배선되면
 * 그때는 sg_ 접두어 감지 후 별도 gate 로 재분기하는 게 자연스럽다.)
 */
export function conversationOpenRoute(
  conversationId: string,
  isSecret: boolean,
  _isSecretGroup = false,
  peer?: string,
): Href {
  // 방 id 접두가 비밀이라고 말하면 호출자가 뭐라고 했든 비밀로 열어야 한다.
  //
  // ⚠️ 호출자들은 `isSecret` 을 **서버 summary 의 type** 에서 도출한다. 그런데
  // 서버는 비밀 그룹을 type='group' 으로, 방장별 비밀 1:1 을 항상 'secret' 으로
  // 내려준다는 보장이 없다. 하나라도 놓치면 `/chat` 이 **일반 스레드**를 그리고,
  // 그 스레드는 `peerUserId = conversationId` 를 전제하므로 방 id 를 상대 id 로 쓴다
  // → `GET /prekeys/sd_...` 404 → 받는 건 되는데 보내지만 안 된다 (2026-08-22 실측).
  //
  // 진입 경로가 네 개(목록 · 검색 · OS 알림 · 인앱 배너)라 각자 고치면 또 빠진다.
  // 모두가 지나가는 이 지점에서 한 번 막는다. 라우트 화면도 같은 판정을 독립적으로
  // 한 번 더 한다 — 이 헬퍼를 안 거치는 딥링크·복원 경로가 있기 때문이다.
  const secretById = /^s[deg]_/.test(conversationId);
  if (isSecret || secretById) {
    // ⚠️ Option B 이관 · 옛 /gate 는 · SoftwareModuleSession.unlockConversation
    // (wrapped_room_key 언랩) · 을 · 강제 · Option B · 는 · K_author · 기반이라
    // 이 방식 · 안 · 씀 · "내 방 키를 가져오지 못했습니다" · 100% · 유발. 대신
    // /chat 으로 · 직행 · SecretModuleGate · + · SecretE2eeChatThread · 렌더.
    // Phase 3 · 롤백 · 시 · 아래 · return · 을 · /gate · 로 · 원복 · 가능.
    return {
      pathname: '/chat/[conversationId]',
      params: {
        conversationId,
        secret: '1',
        ...(peer !== undefined && peer.length > 0 ? { peer } : {}),
      },
    };
  }
  return { pathname: '/chat/[conversationId]', params: { conversationId } };
}
