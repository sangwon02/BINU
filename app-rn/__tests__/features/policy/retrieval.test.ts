/**
 * 카드 검색(규격 5절) — B200 `src/policy/retrieve.py` 와 같은 셈: 질의 · 카드 둘 다 int8(짝수 쪽 맞춤), 점수는
 * 점곱 / 127², 카드마다 최댓값, 사용자 카드 → 기본 카드 순 안정 정렬.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { baseCards } from '@/features/policy/compile';
import { EmbedAbortedError, FakeEmbedder } from '@/features/policy/embedding/embedder';
import {
  cardPassages,
  computeCardVectors,
  packInt8,
  unpackInt8,
  vectorsFit,
} from '@/features/policy/retrieval/card-vectors';
import {
  INT8_SCORE_DIVISOR,
  int8Dot,
  l2Normalize,
  quantizeInt8,
  roundHalfEven,
} from '@/features/policy/retrieval/quantize';
import {
  POLICY_TAU,
  POLICY_TOP_K,
  scoreCards,
  topCards,
} from '@/features/policy/retrieval/retrieve';
import type { CardVectorSet, PolicyCard, PolicyFileKey } from '@/features/policy/types';

function card(id: string, origin: PolicyFileKey = 'my', passages: string[] = ['규칙']): PolicyCard {
  return { id, title: `제목 ${id}`, rule: passages[0] ?? '규칙', origin, passages };
}

/** 카드마다 int8 벡터 목록을 받아 묶음으로. */
function vectorSet(entries: [PolicyCard, number[][]][], modelId = 'm', dims = 3): CardVectorSet {
  return {
    modelId,
    dims,
    cardIds: entries.map(([c]) => c.id),
    counts: entries.map(([, vs]) => vs.length),
    data: packInt8(entries.flatMap(([, vs]) => vs.map((v) => Int8Array.from(v)))),
  };
}

describe('int8 셈', () => {
  it('짝수 쪽 맞춤(torch.round)', () => {
    expect(roundHalfEven(0.5)).toBe(0);
    expect(roundHalfEven(1.5)).toBe(2);
    expect(roundHalfEven(2.5)).toBe(2);
    expect(roundHalfEven(-2.5)).toBe(-2);
    expect(roundHalfEven(-1.5)).toBe(-2);
    expect(roundHalfEven(-0.5) === 0).toBe(true);
    expect(roundHalfEven(0.49)).toBe(0);
    expect(roundHalfEven(-1.7)).toBe(-2);
    expect(roundHalfEven(126.6)).toBe(127);
  });

  it('정규화 → ×127 → 맞춤 → ±127', () => {
    expect(Array.from(quantizeInt8([1, 0, 0]))).toEqual([127, 0, 0]);
    expect(Array.from(quantizeInt8([0, -2, 0]))).toEqual([0, -127, 0]);
    // 0.6×127 = 76.2 → 76, 0.8×127 = 101.6 → 102
    expect(Array.from(quantizeInt8([3, 4]))).toEqual([76, 102]);
    // 아주 큰 값도 −127~127 안
    const q = quantizeInt8([1e30, -1e30, 1]);
    expect(Math.max(...q)).toBeLessThanOrEqual(127);
    expect(Math.min(...q)).toBeGreaterThanOrEqual(-127);
  });

  it('길이 0 벡터는 0 벡터(NaN 이 아니다)', () => {
    expect(Array.from(l2Normalize([0, 0, 0]))).toEqual([0, 0, 0]);
    expect(Array.from(quantizeInt8([0, 0]))).toEqual([0, 0]);
  });

  it('점곱 — 묶음 안의 시작 자리', () => {
    const a = Int8Array.from([1, 2, 3]);
    const b = Int8Array.from([9, 9, 9, 4, 5, 6]);
    expect(int8Dot(a, b)).toBe(54);
    expect(int8Dot(a, b, 3)).toBe(32);
    expect(INT8_SCORE_DIVISOR).toBe(16129);
  });

  it('묶어 base64 로 남기고 다시 풀면 같다(음수 포함)', () => {
    const vs = [Int8Array.from([-127, -1, 0]), Int8Array.from([1, 64, 127])];
    expect(Array.from(unpackInt8(packInt8(vs)))).toEqual([-127, -1, 0, 1, 64, 127]);
    expect(Array.from(unpackInt8(packInt8([])))).toEqual([]);
  });
});

describe('scoreCards · topCards', () => {
  const q = Int8Array.from([127, 0, 0]);

  it('점수 = 점곱 / 127², 카드 벡터 중 최댓값', () => {
    const c = card('my-01');
    const scored = scoreCards(q, [
      {
        cards: [c],
        vectors: vectorSet([
          [
            c,
            [
              [0, 127, 0],
              [64, 0, 0],
              [-127, 0, 0],
            ],
          ],
        ]),
      },
    ]);
    expect(scored).toEqual([{ card: c, score: (127 * 64) / 16129 }]);
  });

  it('같은 점수면 사용자 카드가 앞(묶음 순서) — 안정 정렬', () => {
    const mine = card('my-01');
    const base = card('base-01', 'base');
    const v = [[100, 0, 0]];
    const scored = scoreCards(q, [
      { cards: [mine], vectors: vectorSet([[mine, v]]) },
      { cards: [base], vectors: vectorSet([[base, v]]) },
    ]);
    expect(scored.map((s) => s.card.id)).toEqual(['my-01', 'base-01']);
  });

  it('높은 순 상위 3장', () => {
    const cards = [10, 90, 50, 127, 70].map((x, k) => [card(`my-0${k + 1}`), [[x, 0, 0]]] as const);
    const set = vectorSet(cards.map(([c, v]) => [c, v.map((r) => [...r])]));
    const top = topCards(scoreCards(q, [{ cards: cards.map(([c]) => c), vectors: set }]));
    expect(top.map((s) => s.card.id)).toEqual(['my-04', 'my-02', 'my-05']);
    expect(POLICY_TOP_K).toBe(3);
  });

  it('벡터가 없는 카드는 빠진다', () => {
    const a = card('my-01');
    const b = card('my-02');
    const scored = scoreCards(q, [{ cards: [a, b], vectors: vectorSet([[a, [[1, 0, 0]]]]) }]);
    expect(scored.map((s) => s.card.id)).toEqual(['my-01']);
  });

  it('차원이 다르면 던진다', () => {
    const a = card('my-01');
    expect(() =>
      scoreCards(Int8Array.from([1, 0]), [{ cards: [a], vectors: vectorSet([[a, [[1, 0, 0]]]]) }]),
    ).toThrow();
  });

  it('τ 는 자리표시 값', () => {
    expect(POLICY_TAU).toBeGreaterThan(0);
    expect(POLICY_TAU).toBeLessThan(1);
  });
});

describe('카드 벡터 계산', () => {
  /** 글자 코드 합으로 정한 3차원 — 같은 글은 같은 벡터. */
  const embedder = () =>
    new FakeEmbedder(
      (text) => {
        const sum = [...text].reduce((n, ch) => n + (ch.codePointAt(0) ?? 0), 0);
        return [1 + (sum % 7), 1 + (sum % 11), 1 + (sum % 13)];
      },
      'fake-e5',
      3,
    );

  it('기본 카드 글 = render.py passages(규칙 + 위반 앞 둘, passage: 앞머리)', () => {
    const golden = JSON.parse(
      readFileSync(join(__dirname, 'fixtures', 'golden', 'base.json'), 'utf8'),
    ) as { cards: { id: string; rule: string; violate: string[] }[] };
    const cards = baseCards();
    expect(cards.map((c) => c.id)).toEqual(golden.cards.map((c) => c.id));
    cards.forEach((c, k) => {
      const g = golden.cards[k];
      expect(cardPassages(c)).toEqual(
        [g.rule, ...g.violate.slice(0, 2)].map((t) => `passage: ${t}`),
      );
    });
  });

  it('카드마다 최대 3개를 passage: 로 임베딩해 int8 로 묶는다', async () => {
    const e = embedder();
    const cards = [
      card('my-01', 'my', ['규칙 가', '위반 가', '위반 나']),
      card('my-02', 'my', ['규칙 나', '위반 다']),
      card('my-03', 'my', ['규칙 다', '위반 라', '위반 마', '넷째는 쓰지 않는다']),
    ];
    const set = await computeCardVectors(cards, e);
    expect(set.modelId).toBe('fake-e5');
    expect(set.dims).toBe(3);
    expect(set.cardIds).toEqual(['my-01', 'my-02', 'my-03']);
    expect(set.counts).toEqual([3, 2, 3]);
    expect(e.calls.every((t) => t.startsWith('passage: '))).toBe(true);
    expect(e.calls).toHaveLength(8);
    expect(e.calls).not.toContain('passage: 넷째는 쓰지 않는다');
    const data = unpackInt8(set.data);
    expect(data).toHaveLength(8 * 3);
    // 첫 벡터 = 첫 글을 정규화 · int8 로 바꾼 것
    const first = quantizeInt8(await embedder().embed('passage: 규칙 가'));
    expect(Array.from(data.slice(0, 3))).toEqual(Array.from(first));
    expect(vectorsFit(set, cards, 'fake-e5')).toBe(true);
  });

  it('계산한 벡터로 찾으면 같은 글의 카드가 1등', async () => {
    const e = embedder();
    const cards = baseCards();
    const set = await computeCardVectors(cards, e);
    const target = cards[1];
    const query = quantizeInt8(await e.embed(`passage: ${target.passages[0]}`));
    const [best] = scoreCards(query, [{ cards, vectors: set }]);
    expect(best.card.id).toBe(target.id);
    expect(best.score).toBeCloseTo(int8Dot(query, query) / 16129, 10);
  });

  it('취소되면 멈춘다', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      computeCardVectors([card('my-01')], embedder(), controller.signal),
    ).rejects.toBeInstanceOf(EmbedAbortedError);
  });

  it('모델 · 카드 id · 순서 · 개수가 다르면 다시 계산할 것', async () => {
    const cards = [card('my-01', 'my', ['a', 'b']), card('my-02', 'my', ['c'])];
    const set = await computeCardVectors(cards, embedder());
    expect(vectorsFit(set, cards, 'other-model')).toBe(false);
    expect(vectorsFit(set, [cards[1], cards[0]], 'fake-e5')).toBe(false);
    expect(vectorsFit(set, [cards[0]], 'fake-e5')).toBe(false);
    expect(vectorsFit(set, [cards[0], card('my-02', 'my', ['c', 'd'])], 'fake-e5')).toBe(false);
    expect(vectorsFit(null, cards, 'fake-e5')).toBe(false);
    expect(vectorsFit({ ...set, data: packInt8([Int8Array.from([1])]) }, cards, 'fake-e5')).toBe(
      false,
    );
  });

  it('카드가 없으면 빈 묶음이고 그대로 맞다', async () => {
    const set = await computeCardVectors([], embedder());
    expect(set).toEqual({ modelId: 'fake-e5', dims: 3, cardIds: [], counts: [], data: '' });
    expect(vectorsFit(set, [], 'fake-e5')).toBe(true);
  });
});
