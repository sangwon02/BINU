import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';
import { settingsStyles } from '@/features/settings/components/settings-subpage';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { figmaNeutral, redesignColors, redesignRadius, redesignSurfaces } from '@/theme/redesign';

import type { PolicySkipSummary } from '../types';

import { PolicyGlyph, type PolicyGlyphName } from './policy-glyph';

/** 설정 › 보안 파일의 작은 조각들(11/13 목업 `policy-settings.tsx` 모양 그대로). */

export const POLICY_DANGER = dsColor.accent.red.a500;

/** 설정 줄과 같은 모양(아이콘 + 제목 + 한 줄 + ›) — 아이콘만 `PolicyGlyph`. */
export function PolicyLinkRow({
  icon,
  label,
  sub,
  onPress,
  testID,
}: {
  icon: PolicyGlyphName;
  label: string;
  sub: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={[settingsStyles.card, settingsStyles.linkRow]}
    >
      <View style={parts.rowIcon}>
        <PolicyGlyph name={icon} />
      </View>
      <View style={settingsStyles.rowBody}>
        <Text style={settingsStyles.rowText}>{label}</Text>
        <Text style={settingsStyles.rowSubtext}>{sub}</Text>
      </View>
      <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
    </Pressable>
  );
}

/** 반쪽 단추 — 두 개를 나란히 둔다. */
export function PolicyButton({
  icon,
  label,
  onPress,
  testID,
  danger = false,
  primary = false,
}: {
  icon: PolicyGlyphName;
  label: string;
  onPress: () => void;
  testID: string;
  danger?: boolean;
  primary?: boolean;
}) {
  const color = primary
    ? redesignColors.ctaText
    : danger
      ? POLICY_DANGER
      : redesignColors.onDarkPrimary;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={[parts.btn, primary && parts.btnPrimary]}
    >
      <PolicyGlyph name={icon} size={18} color={color} />
      <Text style={[parts.btnText, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** 요약의 한 줄 — 왼쪽 이름, 오른쪽 값. */
export function PolicyKV({ k, v }: { k: string; v: string }) {
  return (
    <View style={parts.kv}>
      <Text style={parts.kvKey}>{k}</Text>
      <Text style={parts.kvVal} numberOfLines={1}>
        {v}
      </Text>
    </View>
  );
}

/** 맨 아래 자물쇠 한 줄 — 검사 범위 · 파일이 밖으로 나가지 않음. */
export function PolicyFootnote() {
  const t = useT();
  return (
    <View style={parts.foot} testID="policy-footnote">
      <PolicyGlyph name="lock" size={14} color={figmaNeutral.n400} />
      <Text style={parts.footText} lineBreakStrategyIOS="hangul-word">
        {t(
          'Only checked in 1:1 chats with AI on. The file never leaves your phone.',
          'AI를 켠 1:1 방에서만 검사해요. 파일 내용은 휴대폰 밖으로 나가지 않아요.',
        )}
      </Text>
    </View>
  );
}

/** "N곳은 빼고 가져왔어요" — 누르면 앞 몇 줄(줄 번호 · 이유)을 펼친다. 뺀 곳 이유는 규격대로 한국어다. */
export function PolicySkipNote({ skipped }: { skipped: PolicySkipSummary }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rest = skipped.total - skipped.first.length;
  const title = t(
    `Imported without ${skipped.total} ${skipped.total === 1 ? 'line' : 'lines'}`,
    `${skipped.total}곳은 빼고 가져왔어요`,
  );
  return (
    <View style={settingsStyles.card} testID="policy-skipped">
      <Pressable
        testID="policy-skipped-toggle"
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={parts.skipHead}
      >
        <Text style={parts.skipTitle}>{title}</Text>
        <PolicyGlyph
          name={open ? 'chevronUp' : 'chevronDown'}
          size={18}
          color={redesignColors.onDarkSecondary}
        />
      </Pressable>
      {open ? (
        <View style={parts.skipList} testID="policy-skipped-list">
          {skipped.first.map((e, i) => (
            <Text key={`${e.line}-${i}`} style={parts.paraSmall} lineBreakStrategyIOS="hangul-word">
              {t(`Line ${e.line} · ${e.message}`, `${e.line}번째 줄 · ${e.message}`)}
            </Text>
          ))}
          {rest > 0 ? (
            <Text style={parts.paraSmall}>{t(`and ${rest} more`, `외 ${rest}곳`)}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export const parts = StyleSheet.create({
  flex: { flex: 1 },
  cardHeadline: {
    fontSize: 16,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkPrimary,
  },
  para: {
    fontSize: 14,
    lineHeight: 21,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  paraSmall: {
    fontSize: 13,
    lineHeight: 19,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  hair: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: redesignColors.divider,
    marginVertical: 2,
  },
  choiceRow: { flexDirection: 'row', gap: 8 },
  choice: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingTop: 14,
    paddingBottom: 12,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignSurfaces.field,
  },
  choiceLabel: {
    marginTop: 2,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkPrimary,
  },
  rowIcon: { marginRight: 6 },
  summaryHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  summaryName: { fontSize: 16, fontFamily: fontFamily.bold, color: redesignColors.onDarkPrimary },
  summaryWhere: {
    marginTop: 1,
    fontSize: 12,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  onTag: {
    paddingHorizontal: 8,
    height: 22,
    borderRadius: 11,
    justifyContent: 'center',
    backgroundColor: 'rgba(216,248,89,0.14)',
  },
  onTagText: {
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkAccent,
  },
  kvList: { gap: 5 },
  kv: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 21,
  },
  kvKey: { fontSize: 14, fontFamily: fontFamily.regular, color: redesignColors.onDarkSecondary },
  kvVal: {
    flexShrink: 1,
    fontSize: 14,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkPrimary,
  },
  listCard: { paddingVertical: 4, gap: 0 },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 36,
    paddingVertical: 6,
  },
  listRowLine: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: redesignColors.divider,
  },
  listNo: {
    minWidth: 16,
    textAlign: 'center',
    fontSize: 13,
    fontFamily: fontFamily.semibold,
    color: figmaNeutral.n400,
  },
  listTitle: {
    flex: 1,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkPrimary,
  },
  listBase: {
    flex: 1,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  btnRow: { flexDirection: 'row', gap: 10 },
  btn: {
    flex: 1,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.surface,
  },
  btnPrimary: { backgroundColor: redesignColors.ctaBackground },
  btnText: { fontSize: 16, fontFamily: fontFamily.semibold },
  errCard: { borderWidth: 1, borderColor: 'rgba(240,91,98,0.45)' },
  reason: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkPrimary,
  },
  nowCard: { paddingVertical: 14 },
  nowTitle: { fontSize: 15, fontFamily: fontFamily.medium, color: redesignColors.onDarkPrimary },
  skipHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  skipTitle: {
    flex: 1,
    fontSize: 15,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkPrimary,
  },
  skipList: { gap: 4 },
  foot: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 6,
    paddingHorizontal: 2,
  },
  footText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.regular,
    color: figmaNeutral.n400,
  },
});
