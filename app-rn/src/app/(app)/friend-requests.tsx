import { router } from 'expo-router';

import { useFriendRequests, useSentFriendRequests } from '@/api/hooks/useFriends';
import { FriendRequestsView } from '@/features/friends/components/friend-requests-view';
import { splitRequests } from '@/features/friends/follow-model';
import { useMarkFollowersSeen } from '@/features/friends/new-follower-seen';
import { useFriendRequestActions } from '@/features/friends/use-friend-request-actions';
import { UNFOLLOW_KIND, useRelationActions } from '@/features/friends/use-relation-actions';
import { useSocialCapability } from '@/features/friends/use-social-capability';

/**
 * 친구 요청 모아보기 — 친구 탭 헤더의 요청 아이콘이 연다(2026-10-22).
 *
 * 2026-10-27: 받은 줄 · 보낸 줄을 승인 대기 / 이미 유효한 추가로 갈라 세 구역으로 그린다(받은
 * 요청 · 나를 추가한 사람 · 보낸 요청). 보낸 쪽의 이미 유효한 추가는 친구 탭 목록에 있다. 옛 서버는
 * 줄에 상태가 없어 전부 승인 대기로 갈려 예전 두 구역 그대로이고, 취소 버튼도 없다.
 */
export default function FriendRequestsRoute() {
  const requests = useFriendRequests();
  const sentRequests = useSentFriendRequests();
  const actions = useFriendRequestActions();
  const relation = useRelationActions();
  const capable = useSocialCapability();
  const received = splitRequests(requests.data);
  const sent = splitRequests(sentRequests.data);
  // 이 화면에 뜬 "나를 추가한 사람" 은 봤다 — 친구 탭 배지에서 빠진다.
  useMarkFollowersSeen(received.following);
  return (
    <FriendRequestsView
      requests={received.pending}
      followers={received.following}
      sentRequests={sent.pending}
      isSubmitting={actions.isSubmitting || relation.isSubmitting}
      onAccept={(id) => actions.accept(id)}
      onReject={(id) => actions.decline(id)}
      onFollowBack={(request) => relation.follow(request.username)}
      // 나를 추가한 사람 삭제 = 그 사람의 Follow 를 지운다. 서버의 거절과 같은 일이다.
      onRemoveFollower={(id) => actions.removeFollower(id)}
      onCancelSent={
        capable
          ? (request) => relation.unfollow(request.username, UNFOLLOW_KIND.cancelRequest)
          : undefined
      }
      onOpenPerson={(username) => router.push(`/friend/${username}`)}
      onBack={() => router.back()}
    />
  );
}
