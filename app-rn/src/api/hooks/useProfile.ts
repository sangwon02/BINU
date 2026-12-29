import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { friendsKeys } from '@/api/hooks/useFriends';
import { profileKeys } from '@/api/hooks/profile-keys';
import type { FriendRequest } from '@/api/schemas/friends';
import {
  privacyRequestSchema,
  privacyResponseSchema,
  type MeResponse,
} from '@/api/schemas/profile';
import { useAuthStore } from '@/store/auth-store';
import { splitRequests } from '@/features/friends/follow-model';
import { useNewFollowerSeenStore } from '@/features/friends/new-follower-seen';
import { requestRowKey } from '@/features/friends/request-row-marks';
import {
  changeBioAction,
  changeHandleAction,
  changeNicknameAction,
  checkUsernameAction,
  deleteProfileImageAction,
  getMeAction,
  suggestHandleAction,
  uploadProfileImageAction,
  type UploadProfileImageInput,
} from '@/features/profile/profile-actions';

/**
 * TanStack Query hooks for the profile domain. 서버 상태는 여기에만 두고(zustand
 * 는 클라이언트 상태 전용) 모든 응답은 profile-actions 안에서 zod 로 검증된다.
 */

export { profileKeys };

/**
 * 내 프로필이 바뀌면 **내 프로필이 보이는 모든 화면**을 다시 읽게 한다.
 *
 * 예전엔 `me` 만 무효화했다. 그런데 내 닉네임/사진은 me 말고도 두 곳에서 온다:
 *   - 친구 목록 응답(`/friends`) — 상대 화면의 내 카드, 그리고 우리 앱에서 채팅
 *     버블 아바타를 푸는 소스가 이 캐시다(`use-avatar-resolver`).
 *   - 대화 목록(`/conversations`) — 방 제목/썸네일이 표시명을 그대로 쓴다.
 * 그래서 사진을 바꿔도 채팅방 아바타와 목록은 옛 사진이 남아 있었다.
 *
 * ⚠️ 상대가 자기 사진을 바꾼 경우는 여기 대상이 아니다 — 서버가 프로필 변경 push 를
 * 하지 않으므로, 친구 목록 쿼리가 다시 도는 시점(화면 재진입 등)에 반영된다.
 */
function invalidateProfileSurfaces(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: profileKeys.me() });
  void queryClient.invalidateQueries({ queryKey: ['friends'] });
  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
}

/** `GET /me` 쿼리 정의 — 훅과, 훅 밖에서 같은 캐시를 읽고 채우는 자리(`secret-mutual-gate`)가 같이 쓴다. */
export function meQuery() {
  return {
    queryKey: profileKeys.me(),
    queryFn: () => getMeAction({ client: apiClient }),
  };
}

/**
 * `GET /me` — 내 프로필 조회.
 *
 * 응답이 오면 auth 스토어의 표시명/고유번호를 **서버 값으로 맞춘다.** 스토어의 값은
 * 로그인 응답에서 한 번 채워지고 그 뒤로는 내가 직접 고칠 때만 갱신되는데,
 *   - 다른 기기에서 이름을 바꾸면 이 기기는 로그아웃 전까지 옛 이름을 쓰고,
 *   - 로그인 응답에 nickname 이 없던 시절 세션은 **아이디(u+12자)가 이름 자리에** 박혀
 *     있다 — 그 세션은 재로그인 전까지 스스로 낫지 못한다.
 * 내 이름이 보이는 화면(친구 탭·채팅 탭 내 카드, 설정, 내 말풍선)은 전부 이 스토어를
 * 읽으므로, 여기서 한 번 맞춰 두면 그 화면들이 같이 낫는다.
 */
export function useMe() {
  const query = useQuery(meQuery());

  const serverNickname = query.data?.nickname?.trim();
  const serverHandle = query.data?.handle?.trim();

  useEffect(() => {
    const state = useAuthStore.getState();
    if (!state.token) return;
    const patch: { nickname?: string; handle?: string } = {};
    if (serverNickname && serverNickname !== state.nickname) patch.nickname = serverNickname;
    if (serverHandle && serverHandle !== state.handle) patch.handle = serverHandle;
    if (Object.keys(patch).length === 0) return;
    // 저장 실패는 삼킨다 — 다음 /me 성공에서 다시 시도한다. 여기서 던지면 프로필을
    // 읽기만 하는 화면이 렌더 중에 죽는다.
    void state.updateProfile(patch).catch(() => {});
  }, [serverNickname, serverHandle]);

  return query;
}

/**
 * `PATCH /me/handle`. onSuccess 에서 me 캐시 무효화 + 친구 리스트/프로필도 무효화
 * (친구 응답에도 handle 이 포함되므로 남의 화면에서 내 최신 handle 이 보이도록).
 */
export function useChangeHandle() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (newHandle: string) => changeHandleAction({ client: apiClient }, newHandle),
    onSuccess: (outcome) => {
      if (outcome.kind === 'success') {
        invalidateProfileSurfaces(queryClient);
      }
    },
  });
}

/** `PATCH /me/nickname`. */
export function useChangeNickname() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (newNickname: string) => changeNicknameAction({ client: apiClient }, newNickname),
    onSuccess: (outcome) => {
      if (outcome.kind === 'success') {
        invalidateProfileSurfaces(queryClient);
      }
    },
  });
}

/** `PATCH /me/bio`. */
export function useChangeBio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (newBio: string) => changeBioAction({ client: apiClient }, newBio),
    onSuccess: (outcome) => {
      if (outcome.kind === 'success') {
        invalidateProfileSurfaces(queryClient);
      }
    },
  });
}

/** `POST /me/profile-image` — multipart. */
export function useUploadProfileImage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UploadProfileImageInput) =>
      uploadProfileImageAction({ client: apiClient }, input),
    onSuccess: (outcome) => {
      if (outcome.kind === 'success') {
        invalidateProfileSurfaces(queryClient);
      }
    },
  });
}

/** `DELETE /me/profile-image`. */
export function useDeleteProfileImage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => deleteProfileImageAction({ client: apiClient }),
    onSuccess: (outcome) => {
      if (outcome.kind === 'success') {
        invalidateProfileSurfaces(queryClient);
      }
    },
  });
}

/**
 * `PATCH /me/privacy` — 비공개 계정 켜기/끄기 (2026-10-27).
 *
 * 스위치가 손가락을 바로 따라가야 해서 `/me` 캐시를 **먼저** 바꾸고(낙관적), 실패하면 되돌린다.
 * 끝나면 `/me` 와 받은 요청 목록을 다시 받는다 — 비공개로 바꾸면 서로 추가가 아닌 나를 추가한
 * 사람이 다시 승인 대기가 되고, 공개로 바꾸면 대기 중이던 요청이 전부 추가로 바뀐다(서버 규칙).
 *
 * 비공개로 켜면 그때 있던 "나를 추가한 사람" 이 전부 승인 대기로 다시 온다. 새 요청이 아니므로
 * 켜기 직전 목록에서 그 사람들을 "이미 본 사람"(`new-follower-seen`)으로 적는다 — 안 그러면
 * Contact Request 모달이 한 사람씩 줄줄이 뜨고 친구 탭 배지도 그 수만큼 튄다. 받은 요청 화면에는
 * 승인 대기로 그대로 남는다.
 *
 * ⚠️ 옛 서버에는 없다(404). 설정 화면은 `useSocialCapability()` 가 참일 때만 이 스위치를 그린다.
 */
export function useSetPrivacy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (isPrivate: boolean) =>
      apiClient.request(endpoints.mePrivacy, {
        method: 'PATCH',
        body: privacyRequestSchema.parse({ is_private: isPrivate }),
        schema: privacyResponseSchema,
      }),
    onMutate: async (isPrivate: boolean) => {
      await queryClient.cancelQueries({ queryKey: profileKeys.me() });
      const previous = queryClient.getQueryData<MeResponse>(profileKeys.me());
      if (previous !== undefined) {
        queryClient.setQueryData<MeResponse>(profileKeys.me(), {
          ...previous,
          is_private: isPrivate,
        });
      }
      // 바뀌기 **전** 목록이어야 한다 — 바뀐 뒤 다시 받으면 이미 승인 대기로 와서 구분이 안 된다.
      // 그 줄(id + 만든 시각)로 적는다 — 그 사람이 나중에 추가를 취소했다가 다시 요청하면 새 줄이다.
      const followerKeys = isPrivate
        ? splitRequests(
            queryClient.getQueryData<FriendRequest[]>(friendsKeys.requests()),
          ).following.map(requestRowKey)
        : [];
      return { previous, followerKeys };
    },
    onSuccess: (_response, _isPrivate, context) => {
      const username = useAuthStore.getState().username;
      if (username && context.followerKeys.length > 0) {
        useNewFollowerSeenStore.getState().markSeen(username, context.followerKeys);
      }
    },
    onError: (_error, _isPrivate, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData<MeResponse>(profileKeys.me(), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: profileKeys.me() });
      void queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
    },
  });
}

/** `GET /handle/suggest` — 가입 화면 "랜덤" 버튼. 인증 불필요. */
export function useSuggestHandle() {
  return useMutation({
    mutationFn: () => suggestHandleAction({ client: apiClient }),
  });
}

/** `GET /username/check` — 가입 화면 중복확인. 인증 불필요. */
export function useCheckUsername() {
  return useMutation({
    mutationFn: (username: string) => checkUsernameAction({ client: apiClient }, username),
  });
}
