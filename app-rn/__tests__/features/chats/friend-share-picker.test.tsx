/**
 * 채팅 안 "Share Friend" 전체 화면 — 2026-09-29 목업.
 *   검색(이름 · @handle · 상태 메시지) · 여러 명 체크 · `Send {n} Contacts` · Previous ·
 *   결과가 없으면 "No results".
 */

const mockFriends = [
  {
    user_id: 'u1',
    username: 'alice',
    nickname: 'Alice',
    handle: 'alice_h',
    bio: 'Status one',
    profile_image_url: null,
    is_online: true,
    is_favorite: false,
  },
  {
    user_id: 'u2',
    username: 'bob',
    nickname: 'Bob',
    handle: 'bobby',
    bio: 'Busy',
    profile_image_url: null,
    is_online: false,
    is_favorite: false,
  },
];
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriends }),
}));

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { FriendSharePicker } from '@/features/chats/components/friend-share-picker';

function isDisabled(node: { props: { accessibilityState?: { disabled?: boolean } } }) {
  return node.props.accessibilityState?.disabled === true;
}

describe('<FriendSharePicker />', () => {
  it('아무도 안 고르면 Send 가 꺼져 있고, 고른 수가 버튼에 적힌다', async () => {
    const view = await render(<FriendSharePicker onClose={jest.fn()} onSend={jest.fn()} />);
    expect(isDisabled(view.getByTestId('share-friend-send'))).toBe(true);

    await fireEvent.press(view.getByTestId('share-friend-alice'));
    expect(view.getByText('Send 1 Contact')).toBeTruthy();
    await fireEvent.press(view.getByTestId('share-friend-bob'));
    expect(view.getByText('Send 2 Contacts')).toBeTruthy();
    expect(isDisabled(view.getByTestId('share-friend-send'))).toBe(false);
    await view.unmount();
  });

  it('Send 는 고른 친구들을 목록 순서대로 넘긴다', async () => {
    const onSend = jest.fn();
    const view = await render(<FriendSharePicker onClose={jest.fn()} onSend={onSend} />);
    await fireEvent.press(view.getByTestId('share-friend-bob'));
    await fireEvent.press(view.getByTestId('share-friend-alice'));
    await fireEvent.press(view.getByTestId('share-friend-send'));
    expect(onSend.mock.calls[0][0].map((f: { username: string }) => f.username)).toEqual([
      'alice',
      'bob',
    ]);
    await view.unmount();
  });

  it('상태 메시지로도 찾는다', async () => {
    const view = await render(<FriendSharePicker onClose={jest.fn()} onSend={jest.fn()} />);
    await fireEvent.changeText(view.getByTestId('share-friend-search'), 'busy');
    expect(view.queryByTestId('share-friend-bob')).not.toBeNull();
    expect(view.queryByTestId('share-friend-alice')).toBeNull();
    await view.unmount();
  });

  it('결과가 없으면 No results 를 보여 준다', async () => {
    const view = await render(<FriendSharePicker onClose={jest.fn()} onSend={jest.fn()} />);
    await fireEvent.changeText(view.getByTestId('share-friend-search'), 'ABCDE');
    expect(view.getByText('No results')).toBeTruthy();
    await view.unmount();
  });

  it('Previous 와 뒤로는 닫는다', async () => {
    const onClose = jest.fn();
    const view = await render(<FriendSharePicker onClose={onClose} onSend={jest.fn()} />);
    await fireEvent.press(view.getByTestId('share-friend-previous'));
    await fireEvent.press(view.getByTestId('share-friend-back'));
    expect(onClose).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});
