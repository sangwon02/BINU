import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import type { FriendSummary } from '@/api/schemas/friends';
import { PeoplePickerScreen } from '@/features/chats/components/people-picker-screen';
import { memberKey } from '@/features/friends/friend-groups-model';
import { useFriendGroupsStore } from '@/features/friends/friend-groups-store';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useT } from '@/features/i18n/language-store';

/**
 * 친구 그룹 멤버 편집 — 친구 탭 그룹 줄의 연필이 연다. 체크를 켜고 끄고 `완료` 를 눌러야 저장되고, `이전` 은
 * 그대로 버린다. 그룹은 이 기기에만 있어서 서버에는 아무것도 안 나간다.
 *
 * 저장은 목록에 보이는 사람만 건드린다 — 친구를 끊어 지금 안 보이는 멤버는 다시 추가하면 돌아오는 값이다.
 */
export default function FriendGroupMembersRoute() {
  const t = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const group = useFriendGroupsStore((s) => s.groups.find((g) => g.id === id));
  const added = useAddedPeople();
  const candidates = added.people;
  const members = group?.members;
  const initialSelected = useMemo(() => members ?? [], [members]);

  // 그룹이 사라진 링크 — 빈 화면에 갇히지 않게 친구 탭으로 돌려보낸다.
  if (group === undefined) return <Redirect href="/friends" />;

  const onContinue = (chosen: FriendSummary[]) => {
    const picked = new Set(chosen.map((f) => memberKey(f.username)));
    const current = new Set(group.members);
    const { setMember } = useFriendGroupsStore.getState();
    for (const person of candidates) {
      const key = memberKey(person.username);
      if (picked.has(key) !== current.has(key)) {
        setMember(group.id, person.username, picked.has(key));
      }
    }
    router.back();
  };

  return (
    <PeoplePickerScreen
      title={'Edit\nMembers'}
      subtitle={group.name}
      testIDPrefix="friend-group-members"
      rowTestIDPrefix="friend-group-pick"
      candidates={candidates}
      mutualUsernames={added.mutualUsernames}
      isLoading={added.isLoading}
      emptyMessage={t('No friends to add yet.', '넣을 수 있는 친구가 아직 없어요.')}
      continueLabel={t('Done', '완료')}
      initialSelected={initialSelected}
      allowEmpty
      onContinue={onContinue}
    />
  );
}
