import type { CreateFriendRequestResponse } from '@/api/schemas/friends';
import { useBlockUser, useFollow, useUnblockUser, useUnfollow } from '@/api/hooks/useFriends';
import {
  TOAST_PLACEMENT,
  TOAST_VARIANT,
  useToastStore,
  type ToastVariant,
} from '@/components/toast';
import { translate } from '@/features/i18n/language-store';

import { followResultMessage } from './follow-model';
import { addFriendErrorMessage } from './friends-model';

/**
 * 관계를 바꾸는 동작 + 결과 토스트 (2026-10-27) — 프로필 · 요청 화면 · 차단 목록이 같이 쓴다.
 * `use-friend-request-actions`(수락 · 거절)와 같은 틀이다: 화면마다 토스트 문구가 갈라지지 않게
 * 한곳에 둔다. 토스트는 전역이라 화면이 닫혀도(예: 친구 삭제 뒤 뒤로가기) 그대로 보인다.
 *
 * 추가 취소 · 차단 · 차단 해제는 새 서버에만 있다 — 부르는 화면이 `useSocialCapability()` 로
 * 버튼을 가린다.
 */

/** 추가 취소(내 Follow 지우기)가 화면에서 무슨 뜻이었나 — 토스트 문구만 다르다. */
export const UNFOLLOW_KIND = {
  /** 비공개 계정에 보낸 요청 취소. */
  cancelRequest: 'cancelRequest',
  /** 공개 계정 한쪽 추가 취소. */
  unfollow: 'unfollow',
  /** 서로 추가한 친구 삭제(새 서버 — 내 줄만 지운다). */
  removeFriend: 'removeFriend',
} as const;
export type UnfollowKind = (typeof UNFOLLOW_KIND)[keyof typeof UNFOLLOW_KIND];

const UNFOLLOW_DONE: Readonly<Record<UnfollowKind, { en: string; ko: string }>> = {
  cancelRequest: { en: 'Request canceled', ko: '요청을 취소했어요' },
  unfollow: { en: 'Removed from your contacts', ko: '추가를 취소했어요' },
  removeFriend: { en: 'Contact deleted', ko: '친구를 삭제했어요' },
};

export interface RelationActionCallbacks<T = void> {
  onSuccess?: (value: T) => void;
  onError?: () => void;
}

export interface RelationActions {
  /** 추가 — 결과(`follow_state`)에 맞는 토스트: 추가했어요 · 요청을 보냈어요 · 친구가 됐어요. */
  follow: (
    username: string,
    callbacks?: RelationActionCallbacks<CreateFriendRequestResponse>,
  ) => void;
  unfollow: (username: string, kind: UnfollowKind, callbacks?: RelationActionCallbacks) => void;
  block: (username: string, callbacks?: RelationActionCallbacks) => void;
  unblock: (username: string, callbacks?: RelationActionCallbacks) => void;
  following: boolean;
  unfollowing: boolean;
  blocking: boolean;
  unblocking: boolean;
  /** 아무 동작이든 나가는 중 — 버튼을 잠근다. */
  isSubmitting: boolean;
}

const toast = (message: string, variant: ToastVariant) =>
  useToastStore.getState().show(message, { variant, placement: TOAST_PLACEMENT.top });

const failed = (en: string, ko: string) => toast(translate(en, ko), TOAST_VARIANT.error);

export function useRelationActions(): RelationActions {
  const followMutation = useFollow();
  const unfollowMutation = useUnfollow();
  const blockMutation = useBlockUser();
  const unblockMutation = useUnblockUser();

  const follow: RelationActions['follow'] = (username, callbacks) =>
    followMutation.mutate(username, {
      onSuccess: (response) => {
        toast(followResultMessage(response.follow_state), TOAST_VARIANT.success);
        callbacks?.onSuccess?.(response);
      },
      // 친구 추가 화면 · QR 과 같은 판정 · 같은 문구(이미 추가함 · 차단함 · 없는 사람 · 네트워크).
      onError: (error) => {
        toast(
          addFriendErrorMessage(error instanceof Error ? error.message : ''),
          TOAST_VARIANT.error,
        );
        callbacks?.onError?.();
      },
    });

  const unfollow: RelationActions['unfollow'] = (username, kind, callbacks) =>
    unfollowMutation.mutate(username, {
      onSuccess: () => {
        const done = UNFOLLOW_DONE[kind];
        toast(translate(done.en, done.ko), TOAST_VARIANT.success);
        callbacks?.onSuccess?.();
      },
      onError: () => {
        failed(
          "Couldn't finish. Please try again in a moment.",
          '처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
        );
        callbacks?.onError?.();
      },
    });

  const block: RelationActions['block'] = (username, callbacks) =>
    blockMutation.mutate(username, {
      onSuccess: () => {
        toast(translate('Blocked', '차단했어요'), TOAST_VARIANT.success);
        callbacks?.onSuccess?.();
      },
      onError: () => {
        failed(
          "Couldn't block. Please try again in a moment.",
          '차단하지 못했어요. 잠시 후 다시 시도해 주세요.',
        );
        callbacks?.onError?.();
      },
    });

  const unblock: RelationActions['unblock'] = (username, callbacks) =>
    unblockMutation.mutate(username, {
      onSuccess: () => {
        toast(translate('Unblocked', '차단을 해제했어요'), TOAST_VARIANT.success);
        callbacks?.onSuccess?.();
      },
      onError: () => {
        failed(
          "Couldn't unblock. Please try again in a moment.",
          '차단을 해제하지 못했어요. 잠시 후 다시 시도해 주세요.',
        );
        callbacks?.onError?.();
      },
    });

  const following = followMutation.isPending;
  const unfollowing = unfollowMutation.isPending;
  const blocking = blockMutation.isPending;
  const unblocking = unblockMutation.isPending;
  return {
    follow,
    unfollow,
    block,
    unblock,
    following,
    unfollowing,
    blocking,
    unblocking,
    isSubmitting: following || unfollowing || blocking || unblocking,
  };
}
