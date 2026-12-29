/**
 * 보안 파일 `형식` 정규식 검사 — 규격 3절, B200 `parse.py` 의 `BAD_RX` · `PROBE_PARTS` · `PROBE_SIZES` 와 같은 순서 ·
 * 같은 문장.
 *
 * 앱은 JS `RegExp(src, 'u')` 로 돌린다. Python `re` 보다 엄격한 곳(`\-` 를 묶음 밖에 쓰기, `(?i)` 같은 줄 안
 * 플래그, `a{` · `(?>…)` · `\Z`)은 B200 에서 받아들인 형식이 휴대폰에서는 빠진다(파서가 그 줄만 뺀다). 반대로 JS 만
 * 읽는 꼴(`jsOnlySyntax`)은 Python 이 컴파일하지 못하므로 앱도 컴파일 전에 같은 문장으로 거부한다.
 *
 * 검사는 JS 스레드에서 바로 돈다 — 시험 입력을 짧은 것부터 늘려, 되돌아가기가 폭발하는 정규식이 앱을 멈추지 않게 한다.
 */

/** 거부 규칙 — 정규식 원문에서 찾기만 한다(컴파일 전). */
export const BAD_REGEX_RULES: readonly { rx: RegExp; message: string }[] = [
  { rx: /\(\?<[=!]/, message: '뒤쪽 조건(lookbehind)은 쓸 수 없어요' },
  { rx: /\(\?P|\(\?<[^=!]|\\k</, message: '이름 그룹은 쓸 수 없어요' },
  { rx: /\\[1-9]/, message: '역참조는 쓸 수 없어요' },
  { rx: /\([^()]*[+*][^()]*\)[+*{]/, message: '반복 안의 반복은 쓸 수 없어요' },
  // `(\w|\d)+` 처럼 갈래가 있는 괄호를 되풀이하면 갈래가 겹칠 때 되돌아가기가 글자마다 두 배로 는다.
  { rx: /\([^()]*\|[^()]*\)[+*{]/, message: '반복 안의 반복은 쓸 수 없어요' },
  // 10자리 넘는 반복 수 — Python 은 컴파일하지 못하고(OverflowError) JS 는 읽는다. 두 쪽 모두 거부한다.
  { rx: /\{[0-9]{10,}|,[0-9]{10,}\}/, message: '정규식을 읽을 수 없어요' },
];

/** 시험 입력 — 앞 글자를 n번 되풀이하고 끝을 붙인다. 마지막 길이는 5,000자. */
export const POLICY_REGEX_PROBE_PARTS: readonly (readonly [string, string])[] = [
  ['가', '과-'],
  ['a', '!'],
  ['1', '-'],
];

/**
 * 시험 길이 — 8자부터 한 자씩, 20자를 넘으면 1.1배씩 늘려 5,000자까지(parse.py `PROBE_SIZES` 와 같다).
 * 처음부터 5,000자를 돌리면 폭발하는 정규식이 끝나지 않는다 — 짧을 때 50ms 를 넘겨 그 자리에서 멈춘다.
 */
export const POLICY_REGEX_PROBE_SIZES: readonly number[] = (() => {
  const out: number[] = [];
  for (let n = 8; n < 5000; n = Math.max(n + 1, Math.floor((n * 11) / 10))) out.push(n);
  out.push(5000);
  return out;
})();

/** 시험 하나가 이보다 오래 걸리면 한 번 더 재고, 또 넘으면 거부한다. */
const PROBE_LIMIT_MS = 50;

/**
 * 한 시험을 재는 횟수 — 한 번만 느린 것(GC · 다른 일에 JS 스레드가 잠깐 멈춤)은 다시 재면 빠르고, 폭발하는 정규식은
 * 같은 길이에서 늘 느리다. 둘 다 넘을 때만 거부한다.
 */
const PROBE_ATTEMPTS = 2;

/** 컴파일하지 못할 때 — parse.py 와 같은 문장. */
const UNREADABLE = '정규식을 읽을 수 없어요';

const TOO_SLOW = '너무 오래 걸리는 정규식이에요';

/**
 * JS 만 읽는 꼴 — `\p{…}` · `\P{…}`, `\u{…}`, `\cX`, 빈 묶음 `[]` · `[^]`. Python 은 앞의 셋을 못 읽고, 묶음 첫
 * `]` 를 글자로 읽어 뒤의 둘은 못 읽거나 다른 뜻이 된다. 이스케이프한 `\\p` · 묶음 안의 `[` 는 건너뛴다.
 */
function jsOnlySyntax(src: string): boolean {
  let inClass = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === 'p' || next === 'P' || next === 'c') return true;
      if (next === 'u' && src[i + 2] === '{') return true;
      i += 1;
    } else if (inClass) {
      if (ch === ']') inClass = false;
    } else if (ch === '[') {
      const rest = src.slice(i + 1);
      if (rest.startsWith(']') || rest.startsWith('^]')) return true;
      inClass = true;
    }
  }
  return false;
}

/** 정규식이 쓸 수 있으면 null, 아니면 오류 문장. `clock` 은 시험에서 느린 정규식을 흉내 내려고 받는다. */
export function checkPolicyRegex(
  src: string,
  clock: () => number = () => performance.now(),
): string | null {
  for (const rule of BAD_REGEX_RULES) {
    if (rule.rx.test(src)) return rule.message;
  }
  if (jsOnlySyntax(src)) return UNREADABLE;
  let compiled: RegExp;
  try {
    compiled = compilePolicyRegex(src);
  } catch {
    return UNREADABLE;
  }
  // 길이마다 세 입력을 모두 돌린다 — 어느 입력에서 폭발하든 짧을 때 걸린다.
  for (const size of POLICY_REGEX_PROBE_SIZES) {
    for (const [ch, tail] of POLICY_REGEX_PROBE_PARTS) {
      const probe = ch.repeat(size) + tail;
      let fast = false;
      for (let attempt = 0; attempt < PROBE_ATTEMPTS && !fast; attempt += 1) {
        const t0 = clock();
        try {
          compiled.test(probe);
        } catch {
          // Hermes 는 깊은 되돌아가기에서 RangeError 를 던질 수 있다 — 느린 정규식과 같이 본다.
          return TOO_SLOW;
        }
        fast = clock() - t0 <= PROBE_LIMIT_MS;
      }
      if (!fast) return TOO_SLOW;
    }
  }
  return null;
}

/** 검사를 통과한 정규식을 돌릴 때 — 플래그는 `u` 만(대소문자 · 전역 없음, 규격 3절). */
export function compilePolicyRegex(src: string): RegExp {
  return new RegExp(src, 'u');
}
