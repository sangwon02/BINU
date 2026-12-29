import RULES_TEST from '@/features/assistant/contract/rules_test.json';
import { RULES, RuleEngine, type RulesSpec } from '@/features/assistant/rules/rule-engine';
import { Router } from '@/features/assistant/rules/router';

/**
 * 규칙 · 라우터 — 학습 쪽 `rules/engine.py check` · `agent/router.py check` 와 같은 예문, 같은 판정.
 * 예문 파일은 공유 계약(`rules_test.json`)이라 Python 과 TS 가 같은 표로 검사된다.
 */

interface RuleCase {
  text: string;
  expect?: Record<string, string>;
  absent?: string[];
  route?: string | null;
  ep_route?: string | null;
  open?: string | null;
  /** 앞 줄 — `other` 는 대상과 보낸 사람이 다른 줄. */
  prev?: { text: string; other?: boolean }[];
  plan?: string;
  place?: boolean;
}

const CASES = RULES_TEST as RuleCase[];
const engine = new RuleEngine();
const router = new Router();

describe('RuleEngine (rules_test.json)', () => {
  it.each(CASES.filter((c) => c.expect || c.absent).map((c) => [c.text, c]))('%s', (_text, c) => {
    const got = new Map<string, string[]>();
    for (const t of engine.tag(c.text)) {
      got.set(t.kind, [...(got.get(t.kind) ?? []), c.text.slice(t.start, t.end)]);
    }
    for (const [kind, span] of Object.entries(c.expect ?? {}))
      expect(got.get(kind) ?? []).toContain(span);
    for (const kind of c.absent ?? []) expect(got.has(kind)).toBe(false);
  });

  it('태그는 위치 순서다', () => {
    const tags = engine.tag('토요일 2시에 송정역 어때?');
    const starts = tags.map((t) => t.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it('d 플래그 없이도 같은 태그를 단다', () => {
    const plain = new RuleEngine(undefined, { useIndices: false });
    for (const c of CASES) expect(plain.tag(c.text)).toEqual(engine.tag(c.text));
  });
});

describe('Router (rules_test.json route)', () => {
  it.each(CASES.filter((c) => 'route' in c).map((c) => [`${c.text} plan=${c.plan ?? '-'}`, c]))(
    '%s',
    (_name, c) => {
      const tags = engine.tag(c.text);
      const kinds = new Set(tags.map((t) => t.kind));
      expect(router.route(kinds, c.plan ?? null, Boolean(c.place) || kinds.has('place'))).toBe(
        c.route ?? null,
      );
    },
  );
});

const kindsOf = (text: string) => new Set(engine.tag(text).map((t) => t.kind));
const placeOf = (c: RuleCase, kinds: Set<string>) => Boolean(c.place) || kinds.has('place');

describe('Router (rules_test.json ep_route)', () => {
  it.each(CASES.filter((c) => 'ep_route' in c).map((c) => [`${c.text} plan=${c.plan ?? '-'}`, c]))(
    '%s',
    (_name, c) => {
      const kinds = kindsOf(c.text);
      expect(router.epRoute(kinds, c.plan ?? null, placeOf(c, kinds))).toBe(c.ep_route ?? null);
    },
  );
});

describe('Router (rules_test.json open)', () => {
  it.each(CASES.filter((c) => 'open' in c).map((c) => [`${c.text} plan=${c.plan ?? '-'}`, c]))(
    '%s',
    (_name, c) => {
      const kinds = kindsOf(c.text);
      const got = router.route(kinds, c.plan ?? null, placeOf(c, kinds));
      const every = new Set<string>();
      const other = new Set<string>();
      for (const p of c.prev ?? []) {
        for (const k of kindsOf(p.text)) {
          every.add(k);
          if (p.other) other.add(k);
        }
      }
      expect(router.opener(got, kinds, { every, other })?.id ?? null).toBe(c.open ?? null);
    },
  );
});

describe('Router.opener — 앞 줄 조건(prev_*)', () => {
  // 0.3.2 표에는 prev_* 행이 없다(O3 · O3r 뺌) — 조건 순서만 합성 표로 확인한다.
  const spec: Pick<RulesSpec, 'routes' | 'opens' | 'episode'> = {
    routes: RULES.routes,
    episode: RULES.episode,
    opens: [
      { id: 'R', routes: ['sched.datetime'], judge: true, open: 'always' },
      { id: 'A', all_of: [['date']], prev_any: ['meet'], judge: true, open: 'always' },
      { id: 'B', all_of: [['agree']], prev_other: ['propose'], judge: true, open: 'on_sch' },
      {
        id: 'C',
        all_of: [['time']],
        none_of: ['date'],
        prev_none: ['agree'],
        judge: false,
        open: 'always',
      },
    ],
  };
  const r = new Router(spec);
  const set = (...k: string[]) => new Set(k);
  const prev = (every: string[], other: string[] = []) => ({
    every: set(...every),
    other: set(...other),
  });

  it('routes 행은 경로가 그중 하나일 때만 — null 경로는 맞지 않는다', () => {
    expect(r.opener('sched.datetime', set('date', 'time'))?.id).toBe('R');
    expect(r.opener(null, set('date', 'time'), prev(['meet']))?.id).toBe('A');
    expect(r.opener(null, set('time'))?.id).toBe('C');
  });

  it('prev_any 는 앞 줄 어디에든 그 종류가 있어야', () => {
    expect(r.opener(null, set('date'), prev(['meet']))?.id).toBe('A');
    expect(r.opener(null, set('date'), prev(['agree'])) ?? null).toBeNull();
  });

  it('prev_other 는 보낸 사람이 다른 앞 줄에만 본다', () => {
    expect(r.opener(null, set('agree'), prev(['propose'], ['propose']))?.id).toBe('B');
    expect(r.opener(null, set('agree'), prev(['propose'], [])) ?? null).toBeNull();
  });

  it('prev_none 은 앞 줄 어디에도 없어야 · none_of 는 대상 종류', () => {
    expect(r.opener(null, set('time'), prev(['agree'])) ?? null).toBeNull();
    expect(r.opener(null, set('time'), prev(['meet']))?.id).toBe('C');
    expect(r.opener(null, set('time', 'date'), prev([]))?.id).toBeUndefined();
  });

  it('epRoute — 경로가 먼저, 없으면 판정 종류일 때 ep.open', () => {
    expect(r.epRoute(set('date', 'time'), null, false)).toBe('sched.datetime');
    expect(r.epRoute(set('agree_lead'), null, false)).toBe('ep.open');
    expect(r.epRoute(set('place_ref'), null, false)).toBe('ep.open');
    expect(r.epRoute(set(), null, false)).toBeNull();
  });
});

describe('RuleEngine.shown — [cand] 표시(0.3.1 cand)', () => {
  const shown = (text: string) => engine.shown(engine.tag(text)).map((t) => t.ruleId);

  it('보통 태그가 있으면 alone 태그는 숨는다', () => {
    expect(shown('좋아')).toEqual(['agree.short']);
    expect(shown('그래 좋아')).toEqual(['agree.lead']);
  });

  it('보통 태그가 없으면 alone 태그를 그대로(위치 순서) 보인다', () => {
    expect(shown('알겠습니다')).toEqual(['agree.more']);
    expect(
      engine
        .tag('응 좋아')
        .map((t) => t.ruleId)
        .sort(),
    ).toEqual(['agree.end', 'agree.lead2', 'agree.more'].sort());
    expect(shown('응 좋아').sort()).toEqual(['agree.end', 'agree.lead2', 'agree.more'].sort());
    expect(shown('응 좋아')).toEqual(engine.tag('응 좋아').map((t) => t.ruleId));
  });

  it('부정 · 되묻기는 동의로 잡지 않는다', () => {
    for (const text of ['안 좋아', '예?', '못 가 좋아']) {
      const kinds = engine.tag(text).map((t) => t.kind);
      expect(kinds).not.toContain('agree');
    }
  });

  it('cand false 는 늘 숨는다', () => {
    const hidden = new RuleEngine({
      version: 't',
      rules: [
        { id: 'x.hidden', kind: 'meet', pattern: '보자', cand: false },
        { id: 'x.alone', kind: 'agree', pattern: '좋아', cand: 'alone' },
      ],
    });
    expect(hidden.shown(hidden.tag('좋아 보자')).map((t) => t.ruleId)).toEqual(['x.alone']);
    expect(hidden.shown(hidden.tag('보자'))).toEqual([]);
  });
});

describe('계약 0.3.2', () => {
  it('앱 전용 agree.multi 는 없다 — 계약 규칙만 쓴다', () => {
    expect(RULES.rules.map((r) => r.id)).not.toContain('agree.multi');
    expect(engine.tag('그래 좋아').map((t) => t.ruleId)).not.toContain('agree.multi');
    expect(new RuleEngine().version).toBe(RULES.version);
  });
});
