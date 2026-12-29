import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { AiSmartieIcon, TimeIcon } from '@/components/icons/schedule-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

import { wallClockToEpoch, type FoundAppointment } from '../appointment-parser';
import { formatOverlapRange, formatOverlapRangeKo } from '../schedule-format';
import { overlappingEvent, type ScheduleEvent } from '../schedule-model';
import { useScheduleStore } from '../schedule-store';
import { useAppointment } from '../use-appointment';
import { useNow } from '../use-now';

/** 입력창 글의 약속이 내 일정과 겹치나 — 배너 · 입력창 빨간 글씨가 함께 쓴다. */
export interface ComposerScheduleCheck {
  appointment: FoundAppointment | null;
  overlap: ScheduleEvent | null;
  /** 닫기(✕) 전이고 겹치는 일정이 있으면 보인다. */
  visible: boolean;
  dismiss: () => void;
}

/**
 * 보내기 전 일정 확인. 같은 약속(같은 시각)에 대해 한 번 닫으면 다시 뜨지 않는다 — 글을 더
 * 쓰는 동안 계속 튀어나오지 않게.
 */
export function useComposerScheduleCheck(text: string): ComposerScheduleCheck {
  const appointment = useAppointment(text.trim() ? text : null);
  const events = useScheduleStore((s) => s.events);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const startAt = appointment ? wallClockToEpoch(appointment.when) : null;
  const overlap = startAt === null ? null : overlappingEvent(events, startAt);
  return {
    appointment,
    overlap,
    visible: overlap !== null && dismissedAt !== startAt,
    dismiss: () => setDismissedAt(startAt),
  };
}

interface ScheduleOverlapBannerProps {
  overlap: ScheduleEvent;
  onDismiss: () => void;
  /** 카드의 ↗ — 내 일정 화면으로. */
  onOpenSchedule: () => void;
}

/**
 * 입력창 위 "✦ AI Please check the schedule before sending." 배너 — Figma "다캡디-V2"
 * 1939-18260 (Reply Message).
 *
 * ⚠️ 문구는 "AI" 지만 실제 판단은 기기 안의 규칙(`appointment-parser`)이다 — 메시지를 외부
 * 모델로 보내지 않는다(E2EE). 표기를 바꿀지는 디자인 결정이라 목업 글자를 그대로 둔다.
 */
export function ScheduleOverlapBanner({
  overlap,
  onDismiss,
  onOpenSchedule,
}: ScheduleOverlapBannerProps) {
  const now = useNow();
  const t = useT();
  return (
    <View style={styles.wrap} testID="schedule-overlap-banner">
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.aiTag}>
            <AiSmartieIcon size={14} />
            <Text style={styles.aiText}>AI</Text>
          </View>
          <Text style={styles.headline} numberOfLines={1}>
            {t('Please check the schedule before sending.', '보내기 전에 일정을 확인해 주세요.')}
          </Text>
        </View>
        <Pressable
          onPress={onDismiss}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
          testID="schedule-overlap-dismiss"
        >
          <LucideIcon name="closeX" size={16} color={figmaNeutral.n300} strokeWidth={2} />
        </Pressable>
      </View>
      <Pressable
        onPress={onOpenSchedule}
        accessibilityRole="button"
        accessibilityLabel={t('View My Schedule', '내 일정 보기')}
        style={styles.card}
        testID="schedule-overlap-open"
      >
        <View style={styles.cardText}>
          <View style={styles.cardTitleRow}>
            <TimeIcon size={14} />
            <Text style={styles.cardTitle}>{t('Your schedules overlap!', '일정이 겹쳐요!')}</Text>
          </View>
          <Text style={styles.cardBody} numberOfLines={1}>
            {t(
              `You have an appointment ${formatOverlapRange(overlap.startAt, overlap.endAt, now)}.`,
              `${formatOverlapRangeKo(overlap.startAt, overlap.endAt, now)}에 약속이 있어요.`,
            )}
          </Text>
        </View>
        <LucideIcon name="externalLink" size={20} color={figmaNeutral.n400} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

/**
 * Figma 1939-18260 값 — 0.855 배 프레임을 나눠서 옮겼다.
 * 배너: Neutral 700 · 안쪽 16 × 12 · 줄 사이 8. 머리줄: 아이콘 14 · "AI" SemiBold 14 라임 ·
 * 문구 Medium 14 Neutral 200 · ✕ 16 Neutral 300. 카드: Neutral 600 · 모서리 4 · 안쪽 16 × 12 ·
 * 제목 SemiBold 14 라임 · 본문 Regular 12 Neutral 300 · ↗ 20 Neutral 400.
 */
const styles = StyleSheet.create({
  wrap: {
    backgroundColor: figmaNeutral.n700,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  aiTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  aiText: {
    color: redesignColors.lime,
    fontSize: 14,
    lineHeight: 14 * 1.4,
    letterSpacing: -0.28,
    fontFamily: fontFamily.semibold,
  },
  headline: {
    flexShrink: 1,
    color: figmaNeutral.n200,
    fontSize: 14,
    lineHeight: 14 * 1.4,
    letterSpacing: -0.28,
    fontFamily: fontFamily.medium,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: figmaNeutral.n600,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  cardText: { flexShrink: 1 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardTitle: {
    color: redesignColors.lime,
    fontSize: 14,
    lineHeight: 14 * 1.4,
    letterSpacing: -0.28,
    fontFamily: fontFamily.semibold,
  },
  cardBody: {
    color: figmaNeutral.n300,
    fontSize: 12,
    lineHeight: 12 * 1.4,
    letterSpacing: -0.24,
    fontFamily: fontFamily.regular,
  },
});
