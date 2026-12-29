import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { DISAPPEAR_TIMER_PRESETS_SEC } from '@/features/chats/chat-room-model';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsColor, dsSheet } from '@/theme/design-system';

/**
 * 사라지는 메시지 시간 선택 시트 — 작성기 ⏱ 버튼에서 연다. 3초/5초/10초 프리셋
 * (Kotlin `TimerOptionStrip` 파리티) + 끄기. 선택 즉시 반영·닫힘. `AttachSheet`
 * 와 같은 하단 모달 패턴을 따른다.
 */
export function DisappearTimerSheet({
  visible,
  value,
  onSelect,
  onClose,
}: {
  visible: boolean;
  /** 현재 선택된 시간(초), null = 끄기. */
  value: number | null;
  onSelect: (seconds: number | null) => void;
  onClose: () => void;
}) {
  // Modal 은 화면 트리 밖이라 안전영역이 안 닿는다 — 하단 패딩에 더해 쓴다.
  const insets = useSafeInsets();
  return (
    // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임). 고르면 바로 반영하고
    // 시트는 내려가며 닫힌다.
    <BottomSheetModal visible={visible} onClose={onClose}>
      {({ close, pan }) => {
        const choose = (seconds: number | null) => {
          onSelect(seconds);
          close();
        };
        return (
          <View style={[styles.sheet, { paddingBottom: 28 + insets.bottom }]}>
            <GestureDetector gesture={pan}>
              <View style={styles.handleArea} collapsable={false}>
                <View style={styles.handle} />
              </View>
            </GestureDetector>
            <Text style={styles.header}>사라지는 메시지</Text>
            <Text style={styles.subheader}>
              보낸 메시지가 선택한 시간이 지나면 대화방에서 자동으로 사라져요.
            </Text>
            <TimerRow
              testID="disappear-timer-off"
              label="끄기"
              selected={value == null}
              onPress={() => choose(null)}
            />
            {DISAPPEAR_TIMER_PRESETS_SEC.map((sec) => (
              <TimerRow
                key={sec}
                testID={`disappear-timer-${sec}`}
                label={`${sec}초`}
                selected={value === sec}
                onPress={() => choose(sec)}
              />
            ))}
            <Pressable onPress={() => close()} style={styles.cancel} accessibilityRole="button">
              <Text style={styles.cancelText}>취소</Text>
            </Pressable>
          </View>
        );
      }}
    </BottomSheetModal>
  );
}

function TimerRow({
  testID,
  label,
  selected,
  onPress,
}: {
  testID: string;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={styles.row}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text
        style={[styles.label, selected ? [styles.labelSelected, { color: mc.background }] : null]}
      >
        {label}
      </Text>
      {selected ? <Text style={[styles.check, { color: mc.background }]}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 다른 시트와 같은 그랩바 — 아래로 끌면 닫힌다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: 16,
    paddingTop: dsSheet.paddingTop,
    paddingBottom: 28,
  },
  header: { color: palette.binuChatDarkText, fontSize: 16, fontFamily: fontFamily.semibold },
  subheader: {
    color: dsColor.neutral.n400,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    marginTop: 4,
    marginBottom: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
  },
  label: { color: palette.binuChatDarkText, fontSize: 16, fontFamily: fontFamily.semibold },
  labelSelected: { color: palette.binuLime },
  check: { color: palette.binuLime, fontSize: 16, fontFamily: fontFamily.semibold },
  cancel: { paddingVertical: 14, alignItems: 'center', marginTop: 4 },
  cancelText: { color: dsColor.neutral.n400, fontSize: 16, fontFamily: fontFamily.semibold },
});
