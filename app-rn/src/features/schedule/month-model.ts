import type { ScheduleEvent } from './schedule-model';

/**
 * 캘린더 탭 계산 — 화면 없이 테스트한다. 날짜는 모두 기기 시간대 기준이다.
 *
 * 월 격자는 일요일 시작이고, 앞뒤 달 날짜로 주를 채운다(5~6줄). 일정은 시작 · 끝이 걸친 날 모두에
 * 점을 찍는다(끝 시각은 그 순간을 포함하지 않는다 — 자정에 끝나면 다음 날에는 없다).
 */

export interface YearMonth {
  year: number;
  /** 1–12. */
  month: number;
}

export interface MonthCell {
  /** `YYYY-MM-DD`. */
  key: string;
  year: number;
  month: number;
  day: number;
  /** 보고 있는 달의 날인가(앞뒤 달 칸은 흐리게). */
  inMonth: boolean;
}

/** 한 일정이 점을 찍는 날 수의 상한 — 잘못 들어간 끝 시각으로 수천 날을 돌지 않게. */
const MAX_SPAN_DAYS = 62;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function dayKeyOf(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function dayKeyAt(epochMs: number): string {
  const d = new Date(epochMs);
  return dayKeyOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function monthOf(epochMs: number): YearMonth {
  const d = new Date(epochMs);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

export function addMonths(ym: YearMonth, delta: number): YearMonth {
  const d = new Date(ym.year, ym.month - 1 + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

/** `YYYY-MM-DD` → 그날 0시(기기 시간대). */
export function startOfDayKey(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

export function monthGrid(ym: YearMonth): MonthCell[] {
  const first = new Date(ym.year, ym.month - 1, 1);
  const daysInMonth = new Date(ym.year, ym.month, 0).getDate();
  const lead = first.getDay();
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const cells: MonthCell[] = [];
  for (let i = 0; i < total; i++) {
    const d = new Date(ym.year, ym.month - 1, 1 - lead + i);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    cells.push({
      key: dayKeyOf(year, month, day),
      year,
      month,
      day,
      inMonth: month === ym.month && year === ym.year,
    });
  }
  return cells;
}

/** 달력 칸을 일요일부터 7칸씩 끊는다. */
export function monthWeeks(cells: readonly MonthCell[]): MonthCell[][] {
  const weeks: MonthCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** 일정이 걸친 날들(`YYYY-MM-DD`). 끝이 시작보다 이르면 시작한 날 하나. */
export function daysOf(event: Pick<ScheduleEvent, 'startAt' | 'endAt'>): string[] {
  const start = new Date(event.startAt);
  const keys: string[] = [];
  for (let i = 0; i < MAX_SPAN_DAYS; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (i > 0 && day.getTime() >= event.endAt) break;
    keys.push(dayKeyOf(day.getFullYear(), day.getMonth() + 1, day.getDate()));
  }
  return keys;
}

/** 날짜 → 그날 걸친 일정(시작 순). */
export function eventsByDay(events: readonly ScheduleEvent[]): Map<string, ScheduleEvent[]> {
  const map = new Map<string, ScheduleEvent[]>();
  for (const e of [...events].sort((a, b) => a.startAt - b.startAt)) {
    for (const key of daysOf(e)) {
      const list = map.get(key);
      if (list) list.push(e);
      else map.set(key, [e]);
    }
  }
  return map;
}
