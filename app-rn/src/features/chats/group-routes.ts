import type { Href } from 'expo-router';

/**
 * Group-conversation (#17) entry routes — single source of truth for where the
 * group-create, group-info, invite-share and invite-join screens live. Pure so
 * the wiring stays consistent (mirrors `entry-routes.ts`). The deeplink
 * `binu://join/{token}` maps to the `/join/[token]` route via the app scheme.
 *
 * 2026-08-09 복원 노트 — `/group/[conversationId]`(정보) 와 그 하위
 * `/invite`(초대 링크·QR) 라우트는 "레거시 고아" 로 판단돼 한 번 삭제됐다. 판단의
 * 절반은 맞았다: 유일한 진입 경로가 죽은 평문 스레드(`normal-chat-thread.tsx`)라
 * 실제로 열리지 않았다. 나머지 절반이 틀렸다 —
 *   • 서버 라우터(`api/routers/group_conversations.py` 의 `/members` `/notice`
 *     `/info` `/settings` `/owner` `/admins` `/invites`)는 전부 살아 있고,
 *   • 비밀 그룹(`sg_`)도 `POST /conversations/group` 으로 만들어지므로 **같은
 *     REST 를 탄다**(서버가 멤버·공지를 아는 축은 그대로다),
 *   • 초대를 **받는** 쪽(`/join/[token]` + `useJoinByInvite`)은 지금도 동작해,
 *     링크를 **만들** 화면만 없는 반쪽 상태였다.
 * 그래서 화면을 되살리고, 이번에는 **실제 진입점**(방 설정 시트의 그룹 섹션)까지
 * 함께 뚫었다. 진입점이 없는 화면은 다음 감사에서 또 지워진다.
 */

/** New-conversation "단톡방 만들기" → the multi-select group-create screen. */
export const NEW_GROUP_ROUTE = '/new-group';

/**
 * 단톡방 정보 (공지 · 멤버 · 권한 · 초대). 진입점은 방 설정 시트의 그룹 섹션이다.
 *
 * ⚠️ 헤더에 슬롯을 새로 뚫지 않는다 — `ChatRoomHeader` 는 일반 1:1 · 일반 그룹 ·
 * 비밀 그룹이 공유하는 컴포넌트라, 액션 하나를 더하면 세 방의 상단바가 같이 바뀐다
 * (`normal-group-thread-e2ee.tsx` 의 멤버 초대 주석이 같은 이유로 입력창을 골랐다).
 */
export function groupInfoRoute(conversationId: string): Href {
  return { pathname: '/group/[conversationId]', params: { conversationId } };
}

/** 초대 링크·QR 생성/폐기 화면 (단톡방 정보 → 초대 링크). */
export function inviteShareRoute(conversationId: string): Href {
  return { pathname: '/group/[conversationId]/invite', params: { conversationId } };
}

/**
 * 멤버 초대 — 친구를 여러 명 골라 이 방에 부른다(Figma 3593:40379, 2026-11-03). 진입점은 참여자
 * 화면의 `+ Invite Members`(방장만). 실제 초대는 방이 한다(`invite-request-store`).
 */
export function inviteMembersRoute(conversationId: string): Href {
  return { pathname: '/group/[conversationId]/invite-members', params: { conversationId } };
}

/** Deeplink target for `binu://join/{token}`. */
export function inviteJoinRoute(token: string): Href {
  return { pathname: '/join/[token]', params: { token } };
}
