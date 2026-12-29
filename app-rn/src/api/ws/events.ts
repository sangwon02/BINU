import { z } from 'zod';

/**
 * Inbound WebSocket frames (server → client) for the P1 core loop. Source of
 * truth = server `_evt(...)` helpers (helpers.py, services/*, ws.py) + legacy
 * `WsDtos.kt`.
 *
 * Two-layer design (per the frozen contract):
 *  1. The WIRE BOUNDARY parser (`wsEnvelopeSchema` / `parseWsFrame`) is
 *     deliberately permissive — `{type, ts?}` with `.passthrough()`. It MUST
 *     NOT discriminate on `type`: the legacy client tolerates unknown event
 *     types and never drops a frame for being unrecognized.
 *  2. Per-type refinement schemas layer on top, applied by a consumer only
 *     after it has matched a `type` it cares about.
 *
 * Envelope note: every server frame carries `ts` EXCEPT the `history` frame, so
 * `ts` is optional at every layer.
 */

/** Permissive wire boundary — keeps every unknown key, never rejects on type. */
export const wsEnvelopeSchema = z
  .object({
    type: z.string(),
    ts: z.string().optional(),
  })
  .passthrough();
export type WsEnvelope = z.infer<typeof wsEnvelopeSchema>;

/** Parse a raw decoded frame into the permissive envelope (throws only if `type` is absent). */
export function parseWsFrame(raw: unknown): WsEnvelope {
  return wsEnvelopeSchema.parse(raw);
}

/**
 * `message` frame — covers both the normal-room form
 * (`message_id`+`text`) and the secret-room form (`local_id`+ciphertext). Form-
 * specific fields are all nullish so a single schema accepts either. NOTE the
 * wire `message_id` is a NUMBER here (asymmetric with REST MessageResponse).
 */
export const wsMessageEventSchema = z.object({
  type: z.literal('message'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  room_id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  message_id: z.number().nullish(),
  local_id: z.string().nullish(),
  from: z.string().nullish(),
  from_nickname: z.string().nullish(),
  kind: z.string().nullish(),
  text: z.string().nullish(),
  ciphertext_body: z.string().nullish(),
  body_nonce: z.string().nullish(),
  room_key_version: z.number().nullish(),
  // 미디어 파일 스토리지(이슈 #10): 서버가 라이브 message 이벤트에 미디어 참조를 함께 싣는다.
  media_url: z.string().nullish(),
  thumbnail_url: z.string().nullish(),
  mime_type: z.string().nullish(),
  file_size: z.number().nullish(),
  reply_to_message_id: z.string().nullish(),
  // 사라지는 메시지(디스어피어링) — 서버가 라이브 message 이벤트에 만료 정보를 함께
  // 싣는다(REST MessageResponse 파리티). 없으면 history refetch 로 해석.
  disappear_mode: z.string().nullish(),
  expire_after_sec: z.number().nullish(),
  expires_at: z.string().nullish(),
});
export type WsMessageEvent = z.infer<typeof wsMessageEventSchema>;

/**
 * `message.read` — 수신자가 메시지를 열람하면 서버가 발신자에게 브로드캐스트해
 * 내 발신 버블을 전달됨/읽음으로 라이브 승격시킨다(Kotlin `WsEvent` "message.read"
 * 파리티). `message_id` 는 NUMBER 로 온다(REST MessageResponse.message_id 는 string
 * 이라 비대칭). `username` 은 열람한 사람 — 나 자신이면 내가 상대 메시지를 읽은
 * 것이므로 발신 버블 승격 대상이 아니다(호출부에서 무시).
 */
export const wsReadReceiptEventSchema = z.object({
  type: z.literal('message.read'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  room_id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  message_id: z.number().nullish(),
  status: z.string().nullish(),
  username: z.string().nullish(),
  read_at: z.string().nullish(),
});
export type WsReadReceiptEvent = z.infer<typeof wsReadReceiptEventSchema>;

/** `dm` frame (in-room direct message). */
export const wsDmEventSchema = z.object({
  type: z.literal('dm'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  from: z.string().nullish(),
  from_nickname: z.string().nullish(),
  to: z.string().nullish(),
  text: z.string().nullish(),
});
export type WsDmEvent = z.infer<typeof wsDmEventSchema>;

/** One row inside a `history` frame's `items` (server `get_history`). */
export const wsHistoryItemSchema = z.object({
  ts: z.string(),
  kind: z.string(),
  room: z.string(),
  id: z.number().nullish(),
  message_kind: z.string().nullish(),
  from: z.string().nullish(),
  from_nickname: z.string().nullish(),
  text: z.string().nullish(),
  to: z.string().nullish(),
});
export type WsHistoryItem = z.infer<typeof wsHistoryItemSchema>;

/** `history` frame — the only frame without a top-level `ts`. */
export const wsHistoryEventSchema = z.object({
  type: z.literal('history'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  items: z.array(wsHistoryItemSchema).default([]),
});
export type WsHistoryEvent = z.infer<typeof wsHistoryEventSchema>;

/**
 * Secret Group Chat inbound message frame — server broadcasts every group
 * message envelope verbatim (server can't decrypt). Client uses this to fan out
 * to open group threads without a REST refetch.
 */
export const wsSecretGroupMessageEventSchema = z.object({
  type: z.literal('secret_group_message'),
  ts: z.string().optional(),
  conversation_id: z.string(),
  // 서버 리팩터 (`f247574`) 후엔 uuid4 string, 이전 프로덕션은 int (SecretGroup
  // Message.id PK). 롤아웃 기간 동안 양쪽 다 파싱하고 문자열로 정규화한다.
  message_id: z.union([
    z.string().min(1),
    z
      .number()
      .int()
      .nonnegative()
      .transform((n) => String(n)),
  ]),
  epoch: z.number().int().nonnegative(),
  sender_username: z.string(),
  counter: z.number().int().nonnegative(),
  body_nonce: z.string(),
  ciphertext_body: z.string(),
});
export type WsSecretGroupMessageEvent = z.infer<typeof wsSecretGroupMessageEventSchema>;

/**
 * Secret Group Chat protocol-state frames (invited / rekey / blast / etc.).
 * Kept permissive since each has a distinct payload; consumers pick out the
 * fields they care about.
 */
export const wsSecretGroupProtocolEventSchema = z.object({
  type: z.enum([
    'secret_group_invited',
    'secret_group_member_added',
    'secret_group_member_left',
    'secret_group_kek_rotated',
    'secret_group_sender_key_updated',
    'secret_group_blast',
  ]),
  ts: z.string().optional(),
  conversation_id: z.string(),
  epoch: z.number().int().nonnegative().optional(),
  members: z.array(z.string()).optional(),
  new_member: z.string().optional(),
  left_member: z.string().optional(),
  sender_username: z.string().optional(),
  kicked: z.boolean().optional(),
  status: z.string().optional(),
  reason: z.string().optional(),
});
export type WsSecretGroupProtocolEvent = z.infer<typeof wsSecretGroupProtocolEventSchema>;

/** `system` frame (join/leave notices and free-text system lines). */
export const wsSystemEventSchema = z.object({
  type: z.literal('system'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  event: z.string().nullish(),
  user: z.string().nullish(),
  user_nickname: z.string().nullish(),
  text: z.string().nullish(),
});
export type WsSystemEvent = z.infer<typeof wsSystemEventSchema>;

const wsLastSummarySchema = z.object({
  text: z.string().nullish(),
  from: z.string().nullish(),
  from_nickname: z.string().nullish(),
  kind: z.string().nullish(),
  ts: z.string().nullish(),
});

/** `{username, nickname}` pair — members, following/followers entries. */
export const wsUserInfoSchema = z.object({
  username: z.string(),
  nickname: z.string(),
});
export type WsUserInfo = z.infer<typeof wsUserInfoSchema>;

/** One entry of `rooms_info` in a `my_rooms` frame (server `rooms_summary`). */
export const wsRoomSummarySchema = z.object({
  id: z.string().nullish(),
  name: z.string(),
  conversation_type: z.string().nullish(),
  from_nickname: z.string().nullish(),
  last: wsLastSummarySchema.nullish(),
  members: z.array(wsUserInfoSchema).nullish(),
  member_count: z.number().nullish(),
  room: z.string().nullish(),
});
export type WsRoomSummary = z.infer<typeof wsRoomSummarySchema>;

/** `my_rooms` frame — `rooms` (ids) + `rooms_info` (summaries). */
export const wsMyRoomsEventSchema = z.object({
  type: z.literal('my_rooms'),
  ts: z.string().optional(),
  rooms: z.array(z.string()).default([]),
  rooms_info: z.array(wsRoomSummarySchema).default([]),
});
export type WsMyRoomsEvent = z.infer<typeof wsMyRoomsEventSchema>;

/** `ws_open` — synthesized client-side by the socket on connect (no `ts`). */
export const wsOpenEventSchema = z.object({
  type: z.literal('ws_open'),
  ts: z.string().optional(),
});
export type WsOpenEvent = z.infer<typeof wsOpenEventSchema>;

// --- P2: presence / social inbound events ------------------------------------

/** `following_list` frame (response to the `following_list` request). */
export const wsFollowingListEventSchema = z.object({
  type: z.literal('following_list'),
  ts: z.string().optional(),
  following: z.array(wsUserInfoSchema).default([]),
});
export type WsFollowingListEvent = z.infer<typeof wsFollowingListEventSchema>;

/** `followers_list` frame. */
export const wsFollowersListEventSchema = z.object({
  type: z.literal('followers_list'),
  ts: z.string().optional(),
  followers: z.array(wsUserInfoSchema).default([]),
});
export type WsFollowersListEvent = z.infer<typeof wsFollowersListEventSchema>;

/** One entry of `online_friends.users` (server `online_friends_snapshot`). */
export const wsOnlineUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string(),
  nickname: z.string().nullish(),
  connections: z.number().nullish(),
});
export type WsOnlineUser = z.infer<typeof wsOnlineUserSchema>;

/** `online_friends` frame (snapshot push + response to subscribe/get). */
export const wsOnlineFriendsEventSchema = z.object({
  type: z.literal('online_friends'),
  ts: z.string().optional(),
  users: z.array(wsOnlineUserSchema).default([]),
});
export type WsOnlineFriendsEvent = z.infer<typeof wsOnlineFriendsEventSchema>;

/** `presence_change` frame — a followed user came online/offline. */
export const wsPresenceChangeEventSchema = z.object({
  type: z.literal('presence_change'),
  ts: z.string().optional(),
  scope: z.string().nullish(),
  user: z.string().nullish(),
  name: z.string().nullish(),
  status: z.string().nullish(),
  /**
   * 오프라인일 때만 — `'closed'`(앱 종료) · `'stale'`(이미 조용하던 소켓: 백그라운드 ·
   * 네트워크). 옛 서버 · 옛 앱 소켓이면 없다 (2026-10-21).
   */
  reason: z.string().nullish(),
});
export type WsPresenceChangeEvent = z.infer<typeof wsPresenceChangeEventSchema>;

/** `notify_followed` — someone started following the recipient (`from`). */
export const wsNotifyFollowedEventSchema = z.object({
  type: z.literal('notify_followed'),
  ts: z.string().optional(),
  from: z.string().nullish(),
});
export type WsNotifyFollowedEvent = z.infer<typeof wsNotifyFollowedEventSchema>;

/** `friend_added_by` — someone added the recipient by friend code (`from`). */
export const wsFriendAddedByEventSchema = z.object({
  type: z.literal('friend_added_by'),
  ts: z.string().optional(),
  from: z.string().nullish(),
});
export type WsFriendAddedByEvent = z.infer<typeof wsFriendAddedByEventSchema>;

/** `friend_follow_ack` — ack for an outbound `friend_follow`. */
export const wsFriendFollowAckEventSchema = z.object({
  type: z.literal('friend_follow_ack'),
  ts: z.string().optional(),
  to: z.string().nullish(),
  status: z.string().nullish(),
});
export type WsFriendFollowAckEvent = z.infer<typeof wsFriendFollowAckEventSchema>;

/** `friend_unfollow_ack` — ack for an outbound `friend_unfollow`. */
export const wsFriendUnfollowAckEventSchema = z.object({
  type: z.literal('friend_unfollow_ack'),
  ts: z.string().optional(),
  to: z.string().nullish(),
  status: z.string().nullish(),
});
export type WsFriendUnfollowAckEvent = z.infer<typeof wsFriendUnfollowAckEventSchema>;

/** `friend_add_by_code_ack` — ack for `friend_add_by_code` (username on ADDED). */
export const wsFriendAddByCodeAckEventSchema = z.object({
  type: z.literal('friend_add_by_code_ack'),
  ts: z.string().optional(),
  code: z.string().nullish(),
  status: z.string().nullish(),
  username: z.string().nullish(),
});
export type WsFriendAddByCodeAckEvent = z.infer<typeof wsFriendAddByCodeAckEventSchema>;

/** `my_friend_code` — the caller's own friend code. */
export const wsMyFriendCodeEventSchema = z.object({
  type: z.literal('my_friend_code'),
  ts: z.string().optional(),
  code: z.string().nullish(),
});
export type WsMyFriendCodeEvent = z.infer<typeof wsMyFriendCodeEventSchema>;

/** `dm_ack` — ack for an outbound `room_dm`. */
export const wsDmAckEventSchema = z.object({
  type: z.literal('dm_ack'),
  ts: z.string().optional(),
  room: z.string().nullish(),
  to: z.string().nullish(),
  status: z.string().nullish(),
});
export type WsDmAckEvent = z.infer<typeof wsDmAckEventSchema>;

/** `create_room_ack` — ack for an outbound `create_room` (status INVALID|CREATED). */
export const wsCreateRoomAckEventSchema = z.object({
  type: z.literal('create_room_ack'),
  ts: z.string().optional(),
  status: z.string().nullish(),
  room_id: z.string().nullish(),
  name: z.string().nullish(),
});
export type WsCreateRoomAckEvent = z.infer<typeof wsCreateRoomAckEventSchema>;

// --- P3: v3 context-gate signal ----------------------------------------------

/**
 * `signal` frame — the v3 context gate. `signal_type` ∈ room_active |
 * room_inactive | module_off | module_heartbeat | delete | room_blast. Room-
 * scoped signals carry room/room_id/conversation_id; the global module_*
 * signals omit them (all nullish here). `delete`/`room_blast` carry
 * `local_message_id`.
 */
export const wsSignalEventSchema = z
  .object({
    type: z.literal('signal'),
    ts: z.string().optional(),
    signal_type: z.string().nullish(),
    local_message_id: z.string().nullish(),
    room: z.string().nullish(),
    room_id: z.string().nullish(),
    conversation_id: z.string().nullish(),
    /**
     * peer 축 (1:1) 릴레이의 대화 식별자 — P2-CD 에서 1:1 서버 방을 폐기해 실을 방
     * id 가 없다. 서버 `_queue_signal_for_peer` 가 **발신자**를 여기 담고, 수신자
     * 관점에서 그 값이 곧 이 대화의 id 다 (1:1 conversationId = 상대 username).
     * room 축 프레임은 이 필드를 싣지 않는다. 해석은 `signalConversationId`.
     */
    peer_user_id: z.string().nullish(),
    sender: z.string().nullish(),
    // Ad-hoc fields the server splats top-level from a signal's `payload`
    // (see services/messaging._queue_signal_for_room). Used by the secret-
    // media save-request/response flow to ferry the target media id + decision.
    media_message_id: z.string().nullish(),
    file_name: z.string().nullish(),
    decision: z.string().nullish(),
    // 일반채팅 E2E(1:1): `room_key` 시그널이 실어오는 인밴드 방키 wrap(ECIES),
    // `edit` 시그널이 실어오는 재암호화 본문. `local_message_id` 는 방키 배포엔
    // conversationId, edit 엔 대상 메시지 id. (server 릴레이 payload splat.)
    room_key_wrap: z.string().nullish(),
    ciphertext_body: z.string().nullish(),
    body_nonce: z.string().nullish(),
  })
  .passthrough();
export type WsSignalEvent = z.infer<typeof wsSignalEventSchema>;

// --- 목록 실시간 갱신 (list-refresh triggers) --------------------------------

/**
 * `conversation.created` — 누군가 나를 넣은 방을 만들었다(1:1 · 그룹 초대 공통).
 *
 * 이게 없으면 목록은 **첫 메시지가 도착할 때까지** 그 방을 모른다 — 만든 쪽은 보내고
 * 있는데 받는 쪽엔 방이 없어서, 당겨서 새로고침해야 나타난다. 대화 내용은 싣지 않고
 * (비밀방 무저장 규율) "목록을 다시 읽어라" 는 신호로만 쓴다.
 */
export const wsConversationCreatedEventSchema = z.object({
  type: z.literal('conversation.created'),
  ts: z.string().optional(),
  payload: z
    .object({
      conversation_id: z.string().nullish(),
      conversation_type: z.string().nullish(),
      created_by: z.string().nullish(),
    })
    .default({}),
});
export type WsConversationCreatedEvent = z.infer<typeof wsConversationCreatedEventSchema>;

/**
 * `friend.request.created` / `friend.request.accepted` — 친구 요청이 오거나
 * 수락됐다. 서버는 예전부터 쏘고 있었지만 앱이 구독을 안 해서, 친구 탭은 화면을
 * 벗어났다 들어오거나 당겨서 새로고침해야만 갱신됐다.
 */
export const wsFriendRequestEventSchema = z.object({
  type: z.enum(['friend.request.created', 'friend.request.accepted']),
  ts: z.string().optional(),
  payload: z
    .object({
      request_id: z.string().nullish(),
      from_user_id: z.string().nullish(),
      username: z.string().nullish(),
      handle: z.string().nullish(),
      nickname: z.string().nullish(),
    })
    .default({}),
});
export type WsFriendRequestEvent = z.infer<typeof wsFriendRequestEventSchema>;
