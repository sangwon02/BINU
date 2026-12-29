import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';

import { isActiveFollow } from './follow-model';

/**
 * 프로필 화면에서 본 나와 상대의 관계 — 바닥 버튼(대화 시작 / 친구 추가 / 요청 보냄 / 수락)을
 * 가른다 (2026-10-17). 2026-10-27 부터 한쪽 추가(`following` · `follower`)와 차단(`blocked`)도 가른다.
 * 옛 서버는 요청 줄에 `follow_state` 가 없어 전부 요청으로 읽히므로 결과가 예전과 같다.
 *
 * **대화는 친구일 때만 새로 시작할 수 있다.** 프로필은 친구 검색 · 채팅방 참여자 · 말풍선
 * 아바타에서도 열려서 친구가 아닌 사람의 프로필일 때가 많은데, 예전엔 관계를 보지 않고 늘
 * "Start Conversation" · "Delete Contact" 를 그렸다. 이미 있는 1:1 방은 막지 않는다 — 막는
 * 것은 새로 시작하는 입구뿐이다.
 *
 * 서버의 친구는 **서로 팔로우한 사이**다(`POST /friends/requests` = 내가 팔로우). 그래서
 * 상대가 먼저 요청을 보낸 상태(`incoming`)에서 수락하면 그 자리에서 친구가 된다.
 */
export const FRIEND_RELATION = {
  /** 목록을 아직 못 받았다 — 버튼을 그리지 않는다. 친구 아닌 사람에게 대화 버튼이 스쳐 보이면 안 된다. */
  unknown: 'unknown',
  /** 내 프로필 — 나 자신과는 대화도 친구 추가도 없다. */
  self: 'self',
  /** 서로 추가한 사이. 비밀 대화 · 모듈 상태는 이 관계에서만 열린다. */
  friend: 'friend',
  /** 내가 요청을 보냈고 상대가 아직 받지 않았다(새 서버: 비공개 계정에 보낸 승인 대기). */
  requested: 'requested',
  /** 상대가 나에게 요청을 보냈다 — 수락하면 바로 친구(새 서버: 내가 비공개라 내 승인 대기). */
  incoming: 'incoming',
  /** 내가 공개 계정인 상대를 추가했다 — 서로 추가는 아니지만 일반 메시지는 보낼 수 있다 (2026-10-27). */
  following: 'following',
  /** 상대가 공개 계정인 나를 추가했다 — 내가 맞추가하면 바로 친구 (2026-10-27). */
  follower: 'follower',
  /** 내가 상대를 차단했다 (2026-10-27). */
  blocked: 'blocked',
  none: 'none',
} as const;
export type FriendRelation = (typeof FRIEND_RELATION)[keyof typeof FRIEND_RELATION];

/** 차단 목록 한 줄 중 관계 판정에 쓰는 칸 — `BlockedUser` 가 이 모양을 만족한다. */
export interface BlockedPersonLike {
  user_id?: string | null;
  username: string;
  handle?: string | null;
}

export interface FriendRelationInput {
  /**
   * 이 사람을 가리키는 값들 — 프로필을 연 id 와 프로필이 실어 온 username · user_id · handle.
   *
   * 입구마다 넘기는 값이 다르다(친구 탭 · 검색은 user_id, 말풍선 아바타는 username). 하나만
   * 보면 같은 사람을 친구가 아니라고 판정한다.
   */
  targetIds: readonly (string | null | undefined)[];
  /** 내 username. */
  me: string;
  friends: readonly FriendSummary[] | undefined;
  /**
   * 내가 보낸 줄(`/friends/requests/sent`). `follow_state` 로 가른다 — `following` 이면 이미 유효한
   * 추가, `pending`(또는 칸이 없는 옛 서버)이면 승인 대기 요청이다.
   */
  sentRequests: readonly FriendRequest[] | undefined;
  /** 받은 줄(`/friends/requests`). 같은 규칙 — `following` 이면 나를 추가한 사람, 아니면 요청. */
  receivedRequests: readonly FriendRequest[] | undefined;
  /**
   * 내가 차단한 사람(`GET /blocks`, 2026-10-27).
   *   - 넘기지 않음(`undefined`) — 차단을 모른다(옛 서버 · 기존 호출부). 판정에서 뺀다.
   *   - `null` — 서버는 차단을 아는데 목록을 **아직 못 받았다.** 친구가 아니면 `unknown` 으로
   *     기다린다(차단한 사람에게 "추가" 버튼 · 배너가 스쳐 보이지 않게).
   *   - 배열 — 여기 있으면 `blocked`.
   */
  blocks?: readonly BlockedPersonLike[] | null;
}

export interface FriendRelationResult {
  relation: FriendRelation;
  /**
   * 받은 줄의 요청 id — `incoming`(수락) · `follower`(나를 추가한 사람 삭제 = 거절 경로)일 때.
   * 그 밖에는 null.
   */
  incomingRequestId: string | null;
}

export function resolveFriendRelation(input: FriendRelationInput): FriendRelationResult {
  const ids = new Set(
    input.targetIds
      .filter((id): id is string => typeof id === 'string' && id !== '')
      .map((id) => id.toLowerCase()),
  );
  const matches = (...values: (string | null | undefined)[]) =>
    values.some((value) => typeof value === 'string' && ids.has(value.toLowerCase()));

  // 우선순위: 나 > 차단 > 친구 > 받은 요청 > 보낸 요청 > 추가함 > 나를 추가함 > 없음.
  if (input.me !== '' && ids.has(input.me.toLowerCase())) return result(FRIEND_RELATION.self);
  if (input.blocks?.some((b) => matches(b.user_id, b.username, b.handle))) {
    return result(FRIEND_RELATION.blocked);
  }
  if (input.friends === undefined) return result(FRIEND_RELATION.unknown);
  // 차단하면 서버가 양쪽 Follow 를 지우므로 친구 목록에 있는 사람은 차단 목록을 기다리지 않는다.
  if (input.friends.some((f) => matches(f.user_id, f.username, f.handle))) {
    return result(FRIEND_RELATION.friend);
  }
  // 요청 목록까지 받아야 "친구 추가" 를 그린다 — 먼저 그리면 이미 보낸 요청을 또 보내게 한다.
  // 차단 목록도 같다 — 차단한 사람은 서버가 두 요청 목록에서 빼서, 차단 목록 없이는 `none` 으로 보인다.
  if (
    input.receivedRequests === undefined ||
    input.sentRequests === undefined ||
    input.blocks === null
  ) {
    return result(FRIEND_RELATION.unknown);
  }
  const received = input.receivedRequests.find((r) =>
    matches(r.username, r.from_user_id, r.handle),
  );
  if (received !== undefined && !isActiveFollow(received)) {
    return { relation: FRIEND_RELATION.incoming, incomingRequestId: received.request_id };
  }
  const sent = input.sentRequests.find((r) => matches(r.username, r.handle));
  if (sent !== undefined) {
    return result(isActiveFollow(sent) ? FRIEND_RELATION.following : FRIEND_RELATION.requested);
  }
  if (received !== undefined) {
    return { relation: FRIEND_RELATION.follower, incomingRequestId: received.request_id };
  }
  return result(FRIEND_RELATION.none);
}

/** 이 관계면 서로 추가한 친구다 — 비밀 대화 · 모듈 상태의 조건. */
export function isMutualRelation(relation: FriendRelation): boolean {
  return relation === FRIEND_RELATION.friend;
}

/**
 * 내가 상대를 추가해 둔 관계(친구 · 추가함)인가 — 친구 탭 목록 · 일반 대화 시작이 이 둘이다.
 * 승인 대기(`requested`)는 아직 추가가 아니다.
 */
export function isAddedRelation(relation: FriendRelation): boolean {
  return relation === FRIEND_RELATION.friend || relation === FRIEND_RELATION.following;
}

function result(relation: FriendRelation): FriendRelationResult {
  return { relation, incomingRequestId: null };
}
