import type { UserSearchResult } from '@/api/schemas/friends';

import {
  FRIEND_RELATION,
  resolveFriendRelation,
  type FriendRelation,
  type FriendRelationInput,
} from './friend-relation';

/**
 * 아이디 검색(친구 추가 화면)의 순수 규칙 — 렌더 없이 단위 테스트한다.
 */

/** 서버 `USER_SEARCH_QUERY_MAX_LEN` 과 같다 — 핸들 최대 길이라 그보다 긴 글자는 안 맞는다. */
export const USER_SEARCH_QUERY_MAX_LEN = 30;

/**
 * 서버 `normalize_user_search_query` 와 **같은 규칙**: 앞뒤 공백 · 맨 앞 `@` 하나 · 대소문자를
 * 떼고 30자로 자른다.
 *
 * 앱에서도 똑같이 하는 이유: (1) 쿼리 키가 같아져서 `Kim` · `@kim` · `kim` 이 캐시 하나를 쓴다.
 * (2) 결과 행의 하이라이트를 이 값으로 칠한다 — 사람이 친 `@kim` 그대로 넘기면 `@` 때문에
 * 아무 데도 안 맞는다.
 */
export function normalizeUserSearchQuery(raw: string): string {
  let query = raw.trim();
  if (query.startsWith('@')) query = query.slice(1).trim();
  // ⚠️ `slice` 가 아니라 **글자(코드포인트)** 로 자른다 — 서버(Python)가 그렇게 센다. `slice` 는
  // UTF-16 단위라 30번째에서 이모지가 반으로 갈리면 짝 잃은 서로게이트가 남고, 요청 주소를 만드는
  // `encodeURIComponent` 가 던져 "연결 오류" 가 뜬다(닉네임에는 이모지를 쓸 수 있다).
  return Array.from(query.toLowerCase()).slice(0, USER_SEARCH_QUERY_MAX_LEN).join('');
}

/**
 * 결과 한 줄의 관계 칩 — **이 기기의 친구 · 요청 목록이 먼저**다.
 *
 * 서버 값은 검색한 순간의 것이라, 결과를 띄워 둔 채 프로필에서 요청을 보내고 돌아오면 옛
 * 값이다. 친구 · 요청 목록은 그런 동작마다 무효화되어 바로 맞는다. 목록을 아직 못 받았을 때
 * (`unknown`)만 서버 값을 쓴다 — 새 서버면 한쪽 추가까지 가른 `follow_relation`, 옛 서버면
 * 예전 `relation`.
 */
export function resolveUserSearchRelation(
  item: Pick<UserSearchResult, 'user_id' | 'username' | 'handle' | 'relation' | 'follow_relation'>,
  lists: Omit<FriendRelationInput, 'targetIds'>,
): FriendRelation {
  const local = resolveFriendRelation({
    ...lists,
    targetIds: [item.user_id, item.username, item.handle],
  }).relation;
  return local === FRIEND_RELATION.unknown ? (item.follow_relation ?? item.relation) : local;
}
