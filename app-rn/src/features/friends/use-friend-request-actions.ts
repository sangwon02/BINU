import { useAcceptFriendRequest, useRejectFriendRequest } from '@/api/hooks/useFriends';
import {
  TOAST_PLACEMENT,
  TOAST_VARIANT,
  useToastStore,
  type ToastVariant,
} from '@/components/toast';
import { translate } from '@/features/i18n/language-store';

/**
 * 받은 친구 요청 수락·거절 + 결과 토스트(2026-10-22 목업 문구). Contact Request 모달과
 * 요청 모아보기 화면이 같이 쓴다 — 둘의 토스트 문구가 갈라지지 않게 한곳에 둔다.
 * 성공 토스트도 언어 설정을 따른다(2026-10-29) — 영어 문구는 목업 그대로다.
 */
export interface FriendRequestActions {
  accept: (requestId: string, onDone?: () => void) => void;
  decline: (requestId: string, onDone?: () => void) => void;
  /**
   * 나를 추가한 사람 삭제 (2026-10-27) — 서버에서는 거절과 같은 일(그 사람의 Follow 를 지운다)
   * 이지만 요청이 아니었으므로 문구가 다르다.
   */
  removeFollower: (requestId: string, onDone?: () => void) => void;
  isSubmitting: boolean;
}

const toast = (message: string, variant: ToastVariant) =>
  useToastStore.getState().show(message, { variant, placement: TOAST_PLACEMENT.top });

export function useFriendRequestActions(): FriendRequestActions {
  const acceptMutation = useAcceptFriendRequest();
  const rejectMutation = useRejectFriendRequest();

  const accept = (requestId: string, onDone?: () => void) =>
    // 교환 id 는 넘기지 않는다 — 친구 목록과 같다. QR 로 온 요청이어도 서버가 같은 지급 경로로 처리한다.
    acceptMutation.mutate(
      { requestId },
      {
        onSuccess: () => {
          onDone?.();
          toast(
            translate('Friend request accepted.', '친구 요청을 수락했어요.'),
            TOAST_VARIANT.success,
          );
        },
        onError: () =>
          toast(
            translate(
              "Couldn't accept the request. Please try again in a moment.",
              '요청을 수락하지 못했습니다. 잠시 후 다시 시도해 주세요.',
            ),
            TOAST_VARIANT.error,
          ),
      },
    );

  const decline = (requestId: string, onDone?: () => void) =>
    rejectMutation.mutate(
      { requestId },
      {
        onSuccess: () => {
          onDone?.();
          toast(
            translate('Friend request declined.', '친구 요청을 거절했어요.'),
            TOAST_VARIANT.success,
          );
        },
        onError: () =>
          toast(
            translate(
              "Couldn't decline the request. Please try again in a moment.",
              '요청을 거절하지 못했습니다. 잠시 후 다시 시도해 주세요.',
            ),
            TOAST_VARIANT.error,
          ),
      },
    );

  const removeFollower = (requestId: string, onDone?: () => void) =>
    rejectMutation.mutate(
      { requestId },
      {
        onSuccess: () => {
          onDone?.();
          toast(translate('Removed', '삭제했어요'), TOAST_VARIANT.success);
        },
        onError: () =>
          toast(
            translate(
              "Couldn't remove. Please try again in a moment.",
              '삭제하지 못했어요. 잠시 후 다시 시도해 주세요.',
            ),
            TOAST_VARIANT.error,
          ),
      },
    );

  return {
    accept,
    decline,
    removeFollower,
    isSubmitting: acceptMutation.isPending || rejectMutation.isPending,
  };
}
