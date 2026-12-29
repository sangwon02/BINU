import { clip, oneLine } from '../normalize';
import type { PrevMessage } from '../types';
import POLICY_JUDGE_SCHEMA from './policy-judge.schema.json';

/**
 * 보안 파일 판정 입력 — 규격 6절, B200 `src/policy/render.py` 의 `render` 와 글자까지 같아야 한다(학습한 모델이 본
 * 입력 모양이 이것이다). 길이는 코드 포인트로 센다(`clip`). 줄 끝은 `\n`, 마지막 줄 뒤에는 줄바꿈이 없다.
 */

/** 출력 최대 토큰 — 가장 긴 답(`{"i":1,"t":[{"n":"pol","c":3}]}`)도 이 안에 든다. */
export const POLICY_JUDGE_N_PREDICT = 24;

/** `[prev]` · `[draft]` 본문 최대 길이(코드 포인트). */
export const POLICY_PREV_MAX = 150;
export const POLICY_DRAFT_MAX = 300;

/** 출력 문법 — llama.cpp 가 스키마(키 순서까지 render.py `POL_SCHEMA` 와 같다)를 문법으로 바꿔 강제한다. */
export const POLICY_RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: { strict: true, schema: POLICY_JUDGE_SCHEMA as object },
};

/** rules: 검색 점수 순 카드 규칙 1~3개(번호는 자리 번호, 카드 id 가 아니다). */
export function renderPolicyJudgeInput(
  rules: readonly string[],
  prev: PrevMessage | null,
  draft: string,
): string {
  if (rules.length < 1 || rules.length > 3) {
    throw new RangeError(`policy judge needs 1..3 rules, got ${rules.length}`);
  }
  const lines = ['[task] judge-pol', '[policy]', ...rules.map((r, k) => `${k + 1} ${r}`)];
  lines.push(
    prev === null
      ? '[prev] -'
      : `[prev] ${prev.sender === 'peer' ? '상대' : '나'}: ${clip(oneLine(prev.text), POLICY_PREV_MAX)}`,
  );
  lines.push(`[draft] ${clip(oneLine(draft), POLICY_DRAFT_MAX)}`);
  return lines.join('\n');
}
