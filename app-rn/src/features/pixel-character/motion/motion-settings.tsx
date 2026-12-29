import { StyleSheet, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { LimeToggle } from '@/components/lime-toggle';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';

import { useMotionStore } from './motion-store';

export function MotionSettings() {
  const t = useT();
  const enabled = useMotionStore((s) => s.enabled);
  const setEnabled = useMotionStore((s) => s.setEnabled);
  const label = t('Chat avatar motions', '채팅 아바타 모션');
  return (
    <View style={styles.row} testID="settings-pixel-motion">
      {/* 설정의 다른 줄과 같은 아이콘 칸 — 글자와 14(row gap). */}
      <LucideIcon name="personStanding" size={22} color={redesignColors.onDarkPrimary} />
      <View style={styles.copy}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.hint}>
          {t(
            'Avatars react to words in one-to-one chats.',
            '1:1 채팅에서 대화에 맞춰 아바타가 움직여요.',
          )}
        </Text>
      </View>
      <LimeToggle
        value={enabled}
        onValueChange={setEnabled}
        accessibilityLabel={label}
        testID="settings-pixel-motion-toggle"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
    padding: 16,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.surface,
  },
  copy: { flex: 1, gap: 4 },
  label: { fontSize: 15, fontFamily: fontFamily.regular, color: redesignColors.onDarkPrimary },
  hint: { fontSize: 13, fontFamily: fontFamily.regular, color: redesignColors.onDarkSecondary },
});
