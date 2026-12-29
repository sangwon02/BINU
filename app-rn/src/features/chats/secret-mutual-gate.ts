import { profileKeys } from '@/api/hooks/profile-keys';
import { friendsKeys, friendsListQuery, sentFriendRequestsQuery } from '@/api/hooks/useFriends';
import { meQuery } from '@/api/hooks/useProfile';
import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import type { MeResponse } from '@/api/schemas/profile';
import { mergeAddedPeople } from '@/features/friends/follow-model';
import { findFriendById } from '@/features/friends/friends-model';
import { isGroupInvitePublicCapable } from '@/features/friends/use-social-capability';
import { queryClient } from '@/lib/query-client';

/**
 * 비밀 대화를 열 수 있는 상대인가 — **서로 추가한 친구**만 (2026-10-27).
 *
 * 비밀 채팅 바로가기 카드를 눌렀을 때(`useSecretShortcut.open`) 쓴다. 카드는 친구가 아닌
 * 단톡 멤버 · 옛 앱 · 한쪽 추가 방에서도 올 수 있어서, 보내는 쪽이 메뉴를 숨기는 것만으로는
 * 못 막는다 — 누르는 쪽이 확인한다.
 *
 * 훅이 아니라 앱 전역 쿼리 캐시(`GET /friends` = 서로 추가한 친구)를 직접 읽는다. 바로가기 훅은
 * 네 스레드(일반 · 비밀 × 1:1 · 그룹)가 모두 쓰는데, 거기에 쿼리 훅을 얹으면 QueryClientProvider
 * 없이 스레드를 그리는 테스트 스위트들이 통째로 죽는다. 누르는 순간에만 보면 되니 구독도
 * 필요 없다.
 *
 * 친구 판정은 username · user_id · 핸들 중 하나만 맞아도 된다(`resolveFriendRelation` 과 같은
 * 규칙 · 대소문자 무시).
 *
 * 비밀 1:1 방의 `친구 추가`(비밀 단체방 만들기)도 같은 판정을 쓴다 — 비밀 단톡 초대 조건이 같은
 * 목록이다. 일반 1:1 방은 파일 아래쪽의 {@link cachedGroupPeer} 를 쓴다.
 */

function isInFriends(list: readonly FriendSummary[], username: string): boolean {
  return findFriendById(list, username) !== null;
}

/** 캐시에 친구 목록이 있으면 판정, 아직 없으면 null(모름). */
export function cachedMutualFriend(username: string): boolean | null {
  const list = queryClient.getQueryData<FriendSummary[]>(friendsKeys.list());
  if (!Array.isArray(list)) return null;
  return isInFriends(list, username);
}

/**
 * 카드를 누른 사람이 친구 목록을 기다리는 최대 시간 (2026-10-29). 망이 반쯤 끊기면 요청이 영영
 * 안 돌아온다(RN fetch 에는 기본 시간 제한이 없다) — 그러면 눌러도 아무 일이 없었다. 넘기면 모름으로
 * 치고 오프라인과 같이 들여보낸다.
 */
export const MUTUAL_FRIEND_CHECK_TIMEOUT_MS = 4_000;

/**
 * 캐시에 없으면 친구 목록을 받아서 판정한다. 받지 못하면(오프라인 · 서버 오류 ·
 * {@link MUTUAL_FRIEND_CHECK_TIMEOUT_MS} 초과) null — 모른다. 받은 목록은 같은 캐시에 남아 친구 탭 ·
 * 다음 판정이 그대로 쓴다(시간을 넘겨 늦게 온 목록도).
 */
export async function loadMutualFriend(
  username: string,
  timeoutMs: number = MUTUAL_FRIEND_CHECK_TIMEOUT_MS,
): Promise<boolean | null> {
  const cached = cachedMutualFriend(username);
  if (cached !== null) return cached;
  // 다시 묻지 않는다(앱 기본 retry 1 은 1초를 더 기다린다) — 카드를 누른 사람이 기다린다.
  // 이미 나가 있는 요청(친구 탭 등)에 합류할 수 있어 요청 자체의 시간 제한 대신 경주로 끊는다.
  const loaded = queryClient.ensureQueryData({ ...friendsListQuery(), retry: false }).then(
    (list) => (Array.isArray(list) ? isInFriends(list, username) : null),
    () => null,
  );
  return settleWithin(loaded, timeoutMs);
}

/** `work` 가 `timeoutMs` 안에 안 끝나면 모름(null)으로 친다. */
async function settleWithin(
  work: Promise<boolean | null>,
  timeoutMs: number,
): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * 일반 1:1 방의 `친구 추가`(단체방 만들기) 판정 (2026-11-05) — 상대를 일반 단톡에 부를 수 있는가.
 *
 * 서로 추가한 친구는 언제나 된다. 서버가 `group_invite_public` 을 알리면 내가 추가한 공개 계정도
 * 된다 — `useAddedPeople` 과 같은 집합(`mergeAddedPeople`)이다. 나를 추가하기만 한 사람 · 승인 대기인
 * 비공개 계정은 그 집합에 없다. 모르는 서버면 서로 추가한 친구만이다(예전 그대로).
 *
 * 설정 시트도 조회 훅을 못 쓴다(`ConversationPeopleRow` 주석) — 위와 같이 전역 캐시를 직접 읽는다.
 */

/** 캐시로 판정한다. 판정에 필요한 목록이 아직 없으면 null(모름). */
export function cachedGroupPeer(username: string): boolean | null {
  const friends = queryClient.getQueryData<FriendSummary[]>(friendsKeys.list());
  if (!Array.isArray(friends)) return null;
  if (isInFriends(friends, username)) return true;
  const me = queryClient.getQueryData<MeResponse>(profileKeys.me());
  if (me === undefined) return null;
  if (!isGroupInvitePublicCapable(me)) return false;
  const sent = queryClient.getQueryData<FriendRequest[]>(friendsKeys.sentRequests());
  if (!Array.isArray(sent)) return null;
  return isInFriends(mergeAddedPeople(friends, sent), username);
}

/** 캐시에 든 `/me` 기준으로 서버가 공개 계정 초대를 아는가 — 안내 문구가 본다. 없으면 모르는 서버로 친다. */
export function cachedGroupInvitePublic(): boolean {
  return isGroupInvitePublicCapable(queryClient.getQueryData<MeResponse>(profileKeys.me()));
}

/** 필요한 것만 차례로 받는다 — 친구면 `/me` 와 보낸 줄은 묻지 않고, 모르는 서버면 보낸 줄을 묻지 않는다. */
async function fetchGroupPeer(username: string): Promise<boolean | null> {
  try {
    const friends = await queryClient.ensureQueryData({ ...friendsListQuery(), retry: false });
    if (!Array.isArray(friends)) return null;
    if (isInFriends(friends, username)) return true;
    const me = await queryClient.ensureQueryData({ ...meQuery(), retry: false });
    if (!isGroupInvitePublicCapable(me)) return false;
    const sent = await queryClient.ensureQueryData({ ...sentFriendRequestsQuery(), retry: false });
    if (!Array.isArray(sent)) return null;
    return isInFriends(mergeAddedPeople(friends, sent), username);
  } catch {
    return null;
  }
}

/**
 * 캐시에 없으면 받아서 판정한다. 받지 못하면(오프라인 · 서버 오류 · 전체가
 * {@link MUTUAL_FRIEND_CHECK_TIMEOUT_MS} 초과) null — 모른다. 시간을 넘겨 늦게 온 목록도 캐시에 남는다.
 */
export async function loadGroupPeer(
  username: string,
  timeoutMs: number = MUTUAL_FRIEND_CHECK_TIMEOUT_MS,
): Promise<boolean | null> {
  const cached = cachedGroupPeer(username);
  if (cached !== null) return cached;
  return settleWithin(fetchGroupPeer(username), timeoutMs);
}
