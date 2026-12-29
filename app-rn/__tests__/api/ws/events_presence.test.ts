import {
  wsCreateRoomAckEventSchema,
  wsDmAckEventSchema,
  wsFollowersListEventSchema,
  wsFollowingListEventSchema,
  wsFriendAddByCodeAckEventSchema,
  wsFriendAddedByEventSchema,
  wsFriendFollowAckEventSchema,
  wsFriendUnfollowAckEventSchema,
  wsMyFriendCodeEventSchema,
  wsNotifyFollowedEventSchema,
  wsOnlineFriendsEventSchema,
  wsPresenceChangeEventSchema,
} from '@/api/ws/events';

import followingList from '../fixtures/ws/following_list.json';
import followersList from '../fixtures/ws/followers_list.json';
import onlineFriends from '../fixtures/ws/online_friends.json';
import presenceChange from '../fixtures/ws/presence_change.json';
import notifyFollowed from '../fixtures/ws/notify_followed.json';
import friendAddedBy from '../fixtures/ws/friend_added_by.json';
import friendFollowAck from '../fixtures/ws/friend_follow_ack.json';
import friendUnfollowAck from '../fixtures/ws/friend_unfollow_ack.json';
import friendAddByCodeAck from '../fixtures/ws/friend_add_by_code_ack.json';
import myFriendCode from '../fixtures/ws/my_friend_code.json';
import dmAck from '../fixtures/ws/dm_ack.json';
import createRoomAck from '../fixtures/ws/create_room_ack.json';

describe('WS presence / social inbound events (P2)', () => {
  it('following_list carries {username, nickname} entries', () => {
    const parsed = wsFollowingListEventSchema.parse(followingList);
    expect(parsed.following).toHaveLength(2);
    expect(parsed.following[0]).toEqual({ username: 'bob', nickname: 'Bob' });
  });

  it('followers_list carries follower entries', () => {
    const parsed = wsFollowersListEventSchema.parse(followersList);
    expect(parsed.followers[0].username).toBe('dave');
  });

  it('online_friends carries OnlineUser entries with nickname/connections', () => {
    const parsed = wsOnlineFriendsEventSchema.parse(onlineFriends);
    expect(parsed.users[0].id).toBe('bob');
    expect(parsed.users[0].connections).toBe(2);
    expect(parsed.users[0].name).toBe('Bob');
  });

  it('presence_change carries scope/user/name/status', () => {
    const parsed = wsPresenceChangeEventSchema.parse(presenceChange);
    expect(parsed.scope).toBe('friends');
    expect(parsed.user).toBe('bob');
    expect(parsed.status).toBe('online');
  });

  it('notify_followed / friend_added_by carry the from field', () => {
    expect(wsNotifyFollowedEventSchema.parse(notifyFollowed).from).toBe('alice');
    expect(wsFriendAddedByEventSchema.parse(friendAddedBy).from).toBe('alice');
  });

  it('friend follow/unfollow acks carry to + status', () => {
    expect(wsFriendFollowAckEventSchema.parse(friendFollowAck)).toMatchObject({
      to: 'bob',
      status: 'FOLLOWED',
    });
    expect(wsFriendUnfollowAckEventSchema.parse(friendUnfollowAck).status).toBe('UNFOLLOWED');
  });

  it('friend_add_by_code_ack carries code/status/username', () => {
    const parsed = wsFriendAddByCodeAckEventSchema.parse(friendAddByCodeAck);
    expect(parsed.code).toBe('ABCD1234');
    expect(parsed.status).toBe('ADDED');
    expect(parsed.username).toBe('bob');
  });

  it('my_friend_code carries the code', () => {
    expect(wsMyFriendCodeEventSchema.parse(myFriendCode).code).toBe('ABCD1234');
  });

  it('dm_ack / create_room_ack parse', () => {
    expect(wsDmAckEventSchema.parse(dmAck)).toMatchObject({ to: 'bob', status: 'DELIVERED' });
    const cr = wsCreateRoomAckEventSchema.parse(createRoomAck);
    expect(cr.status).toBe('CREATED');
    expect(cr.room_id).toBe('r_1a2b3c4d');
    expect(cr.name).toBe('lobby');
  });
});
