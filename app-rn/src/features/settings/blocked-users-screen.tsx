import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useBlocks } from '@/api/hooks/useFriends';
import type { BlockedUser } from '@/api/schemas/friends';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { UiIcon } from '@/components/icons/ui-icons';
import { ListHero, HERO_MARK, HERO_TITLE } from '@/components/list-hero';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { GUTTER, PixelAvatar } from '@/features/friends/components/friend-row';
import { displayName, friendHandle } from '@/features/friends/friends-model';
import { useRelationActions } from '@/features/friends/use-relation-actions';
import { useSocialCapability } from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { deriveListState, LIST_STATE } from '@/lib/list-state';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 차단한 사용자 — 설정 "개인정보" 의 "차단한 사용자" 행이 연다 (2026-10-27).
 *
 * 목록은 `GET /blocks`(최근 차단이 먼저). 줄마다 "차단 해제" 가 있고, 확인 창을 거쳐 풀린다.
 * 풀어도 지워진 추가(Follow)는 되살아나지 않는다 — 확인 창이 그걸 말한다.
 *
 * 화면 틀은 친구 요청 모아보기(`friend-requests-view`)와 같다: ‹ 뒤로 + 제목, 아바타 · 이름 @핸들 줄.
 */
export function BlockedUsersScreen() {
  const capable = useSocialCapability();
  const blocks = useBlocks({ enabled: capable });
  const actions = useRelationActions();
  return (
    <BlockedUsersView
      users={blocks.data ?? []}
      isLoading={blocks.isLoading}
      isError={blocks.isError}
      unblocking={actions.unblocking}
      onUnblock={(username, onDone) => actions.unblock(username, { onSuccess: onDone })}
      onRetry={() => void blocks.refetch()}
      onBack={() => router.back()}
    />
  );
}

export interface BlockedUsersViewProps {
  users: BlockedUser[];
  isLoading: boolean;
  isError: boolean;
  /** 차단 해제가 나가는 중 — 확인 창을 잠근다. */
  unblocking: boolean;
  /** 확인 창에서 "차단 해제" 를 눌렀다. 끝나면 `onDone` 으로 창을 닫는다. */
  onUnblock: (username: string, onDone: () => void) => void;
  onRetry: () => void;
  onBack: () => void;
}

export function BlockedUsersView(props: BlockedUsersViewProps) {
  const t = useT();
  const [confirming, setConfirming] = useState<BlockedUser | null>(null);
  const listState = deriveListState({
    isLoading: props.isLoading,
    isError: props.isError,
    count: props.users.length,
  });
  const showHero = listState !== LIST_STATE.ready;

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          testID="blocked-users-back"
          onPress={props.onBack}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.back}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <Text style={styles.title}>{t('Blocked Users', '차단한 사용자')}</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.body, showHero ? styles.bodyFill : null]}>
        {listState === LIST_STATE.loading ? (
          <ListHero
            testID="blocked-users-loading"
            mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
            title="Loading..."
            body={t('Please wait a moment', '잠시만 기다려 주세요')}
          />
        ) : listState === LIST_STATE.error ? (
          <ListHero
            testID="blocked-users-error"
            mark={<LucideIcon name="alertTriangle" size={64} color={HERO_TITLE} strokeWidth={2} />}
            title="Connection Error"
            body={t(
              'Check your connection and try again',
              '연결 상태를 확인하고 다시 시도해 주세요',
            )}
            ctaLabel={t('Try Again', '다시 시도')}
            ctaTestID="blocked-users-retry"
            onCta={props.onRetry}
          />
        ) : listState === LIST_STATE.empty ? (
          <ListHero
            testID="blocked-users-empty"
            mark={<OnboardingPixelMark width={84} height={88} color={HERO_MARK} />}
            title="No Blocked Users"
            body={t("You haven't blocked anyone.", '차단한 사용자가 없어요.')}
          />
        ) : (
          props.users.map((user) => (
            <View key={user.username} testID={`blocked-user-${user.username}`} style={styles.row}>
              <PixelAvatar
                imageUri={resolveProfileImageUri(user.profile_image_url ?? null)}
                online={false}
                // 차단한 사람의 접속 상태는 모른다 — 배지 자리를 비운다.
                showBadge={false}
              />
              <View style={styles.personBody}>
                <Text style={styles.name} numberOfLines={1}>
                  {displayName(user)}
                </Text>
                <Text style={styles.handle} numberOfLines={1}>
                  @{friendHandle(user)}
                </Text>
              </View>
              <Pressable
                testID={`unblock-${user.username}`}
                onPress={() => setConfirming(user)}
                accessibilityRole="button"
                style={styles.action}
              >
                <Text style={styles.actionText}>{t('Unblock', '차단 해제')}</Text>
              </Pressable>
            </View>
          ))
        )}
      </ScrollView>

      {confirming !== null ? (
        <ConfirmDialog
          visible
          title="Unblock User"
          body={t(
            "Unblock this person? You'll need to add each other again.",
            '차단을 해제할까요? 다시 연락하려면 새로 추가해야 해요.',
          )}
          confirmLabel={t('Unblock', '차단 해제')}
          pendingLabel={t('Unblocking…', '해제하는 중…')}
          cancelLabel={t('Cancel', '취소')}
          isPending={props.unblocking}
          testIDPrefix="confirm-unblock"
          onConfirm={() => props.onUnblock(confirming.username, () => setConfirming(null))}
          onDismiss={() => setConfirming(null)}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  // 친구 요청 모아보기와 같은 틀 — ‹ 상자(36)를 왼쪽 8 에 붙인다.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: GUTTER,
    paddingBottom: 10,
  },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { color: redesignColors.onDarkPrimary, fontSize: 20, fontFamily: fontFamily.bold },
  body: { paddingBottom: 24 },
  bodyFill: { flexGrow: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: GUTTER,
    paddingVertical: 12,
  },
  personBody: { flex: 1, gap: 3 },
  name: { color: redesignColors.onDarkPrimary, fontSize: 18, fontFamily: fontFamily.bold },
  handle: { color: redesignColors.onDarkSecondary, fontSize: 15, fontFamily: fontFamily.regular },
  // 요청 화면의 Decline 과 같은 어두운 버튼 — 파괴적 동작이 아니라 빨강이 아니다.
  action: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: dsColor.neutral.n600,
  },
  actionText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
});
