import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 마스티콘 대사 은행(`modules/binu-widget/shared/res/raw/masticon_lines.json`) 검사.
 *
 * 대사를 고르는 코드는 위젯 쪽(Kotlin · 나중에 Swift)에 있고 JS 에는 없다. 그래서 여기서는
 * **데이터가 두 구현이 모두 알아듣는 형식인지**와 **말풍선에 들어가는 길이인지**를 본다 —
 * 문구를 고친 PR 이 위젯에서 조용히 잘리거나, 어떤 시간대에 할 말이 하나도 없어지는 것을 막는다.
 */

interface LineEntry {
  id: string;
  priority: number;
  when: Record<string, unknown>;
  say: string[];
  /** 홈 위젯 캐릭터 자세(iOS) — 없으면 stand. 안드로이드는 읽지 않는다. */
  pose?: string;
  /** 캐릭터 머리 위 픽셀 표시(iOS) — 없으면 없음. */
  cue?: string;
}

interface LineBank {
  version: number;
  nameMaxChars: number;
  lines: LineEntry[];
}

const bank: LineBank = JSON.parse(
  readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      'modules',
      'binu-widget',
      'shared',
      'res',
      'raw',
      'masticon_lines.json',
    ),
    'utf8',
  ),
);

const KNOWN_CONDITIONS = new Set([
  'signedIn',
  'letter',
  'scene',
  'hours',
  'weekday',
  'weekend',
  'date',
  'days',
  'months',
  'weather',
  'tempMin',
  'tempMax',
  'lettersMin',
  'waitedMin',
  'eventWithinMin',
  'eventNow',
  'eventToday',
  'eventPlace',
  'readWithinMin',
]);
const POSES = ['stand', 'peek', 'sleep', 'hop'];
const CUES = ['excl', 'zz', 'clock', 'spark'];
const SCENES = ['morning', 'lunch', 'afternoon', 'evening', 'night'];
const WEATHER = ['clear', 'cloudy', 'rain', 'snow', 'storm', 'fog'];
const PLACEHOLDER =
  /\{(name|count|arrived|waited|temp|weekday|event|eventIn|eventAt|eventPlace)(이\/가|은\/는|을\/를|아\/야|과\/와)?\}/g;

/**
 * 가장 긴 값으로 채운다. 이름은 `nameMaxChars` 자 + "…", 조사는 두 글자 쪽, 시각 · 기다린
 * 시간은 가장 긴 표기.
 */
function worstCase(template: string): string {
  return template.replace(PLACEHOLDER, (_m, token: string, josa?: string) => {
    const tail = josa ? josa.split('/').sort((a, b) => b.length - a.length)[0] : '';
    switch (token) {
      case 'name':
        return `${'가'.repeat(bank.nameMaxChars)}…${tail}`;
      case 'count':
        return '99';
      case 'arrived':
        return '오후 12:59';
      case 'waited':
        return '23시간 59분';
      case 'temp':
        return '-15';
      case 'event':
        // 일정 제목은 위젯이 10자 + "…" 로 자른다.
        return `${'가'.repeat(10)}…`;
      case 'eventIn':
        return '23시간 59분';
      case 'eventAt':
        return '오후 12:59';
      case 'eventPlace':
        return '가'.repeat(12);
      default:
        return '수요일';
    }
  });
}

// 말풍선 안쪽 폭은 4×2 기준 약 170–230dp(런처 · 화면마다 다르다). 첫 줄은 24 → 18 → 12dp 로
// 줄어들어 12dp 면 14자 안팎, 둘째 줄은 12dp 고정이라 같은 폭에 17자 안팎이 들어간다.
// 넘치면 위젯이 말줄임하므로 깨지지는 않지만, 가장 긴 이름에서도 다 보이게 문구를 맞춘다.
const LINE1_MAX = 14;
const LINE2_MAX = 17;

describe('masticon line bank', () => {
  it('has unique ids and the expected shape', () => {
    expect(bank.version).toBe(1);
    const ids = bank.lines.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const line of bank.lines) {
      expect(Number.isInteger(line.priority)).toBe(true);
      expect(line.say).toHaveLength(2);
      for (const key of Object.keys(line.when)) expect(KNOWN_CONDITIONS).toContain(key);
    }
  });

  it('uses only values both widget implementations understand', () => {
    for (const { when } of bank.lines) {
      if (when.scene) for (const s of when.scene as string[]) expect(SCENES).toContain(s);
      if (when.weather) for (const w of when.weather as string[]) expect(WEATHER).toContain(w);
      if (when.weekday)
        for (const d of when.weekday as number[]) expect(d >= 1 && d <= 7).toBe(true);
      if (when.hours) {
        const [from, to] = when.hours as number[];
        expect(from >= 0 && to <= 24 && from < to).toBe(true);
      }
      if (when.date) for (const d of when.date as string[]) expect(d).toMatch(/^\d\d-\d\d$/);
    }
  });

  it('uses only poses and cues the iOS widget can draw', () => {
    for (const line of bank.lines) {
      if (line.pose !== undefined) expect(POSES).toContain(line.pose);
      if (line.cue !== undefined) expect(CUES).toContain(line.cue);
    }
  });

  it('leaves no unknown {placeholder} behind', () => {
    for (const line of bank.lines) {
      for (const text of line.say) {
        expect(text.replace(PLACEHOLDER, '')).not.toMatch(/[{}]/);
      }
    }
  });

  it('fits the bubble even with the longest name and times', () => {
    const tooLong = bank.lines.flatMap((line) => {
      const [l1, l2] = line.say.map(worstCase);
      const issues: string[] = [];
      if ([...l1].length > LINE1_MAX) issues.push(`${line.id} line1 "${l1}"`);
      if ([...l2].length > LINE2_MAX) issues.push(`${line.id} line2 "${l2}"`);
      return issues;
    });
    expect(tooLong).toEqual([]);
  });

  it('always has something to say — a plain fallback for every weekday, with or without a letter', () => {
    // 편지가 없을 때는 요일 인사가 바닥이다(2026-11-03 위젯 시안 "기본").
    const plain = (line: LineEntry, letter: boolean, weekday?: number) => {
      const keys = Object.keys(line.when);
      if (line.when.letter !== letter) return false;
      if (keys.some((k) => k !== 'letter' && k !== 'weekday')) return false;
      return (
        line.when.weekday === undefined || (line.when.weekday as number[]).includes(weekday ?? 0)
      );
    };
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      expect(bank.lines.some((l) => plain(l, false, weekday))).toBe(true);
    }
    expect(bank.lines.some((l) => plain(l, true))).toBe(true);
    expect(bank.lines.some((l) => l.when.signedIn === false)).toBe(true);
  });

  it('says who sent it or how many in every letter line', () => {
    // 안 읽은 편지(오래 둔 편지)는 시안대로 이름 없이 개수만 조용히 알린다.
    for (const line of bank.lines.filter((l) => l.when.letter === true)) {
      expect(line.say.join(' ')).toMatch(/\{(name|count)/);
    }
  });
});
