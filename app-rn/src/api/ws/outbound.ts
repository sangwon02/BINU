/**
 * Outbound WebSocket frame builders (client → server), P1 room/message loop.
 * Source of truth = legacy `ChatSocketClient.kt` send helpers + `WsDtos.kt`.
 *
 * Each builder returns the exact snake_case object the legacy client serialized.
 * Absent optionals are omitted (mirrors kotlinx `explicitNulls=false`). Social /
 * presence / v3-signal outbound (friend_follow, presence_*, room_active,
 * module_off, …) follow in the P2/P3 PRs.
 */

export interface WsCreateRoomFrame {
  type: 'create_room';
  name: string;
}
export const wsCreateRoom = (name: string): WsCreateRoomFrame => ({ type: 'create_room', name });

export interface WsJoinFrame {
  type: 'join';
  room_id?: string;
  room?: string;
}
export const wsJoinById = (roomId: string): WsJoinFrame => ({ type: 'join', room_id: roomId });
export const wsJoinByName = (room: string): WsJoinFrame => ({ type: 'join', room });

export interface WsLeaveFrame {
  type: 'leave';
  room_id: string;
}
export const wsLeave = (roomId: string): WsLeaveFrame => ({ type: 'leave', room_id: roomId });

export interface WsMsgFrame {
  type: 'msg';
  room_id: string;
  text: string;
}
export const wsMsg = (roomId: string, text: string): WsMsgFrame => ({
  type: 'msg',
  room_id: roomId,
  text,
});

export interface WsRoomDmFrame {
  type: 'room_dm';
  room_id: string;
  to: string;
  text: string;
}
export const wsRoomDm = (roomId: string, to: string, text: string): WsRoomDmFrame => ({
  type: 'room_dm',
  room_id: roomId,
  to,
  text,
});

export interface WsMyRoomsFrame {
  type: 'my_rooms';
}
export const wsMyRooms = (): WsMyRoomsFrame => ({ type: 'my_rooms' });

export interface WsHistoryFrame {
  type: 'history';
  room_id: string;
  limit: number;
  format: string;
  before?: string;
  after?: string;
}
export interface WsHistoryOptions {
  limit?: number;
  before?: string;
  after?: string;
  /**
   * Server-side history serialization format. The legacy client always sent
   * `"json"` (the only format the `/ws` `history` handler honors); kept
   * configurable purely to mirror the legacy `WsHistory` field.
   */
  format?: string;
}
export const wsHistory = (roomId: string, opts: WsHistoryOptions = {}): WsHistoryFrame => {
  const frame: WsHistoryFrame = {
    type: 'history',
    room_id: roomId,
    limit: opts.limit ?? 20,
    format: opts.format ?? 'json',
  };
  if (opts.before !== undefined) frame.before = opts.before;
  if (opts.after !== undefined) frame.after = opts.after;
  return frame;
};

// --- P2: presence / social outbound ------------------------------------------

export interface WsFriendFollowFrame {
  type: 'friend_follow';
  to: string;
}
export const wsFriendFollow = (to: string): WsFriendFollowFrame => ({ type: 'friend_follow', to });

export interface WsFriendUnfollowFrame {
  type: 'friend_unfollow';
  to: string;
}
export const wsFriendUnfollow = (to: string): WsFriendUnfollowFrame => ({
  type: 'friend_unfollow',
  to,
});

export interface WsFollowingListFrame {
  type: 'following_list';
}
export const wsFollowingList = (): WsFollowingListFrame => ({ type: 'following_list' });

export interface WsFollowersListFrame {
  type: 'followers_list';
}
export const wsFollowersList = (): WsFollowersListFrame => ({ type: 'followers_list' });

export interface WsPresenceFriendsSubscribeFrame {
  type: 'presence_friends_subscribe';
}
export const wsPresenceFriendsSubscribe = (): WsPresenceFriendsSubscribeFrame => ({
  type: 'presence_friends_subscribe',
});

export interface WsPresenceFriendsUnsubscribeFrame {
  type: 'presence_friends_unsubscribe';
}
export const wsPresenceFriendsUnsubscribe = (): WsPresenceFriendsUnsubscribeFrame => ({
  type: 'presence_friends_unsubscribe',
});

export interface WsGetOnlineFriendsFrame {
  type: 'get_online_friends';
}
export const wsGetOnlineFriends = (): WsGetOnlineFriendsFrame => ({ type: 'get_online_friends' });

export interface WsMyFriendCodeFrame {
  type: 'my_friend_code';
}
export const wsMyFriendCode = (): WsMyFriendCodeFrame => ({ type: 'my_friend_code' });

export interface WsFriendAddByCodeFrame {
  type: 'friend_add_by_code';
  code: string;
}
export const wsFriendAddByCode = (code: string): WsFriendAddByCodeFrame => ({
  type: 'friend_add_by_code',
  code,
});

// --- P3: v3 context-gate signals ---------------------------------------------

export interface WsRoomActiveFrame {
  type: 'room_active';
  room_id: string;
}
export const wsRoomActive = (roomId: string): WsRoomActiveFrame => ({
  type: 'room_active',
  room_id: roomId,
});

export interface WsRoomInactiveFrame {
  type: 'room_inactive';
  room_id: string;
}
export const wsRoomInactive = (roomId: string): WsRoomInactiveFrame => ({
  type: 'room_inactive',
  room_id: roomId,
});

export interface WsModuleOffFrame {
  type: 'module_off';
}
export const wsModuleOff = (): WsModuleOffFrame => ({ type: 'module_off' });

export interface WsModuleHeartbeatFrame {
  type: 'module_heartbeat';
}
export const wsModuleHeartbeat = (): WsModuleHeartbeatFrame => ({ type: 'module_heartbeat' });
