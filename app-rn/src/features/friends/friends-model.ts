import type { FollowResultState, FriendSummary } from '@/api/schemas/friends';
import { translate } from '@/features/i18n/language-store';

/**
 * Pure friends-list shaping, ported from `FriendsViewModel` / `FriendsUiState`.
 * React-free so it is unit-testable without rendering (RNTL + React 19 can't
 * render components — see #16).
 */

export function displayName(person: { nickname: string; username: string }): string {
  return person.nickname.trim() || person.username;
}

/**
 * 친구 목록에서 `id` 가 가리키는 사람을 찾는다. 대소문자 무시.
 *
 * 입구마다 들고 있는 값이 다르다 — 방 id · 라우트 파라미터 · 프로필 키가 username 일 수도, user_id
 * 나 핸들일 수도 있다. 서버 호출에 실을 값은 이 함수가 돌려준 줄의 `username` 을 쓴다.
 *
 * ⚠️ 아이디를 목록 전체에서 먼저 찾고, 없을 때만 핸들을 본다. 앞줄 친구의 핸들이 뒷줄 친구의
 * 아이디와 같을 수 있는데(서버가 막지 않는다), 한 줄씩 셋을 다 보면 앞사람이 잡혀 엉뚱한 사람이
 * 단톡에 들어간다.
 */
export function findFriendById(list: readonly FriendSummary[], id: string): FriendSummary | null {
  const key = id.trim().toLowerCase();
  if (key === '') return null;
  const same = (value: unknown) => typeof value === 'string' && value.toLowerCase() === key;
  return (
    list.find((f) => same(f.username) || same(f.user_id)) ??
    list.find((f) => same(f.handle)) ??
    null
  );
}

export function initials(label: string): string {
  return (label.trim() || '?').slice(0, 2).toUpperCase();
}

/**
 * 화면에 보여줄 고유번호(`@핸들`)의 **원문**. legacy 행은 handle 이 null 이라
 * 아이디로 떨어진다 — 서버가 아이디로도 매칭하므로 그 값도 실제로 쓸 수 있다.
 *
 * 서버가 발급하는 username 은 `uxe99po2s1p6x` 같은 난수라, handle 이 있는데도
 * username 을 그리면 사람이 읽을 수 없는 문자열이 화면에 남는다.
 */
export function friendHandle(person: { username: string; handle?: string | null }): string {
  return (person.handle ?? '').trim() || person.username;
}

export interface PartitionedFriends {
  favorites: FriendSummary[];
  others: FriendSummary[];
}

/** Split the friend list into 즐겨찾기 (favorites) and the rest, keeping order. */
/**
 * 표시명(username 또는 nickname)으로 친구 캐시에서 한 명을 찾는다.
 *
 * username 우선, 없으면 nickname 폴백 — 대화 목록의 `title` 처럼 서버가 **닉네임으로**
 * 내려주는 표시명으로도 찾을 수 있어야 하기 때문이다. 이 규칙이 두 곳(아바타 리졸버 ·
 * 미리보기 상대 카드)에 필요해서 여기 한 번만 적는다: 규칙이 갈리면 같은 방이 한쪽에선
 * 사진이 뜨고 다른 쪽에선 안 뜨는 상태가 된다.
 */
export function findFriendByName(
  friends: readonly FriendSummary[] | undefined,
  nameOrNickname: string,
): FriendSummary | null {
  if (!friends || nameOrNickname === '') return null;
  return (
    friends.find((f) => f.username === nameOrNickname) ??
    friends.find((f) => f.nickname === nameOrNickname) ??
    null
  );
}

export function partitionFriends(friends: FriendSummary[]): PartitionedFriends {
  const favorites: FriendSummary[] = [];
  const others: FriendSummary[] = [];
  for (const friend of friends) {
    if (friend.is_favorite) {
      favorites.push(friend);
    } else {
      others.push(friend);
    }
  }
  return { favorites, others };
}

/**
 * Legacy "친구 N" sort-row label.
 *
 * ⚠️ 2026-08 리디자인 이후 화면에서는 안 쓴다 — 목업이 그 자리를 `Contacts N`(숫자만
 * 라임)으로 바꿔서 카운트 행이 문자열 하나가 아니라 두 조각이 됐다. 테스트가 문구를
 * 고정하고 있어 남겨 두지만, 새 화면에서 이걸 다시 끌어다 쓰지 마라.
 */
export function friendCountLabel(count: number): string {
  return `친구 ${count}`;
}

/**
 * 목록 정렬 축. 2026-08 리디자인의 `A–Z · Recent` 토글이 고르는 값이다.
 *
 * ⚠️ 두 축의 근거가 서로 다르다 —
 * - `name`: 친구 데이터만으로 정한다. 서버도 이미 `nickname ASC` 로 내려주지만
 *   그건 SQL 콜레이션이라 한글 정렬이 사전 순과 어긋난다. 그래서 화면에서 다시
 *   `localeCompare(ko)` 로 정렬한다(그룹 멤버 목록과 같은 규율).
 *
 *   스펙 §C 는 이 축을 "A–Z: **Username** 기준 오름차순" 이라고 적지만, 여기서
 *   비교하는 것은 `username` 필드가 **아니라** `displayName`(= nickname, 없으면
 *   username)이다. 이 앱의 `username` 은 서버가 발급하는 `uxe99po2s1p6x` 같은
 *   난수라 그걸로 정렬하면 화면상 **무작위 순서**가 된다 — 목업의 `{username}`
 *   자리에 실제로 그려지는 문자열(닉네임)이 스펙이 말하는 그 "Username" 이다.
 *
 * - `recent`: ⚠️ **스펙대로 구현되어 있지 않다. 서버가 막고 있다.**
 *   스펙 §C 는 "Recent: **최근 친구 추가** 기준 정렬" 이라고 정하는데,
 *   `serialize_friend_summary` 가 내려주는 건 user_id/username/handle/nickname/
 *   profile_image_url/is_favorite/is_online 뿐이라 **친구가 된 시각이 응답에 없다.**
 *   (DB 에는 있다 — `follows.created_at`. 같은 서버의 `list_friend_requests` 는
 *    이미 `select(User, Follow.created_at)` 로 그 값을 조인해 쓴다. 친구 목록
 *    경로만 안 담을 뿐이다.)
 *   그래서 지금의 최근순은 **대화 목록에서 빌려온 대체 축**이다 — 그 사람과의 1:1 방
 *   `last_message_at` 중 가장 최근 값이 그 친구의 점수다. 대화한 적 없는 친구는
 *   점수가 없어 뒤로 밀리고, 그들 사이에서는 이름순을 유지한다. 결과적으로 **오늘
 *   추가한 친구가 맨 아래로 간다** — 스펙이 원하는 것과 정반대다.
 *   서버가 요약에 `friended_at`(mutual 이 된 시각)을 한 줄 담으면, 여기 비교자를
 *   그 필드로 바꾸고 `useFriendRecency()` 를 지우면 된다.
 */
export type FriendSortMode = 'name' | 'recent';

/**
 * 이름 비교자. `displayName` 기준이라 닉네임이 없으면 아이디로 비교한다 —
 * 화면에 보이는 문자열과 정렬 기준이 어긋나지 않게 하려는 것이다.
 */
function compareByName(a: FriendSummary, b: FriendSummary): number {
  return displayName(a).localeCompare(displayName(b), 'ko');
}

/**
 * 정렬은 **항상 새 배열**을 만든다. 인자로 받은 배열은 React Query 캐시가 들고 있는
 * 바로 그 배열이라 `.sort()` 로 제자리 정렬하면 캐시를 오염시킨다.
 *
 * @param recencyByUsername 친구 username → 마지막 대화 시각(epoch ms). `recent`
 *   모드에서만 쓰이고, 없는 친구는 0 으로 친다.
 */
export function sortFriends(
  friends: FriendSummary[],
  mode: FriendSortMode,
  recencyByUsername?: ReadonlyMap<string, number>,
): FriendSummary[] {
  const sorted = [...friends];
  if (mode === 'name') {
    return sorted.sort(compareByName);
  }
  return sorted.sort((a, b) => {
    const at = recencyByUsername?.get(a.username) ?? 0;
    const bt = recencyByUsername?.get(b.username) ?? 0;
    // 최근이 위로. 동점(둘 다 대화 없음 포함)이면 이름순으로 떨어뜨려서 순서가
    // 렌더마다 흔들리지 않게 한다 — Array.prototype.sort 는 안정 정렬이지만
    // 입력 순서 자체가 서버 응답에 좌우되므로 여기서 완전히 결정해 둔다.
    return bt - at || compareByName(a, b);
  });
}

type AddFriendErrorKind = 'already' | 'blocked' | 'notFound' | 'network' | 'unknown';

function addFriendErrorKind(raw: string): AddFriendErrorKind {
  const r = raw.toLowerCase();
  if (r.includes('already') || r.includes('exists') || r.includes('이미')) return 'already';
  // 내가 차단한 사람을 추가하려 했다 — 서버 409 `blocked` (2026-10-27). 상대가 나를 차단했으면
  // 서버는 404(없는 사람)로 답한다 — 그쪽은 아래 notFound 다(차단 사실을 알리지 않는다).
  if (r.includes('blocked')) return 'blocked';
  if (r.includes('not found') || r.includes('404') || r.includes('없')) return 'notFound';
  if (r.includes('reach') || r.includes('network') || r.includes('server is running')) {
    return 'network';
  }
  return 'unknown';
}

const ADD_FRIEND_ERROR_KO: Record<AddFriendErrorKind, string> = {
  already: '이미 친구이거나 요청을 보낸 사용자입니다.',
  blocked: '차단한 사용자예요. 설정에서 차단을 해제한 뒤 추가해 주세요.',
  notFound: '해당 고유번호의 사용자를 찾을 수 없습니다.',
  network: '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.',
  unknown: '친구 추가에 실패했습니다. 잠시 후 다시 시도해 주세요.',
};

/** 위 문구의 영어판 — 표시 언어가 영어일 때 고른다({@link addFriendErrorMessage}). */
const ADD_FRIEND_ERROR_EN: Record<AddFriendErrorKind, string> = {
  already: "You're already friends or have already sent a request.",
  blocked: "You've blocked this person. Unblock them in Settings first.",
  notFound: "Couldn't find this user.",
  network: 'Could not reach the server. Check your network connection.',
  unknown: "Couldn't add the contact. Please try again later.",
};

/**
 * Map a raw friend-request error (ApiRequestError "API 4xx: detail" or a network
 * failure) to Korean, mirroring the auth screens so the UI never surfaces raw
 * server/HTTP strings.
 */
export function addFriendErrorToKorean(raw: string): string {
  return ADD_FRIEND_ERROR_KO[addFriendErrorKind(raw)];
}

/**
 * 같은 판정을 지금 표시 언어로(#167) — QR 친구 추가(Find)의 실패 토스트가 쓴다. 한국어는
 * {@link addFriendErrorToKorean} 과 같은 문구다.
 */
export function addFriendErrorMessage(raw: string): string {
  const kind = addFriendErrorKind(raw);
  return translate(ADD_FRIEND_ERROR_EN[kind], ADD_FRIEND_ERROR_KO[kind]);
}
/**
 * 친구추가 입력 정규화 — 앞의 `@` 를 벗기고 공백을 지운다.
 *
 * 서버는 username PK 와 handle 을 문자열 동등 비교로 찾는다(`create_friend_request`).
 * 그래서 `@user_ab12cd` 를 그대로 보내면 못 찾는데, 사람은 프로필에 `@` 가 붙은 채로
 * 적혀 있는 걸 그대로 복사해 온다. 서버 매칭 규칙을 건드리는 것보다 입력을 정규화하는
 * 쪽이 회귀면이 좁다(그 규칙은 기존 아이디 축도 함께 쓴다).
 *
 * `@` 는 **맨 앞 하나만** 벗긴다 — 핸들 문자집합에 `@` 가 없으므로 중간의 `@` 는
 * 어차피 못 찾는 입력이고, 조용히 고쳐 주면 사용자가 뭘 잘못 넣었는지 알 수 없다.
 */
export function normalizeFriendHandleInput(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed;
}

/**
 * 친구 요청을 **보낸 뒤** 화면에 띄울 안내.
 *
 * ⚠️ 회귀 (2026-08-18): 요청을 보내도 화면에 아무 표시가 없었다 — 성공하면 시트가
 * 그냥 닫혀서, 보냈는지도 누구에게 보냈는지도 알 수 없었다(사용자 제보). 서버는
 * 처음부터 **매칭된 상대 계정**을 응답에 실어 준다(`serialize_friend_request` 는
 * target_user 를 직렬화한다). 화면이 그 응답을 버리고 있었을 뿐이다.
 *
 * `status` 도 같이 버려지고 있었다. 서버는 이미 보낸 요청을 `"already"` 로 구분해
 * 200 으로 돌려주는데, 화면은 그것을 새 요청과 똑같이 취급했다 — 두 번 눌러도
 * 반응이 같아서 "안 보내진 건가" 로 읽힌다.
 *
 * 입력은 @핸들이지만 서버가 아이디로도 매칭하므로, **응답에 실린 계정**을 보여줘야
 * 내가 의도한 사람이 맞는지 확인할 수 있다.
 */
export interface SentFriendRequestNotice {
  /** 서버 status === 'already' — 이미 보내 둔 요청이라 새로 생기지 않았다. */
  alreadySent: boolean;
  /**
   * 추가 결과(2026-10-27) — `following`(공개 계정이라 바로 추가) · `pending`(비공개 계정에 요청) ·
   * `friend`(서로 추가가 됨). 옛 서버는 없다(undefined) — 문구가 예전 그대로다.
   */
  followState?: FollowResultState;
  title: string;
  /** 닉네임. 비어 있으면 아이디로 떨어진다. */
  displayName: string;
  /** `@핸들`. 이름 줄과 글자가 같아지면 null — 같은 문자열을 두 줄 쓰지 않는다. */
  handleLabel: string | null;
  description: string;
}

export function describeSentFriendRequest(request: {
  username: string;
  handle?: string | null;
  nickname: string;
  status?: string;
  follow_state?: FollowResultState;
}): SentFriendRequestNotice {
  const alreadySent = request.status === 'already';
  const name = displayName(request);
  const handle = friendHandle(request);
  const followState = request.follow_state;
  // 새 서버 — 결과 상태마다 다른 말을 한다. 공개 계정은 이미 추가가 끝났는데 "수락하면" 이라고
  // 하면 틀린 말이다.
  if (followState === 'following' || followState === 'friend') {
    const mutual = followState === 'friend';
    return {
      alreadySent,
      followState,
      // 서로 추가 + `already` = 이번 호출 전부터 친구였다 — "친구가 됐어요" 는 틀린 말이다.
      title: mutual
        ? alreadySent
          ? translate('Already friends', '이미 친구예요')
          : translate("You're now friends", '친구가 됐어요')
        : alreadySent
          ? translate('Already added', '이미 추가했어요')
          : translate('Added', '추가했어요'),
      displayName: name,
      handleLabel: handle === name ? null : `@${handle}`,
      description: mutual
        ? translate('You added each other.', '서로 추가한 친구예요.')
        : translate('You can message them now.', '이제 메시지를 보낼 수 있어요.'),
    };
  }
  return {
    alreadySent,
    followState,
    title: alreadySent
      ? translate('Friend request already sent', '이미 보낸 친구 요청이에요')
      : translate('Friend request sent', '친구 요청을 보냈어요'),
    displayName: name,
    handleLabel: handle === name ? null : `@${handle}`,
    description: alreadySent
      ? translate(
          "They haven't accepted yet. Once they do, they'll appear in your friends list.",
          '아직 상대가 수락하지 않았어요. 수락하면 친구 목록에 나타나요.',
        )
      : translate(
          "Once they accept, they'll appear in your friends list.",
          '상대가 수락하면 친구 목록에 나타나요.',
        ),
  };
}
