import { fromBase64, toBase64 } from '@/crypto/encoding';

import { EmbedAbortedError, type Embedder } from '../embedding/embedder';
import type { CardVectorSet, PolicyCard } from '../types';
import { quantizeInt8 } from './quantize';

/**
 * 카드 검색 벡터 — 카드마다 규칙 + 위반 예문 앞 둘(최대 3개)을 `passage: ` 를 붙여 임베딩하고 int8 로 남긴다
 * (규격 5절, B200 `render.py` 의 `passages`). 가져올 때 한 번 계산해 정책과 함께 저장한다 — 원문 대신 숫자만 남는다.
 */

/** 카드 하나의 벡터 수 상한 — 규칙 1 + 위반 2. */
export const CARD_PASSAGES_MAX = 3;

export function cardPassages(card: Pick<PolicyCard, 'passages'>): string[] {
  return card.passages.slice(0, CARD_PASSAGES_MAX).map((p) => `passage: ${p}`);
}

/** 카드 묶음의 벡터를 계산한다 — 취소되면 `EmbedAbortedError`. 카드가 없으면 빈 묶음. */
export async function computeCardVectors(
  cards: readonly PolicyCard[],
  embedder: Embedder,
  signal?: AbortSignal,
): Promise<CardVectorSet> {
  const vectors: Int8Array[] = [];
  const counts: number[] = [];
  for (const card of cards) {
    const passages = cardPassages(card);
    for (const passage of passages) {
      if (signal?.aborted) throw new EmbedAbortedError();
      vectors.push(quantizeInt8(await embedder.embed(passage, signal)));
    }
    counts.push(passages.length);
  }
  const dims = vectors[0]?.length ?? embedder.dims;
  if (vectors.some((v) => v.length !== dims) || (embedder.dims > 0 && dims !== embedder.dims)) {
    throw new Error('card vectors have mixed dims');
  }
  return {
    modelId: embedder.modelId,
    dims,
    cardIds: cards.map((c) => c.id),
    counts,
    data: packInt8(vectors),
  };
}

/** int8 벡터들을 이어 붙여 base64 로. */
export function packInt8(vectors: readonly Int8Array[]): string {
  const total = vectors.reduce((n, v) => n + v.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const v of vectors) {
    bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.length), at);
    at += v.length;
  }
  return toBase64(bytes);
}

export function unpackInt8(data: string): Int8Array {
  const bytes = fromBase64(data);
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

/**
 * 저장된 벡터를 이 카드들 · 이 모델에 그대로 쓸 수 있나 — 모델이 바뀌었거나 카드 id · 순서 · 개수가 다르면 다시
 * 계산한다. 새로 가져온 정책은 벡터가 비어 있다(카드 글이 바뀌어도 id 는 같을 수 있어서).
 */
export function vectorsFit(
  set: CardVectorSet | null,
  cards: readonly PolicyCard[],
  modelId: string,
): set is CardVectorSet {
  if (!set || set.modelId !== modelId || set.dims <= 0) return false;
  if (set.cardIds.length !== cards.length || set.counts.length !== cards.length) return false;
  for (let k = 0; k < cards.length; k += 1) {
    if (set.cardIds[k] !== cards[k].id) return false;
    if (set.counts[k] !== cardPassages(cards[k]).length) return false;
  }
  const total = set.counts.reduce((n, c) => n + c, 0);
  return decodedLength(set.data) === total * set.dims;
}

/** base64 를 풀지 않고 바이트 수만. */
function decodedLength(data: string): number {
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - pad;
}
