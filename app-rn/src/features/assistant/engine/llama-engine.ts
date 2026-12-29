import { Platform } from 'react-native';
import { initLlama, type LlamaContext, type NativeCompletionResult } from 'llama.rn';

import {
  JudgeAbortedError,
  parsePlanText,
  type AgentEngine,
  type JudgeOutput,
  type JudgeRequest,
  type JudgeTiming,
} from './agent-engine';
import { sessionFormat, type ModelSpec } from './model-registry';
import { AGENTPLAN_RESPONSE_FORMAT, buildMessages } from './templates';
import type { ChatTurn } from './templates';

/**
 * llama.rn 엔진 — 기기 안에서 GGUF 모델을 돌린다. 네트워크를 쓰지 않는다.
 *
 * - 출력은 AgentPlan JSON 스키마 문법으로 묶는다(정해진 키 · enum 밖의 토큰이 나올 수 없다). 슬롯 글자가 원문에
 *   있는지는 실행기가 따로 본다.
 * - 생각 모드는 끈다(`enable_thinking: false`) — 판정은 짧은 JSON 하나다.
 * - 같은 시스템 프롬프트가 늘 앞에 와서 두 번째 호출부터 그 부분 계산을 재사용한다(`timing.cachedTokens`).
 * - 한 번에 하나만 돈다. 앞 호출이 끝나기 전에 온 호출은 차례를 기다린다 — 보내기 앞 판정(`complete`)은 앞줄에 서서
 *   아직 돌지 않은 일정 판정보다 먼저 돈다(SEND 는 1.5초만 기다린다). 돌던 호출은 끊지 않는다.
 * - 에피소드 입력도 한 번에 넣는다. 머리 + 줄을 미리 넣고 꼬리만 덧붙이는 이어 넣기(요청의 `parts`)는 후속이다 —
 *   손으로 만든 프롬프트가 학습 템플릿과 토큰까지 같은지 기기에서 확인해야 하고, 방마다 캐시를 언제 비울지 정해야 한다.
 *
 * iOS 는 Metal 로 층을 올리고, Android 는 CPU(기본)로 돈다 — Adreno OpenCL 은 Q4_0 · Q6_K 만 받아 Q8_0 파일은 CPU 다.
 */

/** 판정 JSON 하나 — 가장 긴 합의(슬롯 셋 + 이동 연계)도 80토큰 안쪽이다. */
const N_PREDICT = 160;

export interface LlamaEngineOptions {
  /** 모델 파일 경로(file:// 없이도 된다). */
  modelPath: string;
  nThreads?: number;
}

/**
 * 일정 판정 밖의 완성 한 번(보안 파일 판정 등) — 메시지와 출력 문법을 부르는 쪽이 정한다. 일정 판정과 같은 컨텍스트를
 * 동시에 쓰지 않는다(앞줄에 선다).
 */
export interface LlamaCompletionRequest {
  messages: ChatTurn[];
  responseFormat: { type: 'json_schema'; json_schema: { strict: boolean; schema: object } };
  nPredict: number;
}

export interface LlamaCompletionOutput {
  /** 모델이 낸 그대로 — 해석은 부르는 쪽이 한다. */
  raw: string;
  timing: JudgeTiming | null;
}

/** 줄에 선 호출 하나 — 차례가 오면 `start`(끝나면 풀린다 · 실패도), 돌기 전에 빠지면(취소 · 내리기) `drop`. */
interface QueuedCall {
  start: () => Promise<void>;
  drop: () => void;
}

/**
 * 돌던 완성을 멈춘다 — 타입은 Promise 지만 JSI `llamaStopCompletion` 은 undefined 를 돌려주고, 컨텍스트가 없으면
 * 바로 던진다. 어느 쪽이든 부른 쪽이 끊기면 안 된다(`release` 가 끊기면 모델이 메모리에 그대로 남는다).
 */
function stopQuietly(ctx: LlamaContext): void {
  try {
    void Promise.resolve(ctx.stopCompletion()).catch(() => undefined);
  } catch {
    // 멈출 것이 없다.
  }
}

export class LlamaEngine implements AgentEngine {
  readonly id: string;
  readonly stage: ModelSpec['stage'];
  private context: LlamaContext | null = null;
  private loading: Promise<LlamaContext> | null = null;
  /**
   * 줄 둘 — 보내기 앞 판정(`complete`)은 앞줄, 일정 판정(`judge`)은 뒷줄. 차례가 오면 앞줄부터 꺼낸다. 앞줄은 초안
   * 하나에 하나뿐이고(훅이 같은 글은 다시 세우지 않고, 바뀐 글의 옛 판정은 끊는다) 다음 것은 입력이 멈춘 뒤에야 오므로,
   * 앞줄이 비는 틈에 뒷줄이 돈다.
   */
  private readonly front: QueuedCall[] = [];
  private readonly back: QueuedCall[] = [];
  /** 지금 도는 호출 — 끝나면(실패도) 풀린다. */
  private running: Promise<void> | null = null;
  /** 내리는 중 — 그동안 새로 선 호출은 돌지 않는다(내리는 모델을 집어 쓰지 않게). */
  private releasing = 0;
  /** `release` 마다 오른다 — 그 전에 줄 선 호출은 돌지 않고 멈춘다(내린 모델을 다시 올리지 않게). */
  private generation = 0;

  constructor(
    private readonly spec: ModelSpec,
    private readonly options: LlamaEngineOptions,
  ) {
    this.id = `llama:${spec.id}`;
    this.stage = spec.stage;
  }

  async warm(): Promise<void> {
    await this.ensureContext();
  }

  judge(request: JudgeRequest, signal?: AbortSignal): Promise<JudgeOutput> {
    return this.enqueue(this.back, (generation) => this.run(request, signal, generation), signal);
  }

  /**
   * 완성 한 번 — 앞줄에 선다. 한 컨텍스트에서 두 완성이 겹치면 네이티브 상태가 섞이므로 돌던 일정 판정은 끝까지
   * 기다리고, 아직 돌지 않은 일정 판정보다는 먼저 돈다(그 대신 다음 일정 판정은 프롬프트 캐시를 처음부터 다시 채운다).
   */
  complete(request: LlamaCompletionRequest, signal?: AbortSignal): Promise<LlamaCompletionOutput> {
    return this.enqueue(
      this.front,
      (generation) => this.runCompletion(request, signal, generation),
      signal,
    );
  }

  /**
   * 줄 끝에 세운다 — 세울 때의 세대를 넘겨, 그 사이 `release` 했으면 돌지 않고 멈추게. 기다리다 취소되면 바로
   * 빠진다(뒤 호출이 그 차례를 기다리지 않게). 돌기 시작한 뒤의 취소는 `run` · `runCompletion` 이 멈춘다.
   */
  private enqueue<T>(
    lane: QueuedCall[],
    work: (generation: number) => Promise<T>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const generation = this.generation;
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new JudgeAbortedError());
        return;
      }
      const onAbort = () => {
        const at = lane.indexOf(call);
        if (at < 0) return;
        lane.splice(at, 1);
        call.drop();
      };
      const call: QueuedCall = {
        start: () => {
          signal?.removeEventListener('abort', onAbort);
          const result = Promise.resolve().then(() => work(generation));
          result.then(resolve, reject);
          // 실패해도 다음 호출은 돈다.
          return result.then(
            () => undefined,
            () => undefined,
          );
        },
        drop: () => {
          signal?.removeEventListener('abort', onAbort);
          reject(new JudgeAbortedError());
        },
      };
      signal?.addEventListener('abort', onAbort);
      lane.push(call);
      this.pump();
    });
  }

  /** 비어 있으면 다음 호출을 돌린다 — 앞줄 먼저. */
  private pump(): void {
    if (this.running !== null || this.releasing > 0) return;
    const call = this.front.shift() ?? this.back.shift();
    if (call === undefined) return;
    this.running = call.start().then(() => {
      this.running = null;
      this.pump();
    });
  }

  /**
   * 모델을 내린다 — 줄 선 호출(두 줄 다)은 바로 멈추고, 돌던 호출은 멈춰 끝나기를 기다린 뒤 푼다(도는 중에 풀면
   * 네이티브가 죽는다). 내리는 사이 새로 선 호출은 다 내린 뒤에 돈다(모델을 새로 올린다).
   */
  async release(): Promise<void> {
    this.generation += 1;
    this.releasing += 1;
    try {
      for (const call of this.front.splice(0).concat(this.back.splice(0))) call.drop();
      if (this.context) stopQuietly(this.context);
      await this.running;
      const ctx = this.context ?? (this.loading ? await this.loading.catch(() => null) : null);
      this.context = null;
      this.loading = null;
      await ctx?.release();
    } finally {
      this.releasing -= 1;
      this.pump();
    }
  }

  private ensureContext(): Promise<LlamaContext> {
    if (this.context) return Promise.resolve(this.context);
    if (!this.loading) {
      this.loading = initLlama({
        model: this.options.modelPath,
        n_ctx: this.spec.nCtx,
        n_threads: this.options.nThreads ?? 4,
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
    request: JudgeRequest,
    signal: AbortSignal | undefined,
    generation: number,
  ): Promise<JudgeOutput> {
    const stale = () => signal?.aborted || generation !== this.generation;
    if (stale()) throw new JudgeAbortedError();
    // 고정 창 입력을 에피소드 모델에(또는 그 반대로) 넣지 않는다 — 처음 보는 입력이라 판정이 조용히 무너진다.
    // 던지면 분석기가 이 메시지를 규칙 엔진으로 판정한다.
    if ((request.format ?? 'v1') !== sessionFormat(this.spec.template)) {
      throw new Error(`format mismatch: ${request.format ?? 'v1'} input for ${this.spec.template}`);
    }
    const ctx = await this.ensureContext();
    if (stale()) throw new JudgeAbortedError();
    const onAbort = () => stopQuietly(ctx);
    signal?.addEventListener('abort', onAbort);
    let result: NativeCompletionResult;
    try {
      // `completion({ messages, response_format })` 로 되돌리지 말 것 — 그 길은 jinja 처리기가 만든 문법을 쓰는데,
      // 이 템플릿은 문법 머리가 생성 프롬프트로 시작하고 llama.rn 이 그것을 미리 채운 글 없는 사용자 문법으로 넘긴다.
      // 그러면 출력이 늘 `<|im_start|>assistant\n{...}` 로 나와 파싱이 조용히 실패하고 format:json 으로 버려진다.
      // 프롬프트를 스키마 없이 먼저 만들어 넘기면 `json_schema` 가 앞머리 없는 출력 형식 문법으로 컴파일된다.
      const formatted = await ctx.getFormattedChat(
        buildMessages(this.spec.template, request.input),
        null,
        { enable_thinking: false },
      );
      // 아직 돌지 않는 완성은 `stopCompletion` 으로 막지 못한다 — 프롬프트를 만드는 사이 멈췄으면 여기서 끝낸다.
      if (stale()) throw new JudgeAbortedError();
      result = await ctx.completion({
        prompt: formatted.prompt,
        response_format: AGENTPLAN_RESPONSE_FORMAT,
        n_predict: N_PREDICT,
        temperature: 0,
        n_probs: 2,
      });
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    if (stale() || result.interrupted) throw new JudgeAbortedError();

    const raw = result.content || result.text;
    return {
      raw,
      ...parsePlanText(raw),
      confidence: interveneProbability(result),
      timing: timingOf(result),
    };
  }

  /** `run` 과 같은 순서(프롬프트를 스키마 없이 먼저 만들고 → 문법을 건 완성) · 같은 취소 처리. */
  private async runCompletion(
    request: LlamaCompletionRequest,
    signal: AbortSignal | undefined,
    generation: number,
  ): Promise<LlamaCompletionOutput> {
    const stale = () => signal?.aborted || generation !== this.generation;
    if (stale()) throw new JudgeAbortedError();
    const ctx = await this.ensureContext();
    if (stale()) throw new JudgeAbortedError();
    const onAbort = () => stopQuietly(ctx);
    signal?.addEventListener('abort', onAbort);
    let result: NativeCompletionResult;
    try {
      // `run` 의 주석과 같은 까닭으로 `completion({ messages, response_format })` 을 쓰지 않는다.
      const formatted = await ctx.getFormattedChat(request.messages, null, {
        enable_thinking: false,
      });
      if (stale()) throw new JudgeAbortedError();
      result = await ctx.completion({
        prompt: formatted.prompt,
        response_format: request.responseFormat,
        n_predict: request.nPredict,
        temperature: 0,
      });
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    if (stale() || result.interrupted) throw new JudgeAbortedError();
    return { raw: result.content || result.text, timing: timingOf(result) };
  }
}

function timingOf(result: NativeCompletionResult): JudgeTiming | null {
  const t = result.timings;
  return t
    ? {
        prefillMs: Math.round(t.prompt_ms),
        decodeMs: Math.round(t.predicted_ms),
        promptTokens: result.tokens_evaluated,
        cachedTokens: t.cache_n,
        generatedTokens: t.predicted_n,
      }
    : null;
}

/**
 * `"i":` 다음에 나온 0/1 토큰의 확률 — 개입 판정의 확신도. 문법이 `{"i":` 를 강제하므로 처음 나오는 숫자
 * 토큰이 그 값이다.
 */
export function interveneProbability(
  result: Pick<NativeCompletionResult, 'completion_probabilities'>,
): number | null {
  const tokens = result.completion_probabilities ?? [];
  const first = tokens.find((t) => /^\s*[01]\s*$/.test(t.content));
  if (!first) return null;
  const hit = first.probs.find((p) => p.tok_str.trim() === first.content.trim());
  return hit ? hit.prob : null;
}
