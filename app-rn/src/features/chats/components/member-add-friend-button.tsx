import { Pressable, StyleSheet, Text } from 'react-native';

import { useAcceptFriendRequest } from '@/api/hooks/useFriends';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { FRIEND_RELATION } from '@/features/friends/friend-relation';
import { usePeerRelation } from '@/features/friends/use-peer-relation';
import { useRelationActions } from '@/features/friends/use-relation-actions';
import { translate, useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';

/**
 * 단톡 참여자 줄의 친구 추가 버튼 (2026-11-03). 프로필 화면의 바닥 버튼과 같은 규칙이다:
 *   - 아무 관계 없음 · 나를 추가한 사람 → "추가"(`useRelationActions().follow` — 결과 토스트도 거기서)
 *   - 상대가 보낸 요청이 있음 → "수락"(수락이 곧 친구 추가)
 *   - 내가 보낸 요청이 승인 대기 → 흐린 "요청됨"(누를 수 없다)
 *   - 친구 · 내가 이미 추가함 · 차단 · 나 · 아직 모름 → 아무것도 안 그린다
 *
 * 줄 전체가 Pressable(역할 메뉴)이라 이 버튼이 안쪽에서 먼저 탭을 먹는다.
 */
export function MemberAddFriendButton({ username, name }: { username: string; name: string }) {
  const t = useT();
  const { relation, incomingRequestId } = usePeerRelation(username);
  const actions = useRelationActions();
  const accept = useAcceptFriendRequest();
  const busy = actions.following || accept.isPending;

  if (relation === FRIEND_RELATION.requested) {
    return (
      <Text testID={`member-requested-${username}`} style={[styles.pill, styles.pillMuted]}>
        {t('Requested', '요청됨')}
      </Text>
    );
  }

  const accepting = relation === FRIEND_RELATION.incoming && incomingRequestId !== null;
  const adding = relation === FRIEND_RELATION.none || relation === FRIEND_RELATION.follower;
  if (!accepting && !adding) return null;

  const onPress = () => {
    if (busy) return;
    if (accepting) {
      const toast = (message: string, ok: boolean) =>
        useToastStore.getState().show(message, {
          variant: ok ? TOAST_VARIANT.success : TOAST_VARIANT.error,
          placement: TOAST_PLACEMENT.top,
        });
      accept.mutate(
        { requestId: incomingRequestId },
        {
          onSuccess: () => toast(translate('Friend added.', '친구가 추가됐어요.'), true),
          onError: () =>
            toast(
              translate(
                'Friend request failed. Please try again in a moment.',
                '친구 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.',
              ),
              false,
            ),
        },
      );
      return;
    }
    actions.follow(username);
  };

  return (
    <Pressable
      testID={`member-add-friend-${username}`}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy }}
      accessibilityLabel={
        accepting
          ? t(`Accept ${name}'s friend request`, `${name} 친구 요청 수락`)
          : t(`Add ${name} as a friend`, `${name} 친구 추가`)
      }
      hitSlop={6}
      style={[styles.pill, busy && styles.pillBusy]}
    >
      <Text style={styles.pillText}>{accepting ? t('Accept', '수락') : t('Add', '추가')}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 옆의 "내보내기" 버튼과 같은 크기 · 모양 — 색만 라임.
  pill: {
    marginLeft: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: dsColor.primary.p300,
    overflow: 'hidden',
  },
  pillBusy: { opacity: 0.5 },
  pillMuted: {
    borderColor: dsColor.neutral.n500,
    color: dsColor.neutral.n400,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  pillText: { color: dsColor.primary.p300, fontSize: 13, fontFamily: fontFamily.semibold },
});
