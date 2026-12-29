import { useRef, useState } from 'react';
import { GestureDetector } from 'react-native-gesture-handler';
import { Dimensions, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton } from '@/components/ds';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import {
  flipMeridiem,
  wallClockOf,
  wallClockToEpoch,
  type FoundAppointment,
  type WallClock,
} from '../appointment-parser';
import { formatSheetDate } from '../schedule-format';
import { DEFAULT_DURATION_MS, defaultEventTitle } from '../schedule-model';
import { useScheduleStore } from '../schedule-store';
import { useNow } from '../use-now';
import { dsSheet } from '@/theme/design-system';

interface AddToScheduleSheetProps {
  /** 미리 채울 시각 · 장소. 대화에서 읽은 약속이거나, 캘린더 탭에서 고른 날(2026-11-10). */
  appointment: Pick<FoundAppointment, 'when' | 'meridiemGuessed'> & Partial<FoundAppointment>;
  /** 기본 제목 "김민지와의 약속" 의 이름. 캘린더 탭의 개인 일정은 없다 — 제목이 빈칸으로 시작한다. */
  peerName?: string;
  /** 등록한 대화. 캘린더 탭에서 직접 넣는 개인 일정은 없다. */
  conversationId?: string;
  onClose: () => void;
  /** 시트 제목 · 확인 버튼 — 캘린더 탭의 "일정 추가" · "일정 수정". 없으면 예전 그대로. */
  heading?: string;
  submitLabel?: string;
  /**
   * 고치는 중인 일정의 원래 시작 시각 — 이미 지난 일정이어도 시각을 그대로 두면 제목 · 장소는 고칠 수 있다.
   * 고친 일정은 원래 길이를 지킨다(`durationMs`).
   */
  originalStartAt?: number;
  durationMs?: number;
  /** 고치는 시트에서만 — 아래에 "일정 지우기" 를 단다. */
  onDelete?: () => void;
  /** 제목 기본값을 바꾼다(라임이 카드의 제목). 없으면 `defaultEventTitle(peerName)`. */
  initialTitle?: string;
  /**
   * 저장을 대신한다 — 라임이 카드에서 열면 약속 전 알림 · 휴대폰 캘린더 · 출처를 같이 넣는다. 없으면 스토어에
   * 바로 넣는다(예전과 같다).
   */
  onSubmit?: (values: {
    title: string;
    startAt: number;
    endAt: number;
    place?: string;
  }) => Promise<void>;
}

type Field = 'title' | 'date' | 'place';

/**
 * "Add to Schedule" 시트 — Figma "다캡디-V2" 2070-19124 (Bottom Sheet).
 *
 * 대화에서 읽은 값을 미리 채우고(제목 · 날짜 · 장소) 사용자가 확인해 **Add** 를 눌러야 등록된다.
 * 행을 누르면 그 자리에서 고친다. 날짜는 날 · 시 · 분 · 오전/오후를 한 칸씩 옮긴다 —
 * 날짜 선택 라이브러리를 새로 들이지 않으려고(대화에서 이미 거의 맞게 읽어 온다).
 */
export function AddToScheduleSheet({
  appointment,
  peerName,
  conversationId,
  onClose,
  initialTitle,
  onSubmit,
  heading,
  submitLabel,
  originalStartAt,
  durationMs = DEFAULT_DURATION_MS,
  onDelete,
}: AddToScheduleSheetProps) {
  // 자판이 올라와도 이 앱은 창이 줄지 않는다(`useKeyboardLift` 주석) — 이 시트가 뜨는 RN
  // `Modal` 창도 같다(안드로이드는 edge-to-edge 라 모달 창도 리사이즈되지 않고, iOS 는 원래
  // 그렇다). 그래서 제목 · 장소 칸을 열면 자판이 시트 아래쪽을 덮어 칸이 자판 뒤로 숨었다.
  // 스레드 입력창과 같은 길로 시트 바닥에 자판 높이만큼 여백을 얹어 시트째 자판 위로 올린다.
  // 자판이 닫히면 예전처럼 하단 안전영역만 남는다(`composerBottomInset`).
  const { composerBottomInset, keyboardLift } = useKeyboardLift();
  // ⚠️ 자판 높이 여백도 시트 높이에 들어간다. 그대로 최대 높이(90%)에 걸리면 작은 화면
  // (S22 ≈ 780dp · iPhone SE 667pt — 자판 260~350 + 시트 ≈ 350~400 + 날짜 경고 한 줄)에서
  // 시트가 그 높이로 잘리고, 넘친 만큼 버튼 줄(취소 · 추가)이 자판 뒤 여백 쪽으로 밀려 내려갔다.
  // 그래서 자판이 올라와 있는 동안만 제한을 "화면 높이 − 상단 안전영역" 으로 푼다 — 여백을
  // 뺀 몫이 곧 상태바 아래 ~ 자판 윗변이라 칸 · 버튼 줄이 모두 자판 위에 남는다.
  // `window` 가 아니라 `screen` 인 이유: 밀어 올림이 `screen` 기준이고(시트가 깔린 모달 창이
  // 화면 끝까지 내려간다), 안드로이드의 `window` 는 내비게이션 바만큼 짧아 그만큼 다시 모자란다.
  // 자판이 닫히면 예전 제한(90%) 그대로다.
  //
  // 그래도 화면이 더 작거나(≈640dp) 자판이 더 높으면(삼성 자판 숫자 줄 · 큰 글씨) 시트가 그
  // 제한에 걸려 잘린다. 그때 줄어드는 것은 행 묶음뿐이다 — 행을 `ScrollView` 에 넣어(아래
  // `styles.contentsScroll`) 넘친 만큼 행이 스크롤되고, 손잡이와 버튼 줄은 줄지 않아 버튼 줄이
  // 자판 여백 바로 위에 남는다. 예전에는 내용이 줄지 않아 넘친 만큼 버튼 줄이 자판 뒤로 밀렸다.
  const { top: topInset } = useSafeInsets();
  const sheetWrapStyle =
    keyboardLift > 0 ? { maxHeight: Dimensions.get('screen').height - topInset } : styles.sheetWrap;
  const scrollRef = useRef<ScrollView>(null);
  const t = useT();
  const add = useScheduleStore((s) => s.add);
  const [title, setTitle] = useState(
    () => initialTitle ?? (peerName === undefined ? '' : defaultEventTitle(peerName)),
  );
  const [when, setWhen] = useState<WallClock>(appointment.when);
  const [place, setPlace] = useState(appointment.place ?? '');
  // 개인 일정은 제목이 빈칸이라 처음부터 제목 칸을 연다.
  const [editing, setEditing] = useState<Field | null>(() =>
    initialTitle === undefined && peerName === undefined ? 'title' : null,
  );
  const [saving, setSaving] = useState(false);

  const now = useNow();
  const startAt = wallClockToEpoch(when);
  // 지난 일정을 고칠 때 시각을 그대로 두면 막지 않는다(제목 · 장소만 고치는 경우).
  const inPast = startAt <= now && startAt !== originalStartAt;
  const canAdd = title.trim().length > 0 && !inPast && !saving;

  const toggle = (field: Field) => setEditing((cur) => (cur === field ? null : field));

  return (
    <BottomSheetModal onClose={onClose} sheetWrapStyle={sheetWrapStyle}>
      {({ close, pan }) => (
        <View
          style={[styles.card, { paddingBottom: composerBottomInset + keyboardLift }]}
          testID="schedule-sheet-card"
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <ScrollView
            ref={scrollRef}
            style={styles.contentsScroll}
            // 칸에 쓰는 중에도(자판이 떠 있어도) 행 · 스테퍼를 한 번에 누를 수 있게 — 예전엔 그냥
            // View 라 탭이 바로 먹었다.
            keyboardShouldPersistTaps="handled"
            bounces={false}
            // 장소는 맨 아래 행이라, 시트가 잘리면서 영역이 줄면 쓰던 칸이 영역 아래로 빠진다.
            // 영역 크기가 바뀔 때 장소를 쓰는 중이면 끝까지 내려 칸을 다시 보인다(제목은 맨 위
            // 행이라 그대로 보인다).
            onLayout={() => {
              if (editing === 'place') scrollRef.current?.scrollToEnd({ animated: false });
            }}
            testID="schedule-sheet-contents"
          >
            <View style={styles.contents}>
              <Text style={styles.title}>{heading ?? 'Add to Schedule'}</Text>

              <View style={styles.rows}>
                <FieldRow
                  icon={<RowIcon name="calendarEvent" />}
                  label={t('Title', '제목')}
                  value={title || t('Enter a title', '제목을 입력해 주세요')}
                  muted={!title}
                  open={editing === 'title'}
                  onPress={() => toggle('title')}
                  testID="schedule-sheet-title"
                >
                  <TextInput
                    value={title}
                    onChangeText={setTitle}
                    autoFocus
                    maxLength={40}
                    style={styles.input}
                    cursorColor={redesignColors.lime}
                    selectionColor={redesignColors.lime}
                    onSubmitEditing={() => setEditing(null)}
                    testID="schedule-sheet-title-input"
                  />
                </FieldRow>

                <FieldRow
                  icon={<RowIcon name="clockOutline" />}
                  label={t('Date', '날짜')}
                  stepper
                  value={formatSheetDate(when)}
                  open={editing === 'date'}
                  onPress={() => toggle('date')}
                  warn={
                    inPast
                      ? t('This time has already passed', '이미 지난 시간이에요')
                      : appointment.hasExplicitDate === false && appointment.meridiemGuessed
                        ? t('Check the date and AM/PM', '날짜와 AM/PM 을 확인해 주세요')
                        : appointment.hasExplicitDate === false
                          ? t('Check the date', '날짜를 확인해 주세요')
                          : appointment.meridiemGuessed
                            ? t('Check AM/PM', 'AM/PM 을 확인해 주세요')
                            : undefined
                  }
                  testID="schedule-sheet-date"
                >
                  <DateStepper value={when} onChange={setWhen} />
                </FieldRow>

                <FieldRow
                  icon={<RowIcon name="mapPin" />}
                  label={t('Place', '장소')}
                  value={place || t('Add place', '장소 추가')}
                  muted={!place}
                  open={editing === 'place'}
                  onPress={() => toggle('place')}
                  testID="schedule-sheet-place"
                >
                  <TextInput
                    value={place}
                    onChangeText={setPlace}
                    autoFocus
                    maxLength={40}
                    placeholder={t('Place', '장소')}
                    placeholderTextColor={redesignColors.onDarkMuted}
                    style={styles.input}
                    cursorColor={redesignColors.lime}
                    selectionColor={redesignColors.lime}
                    onSubmitEditing={() => setEditing(null)}
                    testID="schedule-sheet-place-input"
                  />
                </FieldRow>
              </View>
              {onDelete ? (
                <Pressable
                  onPress={onDelete}
                  accessibilityRole="button"
                  style={styles.deleteRow}
                  testID="schedule-sheet-delete"
                >
                  <Text style={styles.deleteText}>{t('Remove plan', '일정 지우기')}</Text>
                </Pressable>
              ) : null}
            </View>
          </ScrollView>

          <View style={styles.buttons}>
            <DsSheetButton
              label={t('Cancel', '취소')}
              onPress={() => close()}
              testID="schedule-sheet-cancel"
            />
            <DsSheetButton
              label={submitLabel ?? t('Add', '추가')}
              variant="primary"
              onPress={() => {
                setSaving(true);
                const values = {
                  title: title.trim(),
                  startAt,
                  endAt: startAt + durationMs,
                  ...(place.trim() && { place: place.trim() }),
                };
                void (
                  onSubmit
                    ? onSubmit(values)
                    : add({
                        ...values,
                        ...(conversationId !== undefined && { conversationId }),
                        addedBy: 'user',
                      })
                )
                  .then(() => close())
                  .catch(() => setSaving(false));
              }}
              disabled={!canAdd}
              testID="schedule-sheet-add"
            />
          </View>
        </View>
      )}
    </BottomSheetModal>
  );
}

/** Figma 의 행 아이콘 — lucide 와 같은 모양 · 20 · Neutral 300 · 선 2. */
function RowIcon({ name }: { name: 'calendarEvent' | 'clockOutline' | 'mapPin' }) {
  return <LucideIcon name={name} size={20} color={figmaNeutral.n300} strokeWidth={2} />;
}

function FieldRow({
  icon,
  label,
  value,
  open,
  onPress,
  muted = false,
  stepper = false,
  warn,
  children,
  testID,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  open: boolean;
  onPress: () => void;
  muted?: boolean;
  /** 펼친 편집기를 행 **아래**에 두는가(날짜 스테퍼). 아니면 값 자리에 들어간다. */
  stepper?: boolean;
  warn?: string;
  children: React.ReactNode;
  testID: string;
}) {
  return (
    <View style={styles.field}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label} ${value}`}
        style={styles.fieldRow}
        testID={testID}
      >
        <View style={styles.fieldIcon}>{icon}</View>
        <View style={styles.fieldText}>
          <Text style={styles.fieldLabel}>{label}</Text>
          {open && !stepper ? null : (
            <Text style={[styles.fieldValue, muted && styles.fieldValueMuted]} numberOfLines={1}>
              {value}
            </Text>
          )}
          {open && !stepper ? children : null}
          {warn ? <Text style={styles.warn}>{warn}</Text> : null}
        </View>
        <View style={open ? styles.chevronOpen : undefined}>
          <LucideIcon name="chevronRight" size={20} color={figmaNeutral.n400} strokeWidth={2} />
        </View>
      </Pressable>
      {open && stepper ? children : null}
    </View>
  );
}

const MINUTE_STEP = 10;

/**
 * 분 ◀ ▶ 한 번에 옮길 분 — 눈금(`MINUTE_STEP` 의 배수)에 맞춘다. 처음 값이 3:25 처럼 눈금 밖이면 ▶ 는 3:30,
 * ◀ 는 3:20 으로 간다(예전에는 10분씩 더해 3:35 · 3:15 … 로 돌아 정각에 닿지 못했다).
 */
export function minuteShift(minute: number, dir: 1 | -1): number {
  const off = minute % MINUTE_STEP;
  if (off === 0) return dir * MINUTE_STEP;
  return dir > 0 ? MINUTE_STEP - off : -off;
}

/** 날 · 시 · 분 · 오전/오후를 한 칸씩 — 칸마다 ◀ ▶. */
function DateStepper({ value, onChange }: { value: WallClock; onChange: (c: WallClock) => void }) {
  const t = useT();
  const shift = (minutes: number) =>
    onChange(
      wallClockOf(
        new Date(value.year, value.month - 1, value.day, value.hour, value.minute + minutes),
      ),
    );
  return (
    <View style={styles.stepper}>
      <Step
        label={t('Day', '날짜')}
        onMinus={() => shift(-24 * 60)}
        onPlus={() => shift(24 * 60)}
      />
      <Step label={t('Hour', '시')} onMinus={() => shift(-60)} onPlus={() => shift(60)} />
      <Step
        label={t('Min', '분')}
        onMinus={() => shift(minuteShift(value.minute, -1))}
        onPlus={() => shift(minuteShift(value.minute, 1))}
      />
      <Pressable
        onPress={() => onChange(flipMeridiem(value))}
        accessibilityRole="button"
        accessibilityLabel={t('Switch AM/PM', '오전 오후 바꾸기')}
        style={styles.meridiem}
        testID="schedule-sheet-meridiem"
      >
        <Text style={[styles.meridiemText, value.hour < 12 && styles.meridiemOn]}>AM</Text>
        <Text style={[styles.meridiemText, value.hour >= 12 && styles.meridiemOn]}>PM</Text>
      </Pressable>
    </View>
  );
}

function Step({
  label,
  onMinus,
  onPlus,
}: {
  label: string;
  onMinus: () => void;
  onPlus: () => void;
}) {
  const t = useT();
  return (
    <View style={styles.step}>
      <Pressable
        onPress={onMinus}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t(`${label} earlier`, `${label} 앞으로`)}
      >
        <UiIcon name="chevronLeft" size={18} color={figmaNeutral.n300} />
      </Pressable>
      <Text style={styles.stepLabel}>{label}</Text>
      <Pressable
        onPress={onPlus}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t(`${label} later`, `${label} 뒤로`)}
      >
        <LucideIcon name="chevronRight" size={18} color={figmaNeutral.n300} />
      </Pressable>
    </View>
  );
}

/**
 * Figma 2070-19124 값 — 프레임이 실제 화면의 0.855 배라 나눠서 옮겼다.
 * 시트: Neutral 700 · 위 모서리 12 · 손잡이 48×4 Neutral 400 · 위 12.
 * 내용: 안쪽 17 · 제목과 행 사이 24 · 제목 Michroma 19.
 * 행: Neutral 600 · 모서리 4 · 안쪽 17 × 12 · 행 사이 10 · 아이콘 20 · 아이콘과 글 10 ·
 *     라벨 SemiBold 12 Neutral 300 · 값 Medium 14 Neutral 200 · 화살표 20 Neutral 400.
 * 버튼 줄: 안쪽 20 × 16 · 사이 12 · 버튼은 `DsSheetButton`(Figma 2419:6972 — 위아래 14 · SB 18).
 */
const styles = StyleSheet.create({
  sheetWrap: { maxHeight: '90%' },
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975).
  card: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
    flexShrink: 1,
  },
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 4 },
  handle: dsSheet.handle,
  // 행 묶음만 줄어들 수 있게 한다(위 `sheetWrapStyle` 주석). `flexGrow: 0` 이라 시트가 잘리지
  // 않으면 내용 높이 그대로 — 예전 모양과 같다. 손잡이 · 버튼 줄은 기본값(줄지 않음)이다.
  contentsScroll: { flexGrow: 0, flexShrink: 1 },
  contents: { padding: 17, gap: 24 },
  title: {
    color: redesignColors.onDarkPrimary,
    fontSize: 19,
    lineHeight: 19 * 1.4,
    fontFamily: fontFamily.display,
  },
  rows: { gap: 10 },
  field: { backgroundColor: figmaNeutral.n600, borderRadius: 8 },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 17,
    paddingVertical: 12,
    gap: 10,
  },
  fieldIcon: { width: 20, alignItems: 'center' },
  fieldText: { flex: 1 },
  fieldLabel: {
    color: figmaNeutral.n300,
    fontSize: 12,
    lineHeight: 12 * 1.4,
    letterSpacing: -0.24,
    fontFamily: fontFamily.semibold,
  },
  fieldValue: {
    color: figmaNeutral.n200,
    fontSize: 14,
    lineHeight: 14 * 1.4,
    fontFamily: fontFamily.medium,
  },
  fieldValueMuted: { color: figmaNeutral.n400 },
  warn: { color: '#F05B62', fontSize: 12, fontFamily: fontFamily.medium, marginTop: 2 },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  input: {
    color: figmaNeutral.n200,
    fontSize: 14,
    lineHeight: 14 * 1.4,
    fontFamily: fontFamily.medium,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 17,
    paddingBottom: 12,
    gap: 8,
  },
  step: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stepLabel: {
    color: figmaNeutral.n200,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    minWidth: 26,
    textAlign: 'center',
  },
  meridiem: {
    flexDirection: 'row',
    borderRadius: 4,
    backgroundColor: figmaNeutral.n700,
    overflow: 'hidden',
  },
  meridiemText: {
    color: figmaNeutral.n400,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  meridiemOn: { color: figmaNeutral.n800, backgroundColor: redesignColors.lime },
  buttons: { flexDirection: 'row', gap: 12, paddingHorizontal: 20, paddingVertical: 16 },
  deleteRow: { alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 16, marginTop: 4 },
  // 지우기는 날짜 경고와 같은 빨강(위 `warn`).
  deleteText: { fontFamily: fontFamily.medium, fontSize: 14, color: '#F05B62' },
});
