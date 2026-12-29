import { useLanguageStore } from '@/features/i18n/language-store';

import { wallClockOf, type WallClock } from './appointment-parser';

/**
 * 일정 화면 표기 — 2026-10-22 일정 등록 목업의 글자 그대로.
 *
 *   시트 Date 행: "10월 17일 (토) PM 2:00" · 영어 "Sat, Oct 17 · 2:00 PM"
 *   겹침 카드:    "You have a appointment tomorrow from 3–4 PM."
 */

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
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

function weekdayIndex(c: WallClock): number {
  return new Date(Date.UTC(c.year, c.month - 1, c.day)).getUTCDay();
}

function weekdayOf(c: WallClock): string {
  return WEEKDAYS[weekdayIndex(c)];
}

function clock12(c: WallClock): { h: number; mm: string; ampm: 'AM' | 'PM' } {
  return {
    h: c.hour % 12 === 0 ? 12 : c.hour % 12,
    mm: String(c.minute).padStart(2, '0'),
    ampm: c.hour < 12 ? 'AM' : 'PM',
  };
}

/**
 * "10월 17일 (토) PM 2:00" · 영어 "Sat, Oct 17 · 2:00 PM". 부르는 순간의 표시 언어로
 * 고른다(`formatClockTime` 과 같은 방식) — 부르는 화면이 `useT` 로 언어 변경에 다시 그려진다.
 */
export function formatSheetDate(c: WallClock): string {
  const { h, mm, ampm } = clock12(c);
  if (useLanguageStore.getState().language === 'ko') {
    return `${c.month}월 ${c.day}일 (${weekdayOf(c)}) ${ampm} ${h}:${mm}`;
  }
  return `${WEEKDAYS_EN[weekdayIndex(c)]}, ${MONTHS_EN[c.month - 1]} ${c.day} · ${h}:${mm} ${ampm}`;
}

/** "3" · "3:30" — 정각이면 분을 뺀다. */
function shortTime(c: WallClock): string {
  const { h, mm } = clock12(c);
  return c.minute === 0 ? `${h}` : `${h}:${mm}`;
}

function sameDay(a: WallClock, b: WallClock): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/** "today" · "tomorrow" · "on Oct 25" — 겹침 카드에서 그 일정이 언제인가. */
function relativeDay(target: WallClock, now: WallClock): string {
  if (sameDay(target, now)) return 'today';
  const tomorrow = wallClockOf(new Date(now.year, now.month - 1, now.day + 1));
  if (sameDay(target, tomorrow)) return 'tomorrow';
  const month = new Date(Date.UTC(target.year, target.month - 1, 1)).toLocaleString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });
  return `on ${month} ${target.day}`;
}

/** "tomorrow from 3–4 PM" — 오전/오후가 갈리면 둘 다 붙인다("11 AM–12 PM"). */
export function formatOverlapRange(startAt: number, endAt: number, now: number): string {
  const s = wallClockOf(new Date(startAt));
  const e = wallClockOf(new Date(endAt));
  const day = relativeDay(s, wallClockOf(new Date(now)));
  const sa = clock12(s).ampm;
  const ea = clock12(e).ampm;
  const range =
    sa === ea
      ? `${shortTime(s)}–${shortTime(e)} ${ea}`
      : `${shortTime(s)} ${sa}–${shortTime(e)} ${ea}`;
  return `${day} from ${range}`;
}

/** 한국어 시각 — "3시" · "3시 30분". */
function koTime(c: WallClock): string {
  const { h, mm } = clock12(c);
  return c.minute === 0 ? `${h}시` : `${h}시 ${mm}분`;
}

/** "오늘" · "내일" · "10월 25일". */
function relativeDayKo(target: WallClock, now: WallClock): string {
  if (sameDay(target, now)) return '오늘';
  const tomorrow = wallClockOf(new Date(now.year, now.month - 1, now.day + 1));
  if (sameDay(target, tomorrow)) return '내일';
  return `${target.month}월 ${target.day}일`;
}

/** `formatOverlapRange` 의 한국어판 — "내일 오후 3시–4시" · "오늘 오전 11시–오후 12시". */
export function formatOverlapRangeKo(startAt: number, endAt: number, now: number): string {
  const s = wallClockOf(new Date(startAt));
  const e = wallClockOf(new Date(endAt));
  const day = relativeDayKo(s, wallClockOf(new Date(now)));
  const sa = s.hour < 12 ? '오전' : '오후';
  const ea = e.hour < 12 ? '오전' : '오후';
  const range =
    sa === ea ? `${sa} ${koTime(s)}–${koTime(e)}` : `${sa} ${koTime(s)}–${ea} ${koTime(e)}`;
  return `${day} ${range}`;
}
