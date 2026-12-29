import { fireEvent, render, within } from '@testing-library/react-native';
import React from 'react';

import type { FriendSummary } from '@/api/schemas/friends';
import { FriendGroupsSection } from '@/features/friends/components/friend-groups-section';
import type { FriendGroupSection } from '@/features/friends/friend-groups-model';
import { useLanguageStore } from '@/features/i18n/language-store';

const friend = {
  user_id: 'u_bob',
  username: 'bob',
  handle: null,
  nickname: '밥',
  profile_image_url: null,
  is_favorite: false,
  is_online: false,
} as FriendSummary;
const section = (id: string, friends: FriendSummary[]): FriendGroupSection => ({
  group: { id, name: '가족', members: friends.map((f) => f.username) },
  friends,
});

async function setup(sections: FriendGroupSection[]) {
  const onManage = jest.fn();
  const onEditGroup = jest.fn();
  const view = await render(
    <FriendGroupsSection
      sections={sections}
      showPresence={() => false}
      onOpenFriend={jest.fn()}
      onManage={onManage}
      onEditGroup={onEditGroup}
      allCount={3}
    />,
  );
  return { onManage, onEditGroup, view };
}

beforeEach(() => useLanguageStore.setState({ language: 'ko' }));
afterEach(() => useLanguageStore.setState({ language: 'en' }));

describe('친구 탭 그룹 묶음', () => {
  it('그룹이 없으면 무엇을 할 수 있는지 카드로 알려 준다', async () => {
    const { onManage, view } = await setup([]);
    expect(view.getByText('그룹 만들기')).toBeTruthy();
    expect(view.getByText('가족, 회사처럼 친구를 묶어 보세요')).toBeTruthy();
    expect(view.queryByText('전체')).toBeNull();
    await fireEvent.press(view.getByTestId('friend-groups-manage'));
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it('연필은 멤버 편집을 열고 그룹을 접지 않는다', async () => {
    const { onEditGroup, view } = await setup([section('g1', [friend])]);
    await fireEvent.press(view.getByTestId('friend-group-edit-g1'));
    expect(onEditGroup).toHaveBeenCalledWith('g1');
    expect(view.getByText('밥')).toBeTruthy();
  });

  it('연필은 줄 버튼 밖에 있어 VoiceOver 가 따로 닿는다', async () => {
    const { view } = await setup([section('g1', [friend])]);
    expect(
      within(view.getByTestId('friend-group-g1')).queryByTestId('friend-group-edit-g1'),
    ).toBeNull();
  });

  it('빈 그룹은 친구를 넣는 곳을 알려 주고, 접으면 안내도 접힌다', async () => {
    const { view } = await setup([section('g1', [])]);
    expect(view.getByTestId('friend-group-empty-g1')).toBeTruthy();
    await fireEvent.press(view.getByTestId('friend-group-g1'));
    expect(view.queryByTestId('friend-group-empty-g1')).toBeNull();
  });

  it('친구가 있는 그룹에는 안내를 띄우지 않는다', async () => {
    const { view } = await setup([section('g1', [friend])]);
    expect(view.queryByTestId('friend-group-empty-g1')).toBeNull();
    expect(view.getByText('관리')).toBeTruthy();
    expect(view.getByText('전체')).toBeTruthy();
  });
});
