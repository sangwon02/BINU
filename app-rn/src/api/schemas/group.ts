import { z } from 'zod';

/**
 * Group-conversation (일반 단톡방, #17) contract. Source of truth = server
 * `routers/group_conversations.py`, `schemas/conversations.py`,
 * `services/group_conversations.py` (`_serialize_member`, `_serialize_invite`)
 * + legacy `GroupConversationsRemoteDtos.kt`.
 *
 * The group ConversationSummary fields live on `conversationSummarySchema`
 * (schemas/conversations.ts) since the server returns them on the same object;
 * this file holds the member / invite / mutation payloads that are group-only.
 */

// --- member -------------------------------------------------------------------

/** Role rank in a group. owner(3) > admin(2) > member(1). */
export const MEMBER_ROLE = {
  owner: 'owner',
  admin: 'admin',
  member: 'member',
} as const;
export type MemberRole = (typeof MEMBER_ROLE)[keyof typeof MEMBER_ROLE];

/** Item of `GET /conversations/{id}/members` (server `_serialize_member`). */
export const groupMemberSchema = z.object({
  username: z.string(),
  /**
   * 사용자가 설정한 공개 식별자(`@handle`). 레거시 행은 없어서 nullish 다 —
   * 그리는 쪽은 `friendHandle()` 로 username 폴백을 태워라.
   *
   * ⚠️ 이 칸이 없던 동안 단톡 화면들은 `@` 뒤에 서버 발급 난수 username
   * (`uxe99po2s1p6x`)을 그대로 찍었다. 친구 목록·프로필은 처음부터 handle 을
   * 받고 있었기 때문에, 같은 사람이 친구 탭에서는 `@user_ab12cd`, 단톡에서는
   * `@uxe99po2s1p6x` 로 보였다.
   */
  handle: z.string().nullish(),
  nickname: z.string(),
  role: z.string().default(MEMBER_ROLE.member),
  joined_at: z.string().nullish(),
  profile_image_url: z.string().nullish(),
});
export type GroupMember = z.infer<typeof groupMemberSchema>;

// --- invite -------------------------------------------------------------------

/** Item of `GET|POST /conversations/{id}/invites` (server `_serialize_invite`). */
export const inviteTokenSchema = z.object({
  token: z.string(),
  room_id: z.string(),
  created_by: z.string(),
  created_at: z.string().nullish(),
  expires_at: z.string().nullish(),
  revoked: z.boolean().default(false),
  deeplink: z.string(),
});
export type InviteToken = z.infer<typeof inviteTokenSchema>;

// --- request payloads ---------------------------------------------------------

/**
 * `POST /conversations/group` body (server `CreateGroupConversationPayload`).
 *
 * 시그널 Groups V2 정합 (2026-08-05 · docs/GROUP_ID_SIGNAL_PARITY.md):
 *   - `id` · 클라이언트 발급 · 256-bit hex
 *     · 정상 그룹 · `g_<64 hex>` · 66자
 *     · 비밀 그룹 · `sg_<64 hex>` · 67자 (P2-E · 정상 그룹 위에 · K_author 층)
 *   - 앱이 · groupMasterKey (32B random) 로부터 · HKDF-SHA256 파생
 *   - 서버는 · master key 절대 안 봄 · id 저장만 · 형식 검증 (pattern)
 */
export const createGroupRequestSchema = z.object({
  id: z.string().regex(/^(?:g|sg|sg_e)_[0-9a-f]{64}$/, '(g|sg|sg_e)_<64 hex>'),
  title: z.string().min(1).max(255),
  member_usernames: z.array(z.string()).default([]),
  max_members: z.number().int().min(2).max(1000).nullish(),
});
export type CreateGroupRequest = z.infer<typeof createGroupRequestSchema>;

/** `POST /conversations/{id}/members` body (server `AddMembersPayload`). */
export const addMembersRequestSchema = z.object({
  usernames: z.array(z.string()).min(1),
});
export type AddMembersRequest = z.infer<typeof addMembersRequestSchema>;

/** `PATCH /conversations/{id}/owner` body (server `TransferOwnerPayload`). */
export const transferOwnerRequestSchema = z.object({
  new_owner_username: z.string().min(1).max(100),
});
export type TransferOwnerRequest = z.infer<typeof transferOwnerRequestSchema>;

/**
 * `PATCH /conversations/{id}/owner` 200 body (server `transfer_group_owner`). 방 요약이
 * 아니다 — 예전엔 `conversationSummarySchema` 로 받아서, 서버에서 위임이 끝났는데도
 * 앱은 파싱 실패로 처리했다(목록 · 왕관 · 방장 버튼이 옛 방장 그대로 남았다).
 */
export const transferOwnerResponseSchema = z.object({
  status: z.string(),
  owner_username: z.string(),
});
export type TransferOwnerResponse = z.infer<typeof transferOwnerResponseSchema>;

/** `POST /conversations/{id}/admins` body (server `GrantAdminsPayload`). */
export const grantAdminsRequestSchema = z.object({
  usernames: z.array(z.string()).min(1),
});
export type GrantAdminsRequest = z.infer<typeof grantAdminsRequestSchema>;

/** `PATCH /conversations/{id}/notice` body (server `UpdateNoticePayload`). */
export const updateNoticeRequestSchema = z.object({
  notice: z.string().nullish(),
});
export type UpdateNoticeRequest = z.infer<typeof updateNoticeRequestSchema>;

/** `PATCH /conversations/{id}/info` body (server `UpdateGroupInfoPayload`). */
export const updateGroupInfoRequestSchema = z.object({
  title: z.string().min(1).max(255).nullish(),
  description: z.string().max(2000).nullish(),
  image_url: z.string().max(500).nullish(),
});
export type UpdateGroupInfoRequest = z.infer<typeof updateGroupInfoRequestSchema>;

/** `PATCH /conversations/{id}/settings` body (server `UpdateGroupSettingsPayload`). */
export const updateGroupSettingsRequestSchema = z.object({
  is_owner_only_post: z.boolean().nullish(),
  max_members: z.number().int().min(2).max(1000).nullish(),
});
export type UpdateGroupSettingsRequest = z.infer<typeof updateGroupSettingsRequestSchema>;

/** `POST /conversations/{id}/invites` body (server `CreateInvitePayload`).
 *  `expires_in_seconds` null = never expires; default 7 days (604800). */
export const createInviteRequestSchema = z.object({
  expires_in_seconds: z.number().int().min(60).nullish(),
});
export type CreateInviteRequest = z.infer<typeof createInviteRequestSchema>;

/** `POST /conversations/join` body (server `JoinByInvitePayload`). */
export const joinByInviteRequestSchema = z.object({
  invite_token: z.string().min(1).max(64),
});
export type JoinByInviteRequest = z.infer<typeof joinByInviteRequestSchema>;

// --- response envelopes -------------------------------------------------------

/** `POST /conversations/{id}/members` 200 body. */
export const addMembersResponseSchema = z.object({
  added: z.array(z.string()).default([]),
});

/** `POST /conversations/{id}/admins` 200 body. */
export const grantAdminsResponseSchema = z.object({
  granted: z.array(z.string()).default([]),
});

/** `DELETE /conversations/{id}/members/{username}` 200 body. */
export const removeMemberResponseSchema = z.object({
  status: z.string(),
  room_dropped: z.boolean().default(false),
  new_owner: z.string().nullish(),
});
export type RemoveMemberResponse = z.infer<typeof removeMemberResponseSchema>;
