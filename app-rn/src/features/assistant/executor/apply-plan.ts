import {
  INTENTS,
  REASONS,
  TRIGGERS,
  isOneOf,
  isRecord,
  type Intent,
  type Trigger,
} from '../agent-plan';
import { RoomMemory, SLOTS, type SlotKey, type SlotValue } from '../memory/room-memory';
import { norm } from './normalize';

/**
 * 실행기 — Agent 판정을 검증해 방별 기억을 갱신한다(학습 쪽 `agent/state.py` `apply`).
 *
 * 모델 출력은 남이 쓴 메시지를 읽고 나온 값이라 믿지 않는다:
 *   - 정해진 도구 · enum 밖이면 버린다.
 *   - 슬롯 값이 근거 메시지(또는 판정 전 기억)에 글자 그대로 없으면 그 값만 버린다(`norm` 비교).
 * 버린 것은 사유와 함께 `rejects` 로 돌려준다 — 개발자 화면 · 폐기율 지표가 쓴다.
 *
 * 실행은 도구 순서와 무관하게 일정 → 이동 연계 순서다. 취소는 진행 중 약속(p=same)에만 적용한다.
 *
 * 실행기 2판(학습 쪽 `EXECUTOR = 2`):
 *   - 취소는 약속을 지우지 않고 `cancelled` 로 표시한다(24시간 보관). 제안 단계의 거절도 취소로 오므로,
 *     뒤이은 역제안(propose p=same)이 같은 약속을 되살린다.
 *   - 변경(reschedule)은 약속을 `proposed`(협의 중)로 되돌린다. 합의와 라임이 제안은 뒤의 confirm 에서.
 *
 * 근거 범위(`scope`): 없으면 고정 창 — `m<번호>` 는 대상 · 직전 메시지, `mem` 은 기억 전체. 에피소드 형식은 범위를
 * 준다 — `m<k>` 는 입력에 그린 에피소드 줄(그려진 글자만), `mem` 은 `[room]` · `[plan]` 에 그린 값만 가리킨다.
 * 기억에는 어느 형식이든 방 안 번호를 남긴다.
 */

export interface ChatMsg {
  /** 방 안 일련번호(프롬프트의 `m<번호>`). */
  id: number;
  sender: 'me' | 'peer';
  text: string;
  /** epoch ms. */
  ts: number | null;
}

export interface App1Emission {
  trigger: Trigger;
  dst: string;
  /** 진행 중 약속 번호(없으면 null). */
  plan: number | null;
  ts: number | null;
}

export interface ApplyResult {
  outputs: App1Emission[];
  rejects: string[];
}

/** 에피소드 형식의 근거 범위 — 줄 번호 → (방 안 번호, 그려진 글자), `mem` 으로 쓸 수 있는 [값, 방 안 번호]. */
export interface EvidenceScope {
  lines: ReadonlyMap<number, { mid: number; text: string }>;
  memValues: readonly (readonly [string, number])[];
}

export function applyPlan(
  mem: RoomMemory,
  label: unknown,
  target: ChatMsg,
  recent: ChatMsg[],
  ts: number | null,
  scope?: EvidenceScope,
): ApplyResult {
  const rejects: string[] = [];
  const outputs: App1Emission[] = [];
  if (!isRecord(label) || (label.i !== 0 && label.i !== 1))
    return { outputs, rejects: ['schema:plan'] };
  if (label.i === 0) {
    if (isTruthy(label.t)) rejects.push('schema:tools_without_intervene');
    if (!isOneOf(label.r, REASONS)) rejects.push('enum:r');
    return { outputs, rejects };
  }

  const texts = new Map<number, string>();
  if (scope) {
    for (const [k, line] of scope.lines) texts.set(k, line.text);
  } else {
    texts.set(target.id, target.text);
    for (const m of recent) texts.set(m.id, m.text);
  }
  const before: readonly (readonly [string, number])[] = scope
    ? [...scope.memValues]
    : mem.values();

  const slot = (value: unknown, key: string): SlotValue | null => {
    if (value === undefined || value === null) return null;
    if (
      !(Array.isArray(value) && value.length === 2 && value.every((x) => typeof x === 'string'))
    ) {
      rejects.push(`schema:${key}`);
      return null;
    }
    const [v, src] = value as [string, string];
    if (src === 'mem') {
      const nv = norm(v);
      const hit = before.find(([x]) => nv !== '' && norm(x).includes(nv));
      if (!hit) {
        rejects.push(`evidence:${key}`);
        return null;
      }
      return { v, m: hit[1] };
    }
    const mm = /^m([0-9]+)$/.exec(src);
    const id = mm ? Number(mm[1]) : NaN;
    const text = texts.get(id);
    if (text === undefined) {
      rejects.push(`src:${key}`);
      return null;
    }
    const nv = norm(v);
    if (nv === '' || !norm(text).includes(nv)) {
      rejects.push(`evidence:${key}`);
      return null;
    }
    return { v, m: scope ? (scope.lines.get(id)?.mid ?? id) : id };
  };

  let sch: { intent: Intent; slots: Partial<Record<SlotKey, SlotValue | null>> } | null = null;
  let app: { trigger: Trigger; dst: SlotValue } | null = null;
  const calls = Array.isArray(label.t) ? label.t : [];
  for (const call of calls) {
    const name = isRecord(call) ? call.n : undefined;
    if (name === 'sch' && isRecord(call)) {
      if (!isOneOf(call.in, INTENTS)) {
        rejects.push('enum:in');
        continue;
      }
      const slots: Partial<Record<SlotKey, SlotValue | null>> = {};
      for (const [k] of SLOTS) slots[k] = slot(call[k], k);
      sch = { intent: call.in, slots };
    } else if (name === 'app1' && isRecord(call)) {
      if (!isOneOf(call.tr, TRIGGERS)) {
        rejects.push('enum:tr');
        continue;
      }
      const dst = slot(call.dst, 'dst');
      if (dst) app = { trigger: call.tr, dst };
    } else {
      rejects.push('enum:n');
    }
  }

  const p = label.p;
  if (p !== undefined && p !== null && !isOneOf(p, ['same', 'new'] as const))
    rejects.push('enum:p');

  if (sch) {
    if (sch.intent === 'cancel') {
      if (p !== 'new' && mem.plan) {
        mem.plan.status = 'cancelled';
        mem.plan.ts = ts;
      }
    } else {
      if (p === 'new' || mem.plan === null) {
        mem.nPlans += 1;
        mem.plan = { id: mem.nPlans, status: 'proposed', ts };
      }
      const plan = mem.plan;
      for (const [k] of SLOTS) {
        const s = sch.slots[k];
        if (s) plan[k] = s;
      }
      if (sch.intent === 'confirm') plan.status = 'agreed';
      else if (sch.intent === 'propose' || sch.intent === 'reschedule') plan.status = 'proposed';
      plan.ts = ts;
    }
  }
  if (app) {
    outputs.push({ trigger: app.trigger, dst: app.dst.v, plan: mem.plan ? mem.plan.id : null, ts });
  }
  return { outputs, rejects };
}

/** Python 의 참/거짓 판정 — 빈 목록 · 빈 문자열 · 0 · null 은 거짓. */
function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}
