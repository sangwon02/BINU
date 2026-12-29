import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import type { Notice } from '@/api/schemas/notices';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton, DsSheetFooter } from '@/components/ds';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsSheet } from '@/theme/design-system';
import { redesignColors } from '@/theme/redesign';

import { openQaBoardLink } from '../qa-board-links';

/** 본문은 서식이나 링크를 해석하지 않고 줄바꿈을 유지하는 일반 텍스트로 보여 준다. */
const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function NoticeSheet({
  notice,
  visible,
  onClose,
}: {
  notice: Notice;
  visible: boolean;
  onClose: () => void;
}) {
  const t = useT();
  // "11월 10일 오전 11:26" — 시간대 표기(GMT+9) 없이 기기 시각으로 (2026-11-10 사용자 지시).
  const formatDate = (value: string) => {
    const d = new Date(value);
    const h = d.getHours();
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const mm = String(d.getMinutes()).padStart(2, '0');
    return t(
      `${MONTHS_EN[d.getMonth()]} ${d.getDate()}, ${h12}:${mm} ${h < 12 ? 'AM' : 'PM'}`,
      `${d.getMonth() + 1}월 ${d.getDate()}일 ${h < 12 ? '오전' : '오후'} ${h12}:${mm}`,
    );
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      testID="notice-sheet"
      sheetWrapStyle={styles.sheetWrap}
    >
      {({ close, pan }) => (
        <View style={styles.sheet} accessibilityViewIsModal>
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={dsSheet.handle} />
            </View>
          </GestureDetector>
          <ScrollView
            testID="notice-scroll"
            style={styles.scroll}
            contentContainerStyle={styles.contents}
          >
            <Text accessibilityRole="header" style={styles.title}>
              {notice.title}
            </Text>
            <Text testID="notice-date-range" style={styles.dateRange}>
              {formatDate(notice.starts_at)} ~{' '}
              {notice.ends_at === null
                ? t('Until removed', '삭제 시까지')
                : formatDate(notice.ends_at)}
            </Text>
            <Text testID="notice-body" selectable style={styles.body}>
              {notice.body}
            </Text>
          </ScrollView>
          <DsSheetFooter>
            <DsSheetButton
              label={t('Notion notices', '노션 공지 보기')}
              testID="notice-notion"
              onPress={() => void openQaBoardLink('notice')}
            />
            <DsSheetButton
              label={t('Close', '닫기')}
              testID="notice-close"
              variant="primary"
              onPress={() => close()}
            />
          </DsSheetFooter>
        </View>
      )}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  sheetWrap: { maxHeight: '80%' },
  sheet: {
    flexShrink: 1,
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
  },
  handleArea: { alignItems: 'center', paddingTop: dsSheet.paddingTop, paddingBottom: 20 },
  scroll: { flexShrink: 1 },
  contents: { paddingHorizontal: 20, paddingBottom: 8, gap: 16 },
  title: {
    fontFamily: fontFamily.bold,
    fontSize: 20,
    lineHeight: 28,
    color: redesignColors.onDarkPrimary,
  },
  dateRange: {
    fontFamily: fontFamily.regular,
    fontSize: 12,
    lineHeight: 18,
    color: redesignColors.onDarkSecondary,
  },
  body: {
    fontFamily: fontFamily.regular,
    fontSize: 15,
    lineHeight: 24,
    color: redesignColors.onDarkPrimary,
  },
});
