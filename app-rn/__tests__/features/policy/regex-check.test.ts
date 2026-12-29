/**
 * 보안 파일 `형식` 정규식 검사(규격 3절) — parse.py 의 BAD_RX 와 같은 문장, 짧은 것부터 늘리는 50ms 시험 입력.
 */
import {
  BAD_REGEX_RULES,
  checkPolicyRegex,
  compilePolicyRegex,
  POLICY_REGEX_PROBE_PARTS,
  POLICY_REGEX_PROBE_SIZES,
} from '@/features/policy/regex-check';

const TOO_SLOW = '너무 오래 걸리는 정규식이에요';

describe('거부 규칙(컴파일 전)', () => {
  it.each([
    ['(?<=a)b', '뒤쪽 조건(lookbehind)은 쓸 수 없어요'],
    ['(?<!a)b', '뒤쪽 조건(lookbehind)은 쓸 수 없어요'],
    ['(?P<x>a)', '이름 그룹은 쓸 수 없어요'],
    ['(?<x>a)', '이름 그룹은 쓸 수 없어요'],
    ['(a)\\k<x>', '이름 그룹은 쓸 수 없어요'],
    ['(a)\\1', '역참조는 쓸 수 없어요'],
    ['(a+)+', '반복 안의 반복은 쓸 수 없어요'],
    ['(ab*)*b', '반복 안의 반복은 쓸 수 없어요'],
    ['(x+){2}', '반복 안의 반복은 쓸 수 없어요'],
    // 갈래가 겹치는 반복 — 시험 입력 '1'×n 에서 글자마다 두 배로 느려져 5,000자 시험이 끝나지 않던 꼴.
    ['(\\w|\\d)+@corp\\.com', '반복 안의 반복은 쓸 수 없어요'],
    ['(a|a)*b', '반복 안의 반복은 쓸 수 없어요'],
    ['(?:a|b){2}', '반복 안의 반복은 쓸 수 없어요'],
    // 10자리 넘는 반복 수 — Python re.compile 은 OverflowError, JS 는 읽는다. 두 쪽 모두 거부.
    ['번호{1,4294967296}', '정규식을 읽을 수 없어요'],
    ['a{4294967296}', '정규식을 읽을 수 없어요'],
    ['a{1,4294967295}', '정규식을 읽을 수 없어요'],
    ['a{1000000000}', '정규식을 읽을 수 없어요'],
  ])('%s', (src, message) => {
    expect(checkPolicyRegex(src)).toBe(message);
  });

  it('규칙은 6개 · 앞 규칙이 먼저 걸린다', () => {
    expect(BAD_REGEX_RULES).toHaveLength(6);
    // 뒤쪽 조건 + 역참조 → 뒤쪽 조건 문장.
    expect(checkPolicyRegex('(?<=a)(b)\\1')).toBe('뒤쪽 조건(lookbehind)은 쓸 수 없어요');
  });
});

describe('컴파일', () => {
  it.each(['[a-z', '(abc', 'a{2,1}'])('읽을 수 없는 정규식: %s', (src) => {
    expect(checkPolicyRegex(src)).toBe('정규식을 읽을 수 없어요');
  });

  it.each(['a\\-b', '(?i)abc'])('JS u 모드가 더 엄격하다: %s', (src) => {
    expect(checkPolicyRegex(src)).toBe('정규식을 읽을 수 없어요');
  });

  // Python re.compile 이 못 읽는 꼴(bad escape \p · \c, incomplete escape \u, unterminated character set) —
  // JS 는 읽지만 parse.py 와 같은 문장으로 거부한다(규격 1절 "같은 파일은 같은 결과").
  it.each([
    '\\p{L}+',
    '\\P{L}',
    '\\p{Script=Hangul}{3}',
    '[\\p{L}]',
    '\\u{AC00}',
    '[\\u{AC00}]',
    '\\cJ',
    '[a\\cJ]',
    '[^]',
    '[]',
    'a[]',
    '\\\\\\p{L}',
  ])('JS 만 읽는 꼴은 Python 처럼 거부한다: %s', (src) => {
    expect(() => compilePolicyRegex(src)).not.toThrow();
    expect(checkPolicyRegex(src)).toBe('정규식을 읽을 수 없어요');
  });

  it('[] 로 여는 묶음은 Python 이 다른 뜻(] 를 글자로)으로 읽으므로 앱은 받지 않는다', () => {
    expect(checkPolicyRegex('[][a]')).toBe('정규식을 읽을 수 없어요');
  });

  it.each(['\\\\p', '\\\\u{1}', '\\\\cJ', '[\\]]', '[a[]', '[a[^]', '\\u0041'])(
    '이스케이프한 글자 · 묶음 안의 [ 는 두 쪽 모두 읽는다: %s',
    (src) => {
      expect(checkPolicyRegex(src)).toBeNull();
    },
  );

  it('거부 규칙이 먼저 걸린다(문장이 parse.py 와 같다)', () => {
    expect(checkPolicyRegex('(?<=a)\\p{L}')).toBe('뒤쪽 조건(lookbehind)은 쓸 수 없어요');
  });

  it.each([
    'a(?=b)',
    'a(?!b)',
    '(?:ab)+c',
    'E\\d{6}',
    'DOC-\\d{4}-\\d{4}',
    '[가-힣]{2,12}(?:과|팀|국|실|담당관)-\\d{2,6}(?![0-9])',
    '(?:19|20)\\d{2}(?:가합|가단)\\d{2,6}',
    '번호{1,999999999}',
  ])('쓸 수 있는 정규식: %s', (src) => {
    expect(checkPolicyRegex(src)).toBeNull();
  });

  it('플래그는 u 만', () => {
    const rx = compilePolicyRegex('abc');
    expect(rx.flags).toBe('u');
    expect(rx.test('ABC')).toBe(false);
  });
});

describe('시험 입력 50ms', () => {
  it('시험 입력은 세 가지 · 길이는 8~20 한 자씩, 그 뒤 1.1배, 끝은 5,000자(parse.py 와 같다)', () => {
    expect(POLICY_REGEX_PROBE_PARTS).toEqual([
      ['가', '과-'],
      ['a', '!'],
      ['1', '-'],
    ]);
    expect(POLICY_REGEX_PROBE_SIZES).toHaveLength(74);
    expect(POLICY_REGEX_PROBE_SIZES.slice(0, 15)).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24,
    ]);
    expect(POLICY_REGEX_PROBE_SIZES.slice(-3)).toEqual([4450, 4895, 5000]);
  });

  it('짧은 입력부터 돌리고, 느리면 그 자리에서 멈춘다', () => {
    const probes: string[] = [];
    const original = RegExp.prototype.test;
    const spy = jest.spyOn(RegExp.prototype, 'test').mockImplementation(function (
      this: RegExp,
      s: string,
    ) {
      if (this.source === 'abc') probes.push(s);
      return original.call(this, s);
    });
    try {
      let now = 0;
      const slowClock = () => {
        now += 60;
        return now;
      };
      expect(checkPolicyRegex('abc', slowClock)).toBe(TOO_SLOW);
      // 같은 시험을 한 번 더 재고(한 번만 느린 것과 가른다) 거기서 멈춘다.
      expect(probes).toEqual([`${'가'.repeat(8)}과-`, `${'가'.repeat(8)}과-`]);
    } finally {
      spy.mockRestore();
    }
  });

  it('시험 중 오류(Hermes 스택 넘침 등)는 느린 정규식으로 본다', () => {
    const original = RegExp.prototype.test;
    const spy = jest.spyOn(RegExp.prototype, 'test').mockImplementation(function (
      this: RegExp,
      s: string,
    ) {
      if (this.source === 'abc') throw new RangeError('Maximum call stack size exceeded');
      return original.call(this, s);
    });
    try {
      expect(checkPolicyRegex('abc')).toBe(TOO_SLOW);
    } finally {
      spy.mockRestore();
    }
  });

  // 정적 규칙에 안 걸리는 폭발 — 처음부터 5,000자를 돌리면 끝나지 않는다(앱이 멈춘다).
  it.each(['((?:a|a)a)+b', '\\d*\\d*\\d*\\d*x'])('폭발하는 정규식도 금방 거부한다: %s', (src) => {
    const t0 = Date.now();
    expect(checkPolicyRegex(src)).toBe(TOO_SLOW);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('시험 하나가 50ms 를 넘기면 거부한다(시계를 주입)', () => {
    let now = 0;
    const slowClock = () => {
      now += 60;
      return now;
    };
    expect(checkPolicyRegex('abc', slowClock)).toBe('너무 오래 걸리는 정규식이에요');
  });

  it('한 번만 느린 시험(GC · 다른 일로 잠깐 멈춤)은 다시 재서 통과한다', () => {
    let calls = 0;
    let now = 0;
    const clock = () => {
      calls += 1;
      // 첫 시험의 첫 측정만 60ms — 다음부터는 0ms.
      now += calls === 2 ? 60 : 0;
      return now;
    };
    expect(checkPolicyRegex('abc', clock)).toBeNull();
    expect(calls).toBe(2 * (3 * POLICY_REGEX_PROBE_SIZES.length + 1));
  });

  it('딱 50ms 는 통과 · 길이마다 세 입력을 모두 잰다', () => {
    let calls = 0;
    const clock = () => {
      calls += 1;
      return calls % 2 === 0 ? 50 : 0;
    };
    expect(checkPolicyRegex('abc', clock)).toBeNull();
    expect(calls).toBe(2 * 3 * POLICY_REGEX_PROBE_SIZES.length);
  });

  it('거부 규칙에 걸리면 시험 입력을 돌리지 않는다', () => {
    const clock = jest.fn(() => 0);
    checkPolicyRegex('(a+)+', clock);
    expect(clock).not.toHaveBeenCalled();
  });
});
