import { fireEvent, render, screen } from '@testing-library/react-native';

import { MemberAddFriendButton } from '@/features/chats/components/member-add-friend-button';
import type { FriendRelation } from '@/features/friends/friend-relation';

let mockRelation: { relation: FriendRelation; incomingRequestId: string | null } = {
  relation: 'none',
  incomingRequestId: null,
};
jest.mock('@/features/friends/use-peer-relation', () => ({
  usePeerRelation: () => ({ ...mockRelation, capable: true }),
}));
const mockFollow = jest.fn();
jest.mock('@/features/friends/use-relation-actions', () => ({
  useRelationActions: () => ({ follow: mockFollow, following: false }),
}));
const mockAccept = jest.fn();
jest.mock('@/api/hooks/useFriends', () => ({
  useAcceptFriendRequest: () => ({ mutate: mockAccept, isPending: false }),
}));

const renderButton = () => render(<MemberAddFriendButton username="u_kim" name="Kim" />);

beforeEach(() => {
  mockFollow.mockClear();
  mockAccept.mockClear();
});

describe('참여자 줄 친구 추가 버튼', () => {
  it.each<FriendRelation>(['none', 'follower'])(
    '%s 면 "추가" 를 누르면 follow 한다',
    async (relation) => {
      mockRelation = { relation, incomingRequestId: null };
      await renderButton();
      await fireEvent.press(screen.getByTestId('member-add-friend-u_kim'));
      expect(mockFollow).toHaveBeenCalledWith('u_kim');
      expect(mockAccept).not.toHaveBeenCalled();
    },
  );

  it('받은 요청이 있으면 "수락" 이 그 요청을 수락한다', async () => {
    mockRelation = { relation: 'incoming', incomingRequestId: 'req-1' };
    await renderButton();
    await fireEvent.press(screen.getByTestId('member-add-friend-u_kim'));
    expect(mockAccept).toHaveBeenCalledWith({ requestId: 'req-1' }, expect.any(Object));
    expect(mockFollow).not.toHaveBeenCalled();
  });

  it('승인 대기면 누를 수 없는 "요청됨" 만 보인다', async () => {
    mockRelation = { relation: 'requested', incomingRequestId: null };
    await renderButton();
    expect(screen.getByTestId('member-requested-u_kim')).toBeTruthy();
    expect(screen.queryByTestId('member-add-friend-u_kim')).toBeNull();
  });

  it.each<FriendRelation>(['friend', 'following', 'blocked', 'self', 'unknown'])(
    '%s 면 아무것도 안 그린다',
    async (relation) => {
      mockRelation = { relation, incomingRequestId: null };
      await renderButton();
      expect(screen.queryByTestId('member-add-friend-u_kim')).toBeNull();
      expect(screen.queryByTestId('member-requested-u_kim')).toBeNull();
    },
  );
});
