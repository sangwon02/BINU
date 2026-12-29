/**
 * 대화 속 약속 찾기 — "10월 25일 오후 3시에 볼까?" 같은 문장에서 날짜 · 시각을 읽는다.
 *
 * ## 어디서 도나
 *
 * **기기 안에서만.** 이미 앱이 복호화해 화면에 그린 일반채팅 본문을 정규식으로 읽을 뿐, 서버 ·
 * 외부 서비스로 아무것도 보내지 않는다. 비밀채팅에는 쓰지 않는다(호출부가 막는다).
 *
 * ## 왜 벽시계 값만 다루나
 *
 * 입력 · 출력이 epoch 가 아니라 연 · 월 · 일 · 시 · 분이다. 시간대 계산을 여기서 하면 테스트가
 * 돌리는 기계의 시간대(CI 는 UTC)에 따라 결과가 달라진다. epoch 변환은 `wallClockToEpoch` 가
 * 기기 시간대로 한 번만 한다.
 *
 * ## 무엇을 읽나
 *
 * - 날짜: `10월 25일` · `25일` · `10/25` · `오늘/내일/낼/모레/글피` · `(이번|다음|다다음) 주 토요일` · `토요일`
 * - 시각: `(오전|오후|아침|점심|낮|저녁|밤|새벽) 3시 (반|20분)` · `15:30` · `정오` · `자정`
 * - 시각은 꼭 있어야 한다. 날짜가 없으면 "볼까 · 보자 · 만나 · 약속" 같은 약속 말이 있어야
 *   한다 — 없으면 "3시에 일어났어" 도 약속으로 잡힌다.
 * - 오전/오후를 안 썼으면 1–8시는 오후, 9–11시는 오전으로 짐작하고 `meridiemGuessed` 로
 *   알린다(등록 시트에서 바꿀 수 있다).
 * - 이미 지난 시각이면 약속이 아니다(null).
 * - 장소: `강남역 4출` → "강남역 4번 출구" · `카페에서` 의 "카페" · `학교 앞에서` 의 "학교 앞".
 * - 읽은 자리(`spans`)를 같이 돌려준다 — 말풍선이 그 부분만 강조한다.
 */

export interface WallClock {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface FoundAppointment {
  when: WallClock;
  /** 날짜를 문장에서 읽었나(아니면 "오늘 또는 내일"로 정했다). */
  hasExplicitDate: boolean;
  /** 오전/오후를 짐작했나. */
  meridiemGuessed: boolean;
  /** 문장에서 읽은 부분 — 칩 · 시트에 그대로 보여 준다. */
  matched: string;
  /** 장소 — 읽었으면. 역 출구는 "강남역 4번 출구" 처럼 풀어 쓴다. */
  place?: string;
  /** 문장 안에서 날짜 · 시각(`when`) · 장소(`place`)가 있는 자리 — 앞에서부터. */
  spans: TextSpan[];
}

export interface TextSpan {
  start: number;
  end: number;
  kind: 'when' | 'place';
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

const PLAN_WORDS =
  /(볼까|보자|봐요|봅시다|볼래|만나|만날|만납|약속|모이|모일|모입|갈게|가자|갈래|올래|와요|회의|미팅|예약|어때|어떄|괜찮|되나|돼\?|될까|어디서)/;

const RELATIVE_DAYS: Record<string, number> = { 오늘: 0, 내일: 1, 낼: 1, 모레: 2, 글피: 3 };

const DATE_MD = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/;
const DATE_SLASH = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/;
const DATE_DAY_ONLY = /(?<![\d월])(\d{1,2})\s*일(?![요간])/;
const DATE_RELATIVE = /(오늘|내일|낼|모레|글피)/;
const DATE_WEEKDAY =
  /(이번\s*주|이번주|다음\s*주|다음주|담주|다다음\s*주|다다음주)?\s*([월화수목금토일])(?:요일|욜)/;

// `시(?!간)` — "1시간 뒤" 는 시각이 아니다.
const TIME_KO =
  /(오전|오후|아침|점심|낮|저녁|밤|새벽)?\s*(\d{1,2})\s*시(?!간)(?:\s*(반)|\s*(\d{1,2})\s*분)?/;
const TIME_COLON = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/;
const TIME_WORD = /(정오|자정)/;

// `(?![가-힣])` — "역할" 은 역이 아니다. 아래 단어들은 "…역" 으로 끝나지만 역 이름이 아니다.
const PLACE_STATION = /([가-힣A-Za-z0-9]+역)(?![가-힣])(?:\s*(\d{1,2})\s*(?:번\s*)?(?:출구|출))?/;
const NOT_STATION = new Set(['지역', '영역', '무역', '구역', '전역', '권역', '현역']);
const PLACE_AT = /([가-힣A-Za-z0-9]+)\s*에서/g;
/** "학교 앞에서" 처럼 앞 단어와 붙여야 장소가 되는 말. */
const PLACE_SUFFIX = new Set(['앞', '뒤', '옆', '근처', '입구', '정문', '후문', '안']);
const NOT_PLACE = new Set(['어디', '거기', '여기', '저기', '그쪽', '이쪽', '저쪽']);

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 벽시계 → 비교용 정수(분). 시간대와 무관하게 순서만 맞으면 된다. */
function ordinal(c: WallClock): number {
  return Math.floor(Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute) / 60_000);
}

function addDays(c: WallClock, days: number): WallClock {
  const d = new Date(Date.UTC(c.year, c.month - 1, c.day + days));
  return { ...c, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function weekdayOf(c: WallClock): number {
  return new Date(Date.UTC(c.year, c.month - 1, c.day)).getUTCDay();
}

export interface Located {
  text: string;
  start: number;
  end: number;
}

/** 정규식 일치 → 앞뒤 공백을 뺀 글자와 그 자리. */
function locate(match: RegExpExecArray): Located {
  const raw = match[0];
  const lead = raw.length - raw.trimStart().length;
  const text = raw.trim();
  const start = match.index + lead;
  return { text, start, end: start + text.length };
}

export interface TimePart extends Located {
  hour: number;
  minute: number;
  guessed: boolean;
}

export function readTime(text: string): TimePart | null {
  const word = TIME_WORD.exec(text);
  if (word)
    return { hour: word[1] === '정오' ? 12 : 0, minute: 0, guessed: false, ...locate(word) };

  const ko = TIME_KO.exec(text);
  if (ko) {
    const raw = Number(ko[2]);
    if (raw < 0 || raw > 24) return null;
    const minute = ko[3] ? 30 : ko[4] ? Number(ko[4]) : 0;
    if (minute > 59) return null;
    const hint = ko[1];
    let hour = raw % 24;
    let guessed = false;
    if (raw > 12) {
      // "15시" — 이미 24시간제다.
    } else if (hint === '오후' || hint === '저녁' || hint === '밤') {
      if (raw < 12) hour = raw + 12;
    } else if (hint === '점심' || hint === '낮') {
      if (raw < 6) hour = raw + 12;
    } else if (hint === '오전' || hint === '아침' || hint === '새벽') {
      if (raw === 12) hour = 0;
    } else if (raw >= 1 && raw <= 8) {
      hour = raw + 12;
      guessed = true;
    } else if (raw >= 9 && raw <= 11) {
      guessed = true;
    }
    return { hour, minute, guessed, ...locate(ko) };
  }

  const colon = TIME_COLON.exec(text);
  if (colon) {
    return { hour: Number(colon[1]), minute: Number(colon[2]), guessed: false, ...locate(colon) };
  }
  return null;
}

export interface DatePart extends Located {
  date: WallClock;
}

export function readDate(text: string, now: WallClock): DatePart | null {
  const md = DATE_MD.exec(text) ?? DATE_SLASH.exec(text);
  if (md) {
    const month = Number(md[1]);
    const day = Number(md[2]);
    if (month < 1 || month > 12) return null;
    let year = now.year;
    // 이미 지난 달 · 날이면 내년이다 ("1월 3일" 을 10월에 말하면).
    if (month < now.month || (month === now.month && day < now.day)) year += 1;
    if (day < 1 || day > daysInMonth(year, month)) return null;
    return { date: { ...now, year, month, day }, ...locate(md) };
  }

  const relative = DATE_RELATIVE.exec(text);
  if (relative) return { date: addDays(now, RELATIVE_DAYS[relative[1]]), ...locate(relative) };

  const wd = DATE_WEEKDAY.exec(text);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[2] as (typeof WEEKDAYS)[number]);
    const scope = (wd[1] ?? '').replace(/\s/g, '');
    // 주는 월요일에 시작한다(한국 달력 관습). 월=0 … 일=6 로 바꿔 센다.
    const todayIdx = (weekdayOf(now) + 6) % 7;
    const targetIdx = (target + 6) % 7;
    let offset: number;
    if (scope === '다음주' || scope === '담주') offset = 7 - todayIdx + targetIdx;
    else if (scope === '다다음주') offset = 14 - todayIdx + targetIdx;
    else if (scope === '이번주') offset = targetIdx - todayIdx;
    else offset = (targetIdx - todayIdx + 7) % 7; // 그냥 "토요일" — 가장 가까운 그 요일
    return { date: addDays(now, offset), ...locate(wd) };
  }

  const dayOnly = DATE_DAY_ONLY.exec(text);
  if (dayOnly) {
    const day = Number(dayOnly[1]);
    let { year, month } = now;
    if (day < now.day) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    if (day < 1 || day > daysInMonth(year, month)) return null;
    return { date: { ...now, year, month, day }, ...locate(dayOnly) };
  }
  return null;
}

interface PlacePart extends Located {
  place: string;
}

function readPlace(text: string, taken: Located[]): PlacePart | null {
  const overlaps = (start: number, end: number) =>
    taken.some((t) => start < t.end && t.start < end);

  const station = PLACE_STATION.exec(text);
  if (
    station &&
    !NOT_STATION.has(station[1]) &&
    !overlaps(station.index, station.index + station[0].length)
  ) {
    const exit = station[2] ? ` ${Number(station[2])}번 출구` : '';
    return { place: `${station[1]}${exit}`, ...locate(station) };
  }

  for (const m of text.matchAll(PLACE_AT)) {
    const word = m[1];
    const start = m.index;
    if (NOT_PLACE.has(word) || overlaps(start, start + word.length)) continue;
    if (PLACE_SUFFIX.has(word)) {
      // "학교 앞에서" — 앞 단어를 붙인다.
      const before = /([가-힣A-Za-z0-9]+)\s+$/.exec(text.slice(0, start));
      if (!before || overlaps(before.index, start)) continue;
      return {
        place: `${before[1]} ${word}`,
        text: `${before[1]} ${word}`,
        start: before.index,
        end: start + word.length,
      };
    }
    return { place: word, text: word, start, end: start + word.length };
  }
  return null;
}

/** 붙어 있는 날짜 · 시각("토요일 2시")은 한 덩어리로 강조한다. */
function mergeSpans(spans: TextSpan[], text: string): TextSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const out: TextSpan[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && last.kind === span.kind && /^\s*$/.test(text.slice(last.end, span.start))) {
      last.end = Math.max(last.end, span.end);
    } else {
      out.push({ ...span });
    }
  }
  return out;
}

export function findAppointment(text: string, now: WallClock): FoundAppointment | null {
  if (!text) return null;
  const time = readTime(text);
  if (!time) return null;
  const date = readDate(text, now);
  if (!date && !PLAN_WORDS.test(text)) return null;

  let when: WallClock = { ...(date?.date ?? now), hour: time.hour, minute: time.minute };
  // 날짜 없이 시각만 — 오늘 그 시각이 지났으면 내일이다.
  if (!date && ordinal(when) <= ordinal(now)) when = addDays(when, 1);
  if (ordinal(when) <= ordinal(now)) return null;

  const matched = date ? `${date.text} ${time.text}` : time.text;
  const whenParts: Located[] = date ? [date, time] : [time];
  const place = readPlace(text, whenParts);
  const spans = mergeSpans(
    [
      ...whenParts.map((p) => ({ start: p.start, end: p.end, kind: 'when' as const })),
      ...(place ? [{ start: place.start, end: place.end, kind: 'place' as const }] : []),
    ],
    text,
  );
  return {
    when,
    hasExplicitDate: date !== null,
    meridiemGuessed: time.guessed,
    matched,
    ...(place && { place: place.place }),
    spans,
  };
}

/** 칩 · 시트 표기 — "10월 25일 (토) 오후 3시 30분". */
export function formatAppointment(c: WallClock): string {
  const weekday = WEEKDAYS[weekdayOf(c)];
  const meridiem = c.hour < 12 ? '오전' : '오후';
  const h12 = c.hour % 12 === 0 ? 12 : c.hour % 12;
  const minute = c.minute ? ` ${c.minute}분` : '';
  return `${c.month}월 ${c.day}일 (${weekday}) ${meridiem} ${h12}시${minute}`;
}

/** 오전 ↔ 오후 — 짐작이 틀렸을 때 시트에서 바꾼다. */
export function flipMeridiem(c: WallClock): WallClock {
  return { ...c, hour: (c.hour + 12) % 24 };
}

export function wallClockOf(date: Date): WallClock {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

export function wallClockToEpoch(c: WallClock): number {
  return new Date(c.year, c.month - 1, c.day, c.hour, c.minute).getTime();
}
