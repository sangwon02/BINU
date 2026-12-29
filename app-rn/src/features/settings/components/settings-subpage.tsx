import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors, redesignLayout, redesignRadius } from '@/theme/redesign';

/**
 * 설정 하위 화면 틀 (2026-11-09 · "설정이 난잡하다" → 같은 기능끼리 묶어 한 단계 안으로).
 *
 * 설정 메인에는 묶음 이름만 줄로 남기고, 누르면 이 틀의 화면으로 들어간다 — "차단한 사용자"
 * (`blocked-users-screen.tsx`)와 같은 방식 · 같은 머리(‹ 뒤로 + 제목). 본문은 설정 메인과 같은
 * 라벨 + 어두운 카드를 쓴다(`settingsStyles`).
 */
export function SettingsSubpage({
  title,
  testID,
  children,
  overlay,
}: {
  title: string;
  testID?: string;
  children: ReactNode;
  /** 스크롤 밖에 그릴 시트 · 확인 창. */
  overlay?: ReactNode;
}) {
  const t = useT();
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID={testID}>
      <View style={styles.header}>
        <Pressable
          testID="settings-subpage-back"
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.back}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <Text style={styles.title}>{title}</Text>
      </View>
      <ScrollView contentContainerStyle={settingsStyles.body}>{children}</ScrollView>
      {overlay}
    </SafeAreaView>
  );
}

/**
 * 설정 줄 맨 앞 아이콘 (2026-11-09 · lucide) — 줄이 무엇에 관한 것인지 글자보다 먼저 보이게. 장식이라
 * 접근성 레이블은 감싸는 줄이 든다.
 */
export function SettingsRowIcon({ name }: { name: LucideIconName }) {
  return (
    <View style={styles.rowIcon}>
      <LucideIcon name={name} size={22} color={redesignColors.onDarkPrimary} />
    </View>
  );
}

/** 누르면 다른 화면 · 시트로 가는 줄 — (있으면) 아이콘 + 제목 + 지금 값 + ›. */
export function SettingsLinkRow({
  label,
  value,
  icon,
  onPress,
  testID,
}: {
  label: string;
  value?: string;
  icon?: LucideIconName;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={[settingsStyles.card, settingsStyles.linkRow]}
    >
      {icon ? <SettingsRowIcon name={icon} /> : null}
      <View style={settingsStyles.rowBody}>
        <Text style={settingsStyles.rowText}>{label}</Text>
        {value ? <Text style={settingsStyles.rowSubtext}>{value}</Text> : null}
      </View>
      {/* `›` 는 장식이다 — 행에 이미 접근성 레이블이 있어 아이콘까지 읽히면 스크린리더가 같은 줄을
          두 번 말한다(action-sheet 와 같은 규율). */}
      <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: redesignLayout.screenPaddingX,
    paddingBottom: 10,
  },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { color: redesignColors.onDarkPrimary, fontSize: 20, fontFamily: fontFamily.bold },
  // 아이콘 칸 — 글자와 14 띄운다(토글 줄은 softRow 의 gap 8 + 여기 6).
  rowIcon: { marginRight: 6 },
});

/** 설정 메인 · 하위 화면이 같이 쓰는 모양. */
export const settingsStyles = StyleSheet.create({
  body: { padding: redesignLayout.screenPaddingX, paddingTop: 4, paddingBottom: 28, gap: 10 },
  card: {
    borderRadius: redesignRadius.sm,
    padding: 16,
    gap: 8,
    backgroundColor: redesignColors.surface,
  },
  sectionLabel: {
    fontSize: 14,
    fontFamily: fontFamily.semibold,
    marginTop: 6,
    color: redesignColors.onDarkPrimary,
  },
  softRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowBody: { flex: 1 },
  linkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowText: { fontSize: 15, fontFamily: fontFamily.regular, color: redesignColors.onDarkPrimary },
  rowSubtext: {
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
    marginTop: 2,
  },
  debug: { fontSize: 12, fontFamily: 'monospace', color: redesignColors.onDarkSecondary },
  cardTitle: {
    fontSize: 15,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkSecondary,
    textAlign: 'center',
  },
  cardBody: {
    marginTop: 2,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: dsColor.neutral.n400,
    textAlign: 'center',
  },
});
