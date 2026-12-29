import { Platform } from 'react-native';
import { initLlama, type LlamaContext } from 'llama.rn';

import { cpSlice } from '../normalize';
import { l2Normalize } from '../retrieval/quantize';
import { EmbedAbortedError, type Embedder } from './embedder';

/**
 * llama.rn 임베딩 — 카드 검색 모델(multilingual-e5-small GGUF)을 판정 모델과 **다른 컨텍스트**로 올린다(임베딩 켬 ·
 * 평균 풀링). 설정은 B200 대조(`e5_parity.py`: llama-server `--embedding --pooling mean -c 512 -b 512 -ub 512`)와
 * 같다. 네트워크를 쓰지 않는다.
 *
 * - 한 번에 하나만 돈다(줄). `release` 는 돌던 계산이 끝난 뒤에 푼다 — 도는 중에 풀면 네이티브가 죽는다.
 * - 길이: HF 기준(최대 512토큰, 넘으면 앞에서 자름)에 맞춰 앞쪽 토큰만 넣는다. 512토큰을 넘는 글을 그대로 넣으면
 *   llama.rn 이 계산 없이 끝나 앞 글의 벡터가 남을 수 있다.
 * - 결과는 다시 L2 정규화한다(네이티브 정규화 설정과 상관없이 같은 값). 길이가 0 이면 던진다 — 검색을 건너뛴다.
 */

/**
 * 토큰으로 자르기 전에 글을 이만큼만 본다(코드 포인트) — 아주 긴 붙여넣기만 막는 안전 한도다. 토큰 하나가 영어는
 * 4~5자, 긴 조각도 16자 안팎이라 509토큰 × 16 을 넘겨 두면 긴 글은 늘 토큰 자름(HF `max_length=512`)까지 간다.
 */
export const EMBED_MAX_CHARS = 8192;

/**
 * 특수 토큰(앞뒤 둘)을 뺀 최대 토큰 — n_ctx 512 에서 llama.rn 은 프롬프트가 n_ctx 보다 작아야 돈다(511까지).
 * HF 는 510까지 넣으므로 아주 긴 글은 끝 토큰 하나가 다를 수 있다.
 */
export const EMBED_MAX_TOKENS = 509;

export interface LlamaEmbedderOptions {
  /** 모델 파일 경로(file:// 없이도 된다). */
  modelPath: string;
  modelId: string;
  dims: number;
  nCtx: number;
  nThreads?: number;
}

export class LlamaEmbedder implements Embedder {
  readonly modelId: string;
  readonly dims: number;
  private context: LlamaContext | null = null;
  private loading: Promise<LlamaContext> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** `release` 마다 오른다 — 그 전에 줄 선 호출은 돌지 않는다(내린 모델을 다시 올리지 않게). */
  private generation = 0;

  constructor(private readonly options: LlamaEmbedderOptions) {
    this.modelId = options.modelId;
    this.dims = options.dims;
  }

  embed(text: string, signal?: AbortSignal): Promise<Float32Array> {
    const generation = this.generation;
    const run = this.queue.then(() => this.run(text, signal, generation));
    this.queue = run.catch(() => undefined);
    return run;
  }

  async release(): Promise<void> {
    this.generation += 1;
    await this.queue;
    const ctx = this.context ?? (this.loading ? await this.loading.catch(() => null) : null);
    this.context = null;
    this.loading = null;
    await ctx?.release();
  }

  private ensureContext(): Promise<LlamaContext> {
    if (this.context) return Promise.resolve(this.context);
    if (!this.loading) {
      this.loading = initLlama({
        model: this.options.modelPath,
        embedding: true,
        pooling_type: 'mean',
        n_ctx: this.options.nCtx,
        n_batch: this.options.nCtx,
        n_ubatch: this.options.nCtx,
        // 판정 모델(4)과 함께 돌 수 있어 적게 — 카드 글 · 초안은 짧다.
        n_threads: this.options.nThreads ?? 2,
        use_mmap: true,
        n_gpu_layers: Platform.OS === 'ios' ? 99 : 0,
      })
        .then((ctx) => {
          this.context = ctx;
          return ctx;
        })
        .catch((err: unknown) => {
          this.loading = null;
          throw err;
        });
    }
    return this.loading;
  }

  private async run(
    text: string,
    signal: AbortSignal | undefined,
    generation: number,
  ): Promise<Float32Array> {
    const stale = () => signal?.aborted || generation !== this.generation;
    if (stale()) throw new EmbedAbortedError();
    const ctx = await this.ensureContext();
    if (stale()) throw new EmbedAbortedError();
    let input = cpSlice(text, EMBED_MAX_CHARS);
    const { tokens } = await ctx.tokenize(input);
    if (tokens.length > EMBED_MAX_TOKENS) {
      input = await ctx.detokenize(tokens.slice(0, EMBED_MAX_TOKENS));
    }
    if (stale()) throw new EmbedAbortedError();
    const { embedding } = await ctx.embedding(input);
    if (stale()) throw new EmbedAbortedError();
    if (embedding.length !== this.dims) {
      throw new Error(`embedding dims ${embedding.length} != ${this.dims}`);
    }
    const out = l2Normalize(embedding);
    if (!out.every(Number.isFinite) || out.every((x) => x === 0)) {
      throw new Error('empty embedding');
    }
    return out;
  }
}
