/**
 * AgentPlan — Agent(모델)가 내는 판정 하나. 학습 쪽 `label/prompt.py` 의 짧은 키 형식과 같다.
 *
 * 짧은 키: i 개입(0/1), r 미개입 사유, p 같은 약속인가(same/new), s app1 미호출 사유, t 도구 호출.
 * 도구는 일정(`sch`: in 의도 · d 날짜 · h 시간 · l 장소)과 이동 연계(`app1`: tr 트리거 · dst 목적지)뿐이다.
 * 값 슬롯은 `[값, 근거]` 이고 근거는 `m<번호>`(대상 · 직전 메시지) 또는 `mem`(방별 기억).
 *
 * 모델 출력은 신뢰하지 않는다 — 여기 타입은 검증을 통과한 뒤의 모양이고, 들어오는 값은 `unknown` 으로 받는다.
 */

export const INTENTS = ['cancel', 'confirm', 'propose', 'reschedule'] as const;
export const TRIGGERS = ['confirm', 'context'] as const;
export const REASONS = [
  'casual_chat',
  'no_place',
  'no_travel',
  'not_attending',
  'nothing_to_flag',
  'past_or_cancelled',
  'question_only',
  'quote_or_forward',
  'time_expression',
  'unsupported_language',
  'vague_plan',
] as const;
export const SKIPS = ['no_travel', 'no_place', 'not_attending'] as const;

export type Intent = (typeof INTENTS)[number];
export type Trigger = (typeof TRIGGERS)[number];
export type Reason = (typeof REASONS)[number];
export type Skip = (typeof SKIPS)[number];

/** `[값, 근거]` — 근거는 `m<번호>` 또는 `mem`. */
export type Slot = [string, string];

export interface ScheduleCall {
  n: 'sch';
  in: Intent;
  d?: Slot;
  h?: Slot;
  l?: Slot;
}

export interface App1Call {
  n: 'app1';
  tr: Trigger;
  dst: Slot;
}

export type AgentPlan =
  | { i: 0; r: Reason }
  | { i: 1; p?: 'same' | 'new'; s?: Skip; t: (ScheduleCall | App1Call)[] };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function slotOk(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((x) => typeof x === 'string' && x !== '')
  );
}

const KEYS = ['i', 'r', 'p', 's', 't'];

/**
 * 형식 · enum 검사(`prompt.py` `check` 와 같은 규칙). 문제가 없으면 null, 있으면 사유.
 * 어떤 값이 와도 던지지 않는다. 슬롯 글자가 원문에 있는지는 여기서 보지 않는다(실행기 몫).
 */
export function checkPlan(label: unknown): string | null {
  if (!isRecord(label) || (label.i !== 0 && label.i !== 1)) return 'i';
  if (Object.keys(label).some((k) => !KEYS.includes(k))) return 'keys';
  if (label.i === 0) {
    return isOneOf(label.r, REASONS) && Object.keys(label).every((k) => k === 'i' || k === 'r')
      ? null
      : 'i0';
  }
  const calls = label.t;
  if ('r' in label || !Array.isArray(calls) || calls.length === 0) return 't';
  if ('s' in label && !isOneOf(label.s, SKIPS)) return 's';
  if ('p' in label && !isOneOf(label.p, ['same', 'new'] as const)) return 'p';
  const names: string[] = [];
  for (const c of calls) {
    if (!isRecord(c) || !isOneOf(c.n, ['sch', 'app1'] as const)) return 'n';
    names.push(c.n);
    if (c.n === 'sch') {
      if (Object.keys(c).some((k) => !['n', 'in', 'd', 'h', 'l'].includes(k))) return 'sch';
      if (!isOneOf(c.in, INTENTS)) return 'sch';
      if (['d', 'h', 'l'].some((k) => k in c && !slotOk(c[k]))) return 'slot';
    } else {
      const keys = Object.keys(c).sort().join(',');
      if (keys !== 'dst,n,tr' || !isOneOf(c.tr, TRIGGERS) || !slotOk(c.dst)) return 'app1';
    }
  }
  if (new Set(names).size !== names.length) return 'dup_call';
  if (names.includes('sch') && !('p' in label)) return 'p';
  return null;
}
