import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { INTENTS, REASONS, SKIPS, TRIGGERS } from '@/features/assistant/agent-plan';
import SCHEMA from '@/features/assistant/contract/agentplan.schema.json';
import VERSION from '@/features/assistant/contract/contract-version.json';
import { TEACHER_SYSTEM } from '@/features/assistant/contract/teacher-prompt';
import {
  RULES,
  RuleEngine,
  matchSpan,
  pySpacePattern,
} from '@/features/assistant/rules/rule-engine';
import RULES_TEST from '@/features/assistant/contract/rules_test.json';

/**
 * 공유 계약 — `scripts/sync-ai-contract.mjs` 가 가져온 사본이 손대지 않은 그대로인지, TS 상수가 학습 쪽 스키마와
 * 같은지, 정규식이 JS 에서 Python 과 같은 구간을 잡는지.
 */

const CONTRACT = join(__dirname, '..', '..', '..', 'src', 'features', 'assistant', 'contract');
// 원본 해시는 LF 기준이다 — Windows(core.autocrlf=true)로 받은 사본은 CRLF 라 줄끝을 맞춘 뒤 잰다.
const sha256 = (file: string) =>
  createHash('sha256')
    .update(readFileSync(join(CONTRACT, file), 'utf8').replace(/\r\n/g, '\n'))
    .digest('hex');

type JsonSchema = {
  enum?: unknown[];
  anyOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
};

function collectEnums(node: JsonSchema, key: string, out: Set<string>): Set<string> {
  node.properties?.[key]?.enum?.forEach((v) => out.add(String(v)));
  node.anyOf?.forEach((n) => collectEnums(n, key, out));
  Object.values(node.properties ?? {}).forEach((n) => collectEnums(n, key, out));
  if (node.items) collectEnums(node.items, key, out);
  return out;
}

describe('assistant contract', () => {
  it('사본이 원본 해시와 같다 (손으로 고치지 않았다)', () => {
    expect(sha256('rules.json')).toBe(VERSION.sources['rules/rules.json']);
    expect(sha256('rules_test.json')).toBe(VERSION.sources['rules/rules_test.json']);
    expect(VERSION.rules).toBe(RULES.version);
  });

  it('TS enum 이 AgentPlan 스키마와 같다', () => {
    const schema = SCHEMA as unknown as JsonSchema;
    expect([...collectEnums(schema, 'r', new Set())].sort()).toEqual([...REASONS].sort());
    expect([...collectEnums(schema, 'in', new Set())].sort()).toEqual([...INTENTS].sort());
    expect([...collectEnums(schema, 'tr', new Set())].sort()).toEqual([...TRIGGERS].sort());
    expect([...collectEnums(schema, 's', new Set())].sort()).toEqual([...SKIPS].sort());
  });

  it('교사 프롬프트가 비어 있지 않고 입력 형식을 설명한다', () => {
    expect(TEACHER_SYSTEM).toContain('[target]');
    expect(TEACHER_SYSTEM).toContain('"n":"sch"');
  });

  it('모든 규칙이 JS 정규식으로 컴파일된다', () => {
    for (const r of RULES.rules) {
      expect(() => new RegExp(r.pattern, 'g')).not.toThrow();
      expect(() => new RegExp(pySpacePattern(r.pattern), 'g')).not.toThrow();
    }
  });

  it('공백(\\s)은 Python 의 집합이다 — U+FEFF 는 공백이 아니고 U+0085 · U+001C 는 공백', () => {
    // Python re(rules 0.3.2)로 잰 답: agree.lead · agree.lead2 의 뒤쪽 조건 `(?=[^ ,!~.?ㅋㅎ^\s])`.
    const cases: [string, boolean][] = [
      ['좋아 ﻿연락할게', true],
      ['응 ﻿연락할게', true],
      ['좋아 \u0085토요일', false],
      ['좋아 \u001C토요일', false],
      ['좋아 연락할게', true],
    ];
    for (const useIndices of [true, false]) {
      const engine = new RuleEngine(RULES, { useIndices });
      for (const [text, lead] of cases) {
        const kinds = engine.tag(text).map((t) => t.kind);
        expect([text, kinds.includes('agree_lead')]).toEqual([text, lead]);
      }
    }
    // 아무 글자(`[\s\S]`)는 그대로, 문자 집합 밖의 `\s` 는 묶어서 바꾼다.
    expect(pySpacePattern('a(?![\\s\\S])')).toBe('a(?![\\s\\S])');
    expect(new RegExp(pySpacePattern('^\\s$')).test('﻿')).toBe(false);
    expect(new RegExp(pySpacePattern('^\\s$')).test('\u0085')).toBe(true);
    expect(new RegExp(pySpacePattern('^\\S$')).test('﻿')).toBe(true);
    expect(new RegExp(pySpacePattern('^[^\\s]$')).test('\u001F')).toBe(false);
  });

  it('d 플래그가 없는 엔진의 그룹 위치 계산이 d 플래그와 같다', () => {
    // 예문 + 그룹 앞에 그룹 글자가 붙을 수 있는 꼴(agree.end 의 `[^ 안못]` 이 앞 ‘콜’ 을 먹는다).
    const texts = [
      ...(RULES_TEST as { text: string }[]).map((c) => c.text),
      '콜콜',
      '좋아좋아',
      '나나도',
      '오케이오케이',
      'ㅇㅋ ㅇㅋ',
      'ㅇㅇㅋ',
      '좋아 ﻿연락할게',
      '좋아 \u0085토요일',
    ];
    for (const r of RULES.rules) {
      const pattern = pySpacePattern(r.pattern);
      const withIndices = new RegExp(pattern, 'gd');
      const plain = new RegExp(pattern, 'g');
      const grouped = (new RegExp(`${pattern}|`).exec('')?.length ?? 1) > 1;
      for (const text of texts) {
        const a = [...text.matchAll(withIndices)].map((m) => matchSpan(m, grouped));
        const b = [...text.matchAll(plain)].map((m) => matchSpan(m, grouped));
        expect(b).toEqual(a);
      }
    }
  });
});
