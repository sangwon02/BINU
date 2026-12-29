import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { TRANSLATE_LANGS, type TranslateLang } from '../../../modules/binu-translate';

import { ACTION_TONE, ActionSheet, type SheetAction } from '@/components/action-sheet';
import { LimeToggle } from '@/components/lime-toggle';
import { useT } from '@/features/i18n/language-store';
import { redesignColors, redesignSurfaces, redesignType } from '@/theme/redesign';

/**
 * 채팅방 상단 번역 버튼을 누르면 뜨는 시트 — 맨 위 켜기/끄기 토글 + 언어 다섯 가지.
 *
 * - 토글: 켜면 고른 언어로, 끄면 원문. 시트는 열린 채로 둔다(켜졌는지 바로 보이게).
 * - 언어 줄: 누르면 그 언어로 바꾸고 번역을 켠 뒤 시트를 닫는다. 고른 언어는 라임으로 칠한다.
 */
export function TranslateMenu({
  visible,
  target,
  lang,
  preparing,
  onToggle,
  onChooseLang,
  onClose,
}: {
  visible: boolean;
  /** 지금 보여 주는 언어. null = 번역 꺼짐(원문). */
  target: TranslateLang | null;
  /** 시트에서 고른 언어 — 꺼져 있어도 켜면 이 언어가 된다. */
  lang: TranslateLang;
  preparing: boolean;
  onToggle: (on: boolean) => void;
  onChooseLang: (lang: TranslateLang) => void;
  onClose: () => void;
}) {
  const t = useT();
  const on = target !== null;
  const actions: SheetAction[] = TRANSLATE_LANGS.map((code) => ({
    key: code,
    label: t(...LANG_NAME[code]),
    icon: 'languages' as const,
    tone: code === lang ? ACTION_TONE.accent : ACTION_TONE.default,
    disabled: preparing,
    onPress: () => onChooseLang(code),
  }));
  return (
    <ActionSheet
      visible={visible}
      title={t('Translate chat', '대화 번역')}
      subtitle={t(
        'Translated on this phone. Messages never leave your device.',
        '이 휴대폰 안에서 번역해요. 메시지는 기기 밖으로 나가지 않아요.',
      )}
      header={
        <View style={styles.toggleRow}>
          <View style={styles.toggleText}>
            <Text style={styles.toggleLabel}>{t('Translation', '번역')}</Text>
            <Text style={styles.toggleState} testID="chat-translate-state">
              {on
                ? t(`On · ${LANG_NAME[target][0]}`, `켜짐 · ${LANG_NAME[target][1]}`)
                : t('Off · showing original', '꺼짐 · 원문 보기')}
            </Text>
          </View>
          {preparing ? (
            <View testID="chat-translate-preparing">
              <ActivityIndicator size="small" color={redesignColors.onDarkSecondary} />
            </View>
          ) : (
            <LimeToggle
              value={on}
              onValueChange={onToggle}
              testID="chat-translate-toggle"
              accessibilityLabel={t('Translation', '번역')}
            />
          )}
        </View>
      }
      actions={actions}
      testIDPrefix="chat-translate"
      closeLabel={t('Close translate menu', '번역 메뉴 닫기')}
      onClose={onClose}
    />
  );
}

/** 언어 이름 — 시트 줄과 상단 버튼의 스크린리더 문구. 앱 글자(영/한)로 쓴다. */
export const LANG_NAME: Readonly<Record<TranslateLang, readonly [string, string]>> = {
  ko: ['Korean', '한국어'],
  en: ['English', '영어'],
  ja: ['Japanese', '일본어'],
  zh: ['Chinese', '중국어'],
  ar: ['Arabic', '아랍어'],
};

/** 토글 줄은 시트의 `›` 행과 같은 카드 모양(높이 · 바탕 · 둥글기)이다 — 한 시트 안에서 줄 모양이 갈리지 않게. */
const styles = StyleSheet.create({
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 60,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: redesignSurfaces.field,
  },
  toggleText: { flex: 1, gap: 2 },
  toggleLabel: { ...redesignType.label, color: redesignColors.onDarkPrimary },
  toggleState: { ...redesignType.labelMuted, fontSize: 13, color: redesignColors.onDarkSecondary },
});
