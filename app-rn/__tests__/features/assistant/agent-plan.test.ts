import { checkPlan } from '@/features/assistant/agent-plan';

/**
 * AgentPlan 형식 검사 — 학습 쪽 `label/prompt.py check` 와 같은 사유. 앞의 예시들은 B200 에서 사전학습
 * 모델(Qwen3.5-0.8B Q8_0)이 실제로 낸 출력이다(2026-10-30 smoke).
 */
describe('checkPlan', () => {
  it.each([
    ['{"i":0,"r":"no_travel"}'],
    ['{"i":0,"r":"past_or_cancelled"}'],
    [
      '{"i":1,"p":"same","t":[{"n":"sch","in":"confirm","d":["토요일","m5"],"h":["저녁 6시","m5"],"l":["을지로 3가","m6"]},{"n":"app1","tr":"confirm","dst":["을지로 3가","m6"]}]}',
    ],
    ['{"i":1,"p":"same","t":[{"n":"app1","tr":"context","dst":["송정역","m3"]}]}'],
    [
      '{"i":1,"p":"same","t":[{"n":"sch","in":"confirm","d":["내일","m2"],"h":["8시","m2"]}],"s":"no_travel"}',
    ],
  ])('통과: %s', (text) => {
    expect(checkPlan(JSON.parse(text))).toBeNull();
  });

  it.each([
    [null, 'i'],
    [{ i: 2 }, 'i'],
    [{ i: true }, 'i'],
    [{ i: 0, r: 'casual_chat', x: 1 }, 'keys'],
    [{ i: 0, r: 'bogus' }, 'i0'],
    [{ i: 0, r: 'casual_chat', p: 'same' }, 'i0'],
    [{ i: 1, t: [] }, 't'],
    [{ i: 1, r: 'casual_chat', t: [{ n: 'app1', tr: 'context', dst: ['a', 'm1'] }] }, 't'],
    [{ i: 1, s: 'maybe', t: [{ n: 'app1', tr: 'context', dst: ['a', 'm1'] }] }, 's'],
    [{ i: 1, p: 'other', t: [{ n: 'app1', tr: 'context', dst: ['a', 'm1'] }] }, 'p'],
    [{ i: 1, p: 'same', t: [{ n: 'foo' }] }, 'n'],
    [{ i: 1, p: 'same', t: [{ n: 'sch', in: 'plan' }] }, 'sch'],
    [{ i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', x: 1 }] }, 'sch'],
    [{ i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', d: ['', 'm1'] }] }, 'slot'],
    [{ i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: 'a' }] }, 'app1'],
    [{ i: 1, p: 'same', t: [{ n: 'app1', tr: 'walk', dst: ['a', 'm1'] }] }, 'app1'],
    [
      {
        i: 1,
        p: 'same',
        t: [
          { n: 'app1', tr: 'context', dst: ['a', 'm1'] },
          { n: 'app1', tr: 'confirm', dst: ['a', 'm1'] },
        ],
      },
      'dup_call',
    ],
    [{ i: 1, t: [{ n: 'sch', in: 'confirm' }] }, 'p'],
  ])('거부: %j → %s', (label, reason) => {
    expect(checkPlan(label)).toBe(reason);
  });
});
