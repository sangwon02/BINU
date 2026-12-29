import { fireEvent, render } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';

import type { FriendSummary } from '@/api/schemas/friends';
import FriendGroupMembersRoute from '@/app/(app)/friend-group-members';
import { useFriendGroupsStore } from '@/features/friends/friend-groups-store';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('@/features/friends/use-added-people', () => ({ useAddedPeople: jest.fn() }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    router: { back: jest.fn() },
    useLocalSearchParams: jest.fn(),
    Redirect: ({ href }: { href: string }) => <Text>{`redirect:${href}`}</Text>,
  };
});

const person = (username: string, nickname: string) =>
  ({
    user_id: `u_${username}`,
    username,
    handle: username,
    nickname,
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  }) as FriendSummary;

const people = (...list: FriendSummary[]) =>
  jest.mocked(useAddedPeople).mockReturnValue({
    people: list,
    mutualUsernames: new Set(list.map((f) => f.username.toLowerCase())),
    isLoading: false,
    sentLoaded: true,
    isError: false,
    refetch: jest.fn(),
  });

const members = () => useFriendGroupsStore.getState().groups[0]?.members ?? [];
const selected = (node: { props: { accessibilityState?: { checked?: boolean } } }) =>
  node.props.accessibilityState?.checked === true;

beforeEach(() => {
  jest.clearAllMocks();
  useLanguageStore.setState({ language: 'ko' });
  useFriendGroupsStore.setState({
    groups: [{ id: 'g1', name: '가족', members: ['bob', 'gone'] }],
  });
  jest.mocked(useLocalSearchParams).mockReturnValue({ id: 'g1' });
});

afterEach(() => useLanguageStore.setState({ language: 'en' }));

describe('친구 그룹 멤버 편집', () => {
  it('어느 그룹인지 보여 주고 지금 멤버를 체크해 둔다', async () => {
    people(person('Bob', '밥'), person('amy', '에이미'));
    const view = await render(<FriendGroupMembersRoute />);
    expect(view.getByText(/^Edit\s+Members$/)).toBeTruthy();
    expect(view.getByText('가족')).toBeTruthy();
    expect(selected(view.getByTestId('friend-group-pick-Bob'))).toBe(true);
    expect(selected(view.getByTestId('friend-group-pick-amy'))).toBe(false);
  });

  it('완료를 누르면 넣고 뺀 대로 저장하고, 목록에 없는 멤버는 건드리지 않는다', async () => {
    people(person('bob', '밥'), person('amy', '에이미'));
    const view = await render(<FriendGroupMembersRoute />);
    await fireEvent.press(view.getByTestId('friend-group-pick-bob'));
    await fireEvent.press(view.getByTestId('friend-group-pick-amy'));
    expect(members()).toEqual(['bob', 'gone']);
    await fireEvent.press(view.getByTestId('friend-group-members-continue'));
    expect([...members()].sort()).toEqual(['amy', 'gone']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('전부 빼도 저장된다', async () => {
    people(person('bob', '밥'));
    const view = await render(<FriendGroupMembersRoute />);
    await fireEvent.press(view.getByTestId('friend-group-pick-bob'));
    await fireEvent.press(view.getByTestId('friend-group-members-continue'));
    expect(members()).toEqual(['gone']);
  });

  it('이전을 누르면 체크를 버린다', async () => {
    people(person('bob', '밥'));
    const view = await render(<FriendGroupMembersRoute />);
    await fireEvent.press(view.getByTestId('friend-group-pick-bob'));
    await fireEvent.press(view.getByTestId('friend-group-members-previous'));
    expect(members()).toEqual(['bob', 'gone']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('한쪽으로 추가한 사람이 늦게 와도 체크가 살아 있어 빠지지 않는다', async () => {
    people(person('amy', '에이미'));
    const view = await render(<FriendGroupMembersRoute />);
    people(person('amy', '에이미'), person('bob', '밥'));
    await view.rerender(<FriendGroupMembersRoute />);
    expect(selected(view.getByTestId('friend-group-pick-bob'))).toBe(true);
    await fireEvent.press(view.getByTestId('friend-group-members-continue'));
    expect(members()).toEqual(['bob', 'gone']);
  });

  it('없는 그룹이면 친구 탭으로 돌려보낸다', async () => {
    people(person('bob', '밥'));
    jest.mocked(useLocalSearchParams).mockReturnValue({ id: 'nope' });
    const view = await render(<FriendGroupMembersRoute />);
    expect(view.getByText('redirect:/friends')).toBeTruthy();
  });
});
