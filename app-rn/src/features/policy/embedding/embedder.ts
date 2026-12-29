import { l2Normalize } from '../retrieval/quantize';

/**
 * 임베딩 — 글 하나를 L2 정규화한 벡터로(규격 5절, e5 방식 평균 풀링). 앞머리(`query: ` · `passage: `)는 부르는 쪽이
 * 붙인다 — 질의와 카드 글이 다른 앞머리를 받기 때문이다.
 */
export interface Embedder {
  readonly modelId: string;
  readonly dims: number;
  embed(text: string, signal?: AbortSignal): Promise<Float32Array>;
  /** 모델을 내린다 — 돌던 계산이 끝난 뒤에 푼다. 다시 부르면 다시 올린다. */
  release(): Promise<void>;
}

/** 취소 · 내리는 중에 줄 섰던 호출. */
export class EmbedAbortedError extends Error {
  constructor() {
    super('embedding aborted');
    this.name = 'EmbedAbortedError';
  }
}

/** 시험용 — 글 → 숫자 목록을 정해 둔 함수로 낸다(정규화는 진짜처럼 한다). 받은 글을 남긴다. */
export class FakeEmbedder implements Embedder {
  readonly calls: string[] = [];
  released = 0;

  constructor(
    private readonly fn: (text: string) => number[],
    readonly modelId: string = 'fake',
    readonly dims: number = 0,
  ) {}

  async embed(text: string, signal?: AbortSignal): Promise<Float32Array> {
    if (signal?.aborted) throw new EmbedAbortedError();
    this.calls.push(text);
    const v = this.fn(text);
    if (this.dims > 0 && v.length !== this.dims) throw new Error('fake embedding dims mismatch');
    return l2Normalize(v);
  }

  async release(): Promise<void> {
    this.released += 1;
  }
}
