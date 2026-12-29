import { useQuery } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { friendsKeys } from '@/api/hooks/useFriends';
import { friendProfileSchema, type FriendProfile } from '@/api/schemas/friends';

import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { followNeedsApproval } from './follow-model';
import { FRIEND_RELATION, type FriendRelation } from './friend-relation';
import { displayName, normalizeFriendHandleInput } from './friends-model';

/**
 * 친구 요청을 **보내기 전에** 상대가 누구인지 미리 조회한다 — 확인 모달의 사람 카드
 * (아바타 · `{username} @{handle}` · `{Status Message}`)를 채우는 값이다.
 *
 * ⚠️⚠️ **지금 서버는 handle 로 이 조회를 못 받는다.**
 * `GET /friends/{friend_id}` 는 친구가 아니어도 응답하지만(친구 여부를 안 따진다)
 * `User.username == friend_id` 로만 매칭한다. 사람이 입력창에 치는 축은 **handle**
 * 이므로, handle 을 넣으면 404 가 떨어지고 카드는 핸들 한 줄만 남는다.
 * 아이디(username)를 그대로 붙여 넣은 경우에는 오늘도 카드가 다 찬다.
 *
 * 서버 쪽 최소 변경(3줄)은 `create_friend_request` 가 이미 하고 있는 것과 같다 —
 * `services/friends.py` 의 `get_friend_profile` 에서
 *   `select(User).where(User.username == friend_id)`
 * 를
 *   `select(User).where(or_(func.lower(User.username) == lowered,
 *                           func.lower(User.handle) == lowered))`
 * 로 바꾸면 된다. 응답 직렬화(`serialize_friend_profile`)는 이미 nickname·handle·
 * profile_image_url·bio 를 전부 담고 있어서 **클라이언트는 더 고칠 것이 없다.**
 */
/**
 * 확인 창 본문을 가르는 값 (2026-10-29).
 *
 *   - `true`      — 상대 승인을 기다리는 요청이다(`followNeedsApproval`).
 *   - `false`     — 바로 추가된다(공개 계정 · 나를 이미 추가한 비공개 계정).
 *   - `'loading'` — **아직 조회 중**이다. 본문은 자리(높이)만 지키고 비워 둔다 — 예전 문구가 스쳤다가
 *     맞는 문구로 바뀌면, 공개 계정에는 틀린 말("요청을 보내")이 잠깐 보인다.
 *   - `null`(또는 없음) — 조회가 **끝났는데** 모른다(`is_private` 를 안 싣는 옛 서버 · 404 · 오류).
 *     예전 문구 그대로다.
 */
export type AddFriendApproval = boolean | null | 'loading';

/** 확인 모달의 사람 카드에 그대로 꽂히는 모양. `handle` 은 늘 있다(입력값이 폴백). */
export interface AddFriendTargetPreview {
  /** 조회로 알아낸 표시 이름. 모르면 null — 그때는 `@handle` 이 그 자리를 대신한다. */
  name: string | null;
  handle: string;
  statusMessage: string | null;
  imageUri: string | null;
  /**
   * 추가하면 상대 승인을 기다리는 요청인가 — 확인 창 본문이 이걸로 갈린다({@link AddFriendApproval}).
   * 조회 중이면 `'loading'`, 조회가 끝났는데 모르면(옛 서버 · 실패) `null`(또는 없음)이다.
   */
  needsApproval?: AddFriendApproval;
}

/**
 * 이미 손에 든 상대 정보 — 친구 추가 화면의 아이디 검색 결과 줄(`UserSearchRow` 가 이 모양을
 * 만족한다). 확인 창이 열리기 전부터 있는 값이라, 맞는 사람이 있으면 조회를 기다리지 않고 본문을
 * 바로 정한다.
 */
export interface AddFriendKnownPerson {
  username: string;
  handle?: string | null;
  /** 비공개 계정 — 새 서버만 싣는다. 없으면(옛 서버) 이 줄로는 정하지 않는다. */
  is_private?: boolean;
  /** 이 기기의 목록으로 다시 계산한 나 → 상대 관계(`resolveUserSearchRelation`). */
  relation: FriendRelation;
}

/**
 * 상대가 나를 이미 추가해 둔 관계 — 서버 `follows_me` 와 같은 뜻이다. 이번 추가로 바로 친구가 되므로
 * 비공개 계정이어도 요청이 아니다(`create_friend_request` 의 `confirms_friendship`).
 */
const FOLLOWS_ME_RELATIONS: ReadonlySet<FriendRelation> = new Set<FriendRelation>([
  FRIEND_RELATION.friend,
  FRIEND_RELATION.incoming,
  FRIEND_RELATION.follower,
]);

/**
 * `follows_me` 를 이 관계로는 알 수 없다 — 목록을 아직 못 받음 · 나 자신 · 차단(서버가 409 로 막는다).
 * 이때는 조회 결과를 기다린다.
 */
const UNDECIDED_RELATIONS: ReadonlySet<FriendRelation> = new Set<FriendRelation>([
  FRIEND_RELATION.unknown,
  FRIEND_RELATION.self,
  FRIEND_RELATION.blocked,
]);

/**
 * 입력한 상대가 이미 손에 든 목록(아이디 검색 결과)에 있으면 그 줄로 확인 창 본문을 정한다 —
 * `followNeedsApproval` 과 같은 규칙. 못 정하면 `null`(조회 결과를 기다린다).
 *
 * 서버(`create_friend_request`)는 입력을 username **또는** handle 로, 대소문자 없이 찾는다 — 같은
 * 규칙으로 맞춘다. `target` 은 이미 `normalizeFriendHandleInput` 을 거친 값이다.
 */
export function knownNeedsApproval(
  target: string,
  known: readonly AddFriendKnownPerson[] | undefined,
): boolean | null {
  if (!known || target === '') return null;
  const lowered = target.toLowerCase();
  const matches = known.filter(
    (person) =>
      person.username.toLowerCase() === lowered || person.handle?.toLowerCase() === lowered,
  );
  // 둘 이상이면(한 사람의 username 이 다른 사람의 handle) 어느 쪽이 추가될지 여기서 못 가른다.
  if (matches.length !== 1) return null;
  const person = matches[0];
  if (person.is_private === undefined || UNDECIDED_RELATIONS.has(person.relation)) return null;
  return followNeedsApproval({
    is_private: person.is_private,
    follows_me: FOLLOWS_ME_RELATIONS.has(person.relation),
  });
}

export interface AddFriendTarget {
  profile: FriendProfile | null;
  preview: AddFriendTargetPreview;
  isLoading: boolean;
}

/**
 * @param known 이미 손에 든 사람들(친구 추가 화면의 아이디 검색 결과). 입력한 상대가 여기 있으면
 *   확인 창 본문을 조회 없이 바로 정한다 — 안 넘기면 조회 결과만 본다(QR · 딥링크 경로).
 */
export function useAddFriendTarget(
  input: string,
  enabled: boolean,
  known?: readonly AddFriendKnownPerson[],
): AddFriendTarget {
  // 사람은 프로필에서 `@user_ab12cd` 를 통째로 복사해 온다 — 경로에 `@` 가 붙으면
  // 무엇으로도 안 맞는다. 전송 경로와 **같은 정규화**를 쓴다.
  const target = normalizeFriendHandleInput(input);
  const query = useQuery({
    queryKey: friendsKeys.profile(target),
    queryFn: () =>
      apiClient.request(endpoints.friendProfile(target), { schema: friendProfileSchema }),
    enabled: enabled && target.length > 0,
    // 404 는 "아직 handle 조회를 못 하는 서버" 의 정상 응답이다 — 재시도하면 모달이
    // 열려 있는 동안 같은 실패를 여러 번 두드린다.
    retry: false,
    // 이 화면은 상대를 **확인**하는 자리라 실시간성이 필요 없다. `useFriendProfile`
    // 쪽 폴링(친구 프로필 화면용)을 여기서 물려받지 않도록 따로 둔다.
    staleTime: 30_000,
  });

  // 404(=못 찾음)든 네트워크 실패든 화면에서는 "아직 모른다" 와 같다.
  const profile = query.data ?? null;

  // 확인 창 본문 — 조회 결과가 먼저다(창이 열린 순간에 받은 값이라 검색 결과보다 새것이다). 그게
  // 없으면 검색 결과 줄, 그것도 없으면 조회가 진행 중인지(`'loading'`) 끝났는지(`null`)로 가른다.
  // ⚠️ `isLoading` 이 아니라 "값 없이 받는 중" 이다 — 지난번 실패(404 · 오류)한 조회를 창을 다시 열어
  // 다시 받는 동안에도 `isLoading` 은 거짓이라, 예전 문구가 보였다가 맞는 문구로 바뀐다.
  const needsApproval: AddFriendApproval =
    followNeedsApproval(profile) ??
    knownNeedsApproval(target, known) ??
    (query.data === undefined && query.isFetching ? 'loading' : null);

  return {
    profile,
    preview: {
      name: profile ? displayName(profile) : null,
      // 조회에 성공하면 서버가 돌려준 정식 handle 로 갈아끼운다(대소문자까지 맞는
      // 값이다). 실패하면 사람이 친 그대로 보여 준다.
      handle: profile?.handle ?? target,
      statusMessage: profile?.bio ?? null,
      imageUri: resolveProfileImageUri(profile?.profile_image_url),
      needsApproval,
    },
    isLoading: query.isLoading,
  };
}
