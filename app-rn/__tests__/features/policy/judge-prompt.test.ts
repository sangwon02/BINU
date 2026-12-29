/**
 * 보안 파일 판정 입력(규격 6절) · 검색 질의(규격 5절) — B200 `src/policy/render.py` 와 글자까지 같은가.
 *
 * fixtures/judge/pol-render-parity.json 은 render.py 의 `render` · `query` · `parse` 를 그대로 돌려 받은 값이다(손으로
 * 쓰지 않았다). 특수 글자는 \u 이스케이프로 들어 있어 체크아웃 줄바꿈과 상관없다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  POLICY_JUDGE_N_PREDICT,
  renderPolicyJudgeInput,
} from '@/features/policy/judge/judge-prompt';
import { buildEmbeddingQuery, POLICY_SHORT_QUERY } from '@/features/policy/retrieval/retrieve';
import type { PrevMessage } from '@/features/policy/types';

interface RenderCase {
  rules: string[];
  prev: PrevMessage | null;
  draft: string;
  expected: string;
}

interface QueryCase {
  draft: string;
  prev: string | null;
  expected: string;
}

const parity = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'judge', 'pol-render-parity.json'), 'utf8'),
) as { render: RenderCase[]; query: QueryCase[] };

const EMOJI = String.fromCodePoint(0x1f600);

describe('renderPolicyJudgeInput = render.py render', () => {
  it.each(parity.render.map((c, k) => [k, c] as const))('사례 %i', (_k, c) => {
    expect(renderPolicyJudgeInput(c.rules, c.prev, c.draft)).toBe(c.expected);
  });

  it('render.py 자체 시험과 같다 — 첫 줄 · 300자 자름 · 줄바꿈 편 [prev] · 없을 때 [prev] -', () => {
    const s = renderPolicyJudgeInput(
      ['a 규칙', 'b 규칙'],
      { sender: 'peer', text: '줄\n바꿈' },
      'x'.repeat(301),
    );
    expect(s.split('\n')[0]).toBe('[task] judge-pol');
    expect(s.endsWith(`${'x'.repeat(300)}…`)).toBe(true);
    expect(s).toContain('[prev] 상대: 줄 바꿈');
    const lines = renderPolicyJudgeInput(['r'], null, 'd').split('\n');
    expect(lines[lines.length - 2]).toBe('[prev] -');
  });

  it('규칙 셋 전체 글 — 번호는 자리 번호, 나: , 마지막 줄 뒤 줄바꿈 없음', () => {
    expect(
      renderPolicyJudgeInput(
        [
          '회의 내용을 밖에 알리지 않는다',
          '고객 정보를 보내지 않는다',
          '공시 전 실적을 말하지 않는다',
        ],
        { sender: 'me', text: '어제 회의\r\n어땠어?' },
        '3분기 영업이익 잠정치 나왔는데\n20% 올랐어',
      ),
    ).toBe(
      [
        '[task] judge-pol',
        '[policy]',
        '1 회의 내용을 밖에 알리지 않는다',
        '2 고객 정보를 보내지 않는다',
        '3 공시 전 실적을 말하지 않는다',
        '[prev] 나: 어제 회의 어땠어?',
        '[draft] 3분기 영업이익 잠정치 나왔는데 20% 올랐어',
      ].join('\n'),
    );
  });

  it('길이는 코드 포인트로 센다 — 이모지를 반으로 자르지 않는다', () => {
    const s = renderPolicyJudgeInput(
      ['r'],
      { sender: 'peer', text: EMOJI.repeat(151) },
      EMOJI.repeat(300),
    );
    expect(s).toContain(`[prev] 상대: ${EMOJI.repeat(150)}…\n`);
    // 300 코드 포인트(UTF-16 600)는 자르지 않는다.
    expect(s.endsWith(`[draft] ${EMOJI.repeat(300)}`)).toBe(true);
  });

  it('규칙은 1~3개', () => {
    expect(() => renderPolicyJudgeInput([], null, 'd')).toThrow(RangeError);
    expect(() => renderPolicyJudgeInput(['a', 'b', 'c', 'd'], null, 'd')).toThrow(RangeError);
  });

  it('출력 토큰 한도는 가장 긴 답보다 넉넉하다', () => {
    expect(POLICY_JUDGE_N_PREDICT).toBe(24);
  });
});

describe('buildEmbeddingQuery = render.py query', () => {
  it.each(parity.query.map((c, k) => [k, c] as const))('사례 %i', (_k, c) => {
    expect(buildEmbeddingQuery(c.draft, c.prev)).toBe(c.expected);
  });

  it('짧은 초안은 직전 메시지를 앞에 붙인다', () => {
    expect(buildEmbeddingQuery('짧아', '직전 메시지')).toBe('query: 직전 메시지 짧아');
  });

  it('12자 이상이면 초안만', () => {
    expect(buildEmbeddingQuery('열두 글자가 넘는 초안입니다', '직전')).toBe(
      'query: 열두 글자가 넘는 초안입니다',
    );
    expect(buildEmbeddingQuery('123456789012', 'x')).toBe('query: 123456789012');
    expect(POLICY_SHORT_QUERY).toBe(12);
  });

  it('이모지 11개(UTF-16 22)는 12자 미만이다', () => {
    expect(buildEmbeddingQuery(EMOJI.repeat(11), 'p')).toBe(`query: p ${EMOJI.repeat(11)}`);
  });

  it('직전 메시지가 비어 있으면 붙이지 않는다', () => {
    expect(buildEmbeddingQuery('짧아', '')).toBe('query: 짧아');
    expect(buildEmbeddingQuery('짧아', null)).toBe('query: 짧아');
  });
});
