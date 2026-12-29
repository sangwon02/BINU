import { useConversations } from '@/api/hooks/useConversations';
import { useGroupMembers } from '@/api/hooks/useGroups';
import type { ConversationSummary } from '@/api/schemas/conversations';
import type { GroupMember } from '@/api/schemas/group';

import { canPostMessage, isGroupConversation } from './group-model';

export interface GroupRoomState {
  summary: ConversationSummary | undefined;
  isGroup: boolean;
  members: GroupMember[];
  /** Owner-only gate (#17): false when a plain member can't post. */
  canPost: boolean;
  /** Full conversation list (for forward targets). */
  conversations: ConversationSummary[];
}

/**
 * Group (#17) state for a ChatRoom, resolved from the conversations list cache
 * (there is no single-room endpoint — same limitation as the Kotlin repo).
 * Members are fetched only for group rooms (empty roomId disables the query).
 *
 * Kept in its own hook so the derivation (optional-chained `find`, conditional
 * member fetch) is analyzed independently by the React Compiler rather than
 * tainting the host thread component's memoized send/save callbacks.
 */
export function useGroupRoom(roomId: string): GroupRoomState {
  const conversations = useConversations();
  const summary = conversations.data?.find((c) => c.conversation_id === roomId);
  const isGroup = summary ? isGroupConversation(summary) : false;
  const membersQuery = useGroupMembers(isGroup ? roomId : '');
  return {
    summary,
    isGroup,
    members: membersQuery.data ?? [],
    canPost: summary ? canPostMessage(summary.is_owner_only_post, summary.my_role) : true,
    conversations: conversations.data ?? [],
  };
}
