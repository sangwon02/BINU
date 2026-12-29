import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { useLanguageStore, useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors, redesignLayout, redesignType } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import {
  addMonths,
  dayKeyAt,
  eventsByDay,
  monthGrid,
  monthWeeks,
  monthOf,
  startOfDayKey,
  type YearMonth,
} from './month-model';
import { wallClockOf } from './appointment-parser';
import { AddToScheduleSheet } from './components/add-to-schedule-sheet';
import { upcomingEvents, type ScheduleEvent } from './schedule-model';
import { useScheduleStore } from './schedule-store';
import { useNow } from './use-now';

/**
 * 캘린더 탭 — 친구 · 채팅 옆 세 번째 탭(2026-10-29 시안 03-calendar-tab).
 *
 * 월 격자(오늘 = 라임 테두리, 고른 날 = 라임 채움, 점 = 일정: 라임은 라임이가 넣은 것, 회색은 직접 넣은 것)와
 * 고른 날의 일정 카드. 그날 일정이 없으면 다가오는 일정을 보여 준다. 카드를 누르면 약속을 잡은 방으로,
 * 길게 누르면 지우기. 휴대폰 캘린더의 다른 일정은 읽지 않는다(BINU 기록만, 설계 v1.8).
 *
 * 2026-11-10: 고른 날 제목 옆 "일정 추가" 로 방 없이 내 일정을 넣는다(이 기기에만 저장). 방 없는 일정 카드를
 * 누르면 고치는 시트가 열린다.
 */

/** 새 일정의 기본 시각 — 고른 날 저녁 6시. 오늘인데 이미 지났으면 다음 정시. */
function defaultStartFor(dayKey: string, now: number): Date {
  const at = new Date(startOfDayKey(dayKey));
  at.setHours(18, 0, 0, 0);
  if (at.getTime() > now) return at;
  const next = new Date(now);
  next.setHours(next.getHours() + 1, 0, 0, 0);
  // 다음 정시가 다음 날로 넘어가도 그대로 둔다 — 시트가 날짜를 보여 준다.
  return next;
}

type PlanSheet = { mode: 'create'; dayKey: string } | { mode: 'edit'; event: ScheduleEvent };

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;
const WEEKDAYS_EN = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
const WEEKDAY_NAMES_KO = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const UPCOMING_LIMIT = 5;
/** 한 칸에 찍는 점 수. */
const DOT_LIMIT = 3;
/**
 * 아래 탭 바에 가리지 않게 — 바는 화면 위에 떠 있고(`PillTabBar`) 그 아래 홈 바 인셋까지 깔린다. 바 ≈ 49
 * (위아래 12 + 라벨 줄 25.2) + 아래 여백 10 + 틈. 여기에 아래 인셋을 더한다.
 */
const TAB_BAR_CLEARANCE = 72;

export interface CalendarScreenProps {
  /** 방 id → 목록에 보이는 이름. 모르면 null. */
  roomTitle(conversationId: string): string | null;
  onOpenRoom(conversationId: string): void;
  /** 알림 · 겹침 카드에서 열 때 — 그 일정의 날을 고른다. */
  focusEventId?: string;
  /** 이동 요청 키(`at`) — 같은 일정으로 두 번 와도(알림 두 번) 다시 그날로 간다. */
  focusRequest?: string;
}

function clock(epochMs: number, ko: boolean): string {
  const d = new Date(epochMs);
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  return ko ? `${h < 12 ? '오전' : '오후'} ${h12}:${mm}` : `${h12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
}

function monthTitle(ym: YearMonth, ko: boolean): string {
  return ko ? `${ym.year}년 ${ym.month}월` : `${MONTHS_EN[ym.month - 1]} ${ym.year}`;
}

function dayTitle(key: string, today: string, ko: boolean): string {
  const d = new Date(startOfDayKey(key));
  const base = ko
    ? `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAY_NAMES_KO[d.getDay()]}`
    : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  return key === today ? `${base} · ${ko ? '오늘' : 'Today'}` : base;
}

function shortDate(epochMs: number, ko: boolean): string {
  const d = new Date(epochMs);
  return ko
    ? `${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(epochMs, true)}`
    : `${MONTHS_EN[d.getMonth()].slice(0, 3)} ${d.getDate()} ${clock(epochMs, false)}`;
}

/** "1시간 뒤" · "30분 뒤" — 3시간 안에 시작하는 일정만. */
function soonLabel(startAt: number, now: number, ko: boolean): string | null {
  const minutes = Math.round((startAt - now) / 60_000);
  if (minutes <= 0 || minutes > 180) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (ko)
    return `${h > 0 ? `${h}시간` : ''}${h > 0 && m > 0 ? ' ' : ''}${m > 0 ? `${m}분` : ''} 뒤`;
  return `in ${h > 0 ? `${h}h` : ''}${h > 0 && m > 0 ? ' ' : ''}${m > 0 ? `${m}m` : ''}`;
}

export function CalendarScreen({
  roomTitle,
  onOpenRoom,
  focusEventId,
  focusRequest,
}: CalendarScreenProps) {
  const t = useT();
  const ko = useLanguageStore((s) => s.language) === 'ko';
  const events = useScheduleStore((s) => s.events);
  const hydrated = useScheduleStore((s) => s.hydrated);
  const hydrate = useScheduleStore((s) => s.hydrate);
  const remove = useScheduleStore((s) => s.remove);
  const update = useScheduleStore((s) => s.update);
  const now = useNow();
  const today = dayKeyAt(now);
  // 화면은 위 인셋만 받는다(`edges={['top']}`) — 아래 인셋은 내용 끝 여백(탭 바 자리)에 더한다.
  const insets = useSafeInsets();

  const [month, setMonth] = useState<YearMonth>(() => monthOf(now));
  const [selected, setSelected] = useState<string>(today);
  const [removing, setRemoving] = useState<ScheduleEvent | null>(null);
  const [planSheet, setPlanSheet] = useState<PlanSheet | null>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // 알림을 눌러 열었으면 그 일정의 날로 간다 — 일정 기록을 읽은 뒤, 같은 알림으로는 한 번만(그 뒤엔 사용자가 고른다).
  // 렌더 중 상태 맞추기(React 문서 ‘props 가 바뀔 때 상태 조정’) — 효과에서 setState 하지 않는다.
  const [appliedFocus, setAppliedFocus] = useState<string | null>(null);
  const focusEvent =
    focusEventId && hydrated && appliedFocus !== `${focusEventId}@${focusRequest ?? ''}`
      ? events.find((e) => e.id === focusEventId)
      : undefined;
  if (focusEvent && focusEventId) {
    setAppliedFocus(`${focusEventId}@${focusRequest ?? ''}`);
    setSelected(dayKeyAt(focusEvent.startAt));
    setMonth(monthOf(focusEvent.startAt));
  }

  const weeks = useMemo(() => monthWeeks(monthGrid(month)), [month]);
  const byDay = useMemo(() => eventsByDay(events), [events]);
  const dayEvents = byDay.get(selected) ?? [];
  const upcoming = useMemo(
    () => upcomingEvents(events, now).slice(0, UPCOMING_LIMIT),
    [events, now],
  );

  const pick = (key: string) => {
    setSelected(key);
    const at = startOfDayKey(key);
    const ym = monthOf(at);
    if (ym.year !== month.year || ym.month !== month.month) setMonth(ym);
  };

  const weekdays = ko ? WEEKDAYS_KO : WEEKDAYS_EN;

  return (
    <SafeAreaView style={styles.root} edges={['top']} testID="calendar-screen">
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + TAB_BAR_CLEARANCE }}
        testID="calendar-scroll"
      >
        <Text style={styles.screenTitle}>Calendar</Text>

        <View style={styles.monthRow}>
          <Text style={styles.monthTitle} testID="calendar-month-title">
            {monthTitle(month, ko)}
          </Text>
          <View style={styles.monthNav}>
            <Pressable
              onPress={() => setMonth((m) => addMonths(m, -1))}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('Previous month', '이전 달')}
              testID="calendar-prev"
            >
              <UiIcon name="chevronLeft" size={20} color={redesignColors.onDarkSecondary} />
            </Pressable>
            <Pressable
              onPress={() => setMonth((m) => addMonths(m, 1))}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('Next month', '다음 달')}
              testID="calendar-next"
            >
              <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
            </Pressable>
          </View>
        </View>

        <View style={styles.week}>
          {weekdays.map((w, i) => (
            <Text key={`${w}-${i}`} style={[styles.weekday, i === 0 && styles.sunday]}>
              {w}
            </Text>
          ))}
        </View>
        <View style={styles.grid}>
          {weeks.map((week) => (
            <View key={week[0]?.key} style={styles.weekRow}>
              {week.map((cell) => {
                const list = byDay.get(cell.key) ?? [];
                const isToday = cell.key === today;
                const isSelected = cell.key === selected;
                return (
                  <Pressable
                    key={cell.key}
                    style={styles.cell}
                    onPress={() => pick(cell.key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    accessibilityLabel={`${dayTitle(cell.key, today, ko)}${
                      list.length > 0
                        ? `, ${t(`${list.length} ${list.length === 1 ? 'plan' : 'plans'}`, `일정 ${list.length}개`)}`
                        : ''
                    }`}
                    testID={`calendar-day-${cell.key}`}
                  >
                    <View
                      style={[
                        styles.dayCircle,
                        isToday && styles.todayCircle,
                        isSelected && styles.selectedCircle,
                      ]}
                    >
                      <Text
                        style={[
                          styles.dayText,
                          !cell.inMonth && styles.outText,
                          isToday && styles.todayText,
                          isSelected && styles.selectedText,
                        ]}
                      >
                        {cell.day}
                      </Text>
                    </View>
                    <View style={styles.dots}>
                      {list.slice(0, DOT_LIMIT).map((e) => (
                        <View
                          key={e.id}
                          style={[styles.dot, e.addedBy === 'lime' && styles.limeDot]}
                          testID={`calendar-dot-${cell.key}-${e.addedBy === 'lime' ? 'lime' : 'user'}`}
                        />
                      ))}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        <View style={styles.legend}>
          <View style={styles.legendItem}>
            <View style={[styles.dot, styles.limeDot]} />
            <Text style={styles.legendText}>{t('Added by Lime', '라임이가 넣은 일정')}</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={styles.dot} />
            <Text style={styles.legendText}>{t('Added by you', '직접 넣은 일정')}</Text>
          </View>
        </View>

        <View style={styles.dayList}>
          <View style={styles.dayHeaderRow}>
            <Text style={[styles.dayHeader, styles.dayHeaderText]} testID="calendar-day-title">
              {dayTitle(selected, today, ko)}
            </Text>
            <Pressable
              onPress={() => setPlanSheet({ mode: 'create', dayKey: selected })}
              accessibilityRole="button"
              accessibilityLabel={t('Add plan', '일정 추가')}
              hitSlop={8}
              style={({ pressed }) => [styles.addButton, pressed && styles.addPressed]}
              testID="calendar-add"
            >
              <LucideIcon name="addPlus" size={14} color={redesignColors.lime} strokeWidth={2.5} />
              <Text style={styles.addLabel}>{t('Add plan', '일정 추가')}</Text>
            </Pressable>
          </View>
          {dayEvents.length > 0 ? (
            <>
              {dayEvents.map((e) => (
                <EventCard
                  key={e.id}
                  event={e}
                  now={now}
                  ko={ko}
                  focused={e.id === focusEventId}
                  roomTitle={e.conversationId === undefined ? null : roomTitle(e.conversationId)}
                  onOpen={() => {
                    const room = e.conversationId;
                    // 방 없는 내 일정은 고치는 시트를 연다.
                    if (room === undefined) setPlanSheet({ mode: 'edit', event: e });
                    else onOpenRoom(room);
                  }}
                  onLongPress={() => setRemoving(e)}
                />
              ))}
              <Text style={styles.hint}>
                {t(
                  'Tap a plan to open its chat, or to edit a plan you added here. Long-press to remove.',
                  '일정을 누르면 약속을 잡은 대화방으로 가고, 직접 추가한 일정은 고칠 수 있어요. 길게 누르면 지울 수 있어요.',
                )}
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.empty} testID="calendar-day-empty">
                {selected === today
                  ? t('Nothing planned today.', '오늘은 일정이 없어요.')
                  : t('Nothing planned this day.', '이날은 일정이 없어요.')}
              </Text>
              {upcoming.length > 0 ? (
                <View style={styles.upcoming}>
                  <Text style={styles.dayHeader}>{t('Coming up', '다가오는 일정')}</Text>
                  {upcoming.map((e) => (
                    <Pressable
                      key={e.id}
                      style={styles.upcomingRow}
                      onPress={() => pick(dayKeyAt(e.startAt))}
                      accessibilityRole="button"
                      testID={`calendar-upcoming-${e.id}`}
                    >
                      <Text style={styles.upcomingWhen}>{shortDate(e.startAt, ko)}</Text>
                      <Text style={styles.upcomingTitle} numberOfLines={1}>
                        {e.title}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
      <ConfirmDialog
        visible={removing !== null}
        title={t('Remove plan', '일정 지우기')}
        body={
          removing?.osEventId
            ? t(
                'This also removes it from your phone calendar.',
                '휴대폰 캘린더에 넣은 일정도 같이 지워져요.',
              )
            : t('This plan will be removed from your calendar.', '캘린더에서 이 일정을 지워요.')
        }
        confirmLabel={t('Remove', '지우기')}
        closeLabel={t('Close', '닫기')}
        testIDPrefix="calendar-remove"
        onConfirm={() => {
          const target = removing;
          setRemoving(null);
          if (target) void remove(target.id);
        }}
        onDismiss={() => setRemoving(null)}
      />
      {planSheet !== null ? (
        <AddToScheduleSheet
          key={planSheet.mode === 'edit' ? planSheet.event.id : `new:${planSheet.dayKey}`}
          appointment={{
            when: wallClockOf(
              planSheet.mode === 'edit'
                ? new Date(planSheet.event.startAt)
                : defaultStartFor(planSheet.dayKey, now),
            ),
            meridiemGuessed: false,
            ...(planSheet.mode === 'edit' &&
              planSheet.event.place !== undefined && { place: planSheet.event.place }),
          }}
          {...(planSheet.mode === 'edit' && {
            initialTitle: planSheet.event.title,
            originalStartAt: planSheet.event.startAt,
            durationMs: planSheet.event.endAt - planSheet.event.startAt,
            onDelete: () => {
              const target = planSheet.event;
              setPlanSheet(null);
              setRemoving(target);
            },
          })}
          heading={
            planSheet.mode === 'edit' ? t('Edit plan', '일정 수정') : t('Add plan', '일정 추가')
          }
          submitLabel={planSheet.mode === 'edit' ? t('Save', '저장') : t('Add', '추가')}
          onSubmit={async (values) => {
            if (planSheet.mode === 'edit') {
              // 장소를 비웠으면 지운다(undefined 키는 저장에서 빠진다).
              await update(planSheet.event.id, { ...values, place: values.place });
            } else {
              await hydrate();
              await useScheduleStore.getState().add({ ...values, addedBy: 'user' });
            }
            pick(dayKeyAt(values.startAt));
          }}
          onClose={() => setPlanSheet(null)}
        />
      ) : null}
    </SafeAreaView>
  );
}

function EventCard({
  event,
  now,
  ko,
  focused,
  roomTitle,
  onOpen,
  onLongPress,
}: {
  event: ScheduleEvent;
  now: number;
  ko: boolean;
  focused: boolean;
  roomTitle: string | null;
  onOpen(): void;
  onLongPress(): void;
}) {
  const t = useT();
  const lime = event.addedBy === 'lime';
  const soon = soonLabel(event.startAt, now, ko);
  return (
    <Pressable
      style={[styles.card, lime && styles.limeCard, focused && styles.focusedCard]}
      onPress={onOpen}
      onLongPress={onLongPress}
      accessibilityRole="button"
      testID={`calendar-event-${event.id}`}
    >
      <View style={styles.timeCol}>
        <Text style={styles.timeStart}>{clock(event.startAt, ko)}</Text>
        <Text style={styles.timeEnd}>– {clock(event.endAt, ko)}</Text>
      </View>
      <View style={styles.cardMain}>
        <Text style={styles.cardTitle} numberOfLines={2}>
          {event.title}
        </Text>
        {event.place ? (
          <Text style={styles.cardPlace} numberOfLines={1}>
            {event.place}
          </Text>
        ) : null}
        <View style={styles.tags}>
          {soon ? <Text style={[styles.tag, styles.limeTag]}>{soon}</Text> : null}
          {lime ? (
            <Text style={styles.tag} testID={`calendar-event-lime-${event.id}`}>
              {t('Added by Lime', '라임이가 넣음')}
            </Text>
          ) : null}
          {event.conversationId === undefined ? (
            <Text style={styles.tag} testID={`calendar-event-mine-${event.id}`}>
              {t('My plan · Edit ›', '내 일정 · 수정 ›')}
            </Text>
          ) : (
            <Text style={styles.tag}>
              {roomTitle
                ? t(`${roomTitle} chat ›`, `${roomTitle} 대화방 ›`)
                : t('Open chat ›', '대화방 ›')}
            </Text>
          )}
          {event.leadNotificationId ? (
            <Text style={styles.tag}>{t('Reminder set', '약속 전 알림')}</Text>
          ) : null}
          {event.osEventId ? (
            <Text style={styles.tag}>{t('In phone calendar', '휴대폰 캘린더')}</Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const CELL_HEIGHT = 46;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  screenTitle: {
    ...redesignType.displayHero,
    color: redesignColors.onDarkAccent,
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingTop: 8,
  },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingTop: 10,
    paddingBottom: 8,
  },
  monthTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 17,
    fontFamily: fontFamily.bold,
  },
  monthNav: { marginLeft: 'auto', flexDirection: 'row', gap: 18 },
  week: { flexDirection: 'row', paddingHorizontal: 12 },
  weekday: {
    flex: 1,
    textAlign: 'center',
    color: figmaNeutral.n400,
    fontSize: 11.5,
    paddingVertical: 4,
    fontFamily: fontFamily.regular,
  },
  sunday: { color: '#C97A7A' },
  grid: { paddingHorizontal: 12 },
  // 줄마다 7칸을 나눠 그린다. 칸 폭을 100/7% 로 주고 줄바꿈에 맡기면 기기 픽셀 반올림으로 합이 100% 를
  // 넘을 때 토요일이 다음 줄로 밀려 요일이 어긋난다(아이폰 실측).
  weekRow: { flexDirection: 'row' },
  cell: { flex: 1, height: CELL_HEIGHT, alignItems: 'center', paddingTop: 4, gap: 3 },
  dayCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayCircle: { borderWidth: 1.5, borderColor: redesignColors.lime },
  selectedCircle: { backgroundColor: redesignColors.lime, borderWidth: 0 },
  dayText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    fontVariant: ['tabular-nums'],
  },
  outText: { color: '#3F3F3C' },
  todayText: { color: redesignColors.lime, fontFamily: fontFamily.bold },
  selectedText: { color: redesignColors.onLimeHeadline, fontFamily: fontFamily.bold },
  dots: { flexDirection: 'row', gap: 3, height: 5 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#6B6B67' },
  limeDot: { backgroundColor: redesignColors.lime },
  legend: {
    flexDirection: 'row',
    gap: 14,
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingTop: 6,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendText: { color: figmaNeutral.n400, fontSize: 11.5, fontFamily: fontFamily.regular },
  dayList: { paddingHorizontal: 16, paddingTop: 22, gap: 10 },
  dayHeader: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.bold,
    marginHorizontal: 4,
  },
  // 고른 날 제목 줄 — 오른쪽에 "일정 추가"(2026-11-10).
  dayHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dayHeaderText: { flexShrink: 1 },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: figmaNeutral.n700,
  },
  addPressed: { opacity: 0.75 },
  addLabel: { color: redesignColors.lime, fontSize: 13, fontFamily: fontFamily.semibold },
  empty: {
    color: figmaNeutral.n400,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    marginHorizontal: 4,
  },
  hint: {
    color: figmaNeutral.n400,
    fontSize: 12.5,
    fontFamily: fontFamily.regular,
    marginHorizontal: 4,
    marginTop: 2,
  },
  upcoming: { marginTop: 12, gap: 8 },
  upcomingRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    backgroundColor: figmaNeutral.n700,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  upcomingWhen: {
    color: figmaNeutral.n300,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    fontVariant: ['tabular-nums'],
  },
  upcomingTitle: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  card: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: figmaNeutral.n700,
    borderWidth: 1,
    borderColor: '#2E2E2B',
    borderRadius: 16,
    padding: 14,
  },
  limeCard: { borderColor: '#46551C' },
  focusedCard: { borderColor: redesignColors.lime },
  timeCol: { width: 72 },
  timeStart: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.bold,
    fontVariant: ['tabular-nums'],
  },
  timeEnd: {
    color: figmaNeutral.n400,
    fontSize: 12.5,
    fontFamily: fontFamily.regular,
    fontVariant: ['tabular-nums'],
  },
  cardMain: { flex: 1, gap: 3 },
  cardTitle: { color: redesignColors.onDarkPrimary, fontSize: 15.5, fontFamily: fontFamily.bold },
  cardPlace: { color: figmaNeutral.n300, fontSize: 13, fontFamily: fontFamily.regular },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  tag: {
    color: '#CFCFCA',
    fontSize: 11.5,
    fontFamily: fontFamily.medium,
    backgroundColor: '#2A2A27',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  limeTag: { color: redesignColors.onLimeHeadline, backgroundColor: redesignColors.lime },
});
