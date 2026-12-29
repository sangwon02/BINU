import {
  readDate,
  wallClockOf,
  wallClockToEpoch,
  type WallClock,
} from '@/features/schedule/appointment-parser';
import { DEFAULT_DURATION_MS } from '@/features/schedule/schedule-model';

import type { PlanItem, SlotValue } from '../memory/room-memory';

/**
 * 슬롯 풀이 — 모델이 원문에서 옮긴 글자(‘토요일’, ‘저녁 6시’, ‘낼’)를 실제 시각으로 바꾼다.
 *
 * 뜻 풀이는 모델이 아니라 여기서 한다(설계 v1.8 2절 정규화). 상대 날짜의 기준은 그 글자가 나온 **메시지의 전송
 * 시각**이다 — ‘토요일’ 을 월요일에 들었으면 그 주 토요일이다. 읽지 못하거나 확실히 풀 수 없는 값은 짐작하지 않고
 * `missing` 에 남겨 카드가 고치기 시트를 열게 한다(틀린 시각을 자신 있게 넣는 것보다 낫다).
 *
 * 날짜 · 시각 읽기는 말풍선 약속 칩이 쓰던 `appointment-parser` 를 그대로 쓰고, 그 파서가 못 읽거나 잘못 읽는
 * 꼴만 여기서 먼저 처리한다: 한글 숫자 시각(‘두 시’), 콜론 시각의 오전/오후(‘오후 3:00’), 24시 · 자정 · 밤 12시의
 * 다음 날 넘김, 해 · 달 표현(‘2028년 1월 3일’, ‘다음 달 3일’).
 */

export type MissingSlot = 'date' | 'time';

export interface ResolvedSlots {
  /** 날짜와 시각을 모두 읽었을 때만 — 기기 시간대 epoch ms. */
  startAt: number | null;
  /**
   * 시각만 읽고 날짜가 없을 때 — 그 시각을 말한 메시지의 날(그 시각이 이미 지났으면 다음 날)의 그 시각. 확정 값이
   * 아니라 고치기 시트의 처음 값으로만 쓴다(‘3시에 보실?’ 에 날짜가 없어도 시트가 3시로 열린다). 그 밖에는 null.
   */
  guessAt: number | null;
  endAt: number | null;
  date: WallClock | null;
  time: { hour: number; minute: number } | null;
  /** 오전/오후를 짐작했다 — 카드가 바로 저장하지 않고 시트를 연다. */
  meridiemGuessed: boolean;
  place: string | null;
  missing: MissingSlot[];
}

const KOREAN_HOURS: Record<string, number> = {
  열두: 12,
  열한: 11,
  열: 10,
  아홉: 9,
  여덟: 8,
  일곱: 7,
  여섯: 6,
  다섯: 5,
  네: 4,
  세: 3,
  두: 2,
  한: 1,
};

/** 앞에 붙는 오전/오후 말 — 붙여 써도(‘오후두시’) 띄어 써도 된다. */
const MERIDIEM_PREFIX = '(?:(오전|오후|아침|점심|낮|저녁|밤|새벽)\\s*)?';
/** 분 — ‘반’ · ‘30분’. */
const MINUTES = '(?:\\s*(반)|\\s*(\\d{1,2})\\s*분)?';
/**
 * 한글 숫자 ‘시’ 뒤에 올 수 있는 말 — ‘한 시민’ · ‘한 시야에’ · ‘세 시간’ 같은 다른 낱말은 시각이 아니다.
 * 한글이 아닌 글자나 끝, 또는 시각 뒤에 붙는 말만 받는다.
 */
const AFTER_KOREAN_SI =
  '(?=$|[^가-힣]|반|분|에|쯤|까지|부터|정각|엔|전|후|경|께|즈음|이|은|는|도|요|로|으로|까|예|야(?![가-힣])|라|면|랑|하고|만|가|나|든|좀|정도)';

const TIME_FORMS: { kind: 'word' | 'korean' | 'digit' | 'colon'; rx: RegExp }[] = [
  { kind: 'word', rx: /(정오|자정)(?:\s*12\s*시)?(?:\s*(반)|\s*(\d{1,2})\s*분)?/ },
  {
    kind: 'korean',
    rx: new RegExp(
      `${MERIDIEM_PREFIX}(?:(?<=[^가-힣]|^)|(?<=오전|오후|아침|점심|낮|저녁|밤|새벽))` +
        `(열두|열한|열|아홉|여덟|일곱|여섯|다섯|네|세|두|한)\\s*시(?!간)${AFTER_KOREAN_SI}${MINUTES}`,
    ),
  },
  { kind: 'digit', rx: new RegExp(`${MERIDIEM_PREFIX}(?<!\\d)(\\d{1,2})\\s*시(?!간)${MINUTES}`) },
  {
    kind: 'colon',
    rx: new RegExp(`${MERIDIEM_PREFIX}(?<![\\d:])(\\d{1,2}):([0-5]\\d)(?![\\d:])`),
  },
];

interface TimeRead {
  hour: number;
  minute: number;
  guessed: boolean;
  /** 24시 · 자정 · 밤 12시 — 그날 밤 자정은 다음 날 0시다. */
  carry: number;
}

/**
 * 오전/오후 말과 시(0–24) → 24시간제. 말이 없으면 원래 파서와 같은 짐작(1–8 오후, 9–11 오전).
 * `twentyFour` — 말이 없을 때 24시간제로 본다(콜론 시각의 앞자리 0).
 */
function toClock(
  raw: number,
  hint: string | undefined,
  minute: number,
  twentyFour: boolean,
): TimeRead | null {
  if (raw > 24 || minute > 59 || (raw === 24 && minute > 0)) return null;
  if (raw === 24) return { hour: 0, minute, guessed: false, carry: 1 };
  // ‘15시’ 는 이미 24시간제다(앞 말은 무시 — 원래 파서와 같다).
  if (raw > 12 || (twentyFour && !hint)) return { hour: raw, minute, guessed: false, carry: 0 };
  switch (hint) {
    case '오후':
    case '저녁':
      return { hour: raw === 12 ? 12 : raw + 12, minute, guessed: false, carry: 0 };
    case '밤':
      return raw === 12
        ? { hour: 0, minute, guessed: false, carry: 1 }
        : { hour: raw + 12, minute, guessed: false, carry: 0 };
    case '점심':
    case '낮':
      return { hour: raw < 6 ? raw + 12 : raw, minute, guessed: false, carry: 0 };
    case '오전':
    case '아침':
    case '새벽':
      return { hour: raw === 12 ? 0 : raw, minute, guessed: false, carry: 0 };
    default:
      if (raw === 0 || raw === 12) return { hour: raw, minute, guessed: false, carry: 0 };
      return raw <= 8
        ? { hour: raw + 12, minute, guessed: true, carry: 0 }
        : { hour: raw, minute, guessed: true, carry: 0 };
  }
}

/**
 * 시각 글자 → 시 · 분. 글 안의 여러 꼴(‘정오’, ‘두 시’, ‘6시 반’, ‘오후 3:00’) 중 **맨 앞에 나온 것** 하나를 읽는다
 * — ‘정오부터 자정까지’ 는 정오다. 콜론 시각은 앞자리 0(‘03:00’)이나 13 이상이면 24시간제로, 아니면 ‘3시’ 와 같은
 * 짐작을 한다. 24시 · 자정 · 밤 12시는 다음 날 0시다.
 */
export function parseTimeText(text: string): TimeRead | null {
  let best: { index: number; kind: string; m: RegExpExecArray } | null = null;
  for (const { kind, rx } of TIME_FORMS) {
    const m = rx.exec(text);
    if (m && (best === null || m.index < best.index)) best = { index: m.index, kind, m };
  }
  if (!best) return null;
  const { kind, m } = best;
  if (kind === 'word') {
    const minute = m[2] ? 30 : m[3] ? Number(m[3]) : 0;
    if (minute > 59) return null;
    return m[1] === '정오'
      ? { hour: 12, minute, guessed: false, carry: 0 }
      : { hour: 0, minute, guessed: false, carry: 1 };
  }
  if (kind === 'colon') {
    return toClock(Number(m[2]), m[1], Number(m[3]), m[2].length === 2 && m[2].startsWith('0'));
  }
  const raw = kind === 'korean' ? KOREAN_HOURS[m[2]] : Number(m[2]);
  const minute = m[3] ? 30 : m[4] ? Number(m[4]) : 0;
  return toClock(raw, m[1], minute, false);
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function valid(year: number, month: number, day: number): WallClock | null {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month)
    ? { year, month, day, hour: 0, minute: 0 }
    : null;
}

/** ‘12월 3일’ · ‘12/3’. */
const MONTH_DAY = '(\\d{1,2})\\s*(?:월\\s*|\\/)(\\d{1,2})(?!\\d)\\s*일?';

/**
 * 해 · 달 · 지난 주를 가리키는 말. 아래에서 직접 푸는 꼴이 아니면 null — 원래 파서에 넘기면 그 말을 무시하고
 * 가장 가까운 날로 읽어 틀린다(‘지난달 3일’ → 이번 달 3일, ‘지난주 토요일’ → 이번 토요일, ‘3일 후’ → 3일).
 */
const QUALIFIER =
  /\d\s*년|[내작올금후]\s*년|재작년|(다음|이번|지난|저번|올)\s*해|(다다음|다음|담|이번|지난|저번|오는)\s*달|이달|지난달|저번달|(지난|저번)\s*주|월\s*[말초]|(?<![월\d])(?<!월 )\d{1,2}\s*일\s*(전|후|뒤)/;

/** 해 · 달 표현이 있으면 직접 푼다. 그런 말이 있는데 못 풀면 null. */
export function parseDateText(text: string, ref: WallClock): WallClock | null {
  // ‘다다음 달’ 은 ‘다음 달’ 꼴에 걸리므로 먼저 거른다.
  if (/다다음\s*달/.test(text)) return null;
  let m = new RegExp(`(\\d{4})\\s*년\\s*${MONTH_DAY}`).exec(text);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = new RegExp(`(내년|다음\\s*해)\\s*${MONTH_DAY}`).exec(text);
  if (m) return valid(ref.year + 1, Number(m[2]), Number(m[3]));
  m = new RegExp(`(올해|금년|이번\\s*해)\\s*${MONTH_DAY}`).exec(text);
  if (m) return valid(ref.year, Number(m[2]), Number(m[3]));
  m = /(다음\s*달|담\s*달)\s*(\d{1,2})\s*일/.exec(text);
  if (m) {
    const month = (ref.month % 12) + 1;
    return valid(ref.month === 12 ? ref.year + 1 : ref.year, month, Number(m[2]));
  }
  m = /(이번\s*달|이달)\s*(\d{1,2})\s*일/.exec(text);
  if (m) return valid(ref.year, ref.month, Number(m[2]));
  if (QUALIFIER.test(text)) return null;
  const d = readDate(text, ref);
  return d ? { ...d.date, hour: 0, minute: 0 } : null;
}

function addDays(c: WallClock, days: number): WallClock {
  const d = new Date(Date.UTC(c.year, c.month - 1, c.day + days));
  return { ...c, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * 진행 중 약속 항목 → 시각. `tsOf(m)` 은 방 안 메시지 번호의 전송 시각(epoch ms)이다 — 모르면 null 을 돌려주고,
 * 그때는 `now` 를 기준으로 쓴다.
 *
 * 모델이 날짜 칸에 ‘토요일 오전 6시’ 를 통째로 넣는 일이 있어 두 칸을 다 풀어 본다: 날짜는 날짜 칸 → 시간 칸 순,
 * 시각은 짐작하지 않은(오전/오후가 분명한) 쪽을 먼저, 없으면 시간 칸 → 날짜 칸 순.
 */
export function resolveSlots(
  plan: PlanItem,
  tsOf: (m: number) => number | null,
  now: number = Date.now(),
): ResolvedSlots {
  const refOf = (m: number) => wallClockOf(new Date(tsOf(m) ?? now));
  const slots = (keys: ('d' | 'h')[]) =>
    keys.map((k) => plan[k]).filter((s): s is SlotValue => !!s);

  let date: WallClock | null = null;
  for (const s of slots(['d', 'h'])) {
    date = parseDateText(s.v, refOf(s.m));
    if (date) break;
  }
  const times = slots(['h', 'd'])
    .map((s) => parseTimeText(s.v))
    .filter((t): t is TimeRead => t !== null);
  const time = times.find((t) => !t.guessed) ?? times[0] ?? null;

  const missing: MissingSlot[] = [];
  if (!date) missing.push('date');
  if (!time) missing.push('time');

  const startAt =
    date && time
      ? wallClockToEpoch({ ...addDays(date, time.carry), hour: time.hour, minute: time.minute })
      : null;
  let guessAt: number | null = null;
  if (!date && time) {
    const src = plan.h ?? plan.d;
    const refTs = (src ? tsOf(src.m) : null) ?? now;
    const day = addDays(wallClockOf(new Date(refTs)), time.carry);
    guessAt = wallClockToEpoch({ ...day, hour: time.hour, minute: time.minute });
    if (guessAt <= refTs) {
      guessAt = wallClockToEpoch({ ...addDays(day, 1), hour: time.hour, minute: time.minute });
    }
  }
  return {
    startAt,
    guessAt,
    endAt: startAt === null ? null : startAt + DEFAULT_DURATION_MS,
    date,
    time: time ? { hour: time.hour, minute: time.minute } : null,
    meridiemGuessed: time?.guessed ?? false,
    place: plan.l?.v ?? null,
    missing,
  };
}
