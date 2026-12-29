import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  BUBBLE_AVATAR,
  BUBBLE_AVATAR_GAP,
  BUBBLE_GAP,
  THREAD_PAD_X,
} from '@/features/chats/bubble-metrics';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 말풍선 아래 '댓글 N' (2026-10-30) — 누르면 그 메시지의 댓글 화면이 열린다. 댓글이 없으면 그리지
 * 않는다. 자리는 반응 칩(`ReactionRow`)과 같다(내 말풍선은 오른쪽, 상대는 아바타 너머 왼쪽).
 *
 * 못 보낸 내 댓글은 숫자에 넣지 않고(상대에게 가지 않은 글이다) `failed` 로 빨간 '실패' 만 붙인다
 * (2026-10-31). 그것만 있어도 칩은 선다 — 눌러서 댓글 화면에서 다시 보내거나 지운다.
 */
export function CommentChip({
  count,
  failed = false,
  mine,
  onPress,
  testID,
}: {
  count: number;
  /** 못 보낸 내 댓글이 있다. */
  failed?: boolean;
  mine: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const t = useT();
  const accent = useMasticonColor();
  if (count <= 0 && !failed) return null;
  const label = t(`${count} ${count === 1 ? 'comment' : 'comments'}`, `댓글 ${count}개`);
  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
      <Pressable
        testID={testID}
        onPress={onPress}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={
          failed ? `${label}, ${t('some failed to send', '보내지 못한 댓글 있음')}` : label
        }
        style={styles.chip}
      >
        <Text style={[styles.text, { color: accent }]}>
          {count > 0 ? t(`💬 ${count}`, `💬 댓글 ${count}`) : '💬'}
          {failed ? <Text style={styles.failed}>{t(' · Failed', ' · 실패')}</Text> : null}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', marginTop: 1, marginBottom: BUBBLE_GAP / 2 },
  rowMine: { justifyContent: 'flex-end', paddingHorizontal: THREAD_PAD_X },
  rowTheirs: {
    justifyContent: 'flex-start',
    paddingLeft: THREAD_PAD_X + BUBBLE_AVATAR + BUBBLE_AVATAR_GAP,
    paddingRight: THREAD_PAD_X,
  },
  chip: {
    height: 22,
    paddingHorizontal: 8,
    borderRadius: 11,
    justifyContent: 'center',
    backgroundColor: redesignColors.surface,
  },
  text: { color: redesignColors.lime, fontSize: 12, fontFamily: fontFamily.semibold },
  // 메뉴의 '모두에게서 삭제' 와 같은 빨강.
  failed: { color: dsColor.accent.red.a500 },
});
