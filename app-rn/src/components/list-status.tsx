import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { LIST_STATE, type ListState } from '@/lib/list-state';
import { palette } from '@/theme/colors';
import { dsColor } from '@/theme/design-system';

/**
 * Shared empty / loading / error-with-retry placeholder for data lists (chats,
 * friends, requests). Renders nothing when the list is READY (the list shows).
 * Uses neutral colors so it reads on both the always-dark chats list and the
 * themed friends list. Drive `state` from {@link deriveListState}.
 *
 * ⚠️ 2026-08-23 현재 **쓰는 화면이 하나도 없다.** 친구 탭이 먼저(2026-08-17),
 * 채팅 목록이 이번에 `@/components/list-hero` 의 히어로(픽셀 마크 + Michroma 제목 +
 * 라임 CTA)로 옮겨 갔다. 파일을 남겨 둔 것은 리디자인이 아직 안 닿은 목록이 생기면
 * 쓸 자리가 있어서지만, **리디자인된 화면에는 쓰지 마라** — 아래 색이 전부 레거시
 * 팔레트다(스피너·재시도 알약이 `palette.binuLime` #D6FE51 이고, 리디자인 라임은
 * #D8F859 라 한 화면에 두 라임이 섞인다).
 */
const MUTED = palette.binuChatReadGray; // #A6A6A6 — readable on light + dark

interface ListStatusProps {
  state: ListState;
  emptyLabel: string;
  /** Optional 2nd line under the empty title (legacy MessengerEmptyState subtitle). */
  emptySubtitle?: string;
  errorLabel?: string;
  onRetry?: () => void;
}

export function ListStatus({
  state,
  emptyLabel,
  emptySubtitle,
  errorLabel = '불러오지 못했어요.',
  onRetry,
}: ListStatusProps) {
  if (state === LIST_STATE.ready) return null;

  if (state === LIST_STATE.loading) {
    return (
      <View style={styles.box}>
        <ActivityIndicator color={palette.binuLime} />
      </View>
    );
  }

  if (state === LIST_STATE.error) {
    return (
      <View style={styles.box}>
        <Text style={styles.text}>{errorLabel}</Text>
        {onRetry ? (
          <Pressable
            testID="list-retry"
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel="다시 시도"
            style={styles.retry}
          >
            <Text style={styles.retryText}>다시 시도</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.box}>
      <Text style={styles.title}>{emptyLabel}</Text>
      {emptySubtitle ? <Text style={styles.subtitle}>{emptySubtitle}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, gap: 8 },
  text: { color: MUTED, fontSize: 14, textAlign: 'center' },
  title: { color: MUTED, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  subtitle: {
    color: MUTED,
    fontSize: 13,
    textAlign: 'center',
    opacity: 0.85,
    paddingHorizontal: 24,
  },
  retry: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: palette.binuLime,
  },
  retryText: { color: dsColor.neutral.n800, fontWeight: '700' },
});
