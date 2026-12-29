import RULES_JSON from '../contract/rules.json';

/**
 * 규칙 검사기 — `contract/rules.json` 으로 메시지에 후보 태그를 단다(학습 쪽 `rules/engine.py` 와 같은 동작).
 *
 * 재현율 우선이다: 넓게 잡고, 걸러내기는 라우터와 Agent 가 한다. 정규식은 Python · JS 에서 같게 돌도록 쓰여 있다
 * (이름 붙은 그룹 · 뒤쪽 탐색 · `\b` · `\d` · 플래그 없음 — rules.json notes). 공백 `\s` 만은 두 엔진의 집합이 달라
 * 컴파일할 때 Python 의 집합으로 바꾼다(`pySpacePattern`).
 *
 * 위치(`start`/`end`)는 JS 문자열 인덱스(UTF-16)다. Python 은 코드포인트라 이모지 같은 보조 평면 문자 뒤에서는
 * 숫자가 다르지만, 쓰는 곳은 모두 같은 문자열을 잘라 쓰므로 잘린 글자는 같다.
 */

export interface RuleSpec {
  id: string;
  kind: string;
  pattern: string;
  deny?: string[];
  /**
   * `[cand]` 표시(0.3.1) — 없거나 true 면 보이고, false 는 숨은 태그(여는 표 · 라우터 조건에만 쓴다),
   * `'alone'` 은 대상 메시지에 보통 태그가 없을 때만 보인다(`RuleEngine.shown`).
   */
  cand?: boolean | 'alone';
}

export interface RouteSpec {
  id: string;
  all_of?: string[][];
  plan?: (string | null)[];
  needs_place?: boolean;
}

/**
 * 여는 표(`opens`) 한 행 — 열린 에피소드가 없을 때 이 메시지가 에피소드를 여는 방식. `routes` 는 라우터 경로가
 * 그중 하나일 때, `all_of` · `none_of` 는 대상 메시지의 종류, `prev_*` 는 앞 줄의 종류 조건이다(rules.json notes).
 * `open` 이 `on_sch` 면 한 번 판정 창 — 실행기가 일정 호출을 받아들였을 때만 에피소드가 된다.
 */
export interface OpenSpec {
  id: string;
  routes?: string[];
  all_of?: string[][];
  none_of?: string[];
  prev_any?: string[];
  prev_other?: string[];
  prev_none?: string[];
  judge: boolean;
  open: 'always' | 'on_sch';
}

/** 에피소드 상수(rules.json `episode`) — 키는 JSON 그대로. 글자 수는 코드포인트로 센다. */
export interface EpisodeSpec {
  content_kinds: string[];
  judge_kinds: string[];
  prev_lines: number;
  prev_max_min: number;
  line_max: number;
  target_max: number;
  room_places: number;
  trim: {
    over_lines: number;
    over_chars: number;
    to_lines: number;
    to_chars: number;
    keep_last: number;
  };
  close: {
    gap_min: number;
    idle_lines: number;
    idle_lines_group: number;
    max_lines: number;
    max_hours: number;
    false_open: string[];
  };
  close_reasons: Record<string, string>;
}

export interface RulesSpec {
  version: string;
  groups: Record<string, string[]>;
  routes: RouteSpec[];
  opens: OpenSpec[];
  episode: EpisodeSpec;
  kinds: Record<string, string>;
  rules: RuleSpec[];
}

// JSON 은 `cand` · `open` 을 그냥 string 으로 읽는다 — 계약 사본이라 모양은 contract.test 가 지킨다.
export const RULES: RulesSpec = RULES_JSON as unknown as RulesSpec;

export interface Tag {
  kind: string;
  ruleId: string;
  start: number;
  end: number;
}

/** 정규식 `d` 플래그(그룹 위치)를 쓸 수 있는가 — 없는 엔진에서는 그룹 글자로 위치를 찾는다. */
const HAS_INDICES = (() => {
  try {
    new RegExp('', 'd');
    return true;
  } catch {
    return false;
  }
})();

interface CompiledRule {
  id: string;
  kind: string;
  rx: RegExp;
  grouped: boolean;
  deny: readonly string[];
}

/**
 * Python `\s`(`str.isspace`) — JS `\s` 는 U+FEFF 를 넣고 U+001C–001F · U+0085 를 빼서, 그대로 쓰면 같은 글을 Python 과
 * 다르게 태그한다(`normalize.ts` PY_SPACE 와 같은 집합). 소스에 보이지 않는 글자가 섞이지 않게 이스케이프로 적는다.
 */
const PY_SPACE_CLASS =
  '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

/**
 * 패턴의 `\s` · `\S` 를 Python 의 공백 집합으로 바꾼다. 아무 글자(`[\s\S]`)는 양쪽이 같아 그대로 둔다. 문자 집합 안의
 * `\S` 는 바꿀 수 없어 그대로다(지금 계약에 없다).
 */
export function pySpacePattern(pattern: string): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    if (!inClass && pattern.startsWith('[\\s\\S]', i)) {
      out += '[\\s\\S]';
      i += 5;
      continue;
    }
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[i + 1] ?? '';
      if (next === 's') out += inClass ? PY_SPACE_CLASS : `[${PY_SPACE_CLASS}]`;
      else if (next === 'S' && !inClass) out += `[^${PY_SPACE_CLASS}]`;
      else out += ch + next;
      i += 1;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    out += ch;
  }
  return out;
}

/** 캡처 그룹 수 — 빈 문자열과 맞는 갈래를 붙여 실행하면 그룹 수만큼 칸이 생긴다. */
function groupCount(pattern: string): number {
  const m = new RegExp(`${pattern}|`).exec('');
  return m ? m.length - 1 : 0;
}

/** 근거 구간 — 캡처 그룹이 있으면 1번 그룹, 없으면 전체 일치. */
export function matchSpan(m: RegExpMatchArray, grouped: boolean): [number, number] {
  const index = m.index ?? 0;
  if (!grouped) return [index, index + m[0].length];
  const group = m[1];
  if (group === undefined) return [-1, -1];
  const indices = (m as RegExpMatchArray & { indices?: [number, number][] }).indices;
  if (indices?.[1]) return indices[1];
  // 그룹 뒤에 붙는 것은 그룹 글자를 담을 수 없는 꼴(공백 · 문장부호 · ㅋㅎ · 줄 끝)뿐이라 마지막 위치가 곧 그룹
  // 위치다. 앞에 붙는 것은 그룹의 첫 글자일 수 있다 — `agree.end` 의 `[^ 안못]` 은 ‘콜콜’ 의 앞 ‘콜’ 을 먹는다.
  const offset = m[0].lastIndexOf(group);
  return [index + offset, index + offset + group.length];
}

export class RuleEngine {
  readonly version: string;
  private readonly rules: CompiledRule[];
  private readonly candMode: Map<string, boolean | 'alone'>;

  constructor(
    spec: Pick<RulesSpec, 'version' | 'rules'> = RULES,
    { useIndices = HAS_INDICES }: { useIndices?: boolean } = {},
  ) {
    this.version = spec.version;
    this.candMode = new Map(spec.rules.map((r) => [r.id, r.cand ?? true]));
    this.rules = spec.rules.map((r) => {
      const pattern = pySpacePattern(r.pattern);
      return {
        id: r.id,
        kind: r.kind,
        rx: new RegExp(pattern, useIndices ? 'gd' : 'g'),
        grouped: groupCount(pattern) > 0,
        deny: r.deny ?? [],
      };
    });
  }

  /** 태그를 위치 순으로(시작 → 끝, 같으면 규칙 순서). */
  tag(text: string): Tag[] {
    const out: Tag[] = [];
    for (const r of this.rules) {
      for (const m of text.matchAll(r.rx)) {
        const [start, end] = matchSpan(m, r.grouped);
        if (start < 0 || start === end) continue;
        const span = text.slice(start, end);
        if (r.deny.some((d) => span.includes(d))) continue;
        out.push({ kind: r.kind, ruleId: r.id, start, end });
      }
    }
    return out.sort((a, b) => a.start - b.start || a.end - b.end);
  }

  /**
   * `[cand]` 에 보일 태그(학습 쪽 `engine.py shown`) — 숨은 태그(cand false)는 빼고, `'alone'` 태그는 그 메시지에
   * 보통 태그가 없을 때만 남긴다. 0.3.1 에서 더한 동의 어휘가 기존 판정 입력을 바꾸지 않게 하려는 것이다.
   */
  shown(tags: Tag[]): Tag[] {
    const mode = (t: Tag) => this.candMode.get(t.ruleId) ?? true;
    const visible = tags.filter((t) => mode(t) !== false);
    const plain = visible.filter((t) => mode(t) === true);
    return plain.length > 0 ? plain : visible;
  }
}
