import { z } from 'zod';

/**
 * Friends contract. Source of truth = server `serialize_friend_summary`,
 * `serialize_friend_request`, `serialize_friend_profile` + legacy
 * `FriendsRemoteDtos.kt`.
 */

/**
 * 한쪽 추가 · 비공개 계정 · 차단 (2026-10-27).
 *
 * 서버 Follow 행 A→B 는 "A 가 B 를 추가했다" 이고, 양쪽 다 있으면 친구(서로 추가)다. 상태 칸은
 * 따로 없다 — B 가 비공개이고 B→A 가 없으면 그 행이 **승인 대기**(`pending`), 아니면 이미 유효한
 * 추가(`following`)다. 수락은 지금처럼 B→A 를 넣어 서로 추가로 만든다.
 */

/** 요청 목록 한 줄(`GET /friends/requests` · `/sent`)의 Follow 상태. */
export const FOLLOW_STATE = {
  /** 승인 대기 — 비공개 계정에 보낸 요청(받은 쪽에선 내가 비공개라 내 승인이 필요하다). */
  pending: 'pending',
  /** 이미 유효한 한쪽 추가 — 상대(받은 쪽에선 내가)가 공개 계정이다. */
  following: 'following',
} as const;
export const FOLLOW_STATES = [FOLLOW_STATE.pending, FOLLOW_STATE.following] as const;
export type FollowState = (typeof FOLLOW_STATES)[number];

/** `POST /friends/requests` 결과 — 목록 상태에 "이번 호출로 서로 추가가 됐다" 가 더해진다. */
export const FOLLOW_RESULT_STATES = ['friend', ...FOLLOW_STATES] as const;
export type FollowResultState = (typeof FOLLOW_RESULT_STATES)[number];

/**
 * 서버가 계산한 나 → 상대 관계(`follow_relation` · 프로필 · 아이디 검색). 값은 앱의
 * `FRIEND_RELATION` 과 같은 글자다 — `blocked` 는 프로필에만 온다.
 */
export const FOLLOW_RELATIONS = [
  'friend',
  'requested',
  'following',
  'incoming',
  'follower',
  'none',
  'blocked',
] as const;
export type FollowRelation = (typeof FOLLOW_RELATIONS)[number];

/** `POST /friends/requests` body (server `AddFriendRequestPayload`). */
export const addFriendRequestSchema = z.object({
  target_username: z.string(),
});
export type AddFriendRequest = z.infer<typeof addFriendRequestSchema>;

/** Item of `GET /friends?query=`. */
export const friendSummarySchema = z.object({
  user_id: z.string(),
  username: z.string(),
  // 서버 serialize_friend_summary 가 handle 을 항상 채워준다 — legacy 행은 null.
  handle: z.string().nullish(),
  nickname: z.string(),
  profile_image_url: z.string().nullish(),
  /**
   * 상태메시지. 목록 행 셋째 줄(2026-08 목업)에 들어간다.
   *
   * ⚠️ **서버가 아직 안 내려준다.** `serialize_friend_summary` 는 user_id/username/
   * handle/nickname/profile_image_url/is_favorite/is_online 만 담는다 — bio 는 같은
   * User 행에 있는데도 `serialize_friend_profile`(GET /friends/{id}) 에서만 나간다.
   * 그래서 이 필드는 지금 항상 undefined 고, 화면은 있을 때만 그 줄을 그린다.
   * 서버가 요약에 bio 를 한 줄 더 담으면 그날부터 저절로 보인다.
   */
  bio: z.string().nullish(),
  is_favorite: z.boolean().default(false),
  is_online: z.boolean().default(false),
});
export type FriendSummary = z.infer<typeof friendSummarySchema>;

/** `GET /friends/{id}`. */
export const friendProfileSchema = z.object({
  user_id: z.string(),
  username: z.string(),
  handle: z.string().nullish(),
  nickname: z.string(),
  profile_image_url: z.string().nullish(),
  bio: z.string().nullish(),
  is_online: z.boolean().default(false),
  /**
   * 서버가 기억하는 상대 모듈 상태 — `'attached'` · `'detached'` · 모르면 null. 친구에게만
   * 온다. 옛 서버는 이 칸이 없다 (2026-10-21 · `resolvePeerModuleDeviceState`).
   */
  module_state: z.string().nullish(),
  // ── 한쪽 추가 · 비공개 · 차단 (2026-10-27) — 전부 새 서버만 싣는다. 옛 서버면 undefined 고,
  // 화면은 이 기기의 친구 · 요청 목록으로 관계를 계산한다(`friend-relation`).
  /** 상대가 비공개 계정이다 — 추가하면 상대 승인이 필요하다(버튼이 "추가" 대신 "요청"). */
  is_private: z.boolean().optional(),
  /** 서버가 계산한 나 → 상대 관계. 모르는 값은 undefined 로 받는다(서버가 값을 더해도 안 깨지게). */
  follow_relation: z.enum(FOLLOW_RELATIONS).optional().catch(undefined),
  /** 내가 상대를 추가했다(Follow 나→상대). */
  i_follow: z.boolean().optional(),
  /** 상대가 나를 추가했다(Follow 상대→나). */
  follows_me: z.boolean().optional(),
  /** 내가 상대를 차단했다. */
  blocked_by_me: z.boolean().optional(),
  /** 내가 지금 상대에게 일반 메시지를 보낼 수 있다(서버 `can_send_normal`). */
  can_message: z.boolean().optional(),
});
export type FriendProfile = z.infer<typeof friendProfileSchema>;

/**
 * Item of `GET /friends/requests` and the body of create/accept/reject replies.
 * `status` defaults to "pending" (legacy DTO default).
 */
export const friendRequestSchema = z.object({
  request_id: z.string(),
  from_user_id: z.string().nullish(),
  username: z.string(),
  handle: z.string().nullish(),
  nickname: z.string(),
  /** 요청자 프로필 사진(상대 경로일 수 있다 — `resolveProfileImageUri` 로 푼다). */
  profile_image_url: z.string().nullish(),
  /**
   * 요청자 상태메시지 — Contact Request 모달 카드 셋째 줄(2026-10-22 서버 `list_friend_requests`).
   * 옛 서버·보낸 요청 목록에는 없다 → 그 줄을 안 그린다.
   */
  bio: z.string().nullish(),
  status: z.string().default('pending'),
  created_at: z.string().nullish(),
  /**
   * 이 줄의 Follow 가 승인 대기(`pending` · 상대 · 내가 비공개)인지, 이미 유효한 추가
   * (`following` · 공개 계정)인지 (2026-10-27).
   *
   * **없으면 `pending`** — 옛 서버는 이 칸이 없고, 그 서버에서는 한쪽 Follow 가 전부 요청이었다.
   * 그래서 옛 서버에서는 화면이 예전과 똑같이 그려진다. 모르는 값도 `pending` 으로 받는다.
   */
  follow_state: z.enum(FOLLOW_STATES).catch(FOLLOW_STATE.pending),
});
export type FriendRequest = z.infer<typeof friendRequestSchema>;

/**
 * `POST /friends/requests` 응답 — 요청 목록 한 줄과 같은 모양에 결과 상태가 하나 더 붙는다.
 *
 * `follow_state` 가 목록 줄과 다르다: 이 호출로 **서로 추가가 됐으면** `friend` 다(상대가 이미
 * 나를 추가해 둔 경우). 옛 서버는 이 칸이 없어 undefined — 화면은 예전 문구("요청을 보냈어요")를 쓴다.
 */
export const createFriendRequestResponseSchema = friendRequestSchema.extend({
  follow_state: z.enum(FOLLOW_RESULT_STATES).optional().catch(undefined),
});
export type CreateFriendRequestResponse = z.infer<typeof createFriendRequestResponseSchema>;

/**
 * 아이디 검색 결과의 관계 — 서버 `search_users` 가 Follow 로 계산한 값.
 * `incoming` = 상대가 나에게 요청, `requested` = 내가 요청. 모르는 값은 `none` 으로 받는다
 * (서버가 새 관계를 더해도 옛 앱이 응답 전체를 버리지 않게).
 */
export const USER_SEARCH_RELATIONS = ['friend', 'incoming', 'requested', 'none'] as const;
export type UserSearchRelation = (typeof USER_SEARCH_RELATIONS)[number];

/** Item of `GET /users/search` (server `serialize_user_search_result`). 전화번호 · 상태메시지는 없다. */
export const userSearchResultSchema = z.object({
  user_id: z.string(),
  username: z.string(),
  handle: z.string().nullish(),
  nickname: z.string(),
  profile_image_url: z.string().nullish(),
  relation: z.enum(USER_SEARCH_RELATIONS).catch('none'),
  /** 친구일 때만 진짜 값이다 — 서버가 친구 아닌 사람은 늘 false 로 보낸다. */
  is_online: z.boolean().default(false),
  /**
   * 한쪽 추가까지 가른 관계(2026-10-27 · 새 서버만). `relation` 은 옛 앱을 위해 옛 값 그대로 두고
   * 새 값은 이 칸에만 싣는다 — 옛 앱의 `.catch('none')` 이 새 값을 "관계 없음" 으로 읽지 않게.
   */
  follow_relation: z.enum(FOLLOW_RELATIONS).optional().catch(undefined),
  /** 비공개 계정 — 새 서버만 싣는다. */
  is_private: z.boolean().optional(),
});
export type UserSearchResult = z.infer<typeof userSearchResultSchema>;

/**
 * `GET /users/search` 응답. 배열이 아니라 **객체**다 — 페이지 정보(`truncated`)를 같이 싣고,
 * 나중에 칸을 더해도 옛 앱이 깨지지 않게.
 */
export const userSearchResponseSchema = z.object({
  items: z.array(userSearchResultSchema),
  /** 더 맞는 사람이 있는데 잘랐다 — 화면이 "더 입력해 좁혀 보세요" 를 띄운다. */
  truncated: z.boolean().default(false),
});
export type UserSearchResponse = z.infer<typeof userSearchResponseSchema>;

/**
 * `GET /blocks` 한 줄 · `POST /blocks` 응답의 `user` (2026-10-27). 내가 차단한 사람 — 새 서버만 있다.
 * `blocked_at` 은 목록에만 온다.
 */
export const blockedUserSchema = z.object({
  user_id: z.string(),
  username: z.string(),
  handle: z.string().nullish(),
  nickname: z.string().default(''),
  profile_image_url: z.string().nullish(),
  blocked_at: z.string().nullish(),
});
export type BlockedUser = z.infer<typeof blockedUserSchema>;

/** `POST /reports` 의 이유 (2026-12-10) — 서버가 이 다섯만 받는다. 화면에도 이 순서로 나온다. */
export const USER_REPORT_REASONS = [
  'spam',
  'abuse',
  'inappropriate',
  'impersonation',
  'other',
] as const;
export type UserReportReason = (typeof USER_REPORT_REASONS)[number];
/** 설명 칸 최대 길이 — 서버와 같은 값. */
export const USER_REPORT_DETAIL_MAX = 300;

/** `POST /blocks` body. */
export const blockUserRequestSchema = z.object({
  target_username: z.string(),
});
export type BlockUserRequest = z.infer<typeof blockUserRequestSchema>;

/** `POST /blocks` 200 — 같은 사람을 또 차단해도 같은 답이다(멱등). */
export const blockUserResponseSchema = z.object({
  status: z.string(),
  user: blockedUserSchema,
});
export type BlockUserResponse = z.infer<typeof blockUserResponseSchema>;
