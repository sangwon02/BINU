import { useState } from 'react';
import { Dimensions, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import {
  USER_REPORT_DETAIL_MAX,
  USER_REPORT_REASONS,
  type UserReportReason,
} from '@/api/schemas/friends';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsCheckbox, DsRadio, DsSheetButton, DsSheetFooter } from '@/components/ds';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsSheet, dsType } from '@/theme/design-system';
import { useSafeInsets } from '@/theme/use-safe-insets';

const REASON_LABEL: Readonly<Record<UserReportReason, { en: string; ko: string }>> = {
  spam: { en: 'Spam or ads', ko: '스팸 · 광고' },
  abuse: { en: 'Harassment or threats', ko: '욕설 · 괴롭힘 · 협박' },
  inappropriate: { en: 'Inappropriate content', ko: '음란물 · 부적절한 내용' },
  impersonation: { en: 'Impersonation or fraud', ko: '사칭 · 사기' },
  other: { en: 'Something else', ko: '기타' },
};

export interface UserReportForm {
  reason: UserReportReason;
  detail: string;
  /** 신고하면서 차단도 한다. */
  block: boolean;
}

/** 사용자 신고 (2026-12-10) — 이유 하나 + 설명(선택) + 차단도 하기. 대화 내용은 보내지 않는다. */
export function ReportUserSheet({
  canBlock,
  busy,
  onSubmit,
  onClose,
}: {
  canBlock: boolean;
  busy: boolean;
  onSubmit: (form: UserReportForm) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<UserReportReason | null>(null);
  const [detail, setDetail] = useState('');
  const [block, setBlock] = useState(false);
  // 자판이 올라와도 시트가 뜨는 창은 줄지 않는다 — `friend-group-sheet` 와 같은 처리.
  const { keyboardLift } = useKeyboardLift();
  const { top: topInset } = useSafeInsets();
  const wrapStyle =
    keyboardLift > 0 ? { maxHeight: Dimensions.get('screen').height - topInset } : styles.wrap;

  return (
    <BottomSheetModal onClose={onClose} sheetWrapStyle={wrapStyle}>
      {({ close, pan }) => (
        <View style={[styles.sheet, { paddingBottom: keyboardLift }]} testID="report-user-sheet">
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <ScrollView style={styles.contents} keyboardShouldPersistTaps="handled">
            <Text style={styles.title}>{t('Report', '신고')}</Text>
            <Text style={styles.hint}>
              {t(
                "They won't know you reported them. Your chats aren't sent.",
                '신고한 사실은 상대에게 알리지 않아요. 대화 내용은 보내지 않아요.',
              )}
            </Text>
            {USER_REPORT_REASONS.map((value) => {
              const label = t(REASON_LABEL[value].en, REASON_LABEL[value].ko);
              return (
                <Pressable
                  key={value}
                  testID={`report-reason-${value}`}
                  accessible={false}
                  onPress={() => setReason(value)}
                  style={styles.row}
                >
                  <Text style={styles.label}>{label}</Text>
                  <DsRadio
                    selected={reason === value}
                    onSelect={() => setReason(value)}
                    scheme="dark"
                    accessibilityLabel={label}
                  />
                </Pressable>
              );
            })}
            <TextInput
              testID="report-detail"
              style={styles.input}
              value={detail}
              onChangeText={setDetail}
              placeholder={t('Tell us more (optional)', '자세한 내용 (선택)')}
              placeholderTextColor={dsColor.neutral.n400}
              maxLength={USER_REPORT_DETAIL_MAX}
              multiline
            />
            {canBlock ? (
              <Pressable
                testID="report-block"
                accessible={false}
                onPress={() => setBlock(!block)}
                style={styles.row}
              >
                <Text style={styles.label}>
                  {t('Also block this person', '이 사람 차단도 하기')}
                </Text>
                <DsCheckbox
                  value={block}
                  onValueChange={setBlock}
                  scheme="dark"
                  accessibilityLabel={t('Also block this person', '이 사람 차단도 하기')}
                />
              </Pressable>
            ) : null}
          </ScrollView>
          <DsSheetFooter>
            <DsSheetButton
              testID="report-cancel"
              label={t('Cancel', '취소')}
              onPress={() => close()}
            />
            <DsSheetButton
              testID="report-submit"
              variant="primary"
              label={busy ? t('Sending…', '보내는 중…') : t('Report', '신고하기')}
              disabled={reason === null || busy}
              onPress={() => {
                if (reason !== null) onSubmit({ reason, detail, block });
              }}
            />
          </DsSheetFooter>
        </View>
      )}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  wrap: { maxHeight: '85%' },
  sheet: {
    flexShrink: 1,
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
  },
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  contents: { flexShrink: 1, paddingHorizontal: 20 },
  title: { ...dsType.ko.titleStrong18, color: dsColor.neutral.n100 },
  hint: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.neutral.n400,
    paddingTop: 6,
    paddingBottom: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
  },
  label: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n100, flexShrink: 1 },
  input: {
    ...dsType.ko.bodyRegular16,
    color: dsColor.neutral.n100,
    minHeight: 72,
    marginVertical: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    // 시트 면(n700)과 구분되게 한 단계 밝게.
    backgroundColor: dsColor.neutral.n600,
    textAlignVertical: 'top',
  },
});
