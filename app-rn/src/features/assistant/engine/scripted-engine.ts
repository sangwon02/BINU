import type { AgentPlan } from '../agent-plan';
import {
  directOutput,
  type AgentEngine,
  type JudgeOutput,
  type JudgeRequest,
} from './agent-engine';

/**
 * 고정 판정 엔진 — 대상 메시지 글이 대본과 맞으면 정해 둔 판정을 낸다. 시연 · UI 작업 · 테스트용.
 *
 * 발표 중 사전학습 모델의 판정이 흔들리면 개발자 화면에서 이 엔진으로 바꿔 흐름을 끝까지 보여 준다.
 * 대본에 없는 메시지는 ‘개입 안 함’ 이다.
 */

export interface ScriptLine {
  /** 대상 메시지 글 — 문자열이면 공백을 무시하고 같을 때, 정규식이면 맞을 때. */
  match: string | RegExp;
  /** 슬롯 근거를 `'target'` 으로 적으면 대상 메시지의 방 안 번호(`m<번호>`)로 바뀐다. */
  plan: AgentPlan;
}

const squash = (text: string) => text.replace(/\s+/g, '');

/** 대본의 `'target'` 근거 → 대상 메시지 번호. 방마다 번호가 달라 대본에 숫자를 적을 수 없다. */
function bindTarget(plan: AgentPlan, targetId: number): AgentPlan {
  if (plan.i === 0) return plan;
  const bind = <T>(slot: T): T =>
    Array.isArray(slot) && slot[1] === 'target' ? ([slot[0], `m${targetId}`] as T) : slot;
  return {
    ...plan,
    t: plan.t.map((call) => {
      if (call.n !== 'sch') return { ...call, dst: bind(call.dst) };
      // 없는 칸은 키도 만들지 않는다(형식 검사가 빈 키를 거부한다).
      const out = { ...call };
      for (const k of ['d', 'h', 'l'] as const) if (call[k]) out[k] = bind(call[k]);
      return out;
    }),
  };
}

export class ScriptedEngine implements AgentEngine {
  readonly id = 'scripted';
  readonly stage = 'none' as const;

  constructor(private readonly script: ScriptLine[]) {}

  async warm(): Promise<void> {}

  async judge(request: JudgeRequest): Promise<JudgeOutput> {
    const text = request.target.text;
    const line = this.script.find((l) =>
      // search 는 g 플래그의 lastIndex 를 타지 않는다.
      typeof l.match === 'string' ? squash(l.match) === squash(text) : text.search(l.match) >= 0,
    );
    return directOutput(
      line ? bindTarget(line.plan, request.target.id) : { i: 0, r: 'casual_chat' },
    );
  }

  async release(): Promise<void> {}
}
