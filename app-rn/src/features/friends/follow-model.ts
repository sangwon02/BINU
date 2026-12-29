import {
  FOLLOW_STATE,
  type FollowResultState,
  type FriendProfile,
  type FriendRequest,
  type FriendSummary,
} from '@/api/schemas/friends';
import { translate } from '@/features/i18n/language-store';

import { hasRowMark, type RowMarks } from './request-row-marks';

/**
 * 한쪽 추가 · 비공개 계정의 순수 규칙 (2026-10-27) — 렌더 없이 단위 테스트한다.
 *
 * 서버의 요청 목록 두 개(`/friends/requests` 받은 줄 · `/friends/requests/sent` 보낸 줄)는 예전처럼
 * "서로 추가가 아닌 한쪽 Follow" 를 전부 싣는다. 새 서버는 줄마다 `follow_state` 를 붙여 그중
 * 무엇이 **승인 대기**(`pending`)이고 무엇이 **이미 유효한 추가**(`following`)인지 알려 준다.
 * 옛 서버는 그 칸이 없어 전부 `pending` 으로 읽히고, 그래서 아래 함수들은 옛 서버에서 예전과 같은
 * 결과(요청뿐, 추가함 · 나를 추가함 없음)를 낸다.
 */

/** 이 줄의 Follow 가 이미 유효한 추가인가. 칸이 없는 옛 서버 줄은 요청이다. */
export function isActiveFollow(request: Pick<FriendRequest, 'follow_state'>): boolean {
  return request.follow_state === FOLLOW_STATE.following;
}

export interface SplitRequests {
  /** 승인 대기 — 받은 쪽은 수락/거절, 보낸 쪽은 취소. */
  pending: FriendRequest[];
  /** 이미 유효한 추가 — 받은 쪽은 "나를 추가한 사람", 보낸 쪽은 "추가함". */
  following: FriendRequest[];
}

/** 요청 목록을 승인 대기 / 유효한 추가로 가른다. 순서는 서버 순서(최근이 먼저) 그대로. */
export function splitRequests(requests: readonly FriendRequest[] | undefined): SplitRequests {
  const pending: FriendRequest[] = [];
  const following: FriendRequest[] = [];
  for (const request of requests ?? []) {
    (isActiveFollow(request) ? following : pending).push(request);
  }
  return { pending, following };
}

/**
 * 내가 추가한 사람(보낸 줄의 `following`)을 친구 목록 줄 모양으로 바꾼다.
 *
 * `user_id` 는 username 이다 — 서버의 친구 요약도 그렇게 싣고(`serialize_friend_summary`), 친구
 * 탭 · 프로필 경로가 그 값을 쓴다. 접속 상태는 서로 추가한 친구만 안다 — 늘 false 다.
 */
export function followingToSummary(request: FriendRequest): FriendSummary {
  return {
    user_id: request.username,
    username: request.username,
    handle: request.handle ?? null,
    nickname: request.nickname,
    profile_image_url: request.profile_image_url ?? null,
    bio: request.bio ?? null,
    is_favorite: false,
    is_online: false,
  };
}

/**
 * 친구 탭 목록 = 내가 추가한 사람 전부 — 서로 추가한 친구 + 한쪽으로 추가한 사람(보낸 줄의
 * `following`). 승인 대기(비공개 계정에 보낸 요청)는 아직 추가가 아니라 빠진다 — 요청 화면의
 * "보낸 요청" 에 있다.
 *
 * 같은 사람이 두 목록에 다 있으면(목록 갱신 사이 한순간) 친구 쪽을 남긴다.
 */
export function mergeAddedPeople(
  friends: readonly FriendSummary[],
  sentRequests: readonly FriendRequest[] | undefined,
): FriendSummary[] {
  const following = splitRequests(sentRequests).following;
  // 옛 서버(보낸 줄이 전부 요청)면 여기서 끝난다 — 친구 목록 그대로.
  if (following.length === 0) return [...friends];
  const seen = new Set(friends.map((f) => f.username.toLowerCase()));
  const oneWay = following
    .filter((r) => !seen.has(r.username.toLowerCase()))
    .map(followingToSummary);
  return [...friends, ...oneWay];
}

/**
 * 받은 줄 중 아직 안 본 "나를 추가한 사람" 수 — 친구 탭 배지에 받은 요청 수와 더해진다.
 * 본 것은 요청 화면을 열 때 적힌다(`new-follower-seen`). 표시는 그 줄에 달려 있어(`request-row-marks`)
 * 같은 사람이 추가를 취소했다가 다시 추가하면 새로 센다.
 */
export function countUnseenFollowers(
  received: readonly FriendRequest[] | undefined,
  seen: RowMarks | null,
): number {
  if (seen === null) return 0;
  return splitRequests(received).following.filter((r) => !hasRowMark(seen, r)).length;
}

/**
 * 받은 요청(승인 대기) 수 — 옛 서버면 받은 줄 전부라 예전 배지와 같다.
 *
 * `seen`(`new-follower-seen`)에 표시가 있는 줄은 빼고 센다 — 이미 알던 사람이 승인 대기로 **다시**
 * 온 것이지 새 요청이 아니다: 나를 추가해 두었던 사람(공개일 때 봤거나, 비공개로 바꿀 때 있던 사람)
 * · 내가 방금 친구 삭제한 사람. 그 사람들은 요청 화면의 받은 요청에는 그대로 있다. 표시는 **그 줄**에
 * 달려 있어, 거절 · 삭제 · 상대의 추가 취소로 줄이 지워진 뒤 같은 사람이 다시 보낸 요청은 센다.
 * 기록을 아직 못 읽었으면(null) 전부 센다(예전 그대로).
 */
export function countPendingRequests(
  received: readonly FriendRequest[] | undefined,
  seen: RowMarks | null = null,
): number {
  const pending = splitRequests(received).pending;
  if (seen === null) return pending.length;
  return pending.filter((r) => !hasRowMark(seen, r)).length;
}

/**
 * 받은 · 보낸 줄의 id — `from` 이 `to` 를 추가한 Follow 한 줄. 서버 `build_follow_request_id` 와
 * 같은 모양이다(옛 서버도 같다). 아직 목록에 없는 줄을 미리 "봤다" 로 적을 때 쓴다
 * (`new-follower-seen` 의 `markExisting`). 두 사람마다 고정이라 줄의 정체는 아니다(`requestRowKey`).
 */
export function followRequestId(from: string, to: string): string {
  return `follow-${from}-${to}`;
}

/** 추가 결과의 안내 문구 — 프로필 · 요청 화면 토스트, QR 결과가 같은 말을 쓴다. */
export function followResultMessage(state: FollowResultState | undefined): string {
  switch (state) {
    case 'following':
      return translate('Added', '추가했어요');
    case 'pending':
      return translate('Request sent', '요청을 보냈어요');
    case 'friend':
      return translate("You're now friends", '친구가 됐어요');
    default:
      // 옛 서버 — 결과 상태가 없다. 예전 문구 그대로.
      return translate('Friend request sent.', '친구 요청을 보냈어요.');
  }
}

/**
 * 지금 이 사람을 추가하면 **상대 승인을 기다리는 요청**이 되는가 — 친구 추가 확인 창의 본문을
 * 가른다 (2026-10-29).
 *
 * 서버(`create_friend_request`)와 같은 규칙이다: 상대가 비공개 계정이면 승인 대기(`pending`)지만,
 * 상대가 이미 나를 추가해 뒀으면(`follows_me`) 이번 추가로 바로 친구가 된다. 공개 계정이면 바로
 * 추가된다.
 *
 *   - `true`  — 요청이다("요청을 보내요. 상대가 수락하면 친구가 돼요.").
 *   - `false` — 바로 추가된다(공개 계정 · 나를 이미 추가한 비공개 계정).
 *   - `null`  — 모른다: 조회 전 · 조회 실패 · `is_private` 를 안 싣는 옛 서버. 화면은 예전 문구를 쓴다.
 */
export function followNeedsApproval(
  profile: Pick<FriendProfile, 'is_private' | 'follows_me'> | null | undefined,
): boolean | null {
  if (profile?.is_private === undefined) return null;
  return profile.is_private && profile.follows_me !== true;
}
