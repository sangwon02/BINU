import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton, DsSheetFooter } from '@/components/ds';

import { VeilPreview } from '@/features/chats/components/tap-to-reveal';
import {
  VEIL_PATTERNS,
  veilPatternLabel,
  type VeilPatternId,
} from '@/features/chats/veil-pattern-store';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsColor, dsSheet } from '@/theme/design-system';

/**
 * 가려지는 메시지 디자인 선택 시트 — 설정 탭의 "가려지는 메시지 디자인" 행에서 연다. `DisappearTimerSheet` 와
 * 같은 하단 모달 패턴(프리셋 목록 + 선택 즉시 반영·닫힘)을 따르되, 각 행에 실제
 * `VeilPreview` 미리보기를 붙여 고르기 전에 어떤 무늬인지 보여준다.
 */
export function VeilPatternSheet({
  visible,
  value,
  onSelect,
  onClose,
}: {
  visible: boolean;
  value: VeilPatternId;
  onSelect: (pattern: VeilPatternId) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임). 고르면 바로 반영하고
    // 시트는 내려가며 닫힌다.
    <BottomSheetModal visible={visible} onClose={onClose}>
      {({ close, pan }) => {
        const choose = (pattern: VeilPatternId) => {
          onSelect(pattern);
          close();
        };
        return (
          <View style={styles.sheet}>
            <GestureDetector gesture={pan}>
              <View style={styles.handleArea} collapsable={false}>
                <View style={styles.handle} />
              </View>
            </GestureDetector>
            <View style={styles.contents}>
              <Text style={styles.header}>{t('Blind Theme', '블라인드 테마')}</Text>
              <Text style={styles.subheader}>
                {t(
                  'Choose the pattern that covers tap-to-view and locked messages.',
                  '눌러서 보기 · 잠긴 메시지를 덮는 무늬를 골라요.',
                )}
              </Text>
              {VEIL_PATTERNS.map((id) => (
                <PatternRow
                  key={id}
                  id={id}
                  testID={`veil-pattern-${id}`}
                  label={veilPatternLabel(id, t)}
                  selected={value === id}
                  onPress={() => choose(id)}
                />
              ))}
            </View>
            <DsSheetFooter>
              <DsSheetButton label={t('Cancel', '취소')} onPress={() => close()} />
            </DsSheetFooter>
          </View>
        );
      }}
    </BottomSheetModal>
  );
}

function PatternRow({
  id,
  testID,
  label,
  selected,
  onPress,
}: {
  id: VeilPatternId;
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
      <View style={styles.preview}>
        <VeilPreview id={id} />
      </View>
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
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975) — 아래 버튼 줄 · 홈 바는 `DsSheetFooter`.
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
  },
  contents: { paddingHorizontal: 16 },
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
    gap: 12,
    paddingVertical: 14,
  },
  preview: {
    width: 46,
    height: 28,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: dsColor.neutral.n600,
  },
  label: {
    flex: 1,
    color: palette.binuChatDarkText,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  labelSelected: { color: palette.binuLime },
  check: { color: palette.binuLime, fontSize: 16, fontFamily: fontFamily.semibold },
});
