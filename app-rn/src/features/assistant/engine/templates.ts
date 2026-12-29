import AGENTPLAN_SCHEMA from '../contract/agentplan.schema.json';
import { TEACHER_SYSTEM } from '../contract/teacher-prompt';
import type { PromptTemplate } from './model-registry';

/**
 * 프롬프트 템플릿 — 판정 입력(`[task] judge …`)을 모델에 넣는 모양.
 *
 * 사전학습 모델과 교사는 같은 시스템 프롬프트를 받는다(교사 라벨링 `label/prompt.py` 와 같은 글). 시스템 프롬프트가
 * 늘 앞에 같은 글로 오므로 llama.cpp 가 두 번째 호출부터 그 부분 계산을 재사용한다(B200 연기 시험에서 확인).
 * 학습한 모델은 규칙을 이미 배웠으므로 판정 입력만 넣는다 — 학습 데이터의 입력 모양과 같아야 한다.
 */

export interface ChatTurn {
  role: 'system' | 'user';
  content: string;
}

export function buildMessages(template: PromptTemplate, input: string): ChatTurn[] {
  if (template === 'teacher-fewshot-v1') {
    return [
      { role: 'system', content: TEACHER_SYSTEM },
      { role: 'user', content: input },
    ];
  }
  // student-v1 · student-ep: 판정 입력(에피소드는 머리 + 줄 + 꼬리를 이은 것)을 시스템 없이 사용자 차례 하나로 —
  // 학습 쪽 build_sft.py 의 prompt=[{'role':'user','content':input}] 와 같다.
  return [{ role: 'user', content: input }];
}

/** 출력 문법 — llama.cpp 가 JSON 스키마를 문법으로 바꿔 정해진 키 · enum 밖의 토큰을 막는다. */
export const AGENTPLAN_RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: { strict: true, schema: AGENTPLAN_SCHEMA as object },
};
