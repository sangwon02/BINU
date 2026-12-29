import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AiSmartieIcon } from '@/components/icons/schedule-icons';
import { UiIcon } from '@/components/icons/ui-icons';
import {
  BUBBLE_AVATAR,
  BUBBLE_AVATAR_GAP,
  BUBBLE_GAP,
  THREAD_PAD_X,
} from '@/features/chats/bubble-metrics';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

interface AddToScheduleChipProps {
  /** 내 말풍선이면 오른쪽에 붙인다. */
  mine: boolean;
  /** 이미 등록한 약속이면 "Added" 로 바뀌고 눌리지 않는다. */
  registered: boolean;
  onPress: () => void;
  testID?: string;
}

/**
 * 말풍선 아래 "✦ Add to Schedule" 칩 — Figma "다캡디-V2" 1939-18291 (Button).
 *
 * `ReactionRow` 와 같은 자리 규칙이다: 말풍선 **바깥 아래**의 형제 줄. 말풍선 안에 두면
 * 말풍선이 커지고, 말풍선 열에 두면 옆의 시각이 칩 바닥에 붙는다.
 */
export function AddToScheduleChip({ mine, registered, onPress, testID }: AddToScheduleChipProps) {
  const t = useT();
  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
      <Pressable
        testID={testID}
        onPress={onPress}
        disabled={registered}
        accessibilityRole="button"
        accessibilityLabel={
          registered ? t('Added to Schedule', '일정에 추가됨') : t('Add to Schedule', '일정에 추가')
        }
        accessibilityState={{ disabled: registered }}
        hitSlop={6}
        style={styles.chip}
      >
        {registered ? (
          <UiIcon name="check" size={14} color={figmaNeutral.n300} strokeWidth={2} />
        ) : (
          <AiSmartieIcon size={14} />
        )}
        <Text style={[styles.label, registered && styles.labelDone]}>
          {registered
            ? t('Added to Schedule', '일정에 추가됨')
            : t('Add to Schedule', '일정에 추가')}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * Figma 값(프레임이 실제 화면의 0.855 배로 그려져 있어 나눠서 옮겼다):
 * 바탕 Neutral 600 · 모서리 2 · 안쪽 8 × 4 · 아이콘 14 · 간격 4 · Medium 12 라임 · 말풍선과 8.
 */
const styles = StyleSheet.create({
  row: { flexDirection: 'row', marginTop: 8 - BUBBLE_GAP / 2, marginBottom: BUBBLE_GAP / 2 },
  rowMine: { justifyContent: 'flex-end', paddingHorizontal: THREAD_PAD_X },
  rowTheirs: {
    justifyContent: 'flex-start',
    paddingLeft: THREAD_PAD_X + BUBBLE_AVATAR + BUBBLE_AVATAR_GAP,
    paddingRight: THREAD_PAD_X,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 2,
    backgroundColor: figmaNeutral.n600,
  },
  label: {
    fontSize: 12,
    lineHeight: 12 * 1.4,
    letterSpacing: -0.24,
    fontFamily: fontFamily.medium,
    color: redesignColors.lime,
  },
  labelDone: { color: figmaNeutral.n300 },
});
