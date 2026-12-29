import {
  wsFollowersList,
  wsFollowingList,
  wsFriendAddByCode,
  wsFriendFollow,
  wsFriendUnfollow,
  wsGetOnlineFriends,
  wsMyFriendCode,
  wsPresenceFriendsSubscribe,
  wsPresenceFriendsUnsubscribe,
} from '@/api/ws/outbound';

describe('ws outbound presence/social builders (P2)', () => {
  it('friend follow/unfollow carry {to}', () => {
    expect(wsFriendFollow('bob')).toEqual({ type: 'friend_follow', to: 'bob' });
    expect(wsFriendUnfollow('bob')).toEqual({ type: 'friend_unfollow', to: 'bob' });
  });

  it('list / presence / online requests are bare {type} frames', () => {
    expect(wsFollowingList()).toEqual({ type: 'following_list' });
    expect(wsFollowersList()).toEqual({ type: 'followers_list' });
    expect(wsPresenceFriendsSubscribe()).toEqual({ type: 'presence_friends_subscribe' });
    expect(wsPresenceFriendsUnsubscribe()).toEqual({ type: 'presence_friends_unsubscribe' });
    expect(wsGetOnlineFriends()).toEqual({ type: 'get_online_friends' });
    expect(wsMyFriendCode()).toEqual({ type: 'my_friend_code' });
  });

  it('friend_add_by_code carries {code}', () => {
    expect(wsFriendAddByCode('ABCD1234')).toEqual({
      type: 'friend_add_by_code',
      code: 'ABCD1234',
    });
  });
});
