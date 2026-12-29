import { cpLen, oneLine } from '../normalize';
import type { CardVectorSet, PolicyCard } from '../types';
import { INT8_SCORE_DIVISOR, int8Dot } from './quantize';
import { unpackInt8 } from './card-vectors';

/**
 * 카드 검색 — 규격 5절, B200 `src/policy/retrieve.py` 와 같은 순서 · 같은 점수.
 *
 * 점수: 질의 int8 벡터와 카드 int8 벡터들의 점곱 / 127² 중 최댓값. 규격은 ‘코사인’ 이라 적었지만 B200 은 둘 다 int8 로
 * 바꾼 뒤 다시 정규화하지 않고 점곱한다 — τ 를 그 점수로 정했으므로 그대로 따른다.
 * 순서: 사용자 카드 먼저, 기본 카드 뒤(같은 점수면 앞 것이 앞) — 안정 정렬.
 */

/** 초안이 이보다 짧으면(코드 포인트) 직전 메시지를 앞에 붙여 묻는다. */
export const POLICY_SHORT_QUERY = 12;

/** 판정에 넘기는 카드 수. */
export const POLICY_TOP_K = 3;

/**
 * τ — 최고 점수가 이보다 낮고 `AI 확인` 항목도 걸리지 않으면 판정하지 않는다. B200 pol1 평가(2026-11-14, 세 직군
 * 예시 파일 · 일반 대화 2,627개): τ .845 → 위반 재현율 .831 · 일반 대화 판정 51%, .855 → .789 · 31%, .86 → .737 · 22%,
 * .875 → .512 · 4%. 재현율 목표(.70)를 넉넉히 넘기면서 판정(배터리)을 줄이는 .855 로 둔다. 오발은 모두 1,000개당 1 아래.
 */
export const POLICY_TAU = 0.855;

/** 질의 글 — `query: ` + 한 줄로 편 초안(짧으면 직전 메시지를 앞에). */
export function buildEmbeddingQuery(draft: string, prevText: string | null): string {
  let q = oneLine(draft);
  if (cpLen(q) < POLICY_SHORT_QUERY && prevText) q = `${oneLine(prevText)} ${q}`;
  return `query: ${q}`;
}

export interface ScoredCard {
  card: PolicyCard;
  score: number;
}

/** 카드 묶음과 그 벡터 — 벡터는 `vectorsFit` 으로 맞는지 본 것을 넘긴다. */
export interface CardPool {
  cards: readonly PolicyCard[];
  vectors: CardVectorSet;
}

/** 풀어 둔 벡터 — 같은 묶음을 입력 멈춤마다 다시 풀지 않게. */
const unpacked = new WeakMap<CardVectorSet, Int8Array>();

function vectorsOf(set: CardVectorSet): Int8Array {
  let v = unpacked.get(set);
  if (!v) {
    v = unpackInt8(set.data);
    unpacked.set(set, v);
  }
  return v;
}

/** 묶음 순서대로(사용자 → 기본) 카드마다 최고 점수를 매겨 높은 순으로. 벡터가 없는 카드는 빠진다. */
export function scoreCards(query: Int8Array, pools: readonly CardPool[]): ScoredCard[] {
  const scored: ScoredCard[] = [];
  for (const { cards, vectors } of pools) {
    if (vectors.dims !== query.length) throw new Error('query dims differ from card vectors');
    const data = vectorsOf(vectors);
    const offsets = new Map<string, { at: number; count: number }>();
    let at = 0;
    vectors.cardIds.forEach((id, k) => {
      const count = vectors.counts[k] ?? 0;
      offsets.set(id, { at, count });
      at += count * vectors.dims;
    });
    for (const card of cards) {
      const slot = offsets.get(card.id);
      if (!slot || slot.count === 0) continue;
      let best = -Infinity;
      for (let j = 0; j < slot.count; j += 1) {
        best = Math.max(best, int8Dot(query, data, slot.at + j * vectors.dims));
      }
      scored.push({ card, score: best / INT8_SCORE_DIVISOR });
    }
  }
  // Array.prototype.sort 는 안정 정렬이다 — 같은 점수면 넣은 순서(사용자 카드 먼저).
  return scored.sort((a, b) => b.score - a.score);
}

export function topCards(scored: readonly ScoredCard[], k: number = POLICY_TOP_K): ScoredCard[] {
  return scored.slice(0, k);
}
