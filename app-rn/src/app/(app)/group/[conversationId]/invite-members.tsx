import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { useGroupMembers } from '@/api/hooks/useGroups';
import type { FriendSummary } from '@/api/schemas/friends';
import { PeoplePickerScreen } from '@/features/chats/components/people-picker-screen';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { isSecretGroupRoomId } from '@/features/chats/group-model';
import { useInviteRequestStore } from '@/features/chats/invite-request-store';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useGroupInvitePublicCapability } from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';

/**
 * Invite Members — Figma 3593:40379 (2026-11-03). 참여자 화면의 `+ Invite Members`(방장만)에서 온다.
 * 화면 모양과 검색 모드는 {@link PeoplePickerScreen} 이 갖는다.
 *
 * ## 누가 목록에 뜨나
 *
 * 일반 단톡은 서버가 `group_invite_public` 을 알리면 **내가 추가한 사람 전부**(서로 추가 + 공개 계정
 * 한쪽 추가 · 2026-11-05), 모르는 서버면 서로 추가한 친구만이다. 비밀 단톡은 언제나 서로 추가한
 * 친구만이다. 그 밖의 사람은 서버도 403 으로 막는다. 어느 쪽이든 이미 방에 있는 사람은 뺀다 — 골라도
 * 서버가 건너뛰어 아무 일도 안 일어난다.
 *
 * ## Continue 는 방이 초대한다
 *
 * 초대는 방 키를 새 멤버에게 봉인해 보내는 일이라 **채팅방의 암호 세션**이 해야 한다. 여기서는
 * 고른 사람만 `invite-request-store` 에 남기고 방으로 돌아간다 — 방이 받아서 한 명씩 초대하고
 * 결과를 한 번에 알린다.
 */
export default function InviteMembersRoute() {
  const t = useT();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const roomId = conversationId ?? '';

  const added = useAddedPeople();
  const groupInvitePublic = useGroupInvitePublicCapability();
  const oneWayAllowed = !isSecretGroupRoomId(roomId) && groupInvitePublic;
  const members = useGroupMembers(roomId);

  const addedPeople = added.people;
  const mutualUsernames = added.mutualUsernames;
  const memberData = members.data;
  const candidates = useMemo(() => {
    const inRoom = new Set((memberData ?? []).map((m) => m.username.toLowerCase()));
    return addedPeople.filter((f) => {
      const key = f.username.toLowerCase();
      return (oneWayAllowed || mutualUsernames.has(key)) && !inRoom.has(key);
    });
  }, [addedPeople, mutualUsernames, oneWayAllowed, memberData]);

  const onContinue = (chosen: FriendSummary[]) => {
    useInviteRequestStore.getState().request(
      roomId,
      chosen.map((f) => ({ username: f.username, nickname: f.nickname })),
    );
    // 방이 스택 아래에 있으면 거기까지 걷어 내고, 없으면 방을 연다 — 방이 요청을 받아 초대한다.
    router.dismissTo(conversationOpenRoute(roomId, isSecretGroupRoomId(roomId)));
  };

  return (
    <PeoplePickerScreen
      title={'Invite\nMembers'}
      testIDPrefix="invite-members"
      rowTestIDPrefix="invite-pick"
      candidates={candidates}
      mutualUsernames={mutualUsernames}
      isLoading={added.isLoading}
      emptyMessage={
        oneWayAllowed
          ? t(
              'No one to invite. Only friends who added each other or public accounts you added can join.',
              '초대할 수 있는 사람이 없어요. 서로 추가한 친구나 내가 추가한 공개 계정만 들어올 수 있어요.',
            )
          : t(
              'No friends to invite. Only friends who added each other can join.',
              '초대할 수 있는 친구가 없어요. 서로 추가한 친구만 들어올 수 있어요.',
            )
      }
      continueLabel={t('Send Invite', '초대 보내기')}
      onContinue={onContinue}
    />
  );
}
