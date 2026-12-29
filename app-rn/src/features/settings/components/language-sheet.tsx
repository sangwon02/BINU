import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton, DsSheetFooter } from '@/components/ds';
import {
  APP_LANGUAGES,
  APP_LANGUAGE_LABEL,
  useT,
  type AppLanguage,
} from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsSheet } from '@/theme/design-system';

/**
 * 언어 선택 시트 — 설정 탭의 "Language" 행에서 연다. `VeilPatternSheet` 와 같은 하단
 * 모달 패턴(목록 + 고르면 바로 반영하고 내려가며 닫힘).
 */
export function LanguageSheet({
  visible,
  value,
  onSelect,
  onClose,
}: {
  visible: boolean;
  value: AppLanguage;
  onSelect: (language: AppLanguage) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <BottomSheetModal visible={visible} onClose={onClose}>
      {({ close, pan }) => {
        const choose = (language: AppLanguage) => {
          onSelect(language);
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
              <Text style={styles.header}>{t('Language', '언어')}</Text>
              {APP_LANGUAGES.map((id) => {
                const selected = value === id;
                return (
                  <Pressable
                    key={id}
                    testID={`language-${id}`}
                    onPress={() => choose(id)}
                    style={styles.row}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.label, selected ? styles.labelSelected : null]}>
                      {APP_LANGUAGE_LABEL[id]}
                    </Text>
                    {selected ? <Text style={styles.check}>✓</Text> : null}
                  </Pressable>
                );
              })}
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

const styles = StyleSheet.create({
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
  header: {
    color: palette.binuChatDarkText,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
    marginBottom: 8,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  label: {
    flex: 1,
    color: palette.binuChatDarkText,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  labelSelected: { color: palette.binuLime },
  check: { color: palette.binuLime, fontSize: 16, fontFamily: fontFamily.semibold },
});
