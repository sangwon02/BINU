import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { conversationSummarySchema, type ConversationSummary } from '@/api/schemas/conversations';
import {
  addMembersRequestSchema,
  addMembersResponseSchema,
  createGroupRequestSchema,
  createInviteRequestSchema,
  grantAdminsRequestSchema,
  grantAdminsResponseSchema,
  groupMemberSchema,
  inviteTokenSchema,
  joinByInviteRequestSchema,
  removeMemberResponseSchema,
  transferOwnerRequestSchema,
  transferOwnerResponseSchema,
  updateGroupInfoRequestSchema,
  updateGroupSettingsRequestSchema,
  updateNoticeRequestSchema,
  type GroupMember,
  type InviteToken,
  type RemoveMemberResponse,
  type TransferOwnerResponse,
} from '@/api/schemas/group';

/**
 * TanStack Query hooks for the group-conversation (#17) domain. Server state
 * (members, invites) lives here; each response is validated through its zod
 * schema. Mirrors the mutation/invalidation pattern of `useFriends`.
 *
 * The server returns the updated `ConversationSummary` for info/notice/settings/
 * owner mutations, so those invalidate `['conversations']` (the home list) to
 * pull the fresh title/notice/role. Member/admin mutations additionally
 * invalidate the room's member list.
 */

export const groupKeys = {
  members: (roomId: string) => ['group', 'members', roomId] as const,
  invites: (roomId: string) => ['group', 'invites', roomId] as const,
};

/** Per-item safeParse so one malformed member/invite row never blanks the list. */
function parseList<T>(raw: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    const parsed = parse(item);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

export function parseGroupMembers(raw: unknown): GroupMember[] {
  return parseList(raw, (item) => {
    const r = groupMemberSchema.safeParse(item);
    return r.success ? r.data : null;
  });
}

export function parseInviteTokens(raw: unknown): InviteToken[] {
  return parseList(raw, (item) => {
    const r = inviteTokenSchema.safeParse(item);
    return r.success ? r.data : null;
  });
}

// --- creation / join ----------------------------------------------------------

export interface CreateGroupVars {
  /**
   * Client-generated Group ID · 시그널 Groups V2 정합 (2026-08-05).
   * 형식 · `g_<64 hex>` · 66자 · groupMasterKey (32B) HKDF-SHA256 파생.
   * caller · `generateGroupIdentity('g')` · 결과 · id 그대로 전달.
   */
  id: string;
  title: string;
  memberUsernames: string[];
  maxMembers?: number | null;
}

/**
 * `POST /conversations/group` — create a group and return its summary.
 *
 * 시그널 Groups V2 정합 (2026-08-05 · Phase A) · `vars.id` 는 · 앱이 · 클라
 * 사이드 · groupMasterKey (32B) 로부터 · HKDF-SHA256 파생한 · 256-bit
 * `g_<64 hex>` · 서버는 · master key 안 봄 · id 저장만.
 *
 * 실 · 생성 흐름 · `crypto/group/group-identity.ts::generateGroupIdentity('g')`
 * · 로 · 만든 · GroupIdentity 를 · caller 가 · 먼저 · SecureStore 저장 후 · 이
 * mutation · 호출.
 */
export function useCreateGroup() {
  const queryClient = useQueryClient();
  return useMutation<ConversationSummary, Error, CreateGroupVars>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationsGroup, {
        method: 'POST',
        body: createGroupRequestSchema.parse({
          id: vars.id,
          title: vars.title,
          member_usernames: vars.memberUsernames,
          max_members: vars.maxMembers ?? null,
        }),
        schema: conversationSummarySchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });
}

/** `POST /conversations/join` — join a group via invite token. */
export function useJoinByInvite() {
  const queryClient = useQueryClient();
  return useMutation<ConversationSummary, Error, { token: string }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationsJoin, {
        method: 'POST',
        body: joinByInviteRequestSchema.parse({ invite_token: vars.token }),
        schema: conversationSummarySchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });
}

// --- members ------------------------------------------------------------------

/** `GET /conversations/{id}/members`. */
export function useGroupMembers(roomId: string) {
  return useQuery<GroupMember[]>({
    queryKey: groupKeys.members(roomId),
    queryFn: async () =>
      parseGroupMembers(await apiClient.request(endpoints.conversationMembers(roomId))),
    enabled: roomId.length > 0,
  });
}

export function useAddMembers(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<{ added: string[] }, Error, { usernames: string[] }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationMembers(roomId), {
        method: 'POST',
        body: addMembersRequestSchema.parse({ usernames: vars.usernames }),
        schema: addMembersResponseSchema,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: groupKeys.members(roomId) });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

/** `DELETE /conversations/{id}/members/{username}` — kick or self-leave. */
export function useRemoveMember(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<RemoveMemberResponse, Error, { username: string; silent?: boolean }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationMember(roomId, vars.username), {
        method: 'DELETE',
        query: vars.silent ? { silent_leave: true } : undefined,
        schema: removeMemberResponseSchema,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: groupKeys.members(roomId) });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useTransferOwner(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<TransferOwnerResponse, Error, { newOwnerUsername: string }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationOwner(roomId), {
        method: 'PATCH',
        body: transferOwnerRequestSchema.parse({ new_owner_username: vars.newOwnerUsername }),
        schema: transferOwnerResponseSchema,
      }),
    onSuccess: (res) => {
      // ⚠️ 무효화만 하면 서버 왕복이 끝날 때까지 화면이 옛 방장을 그린다. 위임은
      // 누른 사람이 **그 자리에서** 결과를 봐야 하는 동작이라(내 권한이 사라진다)
      // 캐시를 바로 고친다. 서버는 넘겨준 사람을 일반 멤버로 내린다(transfer_group_owner).
      // 서버 목록 키(`conversationsQueryKey()` = ['conversations', 'all'])만 정확히
      // 건드린다 — 접두사 ['conversations'] 아래에는 정책 · 비밀 키 같은 다른 모양의
      // 쿼리도 매달려 있다. (예전엔 ['conversations'] 를 고쳐서 아무 쿼리에도 안 닿았다.)
      queryClient.setQueryData<ConversationSummary[]>(['conversations', 'all'], (prev) =>
        prev === undefined
          ? prev
          : prev.map((c) =>
              c.conversation_id === roomId
                ? { ...c, owner_username: res.owner_username, my_role: 'member' }
                : c,
            ),
      );
      queryClient.invalidateQueries({ queryKey: groupKeys.members(roomId) });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useGrantAdmins(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<{ granted: string[] }, Error, { usernames: string[] }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationAdmins(roomId), {
        method: 'POST',
        body: grantAdminsRequestSchema.parse({ usernames: vars.usernames }),
        schema: grantAdminsResponseSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: groupKeys.members(roomId) }),
  });
}

export function useRevokeAdmin(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error, { username: string }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationAdmin(roomId, vars.username), { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: groupKeys.members(roomId) }),
  });
}

// --- info / notice / settings -------------------------------------------------

export function useUpdateNotice(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<ConversationSummary, Error, { notice: string | null }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationNotice(roomId), {
        method: 'PATCH',
        body: updateNoticeRequestSchema.parse({ notice: vars.notice }),
        schema: conversationSummarySchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });
}

export interface UpdateGroupInfoVars {
  title?: string | null;
  description?: string | null;
  imageUrl?: string | null;
}

export function useUpdateGroupInfo(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<ConversationSummary, Error, UpdateGroupInfoVars>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationInfo(roomId), {
        method: 'PATCH',
        body: updateGroupInfoRequestSchema.parse({
          title: vars.title,
          description: vars.description,
          image_url: vars.imageUrl,
        }),
        schema: conversationSummarySchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });
}

export interface UpdateGroupSettingsVars {
  isOwnerOnlyPost?: boolean | null;
  maxMembers?: number | null;
}

export function useUpdateGroupSettings(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<ConversationSummary, Error, UpdateGroupSettingsVars>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationSettings(roomId), {
        method: 'PATCH',
        body: updateGroupSettingsRequestSchema.parse({
          is_owner_only_post: vars.isOwnerOnlyPost,
          max_members: vars.maxMembers,
        }),
        schema: conversationSummarySchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });
}

// --- invites ------------------------------------------------------------------

/** `GET /conversations/{id}/invites`. */
export function useGroupInvites(roomId: string, enabled = true) {
  return useQuery<InviteToken[]>({
    queryKey: groupKeys.invites(roomId),
    queryFn: async () =>
      parseInviteTokens(await apiClient.request(endpoints.conversationInvites(roomId))),
    enabled: enabled && roomId.length > 0,
  });
}

export function useCreateInvite(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<InviteToken, Error, { expiresInSeconds: number | null }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationInvites(roomId), {
        method: 'POST',
        body: createInviteRequestSchema.parse({ expires_in_seconds: vars.expiresInSeconds }),
        schema: inviteTokenSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: groupKeys.invites(roomId) }),
  });
}

export function useRevokeInvite(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error, { token: string }>({
    mutationFn: (vars) =>
      apiClient.request(endpoints.conversationInvite(roomId, vars.token), { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: groupKeys.invites(roomId) }),
  });
}
