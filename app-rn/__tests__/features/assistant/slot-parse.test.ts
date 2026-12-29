import { checkConflict, type ScheduledLike } from '@/features/assistant/executor/conflict';
import { norm } from '@/features/assistant/executor/normalize';
import {
  parseDateText,
  parseTimeText,
  resolveSlots,
} from '@/features/assistant/executor/slot-parse';
import type { PlanItem } from '@/features/assistant/memory/room-memory';
import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

/** 기준: 2026-12-01(화) 20:16 — 데모 대화의 ‘토요일 저녁 6시 어때?’ 가 나온 시각. 시간대와 무관하게 벽시계로 비교한다. */
const TUE = wallClockToEpoch({ year: 2026, month: 12, day: 1, hour: 20, minute: 16 });
const at = (month: number, day: number, hour: number, minute = 0) =>
  wallClockToEpoch({ year: 2026, month, day, hour, minute });
const tsOf = () => TUE;

const plan = (slots: Partial<Pick<PlanItem, 'd' | 'h' | 'l'>>): PlanItem => ({
  id: 1,
  status: 'agreed',
  ts: TUE,
  ...slots,
});

describe('resolveSlots', () => {
  it('요일 · 저녁 시각 · 장소', () => {
    const r = resolveSlots(
      plan({ d: { v: '토요일', m: 4 }, h: { v: '저녁 6시', m: 4 }, l: { v: '을지로 3가', m: 5 } }),
      tsOf,
    );
    expect(r.startAt).toBe(at(12, 5, 18));
    expect(r.endAt).toBe(at(12, 5, 19));
    expect(r.place).toBe('을지로 3가');
    expect(r.missing).toEqual([]);
    expect(r.meridiemGuessed).toBe(false);
  });

  it('상대 날짜의 기준은 그 글자가 나온 메시지 시각이다', () => {
    const older = at(11, 28, 10); // 토요일
    const r = resolveSlots(plan({ d: { v: '내일', m: 1 }, h: { v: '3시', m: 2 } }), (m) =>
      m === 1 ? older : TUE,
    );
    expect(r.startAt).toBe(at(11, 29, 15));
    expect(r.meridiemGuessed).toBe(true);
  });

  it('한글 숫자 시각 — 낼 두 시 반', () => {
    const r = resolveSlots(plan({ d: { v: '낼', m: 1 }, h: { v: '두 시 반', m: 1 } }), tsOf);
    expect(r.startAt).toBe(at(12, 2, 14, 30));
  });

  it('한 칸에 날짜 · 시각이 같이 들어와도 읽는다', () => {
    const r = resolveSlots(plan({ d: { v: '토요일 저녁 6시', m: 4 } }), tsOf);
    expect(r.startAt).toBe(at(12, 5, 18));
  });

  it('읽지 못한 값은 짐작하지 않는다', () => {
    const noTime = resolveSlots(plan({ d: { v: '토요일', m: 4 }, h: { v: '저녁', m: 4 } }), tsOf);
    expect(noTime.startAt).toBeNull();
    expect(noTime.missing).toEqual(['time']);
    expect(noTime.date).toEqual({ year: 2026, month: 12, day: 5, hour: 0, minute: 0 });

    const nothing = resolveSlots(plan({}), tsOf);
    expect(nothing.missing).toEqual(['date', 'time']);
    expect(nothing.place).toBeNull();
    expect(nothing.guessAt).toBeNull();
  });

  it('시각만 있고 날짜가 없으면 startAt 은 비우고 guessAt 에 그 말을 한 날의 그 시각을 둔다(사용자 제보 11/15)', () => {
    // 오후 2:24 에 ‘3시에 보실?’ → 같은 날 15:00 (오전/오후 짐작)
    const afternoon = at(11, 15, 14, 24);
    const r = resolveSlots(
      plan({ h: { v: '3시', m: 2 }, l: { v: '용산역', m: 1 } }),
      () => afternoon,
    );
    expect(r.startAt).toBeNull();
    expect(r.missing).toEqual(['date']);
    expect(r.guessAt).toBe(at(11, 15, 15));
    expect(r.meridiemGuessed).toBe(true);
    // 띄어 쓴 모델 값(‘3 시’)도 같은 시각
    expect(resolveSlots(plan({ h: { v: '3 시', m: 2 } }), () => afternoon).guessAt).toBe(
      at(11, 15, 15),
    );
  });

  it('그 시각이 이미 지났으면 guessAt 은 다음 날', () => {
    const r = resolveSlots(plan({ h: { v: '3시', m: 2 } }), tsOf); // 화 20:16 → 수 15:00
    expect(r.guessAt).toBe(at(12, 2, 15));
  });

  it('날짜가 있으면 guessAt 은 쓰지 않는다', () => {
    const r = resolveSlots(plan({ d: { v: '토요일', m: 4 }, h: { v: '저녁 6시', m: 4 } }), tsOf);
    expect(r.guessAt).toBeNull();
  });
});

describe('resolveSlots — codex 리뷰(2026-10-30)에서 찾은 꼴', () => {
  it('콜론 시각의 오전/오후', () => {
    const r = resolveSlots(plan({ d: { v: '내일', m: 1 }, h: { v: '오후 3:00', m: 1 } }), tsOf);
    expect(r.startAt).toBe(at(12, 2, 15));
    expect(r.meridiemGuessed).toBe(false);
  });

  it('해 · 달 표현', () => {
    expect(
      resolveSlots(plan({ d: { v: '다음 달 3일', m: 1 }, h: { v: '2시', m: 1 } }), tsOf).date,
    ).toEqual({
      year: 2027,
      month: 1,
      day: 3,
      hour: 0,
      minute: 0,
    });
    expect(resolveSlots(plan({ d: { v: '2028년 1월 3일', m: 1 } }), tsOf).date?.year).toBe(2028);
    expect(resolveSlots(plan({ d: { v: '이번 달 20일', m: 1 } }), tsOf).date?.day).toBe(20);
    // 풀 수 없는 해 · 달 말은 짐작하지 않는다.
    expect(
      resolveSlots(plan({ d: { v: '다다음 달 3일', m: 1 }, h: { v: '2시', m: 1 } }), tsOf).missing,
    ).toEqual(['date']);
  });

  it('24시 · 자정 · 밤 12시는 다음 날 0시', () => {
    for (const h of ['24시', '자정', '밤 12시']) {
      expect(
        resolveSlots(plan({ d: { v: '12월 5일', m: 1 }, h: { v: h, m: 1 } }), tsOf).startAt,
      ).toBe(at(12, 6, 0));
    }
  });

  it('두 칸 중 오전/오후가 분명한 쪽을 쓴다', () => {
    expect(
      resolveSlots(plan({ d: { v: '토요일 오전 6시', m: 4 }, h: { v: '6시', m: 4 } }), tsOf)
        .startAt,
    ).toBe(at(12, 5, 6));
    expect(
      resolveSlots(plan({ d: { v: '토요일 저녁 6시', m: 4 }, h: { v: '저녁', m: 4 } }), tsOf)
        .startAt,
    ).toBe(at(12, 5, 18));
  });
});

describe('parseTimeText — [시, 분, 짐작, 다음 날]', () => {
  it.each<[string, [number, number, boolean, number] | null]>([
    ['두 시', [14, 0, true, 0]],
    ['열두시', [12, 0, false, 0]],
    ['열한 시 반', [11, 30, true, 0]],
    ['오후 네 시', [16, 0, false, 0]],
    ['오후두시', [14, 0, false, 0]],
    ['세시쯤', [15, 0, true, 0]],
    ['한 시까지', [13, 0, true, 0]],
    ['네시예요', [16, 0, true, 0]],
    ['두시야', [14, 0, true, 0]],
    ['다섯 시라고', [17, 0, true, 0]],
    ['오후 두 시만 가능해', [14, 0, false, 0]],
    ['한 시장', null],
    ['두 시작', null],
    ['세 시간 걸려', null],
    ['맛있는 두부', null],
    ['한 시민', null],
    ['그네 시소', null],
    ['한 시야에 들어와', null],
    // 콜론 — 앞자리 0 · 13 이상은 24시간제, 아니면 ‘3시’ 와 같은 짐작.
    ['3:00', [15, 0, true, 0]],
    ['03:00', [3, 0, false, 0]],
    ['15:30', [15, 30, false, 0]],
    ['오후 3:00', [15, 0, false, 0]],
    ['123:00', null],
    ['123시', null],
    // 맨 앞에 나온 시각 하나 — 정오부터 자정까지는 정오다.
    ['정오부터 자정까지', [12, 0, false, 0]],
    ['자정 30분', [0, 30, false, 1]],
    ['정오 12시 30분', [12, 30, false, 0]],
    ['24시', [0, 0, false, 1]],
    ['밤 12시', [0, 0, false, 1]],
    ['오전 12시', [0, 0, false, 0]],
    ['오후 15시', [15, 0, false, 0]],
  ])('%s', (input, out) => {
    const t = parseTimeText(input);
    expect(t && [t.hour, t.minute, t.guessed, t.carry]).toEqual(out);
  });
});

describe('parseDateText — 해 · 달 · 지난 주 말은 직접 풀거나 짐작하지 않는다', () => {
  const ref = { year: 2026, month: 12, day: 1, hour: 20, minute: 16 };
  it.each<[string, string | null]>([
    ['지난달 3일', null],
    ['저번 달 3일', null],
    ['작년 12월 3일', null],
    ['지난주 토요일', null],
    ['월말', null],
    ['3일 후', null],
    ['2일뒤', null],
    ['3 일 전', null],
    ['12월 3일 전', '2026-12-03'],
    ['다음 해 12/3', '2027-12-03'],
    ['내년 1월 3일', '2027-01-03'],
    ['올해 12/24', '2026-12-24'],
    ['12/3', '2026-12-03'],
    ['토요일', '2026-12-05'],
  ])('%s', (input, out) => {
    const d = parseDateText(input, ref);
    const key = d
      ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
      : null;
    expect(key).toBe(out);
  });

  it('정오부터 자정까지 — 다음 날로 넘기지 않는다', () => {
    expect(
      resolveSlots(plan({ d: { v: '12월 5일', m: 1 }, h: { v: '정오부터 자정까지', m: 1 } }), tsOf)
        .startAt,
    ).toBe(at(12, 5, 12));
  });
});

describe('norm — Python isspace 와 같은 공백', () => {
  it('U+0085 는 공백(지운다), U+FEFF 는 공백이 아니다(남는다)', () => {
    expect(norm('강남\u0085역')).toBe('강남역');
    expect(norm('강남' + String.fromCharCode(0xfeff) + '역')).toBe(
      '강남' + String.fromCharCode(0xfeff) + '역',
    );
    expect(norm(' 을지로 3가! ')).toBe('을지로3가');
  });
});

describe('checkConflict', () => {
  const dinner: ScheduledLike = {
    id: 'ev1',
    title: '캡디고 동창 모임',
    startAt: at(12, 5, 18),
    endAt: at(12, 5, 19),
    conversationId: 'g_capdigo',
    place: '을지로 3가',
    planKey: 'g_capdigo:1',
  };
  const meeting: ScheduledLike = {
    id: 'ev2',
    title: '캡스톤 회의',
    startAt: at(12, 3, 14),
    endAt: at(12, 3, 15),
    conversationId: 'g_team',
  };

  it('다른 방의 같은 시간 약속 — 겹침', () => {
    const r = checkConflict([dinner, meeting], {
      startAt: at(12, 5, 18),
      endAt: at(12, 5, 19),
      conversationId: 'mom',
      place: null,
      planKey: 'mom:1',
    });
    expect(r.sameEvent).toBeNull();
    expect(r.conflicts.map((e) => e.id)).toEqual(['ev1']);
  });

  it('같은 방 같은 약속 — 이미 잡혀 있음(겹침 아님)', () => {
    const r = checkConflict([dinner], {
      startAt: at(12, 5, 18),
      endAt: at(12, 5, 19),
      conversationId: 'g_capdigo',
      place: '을지로 3가',
      planKey: 'g_capdigo:1',
    });
    expect(r.sameEvent?.id).toBe('ev1');
    expect(r.conflicts).toEqual([]);
  });

  it('다른 방이라도 같은 시각 · 같은 장소면 같은 약속', () => {
    const r = checkConflict([dinner], {
      startAt: at(12, 5, 18),
      endAt: at(12, 5, 19),
      conversationId: 'jihun',
      place: '을지로3가',
      planKey: 'jihun:2',
    });
    expect(r.sameEvent?.id).toBe('ev1');
  });

  it('같은 방 같은 시각이라도 약속 번호 · 장소가 다르면 다른 약속 — 겹침으로 알린다', () => {
    const r = checkConflict([dinner], {
      startAt: at(12, 5, 18),
      endAt: at(12, 5, 19),
      conversationId: 'g_capdigo',
      place: '강남역',
      planKey: 'g_capdigo:2',
    });
    expect(r.sameEvent).toBeNull();
    expect(r.conflicts.map((e) => e.id)).toEqual(['ev1']);
  });

  it('번호를 모르는 일정은 같은 시각 · 같은 방이면 같은 약속(장소를 모를 때)', () => {
    const legacy = { ...dinner, planKey: undefined, place: undefined };
    const r = checkConflict([legacy], {
      startAt: at(12, 5, 18),
      endAt: at(12, 5, 19),
      conversationId: 'g_capdigo',
      place: null,
      planKey: 'g_capdigo:1',
    });
    expect(r.sameEvent?.id).toBe('ev1');
  });

  it('겹치지 않으면 빈 결과', () => {
    const r = checkConflict([dinner, meeting], {
      startAt: at(12, 5, 19),
      endAt: at(12, 5, 20),
      conversationId: 'mom',
      place: null,
      planKey: null,
    });
    expect(r).toEqual({ sameEvent: null, conflicts: [] });
  });
});
