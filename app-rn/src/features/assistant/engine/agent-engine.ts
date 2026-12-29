import { checkPlan, type AgentPlan } from '../agent-plan';
import type { ChatMsg } from '../executor/apply-plan';
import type { PlanItem } from '../memory/room-memory';
import type { Tag } from '../rules/rule-engine';
import type { StudentV2Parts } from '../session/episode';
import type { SessionFormat } from '../session/room-flow';

/**
 * Agent 엔진 — 모델 교체 지점. 판정 요청 하나를 받아 AgentPlan 하나를 돌려준다.
 *
 * 구현: `llama`(GGUF 모델 · llama.rn), `rules-fallback`(모델이 없거나 저전력일 때 규칙만), `scripted`(데모 ·
 * 테스트용 고정 판정). 학습한 모델로 바꿀 때는 모델 목록(`model-registry.ts`)의 한 항목만 바뀐다 — 이 인터페이스와
 * 그 뒤(실행기 · 기억 · 라임이)는 그대로다.
 *
 * 엔진은 분석만 한다. 저장 · 알림 · 전송 같은 행동은 사용자가 누른 뒤 앱이 한다.
 */

export interface JudgeRequest {
  /** 라우터가 보낸 메시지의 Agent 입력(`[task] judge …` · `[task] judge-ep …`) — 학습 데이터 입력과 같은 문자열. */
  input: string;
  route: string;
  /** 대상 · 앞 메시지 — id 는 근거 `m<번호>` 의 번호다(에피소드 형식은 에피소드 줄 번호). */
  target: ChatMsg;
  recent: ChatMsg[];
  tags: Tag[];
  /** 판정 전 진행 중 약속(없으면 null) — 규칙 대체 엔진이 쓴다. */
  plan: PlanItem | null;
  /** 입력 형식 — 없으면 v1. 모델 템플릿과 다르면 모델은 판정하지 않는다(규칙 엔진으로). */
  format?: SessionFormat;
  /** 에피소드 입력 조각 — 이어 넣기(KV 재사용) 후속 작업용으로 싣기만 한다. */
  parts?: StudentV2Parts;
}

export interface JudgeTiming {
  prefillMs: number;
  decodeMs: number;
  promptTokens: number;
  /** 이전 호출에서 재사용한 프롬프트 토큰(시스템 프롬프트 KV). */
  cachedTokens: number;
  generatedTokens: number;
}

export interface JudgeOutput {
  /** 모델이 낸 그대로(개발자 화면용). */
  raw: string;
  /** 형식 검사를 통과한 판정 — 통과 못 했으면 null 이고 `reject` 에 사유. */
  plan: AgentPlan | null;
  reject: string | null;
  /** `i` 토큰의 확률(θ 보정용). 모르면 null. */
  confidence: number | null;
  timing: JudgeTiming | null;
}

export type EngineStage = 'none' | 'pretrained' | 'sft';

export interface AgentEngine {
  readonly id: string;
  readonly stage: EngineStage;
  /** 첫 일정 신호 · 입력창 포커스 때 — 모델을 메모리에 올린다. 여러 번 불러도 된다. */
  warm(): Promise<void>;
  judge(request: JudgeRequest, signal?: AbortSignal): Promise<JudgeOutput>;
  /** 스레드 이탈 3분 · 백그라운드 · 메모리 경고 때. */
  release(): Promise<void>;
}

export class JudgeAbortedError extends Error {
  constructor() {
    super('judge aborted');
    this.name = 'JudgeAbortedError';
  }
}

/**
 * 맨 바깥 객체에서 `key` 의 값이 적힌 글자 그대로 — 같은 키가 여러 번이면 마지막 것(`JSON.parse` ·
 * Python `json.loads` 와 같다), 키의 `i` 같은 이스케이프는 풀어서 비교한다. `text` 는 이미 `JSON.parse`
 * 를 통과한 글이어야 한다. 맨 바깥이 객체가 아니거나 키가 없으면 undefined.
 *
 * `"i"` 를 위해 있다 — `JSON.parse` 뒤에는 `1.0` · `1e0` 이 1 과 구별되지 않는데, Python(`type(i) is int`)은
 * 이것들을 거부한다. 문법이 막아 주지만 경계에서 한 번 더 맞춘다.
 */
export function topLevelRawValue(text: string, key: string): string | undefined {
  let pos = text.search(/\S/);
  if (pos < 0 || text[pos] !== '{') return undefined;
  pos += 1;
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1;
  };
  /** `pos` 가 `"` 일 때 문자열 끝 다음 자리. */
  const stringEnd = (from: number) => {
    let i = from + 1;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    return i + 1;
  };
  let found: string | undefined;
  for (;;) {
    skipWs();
    if (text[pos] !== '"') return found; // `}` — 끝
    const keyEnd = stringEnd(pos);
    const name = JSON.parse(text.slice(pos, keyEnd)) as string;
    pos = keyEnd;
    skipWs();
    pos += 1; // ':'
    skipWs();
    const start = pos;
    let depth = 0;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === '"') {
        pos = stringEnd(pos);
        continue;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        if (depth === 0) break;
        depth -= 1;
      } else if (ch === ',' && depth === 0) break;
      pos += 1;
    }
    if (name === key) found = text.slice(start, pos).trim();
    if (text[pos] === ',') pos += 1;
  }
}

/** JSON 정수 글자(Python 이 int 로 읽는 꼴) — `-0` 도 int 다. */
const INT_LITERAL = /^-?(0|[1-9]\d*)$/;

/** 모델이 낸 글 → 판정. JSON 이 아니거나 형식이 틀리면 plan 은 null 이고 사유를 남긴다. */
export function parsePlanText(raw: string): Pick<JudgeOutput, 'plan' | 'reject'> {
  let value: unknown;
  try {
    value = JSON.parse(raw.trim());
  } catch {
    return { plan: null, reject: 'format:json' };
  }
  const literal = topLevelRawValue(raw, 'i');
  if (literal !== undefined && !INT_LITERAL.test(literal)) {
    return { plan: null, reject: 'format:i' };
  }
  const problem = checkPlan(value);
  return problem
    ? { plan: null, reject: `format:${problem}` }
    : { plan: value as AgentPlan, reject: null };
}

/** 모델 없이 바로 낸 판정(고정 · 규칙). */
export function directOutput(plan: AgentPlan): JudgeOutput {
  return { raw: JSON.stringify(plan), plan, reject: null, confidence: null, timing: null };
}
