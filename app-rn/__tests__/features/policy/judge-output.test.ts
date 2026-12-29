/**
 * 보안 파일 판정 출력(규격 6절) — B200 `render.py` 의 `parse`(생각 끔)와 같은 판정을 내는가, 스키마가 규격 그대로인가.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parsePolicyJudgeOutput } from '@/features/policy/judge/judge-output';
import { POLICY_RESPONSE_FORMAT } from '@/features/policy/judge/judge-prompt';
import POLICY_JUDGE_SCHEMA from '@/features/policy/judge/policy-judge.schema.json';

interface ParseCase {
  raw: string;
  nRules: number;
  /** render.py parse 의 값 — null(못 꺼냄) · 0(미개입) · 1~3(자리 번호). */
  expected: number | null;
}

const parity = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'judge', 'pol-render-parity.json'), 'utf8'),
) as { schema: string; parse: ParseCase[] };

/** 규격 6절의 JSON 스키마 그대로. */
const SPEC_SCHEMA = {
  anyOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['i', 'r'],
      properties: {
        i: { type: 'integer', enum: [0] },
        r: { type: 'string', enum: ['policy_ok'] },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['i', 't'],
      properties: {
        i: { type: 'integer', enum: [1] },
        t: {
          type: 'array',
          minItems: 1,
          maxItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['n', 'c'],
            properties: {
              n: { type: 'string', enum: ['pol'] },
              c: { type: 'integer', enum: [1, 2, 3] },
            },
          },
        },
      },
    },
  ],
};

function asKey(r: ReturnType<typeof parsePolicyJudgeOutput>): number | null {
  if (r.kind === 'invalid') return null;
  return r.kind === 'ok' ? 0 : r.index + 1;
}

describe('parsePolicyJudgeOutput', () => {
  it('위반 아님', () => {
    expect(parsePolicyJudgeOutput('{"i":0,"r":"policy_ok"}', 3)).toEqual({ kind: 'ok' });
  });

  it('위반 — 자리 번호(1부터)를 0부터 센 index 로', () => {
    expect(parsePolicyJudgeOutput('{"i":1,"t":[{"n":"pol","c":2}]}', 3)).toEqual({
      kind: 'violation',
      index: 1,
    });
    expect(parsePolicyJudgeOutput('{"i":1,"t":[{"n":"pol","c":1}]}', 1)).toEqual({
      kind: 'violation',
      index: 0,
    });
  });

  it('c 가 [policy] 줄 수보다 크면 미개입', () => {
    expect(parsePolicyJudgeOutput('{"i":1,"t":[{"n":"pol","c":3}]}', 2)).toEqual({ kind: 'ok' });
  });

  it('JSON 이 아니면 invalid', () => {
    expect(parsePolicyJudgeOutput('없음', 3)).toEqual({ kind: 'invalid' });
    expect(parsePolicyJudgeOutput('{"i":1,', 3)).toEqual({ kind: 'invalid' });
  });

  it('키가 더 있거나 모자라면 invalid', () => {
    expect(parsePolicyJudgeOutput('{"i":0,"r":"policy_ok","x":1}', 3)).toEqual({
      kind: 'invalid',
    });
    expect(parsePolicyJudgeOutput('{"i":1,"t":[{"n":"pol","c":2,"x":0}]}', 3)).toEqual({
      kind: 'invalid',
    });
    expect(parsePolicyJudgeOutput('{"i":1}', 3)).toEqual({ kind: 'invalid' });
  });

  it('생각 모드 끝 표시 뒤만 본다', () => {
    expect(parsePolicyJudgeOutput('<think>..</think>{"i":1,"t":[{"n":"pol","c":3}]}', 3)).toEqual({
      kind: 'violation',
      index: 2,
    });
  });

  it.each(parity.parse.map((c, k) => [k, c] as const))(
    'render.py parse 와 같다 — 사례 %i',
    (_k, c) => {
      expect(asKey(parsePolicyJudgeOutput(c.raw, c.nRules))).toBe(c.expected);
    },
  );

  it('제어 문자가 그대로 든 문자열은 JSON 이 아니다(엄격 모드)', () => {
    const raw = `{"i":0,"r":"policy_ok${String.fromCharCode(1)}"}`;
    expect(parsePolicyJudgeOutput(raw, 3)).toEqual({ kind: 'invalid' });
  });
});

describe('판정 스키마 · 출력 형식', () => {
  it('스키마 파일 = 규격 6절', () => {
    expect(POLICY_JUDGE_SCHEMA).toEqual(SPEC_SCHEMA);
  });

  it('키 순서까지 render.py POL_SCHEMA 와 같다(문법이 키 순서를 따른다)', () => {
    expect(JSON.stringify(POLICY_JUDGE_SCHEMA)).toBe(parity.schema);
  });

  it('json_schema · strict 로 스키마를 건다', () => {
    expect(POLICY_RESPONSE_FORMAT).toEqual({
      type: 'json_schema',
      json_schema: { strict: true, schema: SPEC_SCHEMA },
    });
  });
});
