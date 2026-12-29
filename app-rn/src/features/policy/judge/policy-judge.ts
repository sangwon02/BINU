import { JudgeAbortedError } from '@/features/assistant/engine/agent-engine';
import type { LlamaEngine } from '@/features/assistant/engine/llama-engine';
import { modelSupports, type ModelSpec } from '@/features/assistant/engine/model-registry';

import type { PrevMessage } from '../types';
import { parsePolicyJudgeOutput, type PolicyJudgeResult } from './judge-output';
import {
  POLICY_JUDGE_N_PREDICT,
  POLICY_RESPONSE_FORMAT,
  renderPolicyJudgeInput,
} from './judge-prompt';

/**
 * 보안 파일 판정기 — 검색한 카드 규칙(1~3개) · 직전 메시지 · 초안을 받아 어느 규칙에 걸리는지 답한다(규격 6절).
 * 판정만 한다 — 보내기를 막지 않고, 결과를 남기지 않는다.
 */

export interface PolicyJudgeInput {
  /** 검색 점수 순 카드 규칙 1~3개. */
  rules: readonly string[];
  prev: PrevMessage | null;
  draft: string;
}

export interface PolicyJudge {
  readonly modelId: string;
  judge(input: PolicyJudgeInput, signal?: AbortSignal): Promise<PolicyJudgeResult>;
}

/**
 * 기기 모델 판정기 — 일정 판정과 같은 엔진(같은 줄)을 쓴다. 엔진은 부를 때마다 다시 받는다: 라임이 서비스가 모델을
 * 내리면(`releaseEngine`) 엔진을 버리고 다음에 새로 만들기 때문이다.
 */
export class LlamaPolicyJudge implements PolicyJudge {
  constructor(
    private readonly getEngine: () => LlamaEngine,
    readonly modelId: string,
  ) {}

  async judge(input: PolicyJudgeInput, signal?: AbortSignal): Promise<PolicyJudgeResult> {
    const content = renderPolicyJudgeInput(input.rules, input.prev, input.draft);
    // 학습 입력과 같은 모양 — 시스템 없이 사용자 차례 하나(build_sft_pol.py).
    const out = await this.getEngine().complete(
      {
        messages: [{ role: 'user', content }],
        responseFormat: POLICY_RESPONSE_FORMAT,
        nPredict: POLICY_JUDGE_N_PREDICT,
      },
      signal,
    );
    return parsePolicyJudgeOutput(out.raw, input.rules.length);
  }
}

/** 이 모델이 보안 파일 판정을 배웠을 때만 판정기를 만든다(`tasks` 에 `pol`). 아니면 카드 판정은 쉰다. */
export function createPolicyJudge(
  spec: Pick<ModelSpec, 'id' | 'tasks'>,
  getEngine: () => LlamaEngine,
): PolicyJudge | null {
  return modelSupports(spec, 'pol') ? new LlamaPolicyJudge(getEngine, spec.id) : null;
}

/** 시험용 판정기 — 정해 둔 답을 차례로(또는 함수로) 내고 받은 입력을 남긴다. */
export class FakePolicyJudge implements PolicyJudge {
  readonly calls: PolicyJudgeInput[] = [];
  private next = 0;

  constructor(
    private readonly script:
      | readonly PolicyJudgeResult[]
      | ((input: PolicyJudgeInput) => PolicyJudgeResult),
    readonly modelId: string = 'fake-pol',
  ) {}

  async judge(input: PolicyJudgeInput, signal?: AbortSignal): Promise<PolicyJudgeResult> {
    if (signal?.aborted) throw new JudgeAbortedError();
    this.calls.push(input);
    if (typeof this.script === 'function') return this.script(input);
    const answer = this.script[Math.min(this.next, this.script.length - 1)];
    this.next += 1;
    return answer ?? { kind: 'ok' };
  }
}
