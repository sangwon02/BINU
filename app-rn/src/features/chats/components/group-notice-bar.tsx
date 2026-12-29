import { Pressable, StyleSheet, Text } from 'react-native';

import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { UiIcon } from '@/components/icons/ui-icons';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/**
 * 단톡방 상단 고정 공지 (#17). 탭하면 공지를 고칠 수 있는 방 정보 화면으로 간다.
 *
 * ⚠️ **공지가 없을 때 이 컴포넌트를 그리지 마라.** 빈 바를 띄우면 메시지 영역만
 * 줄어든다 — 호출부(그룹 스레드 둘)가 `notice.length > 0` 로 게이트한다. 여기서
 * 빈 문자열을 방어하지 않는 이유는, 그러면 "그려도 되는 컴포넌트" 처럼 보여서
 * 게이트가 사라지기 쉽기 때문이다.
 *
 * 2026-08 리디자인: 📌 이모지 → `UiIcon name="pin"`(같은 24 그리드 stroke 세트),
 * 색은 리디자인 토큰. 이모지는 OS/폰트마다 크기와 세로 중심이 제각각이라 한 줄
 * 안에서 글자와 baseline 이 안 맞았다.
 */
export function GroupNoticeBar({ notice, onPress }: { notice: string; onPress?: () => void }) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  return (
    <Pressable
      testID="group-notice"
      onPress={onPress}
      style={styles.bar}
      accessibilityRole="button"
      accessibilityLabel={`공지: ${notice}`}
    >
      <UiIcon name="pin" size={14} color={mc.background} />
      <Text style={styles.text} numberOfLines={2}>
        {notice}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    // 라임 8% — 배경(검정) 위에서 눈에 띄되 메시지보다 앞서지 않는 밝기.
    backgroundColor: 'rgba(216,248,89,0.08)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: redesignColors.divider,
  },
  text: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
});
