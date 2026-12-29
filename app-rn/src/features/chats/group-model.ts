import type { ConversationSummary } from '@/api/schemas/conversations';
import { MEMBER_ROLE, type GroupMember, type MemberRole } from '@/api/schemas/group';
import { translate } from '@/features/i18n/language-store';

/**
 * Pure group-conversation (#17) logic, ported from Kotlin `ChatUiModels` +
 * `GroupInfoScreen` sorting + `ChatRoomUiState.canPostMessage`. React-free so it
 * is unit-testable without rendering (RNTL + React 19 can't mount — see #16).
 */

const ROLE_RANK: Record<string, number> = {
  [MEMBER_ROLE.owner]: 3,
  [MEMBER_ROLE.admin]: 2,
  [MEMBER_ROLE.member]: 1,
};

/** Numeric rank for a (possibly unknown) role string. Unknown → 0 (below member). */
export function roleRank(role: string | null | undefined): number {
  return role ? (ROLE_RANK[role] ?? 0) : 0;
}

/** Badge for a role, or '' for a plain member (no badge shown). */
export function roleLabel(role: string | null | undefined): string {
  if (role === MEMBER_ROLE.owner) return translate('Owner', '방장');
  if (role === MEMBER_ROLE.admin) return translate('Admin', '관리자');
  return '';
}

/** A conversation is a group when the server types it `group`. */
export function isGroupConversation(summary: Pick<ConversationSummary, 'type'>): boolean {
  return summary.type.toLowerCase() === 'group';
}

/**
 * 방 id 만으로 그룹인지 판정한다 — 대화 요약(`type`)이 없는 자리에서 쓴다.
 *
 * 그룹 id 는 클라이언트가 파생한다: `g_<64 hex>`(일반) · `sg_<64 hex>`(비밀,
 * 일반 그룹 위에 K_author 층). 1:1 방 id 는 이 접두를 가질 수 없으므로 접두만으로
 * 판별이 선다 — `leave-conversation.ts::shouldRunE2eeGroupLeave` 가 같은 근거로
 * 같은 판정을 하고 있었고, 설정 시트도 인라인으로 한 번 더 적고 있었다. 같은
 * 규칙이 세 군데 흩어져 있으면 접두가 늘었을 때 한 곳만 고쳐진다.
 */
export function isGroupRoomId(roomId: string): boolean {
  return roomId.startsWith('g_') || roomId.startsWith('sg_');
}

/**
 * 비밀 그룹인가 (`sg_` 접두).
 *
 * 비밀 그룹도 **서버에 방이 있다** — `POST /conversations/group` 으로 만들어지고
 * (`new-group.tsx` 의 prefix 분기), 따라서 멤버 · 공지 · 초대 토큰은 일반 그룹과
 * **같은 REST** 를 탄다. 다른 것은 메시지 본문뿐이다(K_author 재봉인). 화면 문구가
 * 이 경계를 잘못 말하면 사용자는 서버가 못 보는 것을 본다고 믿거나 그 반대가 된다.
 */
export function isSecretGroupRoomId(roomId: string): boolean {
  return roomId.startsWith('sg_');
}

/**
 * Member list order for GroupInfo: owner → admin → member, then nickname
 * (Korean locale, case-insensitive). Pure + stable (ties broken by username).
 */
export function sortGroupMembers(members: readonly GroupMember[]): GroupMember[] {
  return [...members].sort((a, b) => {
    const rank = roleRank(b.role) - roleRank(a.role);
    if (rank !== 0) return rank;
    const byNick = a.nickname.localeCompare(b.nickname, 'ko');
    if (byNick !== 0) return byNick;
    return a.username.localeCompare(b.username);
  });
}

/** owner/admin may manage members, notice, info, and invites. */
export function canManageGroup(myRole: string | null | undefined): boolean {
  return myRole === MEMBER_ROLE.owner || myRole === MEMBER_ROLE.admin;
}

/** Only the owner may transfer ownership / grant-revoke admins / change settings. */
export function isOwner(myRole: string | null | undefined): boolean {
  return myRole === MEMBER_ROLE.owner;
}

/**
 * Composer gate (Kotlin `ChatRoomUiState.canPostMessage`): when owner-only mode
 * is on, plain members cannot post. owner/admin always can. Cold-start defaults
 * to `true` (server rejects if wrong), matching the legacy behavior.
 */
export function canPostMessage(
  isOwnerOnlyPost: boolean | null | undefined,
  myRole: string | null | undefined,
): boolean {
  if (!isOwnerOnlyPost) return true;
  return myRole === MEMBER_ROLE.owner || myRole === MEMBER_ROLE.admin;
}

/**
 * An actor can kick/manage a target only when strictly out-ranking them
 * (Kotlin: cannot kick equal/higher role). Self is handled by the caller
 * (self-leave is always allowed).
 */
export function canActOnMember(actorRole: MemberRole | string, targetRole: string): boolean {
  return roleRank(actorRole) > roleRank(targetRole);
}

export { MEMBER_ROLE };
export type { GroupMember, MemberRole };
