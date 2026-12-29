import { useLanguageStore } from '@/features/i18n/language-store';
import { formatOverlapRange, formatSheetDate } from '@/features/schedule/schedule-format';
import {
  DEFAULT_DURATION_MS,
  defaultEventTitle,
  isRegistered,
  overlappingEvent,
  upcomingEvents,
  widgetEvents,
  type ScheduleEvent,
} from '@/features/schedule/schedule-model';

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 9, 22, 10, 0).getTime();

function event(id: string, startAt: number, extra: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return {
    id,
    title: id,
    startAt,
    endAt: startAt + DEFAULT_DURATION_MS,
    conversationId: 'alice',
    createdAt: 0,
    ...extra,
  };
}

describe('defaultEventTitle — 목업 "김민지와의 약속"', () => {
  it('영어로 쓰는 중이면 "Appointment with …"', () => {
    expect(defaultEventTitle('Tom')).toBe('Appointment with Tom');
    expect(defaultEventTitle('김민지')).toBe('Appointment with 김민지');
    expect(defaultEventTitle('  ')).toBe('Appointment');
  });

  it('받침에 따라 와/과', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(defaultEventTitle('김민지')).toBe('김민지와의 약속');
    expect(defaultEventTitle('지훈')).toBe('지훈과의 약속');
    expect(defaultEventTitle('Tom')).toBe('Tom와의 약속');
    expect(defaultEventTitle('  ')).toBe('약속');
  });
});

describe('overlappingEvent — 보내기 전 겹침', () => {
  const events = [event('meet', NOW + 5 * HOUR), event('lunch', NOW + 2 * HOUR)];

  it('한 시간짜리 새 약속이 걸치면 겹친다', () => {
    expect(overlappingEvent(events, NOW + 5.5 * HOUR)?.id).toBe('meet');
    expect(overlappingEvent(events, NOW + 4.5 * HOUR)?.id).toBe('meet');
  });

  it('끝과 시작이 맞닿으면 겹치지 않는다', () => {
    expect(overlappingEvent(events, NOW + 6 * HOUR)).toBeNull();
    expect(overlappingEvent(events, NOW + 4 * HOUR)).toBeNull();
  });

  it('여럿이면 이른 것', () => {
    expect(overlappingEvent(events, NOW + 2 * HOUR, NOW + 6 * HOUR)?.id).toBe('lunch');
  });
});

describe('upcomingEvents · widgetEvents · isRegistered', () => {
  it('끝났고 30분이 지난 일정은 뺀다 · 가까운 순', () => {
    const list = upcomingEvents(
      [
        event('later', NOW + 3 * HOUR),
        event('done', NOW - 2 * HOUR),
        event('now', NOW - 0.2 * HOUR),
      ],
      NOW,
    ).map((e) => e.id);
    expect(list).toEqual(['now', 'later']);
  });

  it('위젯에는 일주일 안 · 다섯 개까지 · 제목 시각 장소만', () => {
    const many = Array.from({ length: 7 }, (_, i) => event(`e${i}`, NOW + (i + 1) * HOUR));
    const far = event('far', NOW + 8 * 24 * HOUR);
    const out = widgetEvents(
      [...many, far, event('p', NOW + 0.5 * HOUR, { place: '강남역' })],
      NOW,
    );
    expect(out.map((e) => e.id)).toEqual(['p', 'e0', 'e1', 'e2', 'e3']);
    expect(Object.keys(out[0]).sort()).toEqual(['endAt', 'id', 'place', 'startAt', 'title']);
    expect(Object.keys(out[1]).sort()).toEqual(['endAt', 'id', 'startAt', 'title']);
  });

  it('위젯 일정에 등록한 대화의 이름을 "함께하는 사람" 으로 붙인다', () => {
    const out = widgetEvents([event('a', NOW + HOUR)], NOW, (id) =>
      id === 'alice' ? '김민지' : undefined,
    );
    expect(out[0]?.with).toBe('김민지');
    const unknown = widgetEvents([event('a', NOW + HOUR)], NOW, () => undefined);
    expect(unknown[0]).not.toHaveProperty('with');
  });

  it('같은 방 · 같은 시각이면 등록됨', () => {
    const list = [event('a', NOW + HOUR)];
    expect(isRegistered(list, 'alice', NOW + HOUR)).toBe(true);
    expect(isRegistered(list, 'bob', NOW + HOUR)).toBe(false);
  });
});

describe('표기 — 목업 글자 그대로', () => {
  it('시트 Date 행 — 영어', () => {
    expect(formatSheetDate({ year: 2026, month: 10, day: 17, hour: 14, minute: 0 })).toBe(
      'Sat, Oct 17 · 2:00 PM',
    );
    expect(formatSheetDate({ year: 2026, month: 1, day: 4, hour: 0, minute: 5 })).toBe(
      'Sun, Jan 4 · 12:05 AM',
    );
  });

  it('시트 Date 행 — 한국어', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(formatSheetDate({ year: 2026, month: 10, day: 17, hour: 14, minute: 0 })).toBe(
      '10월 17일 (토) PM 2:00',
    );
  });

  it('겹침 카드 "tomorrow from 3–4 PM"', () => {
    const start = new Date(2026, 9, 23, 15, 0).getTime();
    expect(formatOverlapRange(start, start + HOUR, NOW)).toBe('tomorrow from 3–4 PM');
    const late = new Date(2026, 9, 22, 11, 30).getTime();
    expect(formatOverlapRange(late, late + HOUR, NOW)).toBe('today from 11:30 AM–12:30 PM');
    const far = new Date(2026, 9, 25, 9, 0).getTime();
    expect(formatOverlapRange(far, far + HOUR, NOW)).toBe('on Oct 25 from 9–10 AM');
  });
});
