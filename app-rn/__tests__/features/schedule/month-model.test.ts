import {
  addMonths,
  dayKeyAt,
  daysOf,
  eventsByDay,
  monthGrid,
  monthWeeks,
  startOfDayKey,
} from '@/features/schedule/month-model';
import type { ScheduleEvent } from '@/features/schedule/schedule-model';

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

function ev(id: string, startAt: number, endAt: number, addedBy?: 'lime' | 'user'): ScheduleEvent {
  return {
    id,
    title: id,
    startAt,
    endAt,
    conversationId: 'c',
    createdAt: 0,
    ...(addedBy && { addedBy }),
  };
}

describe('월 격자', () => {
  it('2026년 12월은 화요일 시작 — 앞에 11/29 · 11/30, 뒤를 1/2 까지 채워 5줄', () => {
    const cells = monthGrid({ year: 2026, month: 12 });
    expect(cells).toHaveLength(35);
    expect(cells.slice(0, 3).map((c) => [c.key, c.inMonth])).toEqual([
      ['2026-11-29', false],
      ['2026-11-30', false],
      ['2026-12-01', true],
    ]);
    expect(cells.at(-1)).toMatchObject({ key: '2027-01-02', inMonth: false });
  });

  it('6줄 달 · 딱 4줄 달', () => {
    expect(monthGrid({ year: 2026, month: 8 })).toHaveLength(42); // 토요일 시작 31일
    expect(monthGrid({ year: 2026, month: 2 })).toHaveLength(28); // 일요일 시작 28일
  });

  it('달 넘기기 · 날짜 키', () => {
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(dayKeyAt(at(2026, 12, 5, 18))).toBe('2026-12-05');
    expect(startOfDayKey('2026-12-05')).toBe(at(2026, 12, 5));
  });
});

describe('날짜별 일정', () => {
  it('걸친 날 모두 — 자정에 끝나면 다음 날은 빼고, 끝이 시작보다 이르면 하루', () => {
    expect(daysOf(ev('a', at(2026, 12, 5, 22), at(2026, 12, 6, 1)))).toEqual([
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(daysOf(ev('b', at(2026, 12, 5, 22), at(2026, 12, 6, 0)))).toEqual(['2026-12-05']);
    expect(daysOf(ev('c', at(2026, 12, 5, 22), at(2026, 12, 5, 21)))).toEqual(['2026-12-05']);
  });

  it('잘못 들어간 끝 시각으로 끝없이 돌지 않는다', () => {
    expect(daysOf(ev('d', at(2026, 1, 1), at(2036, 1, 1))).length).toBe(62);
  });

  it('하루 안에서는 시작 순', () => {
    const map = eventsByDay([
      ev('late', at(2026, 12, 5, 18), at(2026, 12, 5, 19), 'lime'),
      ev('early', at(2026, 12, 5, 9), at(2026, 12, 5, 10)),
    ]);
    expect(map.get('2026-12-05')?.map((e) => e.id)).toEqual(['early', 'late']);
    expect(map.has('2026-12-06')).toBe(false);
  });
});

describe('monthWeeks', () => {
  it('2026년 11월은 7일이 토요일 칸에 온다', () => {
    const weeks = monthWeeks(monthGrid({ year: 2026, month: 11 }));
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]?.map((cell) => cell.day)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(weeks[1]?.[6]?.day).toBe(14);
    expect(weeks[4]?.map((cell) => cell.day)).toEqual([29, 30, 1, 2, 3, 4, 5]);
  });
});
