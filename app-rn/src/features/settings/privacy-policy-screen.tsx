import { StyleSheet, Text, View } from 'react-native';

import { useLanguageStore } from '@/features/i18n/language-store';
import { privacyPolicy } from '@/features/legal/privacy-policy';
import { SettingsSubpage } from '@/features/settings/components/settings-subpage';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors } from '@/theme/redesign';

/**
 * 설정 › 개인정보 › 개인정보 처리방침 (2026-11-09) — 읽기만 하는 화면. 본문은 `privacy-policy.ts`
 * (초안 · 법무 검토 전). 가입 흐름에서는 열지 않는다(사용자 결정).
 */
export function PrivacyPolicyScreen() {
  const language = useLanguageStore((s) => s.language);
  const doc = privacyPolicy(language);
  return (
    <SettingsSubpage title={doc.title} testID="privacy-policy-screen">
      {doc.sections.map((section) => (
        <View key={section.heading} style={styles.section}>
          <Text style={styles.heading}>{section.heading}</Text>
          <Text style={styles.text}>{section.body}</Text>
        </View>
      ))}
    </SettingsSubpage>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8, marginBottom: 12 },
  heading: { color: redesignColors.onDarkPrimary, fontSize: 16, fontFamily: fontFamily.semibold },
  text: {
    color: dsColor.neutral.n100,
    fontSize: 14,
    lineHeight: 22,
    fontFamily: fontFamily.regular,
  },
});
