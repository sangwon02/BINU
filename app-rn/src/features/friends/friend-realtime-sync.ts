import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { friendsKeys } from '@/api/hooks/useFriends';
import { chatSocket } from '@/api/ws/socket-client';

/**
 * App-level realtime friend-request sync.
 *
 * The server already pushes social-relation changes to the affected user over
 * `/ws` (server `services/friends.py`: `create_friend_request` →
 * `friend.request.created`, `accept_friend_request` → `friend.request.accepted`,
 * via `send_user`). Legacy Android consumes these in
 * `RemoteFriendsRepository`'s init listener and re-pulls friends + requests, so a
 * new/accepted request shows up WITHOUT a manual refresh. This is the RN port of
 * that behavior: on any social-relation event, invalidate the friends
 * react-query caches so `/friends` and `/friends/requests` refetch immediately.
 *
 * Pure client change — the frozen server/WS contract is untouched; the app was
 * simply not listening for frames the server was already sending.
 *
 * Mirrors the `useAppBlastPurge` app-level subscription pattern (a pure handler
 * + a thin always-mounted hook) so a request landing while the friends tab is
 * closed is still reflected next time it shows.
 */

/**
 * Social-relation WS event types that should refresh the friends views. Matches
 * the legacy `RemoteFriendsRepository` set exactly. Subscribing to a type the
 * server does not currently emit is harmless (the handler simply never fires);
 * keeping the full set preserves parity if/when those pushes are enabled.
 */
export const FRIEND_REALTIME_EVENT_TYPES = [
  'friend.request.created',
  'friend.request.accepted',
  'friend.request.rejected',
  'friend.removed',
] as const;

export interface FriendRealtimeDeps {
  /** Re-pull the friends views (legacy `refreshFriends` + `refreshFriendRequests`). */
  invalidate: () => void;
}

/**
 * Trigger a friends refresh for a social-relation event. Returns true when
 * `type` is a recognized event (and the refresh ran), false otherwise — same
 * shape as `handleAppBlastSignal` so it can be unit-tested without React.
 */
export function handleFriendRealtimeEvent(type: string, deps: FriendRealtimeDeps): boolean {
  if (!(FRIEND_REALTIME_EVENT_TYPES as readonly string[]).includes(type)) return false;
  deps.invalidate();
  return true;
}

/**
 * Invalidate both friends query families: incoming requests and the friend list
 * (prefix-matches every `['friends','list', query]`). Same key strategy as
 * `useAcceptFriendRequest`'s onSuccess.
 *
 * 2026-10-27: 차단 목록과 열린 프로필도 다시 받는다. 예전엔 "관계가 바뀌어도 열린 프로필은
 * 낡지 않는다" 고 보고 프로필을 남겼는데, 이제 프로필이 관계 칸(`follow_relation` · `can_message`)
 * 과 서로 추가일 때만 오는 모듈 상태를 싣는다 — 상대가 나를 추가 취소 · 차단(`friend.removed`)
 * 하거나 요청을 수락하면 그 화면이 바로 바뀌어야 한다. 서버가 따로 새 이벤트를 보내지 않고
 * 이 네 가지로 다 알린다.
 */
export function invalidateFriendQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
  void queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
  // 상대가 내 요청을 수락하면 서버가 요청자(나)에게 `friend.request.accepted` 를
  // 보낸다 — 그 순간 "보낸 요청" 에서 빠지고 친구 목록으로 옮겨가야 한다.
  void queryClient.invalidateQueries({ queryKey: friendsKeys.sentRequests() });
  void queryClient.invalidateQueries({ queryKey: friendsKeys.blocks() });
  void queryClient.invalidateQueries({ queryKey: ['friends', 'profile'] });
}

/**
 * Subscribe the friend-request realtime sync for the lifetime of the authed
 * shell. Mount once near the app root (before the auth early-return, per Rules
 * of Hooks) so a created/accepted/rejected request — or a removal — refreshes
 * the friends views regardless of which screen is mounted.
 */
export function useFriendRequestSync(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const invalidate = () => invalidateFriendQueries(queryClient);
    const offs = FRIEND_REALTIME_EVENT_TYPES.map((type) =>
      chatSocket.onType(type, () => handleFriendRealtimeEvent(type, { invalidate })),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [queryClient]);
}
