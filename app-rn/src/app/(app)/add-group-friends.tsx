import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';

import type { FriendSummary } from '@/api/schemas/friends';
import { NoticeDialog } from '@/components/notice-dialog';
import { PeoplePickerScreen } from '@/features/chats/components/people-picker-screen';
import {
  directGroupPeople,
  groupNameRoute,
  prefilledGroupTitle,
  secretNoticeItems,
} from '@/features/chats/creation-funnel';
import { displayName } from '@/features/friends/friends-model';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useGroupInvitePublicCapability } from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

/**
 * 1:1 방에서 친구를 더해 단체방 만들기 — 설정 시트의 `친구 추가` 에서 온다.
 *
 * 카카오톡에서 1:1 방에 사람을 부르면 새 단톡방이 생기는 것과 같다. 원래 1:1 방은 그대로 남고, 여기서
 * 고른 사람 + 그 방의 상대로 새 방을 만든다. 이름 걸음부터는 기존 `new-group` 퍼널이고, 비밀 1:1 은
 * `secret=1` 로 비밀 단체방이 된다.
 *
 * ## 누가 목록에 뜨나
 *
 * 함께할 수 있는 사람 중 상대와 나를 뺀 사람({@link directGroupPeople}). 일반 1:1 은 서버가
 * `group_invite_public` 을 알리면 내가 추가한 공개 계정까지, 모르는 서버 · 비밀 1:1 은 서로 추가한
 * 친구만이다(2026-11-05). `new-group` 은 같은 기준의 목록에 없는 이름을 조용히 빼고, 서버는 기준 밖의
 * 사람이 섞이면 방 만들기 전체를 403 으로 막는다. 그래서 상대가 목록에 없으면 아무도 고를 수 없고
 * 이유만 보여 준다. 시트에서 한 번 걸렀어도 그 판정은 캐시라, 상대가 그 사이 친구를 끊었거나 비공개로
 * 바꿨으면 여기서 걸린다.
 */
export default function AddGroupFriendsRoute() {
  const t = useT();
  const params = useLocalSearchParams<{ peer?: string; secret?: string }>();
  const secret = params.secret === '1';
  const myUsername = useAuthStore((s) => s.username);
  const added = useAddedPeople();
  const groupInvitePublic = useGroupInvitePublicCapability();
  const oneWayAllowed = !secret && groupInvitePublic;
  // 비밀 대화는 고르기 전에 안내부터 띄운다 — `friend-picker/[mode]` 와 같다.
  const [noticeOpen, setNoticeOpen] = useState(secret);

  // 친구 목록 캐시는 최대 30초 낡았고, 소켓이 끊겼으면 `friend.removed` 도 못 받는다. 상대가 친구를
  // 끊은 뒤라면 끝까지 가서야 403 을 만나니 들어올 때 한 번 다시 받는다.
  useEffect(() => {
    void added.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addedPeople = added.people;
  const mutualUsernames = added.mutualUsernames;
  const { peer, candidates } = useMemo(
    () =>
      directGroupPeople(addedPeople, mutualUsernames, params.peer ?? '', myUsername, oneWayAllowed),
    [addedPeople, mutualUsernames, params.peer, myUsername, oneWayAllowed],
  );

  const onContinue = (chosen: FriendSummary[]) => {
    if (peer === null) return;
    const members = [peer, ...chosen];
    router.push(
      groupNameRoute(
        members.map((f) => f.username),
        secret,
        prefilledGroupTitle(members.map(displayName)),
      ),
    );
  };

  const emptyMessage = () => {
    if (peer !== null) {
      return oneWayAllowed
        ? t(
            'No one to add. Only friends who added each other or public accounts you added can join.',
            '더할 수 있는 사람이 없어요. 서로 추가한 친구나 내가 추가한 공개 계정만 단체방에 들어올 수 있어요.',
          )
        : t(
            'No friends to add. Only friends who added each other can join.',
            '더할 수 있는 친구가 없어요. 서로 추가한 친구만 단체방에 들어올 수 있어요.',
          );
    }
    if (added.isError) {
      return t(
        "Couldn't load your friends. Please try again in a moment.",
        '친구 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.',
      );
    }
    return oneWayAllowed
      ? t(
          'Only friends who added each other or public accounts you added can be in a group chat.',
          '단체방에는 서로 추가한 친구나 내가 추가한 공개 계정만 함께할 수 있어요.',
        )
      : t(
          'Only friends who added each other can be in a group chat.',
          '단체방에는 서로 추가한 친구만 함께할 수 있어요.',
        );
  };

  return (
    <>
      <NoticeDialog
        visible={noticeOpen}
        title="Notice"
        items={secretNoticeItems()}
        testIDPrefix="secret-notice"
        closeLabel={t('Close notice', '안내 닫기')}
        onDismiss={() => setNoticeOpen(false)}
      />
      <PeoplePickerScreen
        title={t('Add\nFriends', '친구 추가')}
        testIDPrefix="add-group-friends"
        rowTestIDPrefix="add-group-pick"
        candidates={candidates}
        mutualUsernames={mutualUsernames}
        isLoading={added.isLoading}
        emptyMessage={emptyMessage()}
        onContinue={onContinue}
      />
    </>
  );
}
