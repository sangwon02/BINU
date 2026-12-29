import type { ScriptLine } from './scripted-engine';

/**
 * 시연용 대본 — 라임이 프로토타입(장면 2 · 4 · 6)의 모의 대화에 고정 판정을 단다.
 *
 * 개발자 화면에서 엔진을 ‘scripted’ 로 바꾸면 사전학습 모델의 판정이 흔들려도 이 흐름이 그대로 나온다.
 * 판정은 학습 데이터와 같은 짧은 키 형식이고, 값은 대화에 글자 그대로 있는 것만 쓴다(실행기가 그대로 검증한다).
 */
export const DEMO_SCRIPT: ScriptLine[] = [
  // 장면 2 — 캡디고 동창: 제안 → 장소 → 합의
  {
    match: '토요일 저녁 6시 어때?',
    plan: {
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'target'], h: ['저녁 6시', 'target'] }],
    },
  },
  {
    match: '좋아! 을지로 3가 어때?',
    plan: {
      i: 1,
      p: 'same',
      t: [
        { n: 'sch', in: 'propose', l: ['을지로 3가', 'target'] },
        { n: 'app1', tr: 'context', dst: ['을지로 3가', 'target'] },
      ],
    },
  },
  {
    match: '좋아 그때 봐 ㅎㅎ',
    plan: {
      i: 1,
      p: 'same',
      t: [
        {
          n: 'sch',
          in: 'confirm',
          d: ['토요일', 'mem'],
          h: ['저녁 6시', 'mem'],
          l: ['을지로 3가', 'mem'],
        },
        { n: 'app1', tr: 'confirm', dst: ['을지로 3가', 'mem'] },
      ],
    },
  },
  // 장면 4 — 이동 질문
  {
    match: /을지로 ?3가까지 얼마나 걸려/,
    plan: { i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: ['을지로 3가', 'target'] }] },
  },
  // 장면 6 — 엄마: 겹치는 일정
  {
    match: '토요일 저녁 6시에 할머니 댁 갈 수 있니?',
    plan: {
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'target'], h: ['저녁 6시', 'target'] }],
    },
  },
  {
    match: '네 갈게요',
    plan: {
      i: 1,
      p: 'same',
      s: 'no_place',
      t: [{ n: 'sch', in: 'confirm', d: ['토요일', 'mem'], h: ['저녁 6시', 'mem'] }],
    },
  },
];
