import { useLanguageStore } from '@/features/i18n/language-store';

import { parseTimestampMillis } from './chat-room-model';

/**
 * Date-separator logic for the message list (legacy ChatRoomScreen ItemDateDivider
 * + the by-date grouping in `itemsIndexed`). A centered divider is shown before the
 * first message of each calendar day. Pure + unit-tested (RNTL #16).
 *
 * The label is built manually (no Intl) so it renders identically on Hermes —
 * which ships without full-ICU Korean weekday data by default.
 */
/**
 * 2026-08 목업(`채팅 화면`)의 날짜 구분선은 영어 긴 형식이다: `Tuesday, August 4, 2026`.
 * 채팅 목록 행의 날짜(`AUG 22, 2026`)와 같은 축이고, 리디자인 화면들의 영어 카피 규칙을
 * 따른다(친구 탭 · 프로필 · 검색 화면과 같은 결정).
 *
 * ⚠️ `Intl` 을 쓰지 않고 표를 직접 든다. Hermes 는 기본 빌드에 full-ICU 가 없어서
 * 기기마다 요일·월 이름이 달라지거나 아예 빈 문자열이 나온다.
 */
const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const MONTHS = [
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
] as const;

/**
 * 라이브 스레드(일반/비밀 · 1:1/그룹)의 메시지는 시각을 **epoch millis 숫자**로 든다
 * (`NormalMessage.timestamp`). 레거시 스레드는 ISO 문자열이다. 두 축을 다 받아서
 * 구분선 규칙이 화면마다 갈리지 않게 한다.
 */
export type MessageTimestamp = string | number | null | undefined;

function toMillis(ts: MessageTimestamp): number | null {
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
  return parseTimestampMillis(ts);
}

/** Local Y-M-D key for day-boundary detection, or null when the message has no ts. */
export function messageDateKey(ts: MessageTimestamp): string | null {
  const millis = toMillis(ts);
  if (millis === null) return null;
  const d = new Date(millis);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

/**
 * 가운데 구분선 문구 — 목업 형식 `EEEE, MMMM d, yyyy` (예: "Tuesday, August 4, 2026").
 * 표시 언어가 한국어면 `2026년 8월 4일 화요일`.
 */
export function dateDividerLabel(ts: string | number): string {
  const d = new Date(toMillis(ts) ?? 0);
  if (useLanguageStore.getState().language === 'ko') {
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS_KO[d.getDay()]}요일`;
  }
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/**
 * Whether to render a date divider above this message. Legacy shows one before the
 * first message of each calendar day (the very first message included). A message
 * with no timestamp (optimistic, not yet acked) gets none.
 */
export function shouldShowDateDivider(
  currentTs: MessageTimestamp,
  previousTs: MessageTimestamp,
): boolean {
  const currentKey = messageDateKey(currentTs);
  if (currentKey === null) return false;
  return currentKey !== messageDateKey(previousTs);
}
