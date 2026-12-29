import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { z } from 'zod';

import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';

import { apiClient } from '../client';
import { endpoints } from '../endpoints';
import {
  addFriendRequestSchema,
  type BlockedUser,
  blockedUserSchema,
  blockUserRequestSchema,
  blockUserResponseSchema,
  createFriendRequestResponseSchema,
  friendProfileSchema,
  friendRequestSchema,
  friendSummarySchema,
  type UserReportReason,
} from '../schemas/friends';

/**
 * TanStack Query hooks for the friends domain. Server state lives here (not in
 * zustand) per the skill conventions; every response is validated through its
 * zod schema before it reaches the UI.
 */

const friendSummaryListSchema = z.array(friendSummarySchema);
const friendRequestListSchema = z.array(friendRequestSchema);
const blockedUserListSchema = z.array(blockedUserSchema);
/** `DELETE /follows/{u}` · `DELETE /blocks/{u}` 200 — `{status}` 하나다. */
const statusResponseSchema = z.object({ status: z.string() });

export const friendsKeys = {
  list: (query?: string) => ['friends', 'list', query ?? null] as const,
  requests: () => ['friends', 'requests'] as const,
  // ⚠️ `requests()` 의 하위 키로 두지 않는다. 그러면 prefix 매칭 때문에 무효화가
  // 조용히 딸려오는데, 그 연결이 코드 어디에도 안 보여서 나중에 키를 바꾸면
  // 소리 없이 끊긴다. 평평하게 두고 무효화는 아래에서 명시한다.
  sentRequests: () => ['friends', 'sentRequests'] as const,
  profile: (friendId: string) => ['friends', 'profile', friendId] as const,
  /** 내가 차단한 사람 (`GET /blocks` · 2026-10-27). 같은 이유로 평평하다. */
  blocks: () => ['friends', 'blocks'] as const,
};

/**
 * 관계가 바뀌는 동작(추가 · 추가 취소 · 차단 · 차단 해제) 뒤에 다시 받을 것 — 친구 목록, 두 요청
 * 목록, 차단 목록, 열려 있는 프로필(관계 칸 · 모듈 상태가 관계를 따른다).
 *
 * 프로필은 id 하나가 아니라 `['friends','profile']` 전체다 — 같은 사람이 입구에 따라 user_id ·
 * username · 핸들 키로 따로 캐시돼 있어서 하나만 지우면 다른 입구의 화면이 옛 관계를 그린다.
 */
export function invalidateRelationQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
  void queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
  void queryClient.invalidateQueries({ queryKey: friendsKeys.sentRequests() });
  void queryClient.invalidateQueries({ queryKey: friendsKeys.blocks() });
  void queryClient.invalidateQueries({ queryKey: ['friends', 'profile'] });
}

/**
 * `GET /friends?query=` 쿼리 정의 — 훅과, 훅 밖에서 같은 캐시를 읽고 채우는 자리(비밀 채팅
 * 바로가기 카드 탭의 친구 확인 · `secret-mutual-gate`, 2026-10-27)가 같은 키 · 같은 요청을 쓴다.
 */
export function friendsListQuery(query?: string) {
  return {
    queryKey: friendsKeys.list(query),
    queryFn: () =>
      apiClient.request(endpoints.friends, {
        query: { query },
        schema: friendSummaryListSchema,
      }),
  };
}

/** `GET /friends?query=` */
export function useFriends(query?: string) {
  return useQuery(friendsListQuery(query));
}

/** `GET /friends/requests` */
export function useFriendRequests() {
  return useQuery({
    queryKey: friendsKeys.requests(),
    queryFn: () => apiClient.request(endpoints.friendRequests, { schema: friendRequestListSchema }),
  });
}

/**
 * `GET /friends/requests/sent` — 내가 보낸 뒤 아직 수락되지 않은 요청.
 *
 * ⚠️ 이 목록이 없던 시절(2026-08-18 이전) 요청을 보내고 나면 앱 어디에도 흔적이
 * 남지 않았다. 서버에는 처음부터 데이터가 있었고(Follow 행) 받은 쪽 조회 경로만
 * 있었다 — `useFriendRequests` 의 거울상이다.
 */
export function useSentFriendRequests() {
  return useQuery(sentFriendRequestsQuery());
}

/** 보낸 줄 쿼리 정의 — 훅과, 훅 밖에서 같은 캐시를 읽고 채우는 자리(`secret-mutual-gate`)가 같이 쓴다. */
export function sentFriendRequestsQuery() {
  return {
    queryKey: friendsKeys.sentRequests(),
    queryFn: () =>
      apiClient.request(endpoints.friendRequestsSent, { schema: friendRequestListSchema }),
  };
}

/** `GET /friends/{id}` */
/**
 * 프로필 화면이 열려 있는 동안 상대 접속 상태를 이 주기로 다시 확인한다.
 *
 * 상대가 앱을 끄면 그 사실은 서버만 안다. 예전엔 이 쿼리가 진입 때 한 번만 돌아서,
 * 화면을 열어 둔 채로는 상대가 앱을 꺼도 프로필이 계속 접속 중이라고 말했다(나가서
 * 다시 들어와야 갱신됐다). 모듈 배지도 이 값을 함께 보므로 같이 굳었다.
 *
 * 5초는 "화면을 보고 있는 동안 거의 즉시" 로 읽히면서 서버에 부담이 없는 선이다.
 * 화면을 벗어나면 쿼리가 언마운트되므로 폴링도 함께 멈춘다.
 */
export const FRIEND_PROFILE_POLL_MS = 5_000;

export function useFriendProfile(friendId: string) {
  return useQuery({
    queryKey: friendsKeys.profile(friendId),
    queryFn: () =>
      apiClient.request(endpoints.friendProfile(friendId), { schema: friendProfileSchema }),
    enabled: friendId.length > 0,
    refetchInterval: FRIEND_PROFILE_POLL_MS,
    // 화면에 다시 들어왔을 때 옛 값이 한 프레임 스쳐 보이지 않게 즉시 다시 받는다.
    refetchOnMount: 'always',
  });
}

/**
 * `POST /friends/requests` — 상대를 추가한다(내 Follow 한 줄). 응답의 `follow_state` 가 결과다
 * (2026-10-27):
 *   - `following` — 상대가 공개 계정이라 바로 추가됐다(이제 메시지를 보낼 수 있다).
 *   - `pending` — 상대가 비공개 계정이라 요청을 보냈다(상대가 수락해야 한다).
 *   - `friend` — 상대가 이미 나를 추가해 둬서 이번에 서로 추가가 됐다.
 *   - 없음 — 옛 서버. 예전처럼 "요청을 보냈어요" 로 읽는다.
 *
 * 방금 만든 줄이 "보낸 요청" · 친구 탭(추가한 사람)에 바로 나타나야 하고, 서로 추가가 됐으면 친구
 * 목록도 바뀐다 — 관계 쿼리를 전부 다시 받는다.
 */
export function useFollow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (targetUsername: string) =>
      apiClient.request(endpoints.friendRequests, {
        method: 'POST',
        body: addFriendRequestSchema.parse({ target_username: targetUsername }),
        schema: createFriendRequestResponseSchema,
      }),
    onSuccess: () => invalidateRelationQueries(queryClient),
  });
}

/** 예전 이름 — {@link useFollow} 와 같다(친구 추가 화면 · QR 이 이 이름으로 부른다). */
export function useCreateFriendRequest() {
  return useFollow();
}

/**
 * `DELETE /follows/{username}` — **내 Follow 한 줄만** 지운다 (2026-10-27): 추가 취소 · 보낸 요청
 * 취소 · 새 서버의 친구 삭제. 상대가 나를 추가해 둔 줄은 그대로라 상대는 "나를 추가한 사람" 으로
 * 남는다(완전히 끊으려면 차단).
 *
 * ⚠️ 옛 서버에는 없다(404). 부르는 화면은 `useSocialCapability()` 가 참일 때만 이 버튼을 그린다 —
 * 옛 서버의 친구 삭제는 {@link useRemoveFriend}(양쪽 삭제)다.
 */
export function useUnfollow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (username: string) =>
      apiClient.request(endpoints.unfollow(username), {
        method: 'DELETE',
        schema: statusResponseSchema,
      }),
    onSuccess: () => invalidateRelationQueries(queryClient),
  });
}

export interface UseBlocksOptions {
  /** 서버가 차단을 아는가(`useSocialCapability`). 거짓이면 묻지 않는다 — 옛 서버는 404 다. */
  enabled?: boolean;
}

/**
 * `GET /blocks` 쿼리 정의 — 훅과, 훅 밖에서 같은 캐시를 채우는 자리(메시지 수신 경로가 저장분만
 * 차단이라고 하는 사람을 버리기 전에 다시 확인 · `blocked-sender-check`, 2026-10-29)가 같은 키 ·
 * 같은 요청을 쓴다. `timeoutMs` 는 기다릴 수 없는 자리가 요청 자체를 끊을 때만 넘긴다.
 */
export function blocksQuery(timeoutMs?: number) {
  return {
    queryKey: friendsKeys.blocks(),
    queryFn: () =>
      apiClient.request(endpoints.blocks, {
        schema: blockedUserListSchema,
        ...(timeoutMs !== undefined && { timeoutMs }),
      }),
  };
}

/**
 * `GET /blocks` — 내가 차단한 사람, 최근 차단이 먼저 (2026-10-27).
 *
 * 받은 목록은 동기 사본(`useBlockedUsersStore`)에도 옮긴다 — React 밖의 메시지 수신 경로가
 * 그걸 읽는다. 쿼리가 **받아들인** 값만 옮기려고 effect 에서 한다(취소된 요청의 응답은 버려진다).
 *
 * 재시도는 앱 기본값(1번)을 따른다(2026-10-29) — 예전에는 `retry: false` 라 첫 요청이 한 번
 * 실패하면 사본이 다음 무효화까지 낡은 저장분으로 남았다. 옛 서버(404)는 `enabled`(서버가 차단을
 * 아는가)가 애초에 묻지 않게 막는다.
 */
export function useBlocks(options: UseBlocksOptions = {}) {
  const query = useQuery({
    ...blocksQuery(),
    enabled: options.enabled ?? true,
  });
  const data = query.data;
  useEffect(() => {
    if (data !== undefined) useBlockedUsersStore.getState().replaceAll(data);
  }, [data]);
  return query;
}

/**
 * `POST /blocks` — 차단 (2026-10-27). 서버가 같은 트랜잭션에서 **양쪽 Follow 를 모두 지운다**
 * (차단을 풀어도 되살아나지 않는다). 상대는 나를 검색 · 프로필 · 추가할 수 없고, 상대의 1:1
 * 메시지는 서버에서 조용히 버려진다.
 *
 * 성공하면 동기 사본에 바로 넣는다 — 목록을 다시 받기 전에 도착하는 그 사람의 봉투도 버려야 한다.
 * `['friends','blocks']` 캐시도 같이 고친다 — 사본만 고치면, 다시 받기가 실패하거나 그 사이 다른
 * 화면이 `useBlocks` 를 새로 달 때 캐시의 옛 목록이 사본을 도로 덮는다(`replaceAll`). 방은 캐시를
 * 보고 차단 배너 · 입력창을 정하므로 그 화면도 옛 관계로 굳는다.
 */
export function useBlockUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (username: string) =>
      apiClient.request(endpoints.blocks, {
        method: 'POST',
        body: blockUserRequestSchema.parse({ target_username: username }),
        schema: blockUserResponseSchema,
      }),
    onSuccess: (response, username) => {
      const store = useBlockedUsersStore.getState();
      store.add(response.user.username);
      // 핸들로 불렀을 수도 있다 — 서버가 돌려준 username 이 정본이고, 넘긴 값은 덤이다.
      if (username !== response.user.username) store.add(username);
      queryClient.setQueryData<BlockedUser[]>(friendsKeys.blocks(), (old) =>
        old === undefined
          ? old
          : [response.user, ...old.filter((u) => u.username !== response.user.username)],
      );
      invalidateRelationQueries(queryClient);
    },
  });
}

/**
 * `DELETE /blocks/{username}` — 차단 해제. 지워진 Follow 는 되살리지 않는다(다시 추가해야 한다).
 * 차단과 같은 이유로 동기 사본과 `['friends','blocks']` 캐시를 같이 고친 뒤 다시 받는다.
 */
export function useUnblockUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (username: string) =>
      apiClient.request(endpoints.unblock(username), {
        method: 'DELETE',
        schema: statusResponseSchema,
      }),
    onSuccess: (_response, username) => {
      useBlockedUsersStore.getState().remove(username);
      // 핸들로 불렀을 수도 있다 — username · 핸들 어느 쪽이 맞아도 뺀다(대소문자 무시).
      const key = username.trim().toLowerCase();
      const handleKey = key.replace(/^@/, '');
      const matches = (u: BlockedUser) =>
        u.username.toLowerCase() === key ||
        (handleKey !== '' && (u.handle ?? '').toLowerCase() === handleKey);
      queryClient.setQueryData<BlockedUser[]>(friendsKeys.blocks(), (old) =>
        old?.filter((u) => !matches(u)),
      );
      invalidateRelationQueries(queryClient);
    },
  });
}

/**
 * 받은 요청 수락·거절 입력. 객체로 받는다 — 친구 프로필 화면, Contact Request 모달 · 요청 화면,
 * QR 친구 추가(Find)가 이 모양으로 부른다. 요청은 body 없이 보낸다.
 */
export interface FriendRequestActionInput {
  requestId: string;
}

/** 수락·거절은 친구 목록과 두 요청 목록을 모두 바꿀 수 있다. */
function invalidateAfterRequestAction(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
  queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
  queryClient.invalidateQueries({ queryKey: friendsKeys.sentRequests() });
}

/** `POST /friends/requests/{id}/accept` */
export function useAcceptFriendRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: FriendRequestActionInput) =>
      apiClient.request(endpoints.friendRequestAccept(input.requestId), {
        method: 'POST',
        schema: friendRequestSchema,
      }),
    // 수락하면 Follow 가 양방향이 된다 — 내가 그 사람에게 보내 뒀던 요청도 같이 해소되므로
    // 보낸 목록에서 빠져야 한다.
    onSuccess: () => invalidateAfterRequestAction(queryClient),
  });
}

/**
 * `DELETE /friends/{id}` — 친구 삭제.
 *
 * 서버가 **양방향** Follow 를 함께 지운다. 한쪽만 지우면 삭제한 사람이 곧바로
 * "받은 요청" 으로 되살아난다(나를 팔로우하는데 내가 되걸지 않은 상태 = 받은
 * 요청의 정의) — 사용자가 한 행동과 정반대다.
 */
export function useRemoveFriend() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (friendId: string) =>
      apiClient.request(endpoints.friendProfile(friendId), { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
      // 받은/보낸 요청도 함께 — 양방향 삭제라 두 목록 모두 달라질 수 있다.
      queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
      queryClient.invalidateQueries({ queryKey: friendsKeys.sentRequests() });
    },
  });
}

/** `POST /friends/requests/{id}/reject` */
export function useRejectFriendRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: FriendRequestActionInput) =>
      apiClient.request(endpoints.friendRequestReject(input.requestId), {
        method: 'POST',
        schema: friendRequestSchema,
      }),
    onSuccess: () => invalidateAfterRequestAction(queryClient),
  });
}

export interface ReportUserInput {
  username: string;
  reason: UserReportReason;
  detail: string;
}

/** `POST /reports` — 사용자 신고 (2026-12-10). 대화 내용은 보내지 않는다. */
export function useReportUser() {
  return useMutation({
    mutationFn: ({ username, reason, detail }: ReportUserInput) =>
      apiClient.request(endpoints.reports, {
        method: 'POST',
        body: { target_username: username, reason, detail: detail.trim() || undefined },
      }),
  });
}
