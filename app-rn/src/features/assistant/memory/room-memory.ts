import { norm } from '../executor/normalize';

/**
 * 방별 기억 — 방마다 진행 중인 약속 하나와 최근 장소 언급(학습 쪽 `agent/state.py` `RoomMemory`).
 *
 * 1차 PoC 는 이 두 유형만 켠다. 약속은 Agent 판정을 실행기가 반영해 갱신하고, 장소 언급은 규칙의 장소 태그가
 * 메시지마다 기록한다(모델 없음). `render()` 는 Agent 입력의 `[mem]` 줄이라 학습 데이터와 글자까지 같아야 한다.
 *
 * 메시지 번호(`m`)는 방 안의 짧은 일련번호다 — 실제 메시지 id 와의 대응은 분석기가 들고 있다.
 * 시각은 epoch ms(없으면 null).
 */

export const PLAN_TTL_MS = 72 * 60 * 60 * 1000;
/** 거절 · 취소된 약속 — 역제안으로 되살아날 수 있게 하루 남긴다. */
export const CANCELLED_TTL_MS = 24 * 60 * 60 * 1000;
export const PLACE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PLACE_MAX = 10;

export type SlotKey = 'd' | 'h' | 'l';
/** 슬롯 키 → `[mem]` 줄에 쓰는 이름. 순서도 그대로 쓴다. */
export const SLOTS: readonly [SlotKey, string][] = [
  ['d', 'date'],
  ['h', 'time'],
  ['l', 'loc'],
];

export interface SlotValue {
  v: string;
  m: number;
}

export type PlanStatus = 'proposed' | 'agreed' | 'cancelled';

export interface PlanItem {
  id: number;
  status: PlanStatus;
  ts: number | null;
  d?: SlotValue;
  h?: SlotValue;
  l?: SlotValue;
}

export interface PlaceItem {
  v: string;
  m: number;
  ts: number | null;
}

export interface RoomMemoryJSON {
  plan: PlanItem | null;
  places: PlaceItem[];
  n_plans: number;
}

/** 방 설정에서 지우는 기억 한 칸. */
export type MemoryEdit =
  | { kind: 'all' }
  | { kind: 'slot'; key: 'd' | 'h' | 'l' }
  | { kind: 'place'; v: string; m: number };

export class RoomMemory {
  plan: PlanItem | null = null;
  /** 오래된 것부터. */
  places: PlaceItem[] = [];
  nPlans = 0;

  planTtlMs(): number {
    return this.plan?.status === 'cancelled' ? CANCELLED_TTL_MS : PLAN_TTL_MS;
  }

  expire(ts: number | null): void {
    if (ts === null) return;
    if (this.plan && this.plan.ts !== null && ts - this.plan.ts > this.planTtlMs())
      this.plan = null;
    this.places = this.places.filter((p) => p.ts === null || ts - p.ts <= PLACE_TTL_MS);
  }

  planStatus(): PlanStatus | null {
    return this.plan ? this.plan.status : null;
  }

  hasPlace(): boolean {
    return this.places.length > 0 || Boolean(this.plan?.l);
  }

  addPlaces(msgId: number, ts: number | null, spans: string[]): void {
    for (const v of spans) {
      this.places = this.places.filter((p) => norm(p.v) !== norm(v));
      this.places.push({ v, m: msgId, ts });
    }
    if (this.places.length > PLACE_MAX) this.places = this.places.slice(-PLACE_MAX);
  }

  /**
   * 메시지가 지워졌다 — 그 메시지를 근거로 한 항목을 지운다(앱 전용, 학습 쪽에는 없다). 약속은 남은 슬롯이
   * 없으면 통째로 지운다.
   */
  forget(m: number): void {
    this.places = this.places.filter((p) => p.m !== m);
    if (!this.plan) return;
    for (const [k] of SLOTS) if (this.plan[k]?.m === m) delete this.plan[k];
    if (!SLOTS.some(([k]) => this.plan?.[k])) this.plan = null;
  }

  /**
   * 사용자가 방 설정의 ‘AI 가 기억한 것’ 에서 지웠다(앱 전용). 약속 슬롯 하나 · 장소 하나 · 전부. 약속은 남은
   * 슬롯이 없으면 통째로 지운다. 약속 번호(`n_plans`)는 되돌리지 않는다 — 지운 약속의 제안과 섞이지 않게.
   */
  drop(item: MemoryEdit): void {
    if (item.kind === 'all') {
      this.plan = null;
      this.places = [];
      return;
    }
    if (item.kind === 'place') {
      this.places = this.places.filter((p) => !(p.v === item.v && p.m === item.m));
      return;
    }
    if (!this.plan) return;
    delete this.plan[item.key];
    if (!SLOTS.some(([k]) => this.plan?.[k])) this.plan = null;
  }

  /** `mem` 근거로 쓸 수 있는 [값, 근거 메시지 번호] — 장소 먼저, 그다음 약속 슬롯. */
  values(): [string, number][] {
    const vals: [string, number][] = this.places.map((p) => [p.v, p.m]);
    if (this.plan) {
      for (const [k] of SLOTS) {
        const s = this.plan[k];
        if (s) vals.push([s.v, s.m]);
      }
    }
    return vals;
  }

  /**
   * 다음 입력을 바꾸는 부분(약속 항목 · 번호)만의 열쇠 — 판정 전후를 비교해 일정 호출이 약속을 바꿨는지 본다(학습 쪽
   * `snapshot`). 시각(`ts`)은 넣지 않는다. 같은 기억이면 늘 같은 글이 되도록 키 순서를 정해 둔다.
   */
  snapshotKey(): string {
    const p = this.plan;
    let plan: Record<string, unknown> | null = null;
    if (p) {
      plan = { id: p.id, status: p.status };
      for (const [k] of SLOTS) {
        const s = p[k];
        if (s) plan[k] = { v: s.v, m: s.m };
      }
    }
    return JSON.stringify([plan, this.nPlans]);
  }

  render(nPlaces = 5): string {
    const parts: string[] = [];
    if (this.plan) {
      const p = this.plan;
      const head = [`plan p${p.id} ${p.status}`];
      for (const [k, name] of SLOTS) {
        const s = p[k];
        if (s) head.push(`${name} ${s.v} @m${s.m}`);
      }
      parts.push(head.join(' | '));
    }
    if (this.places.length > 0) {
      parts.push(
        `place ${this.places
          .slice(-nPlaces)
          .map((p) => `${p.v} @m${p.m}`)
          .join(', ')}`,
      );
    }
    return parts.join(' ; ') || '-';
  }

  toJSON(): RoomMemoryJSON {
    return {
      plan: this.plan ? structuredCloneSafe(this.plan) : null,
      places: this.places.map((p) => ({ ...p })),
      n_plans: this.nPlans,
    };
  }

  static fromJSON(json: RoomMemoryJSON): RoomMemory {
    const mem = new RoomMemory();
    mem.plan = json.plan ? structuredCloneSafe(json.plan) : null;
    mem.places = json.places.map((p) => ({ ...p }));
    mem.nPlans = json.n_plans;
    return mem;
  }
}

function structuredCloneSafe(plan: PlanItem): PlanItem {
  const copy: PlanItem = { id: plan.id, status: plan.status, ts: plan.ts };
  for (const [k] of SLOTS) {
    const s = plan[k];
    if (s) copy[k] = { ...s };
  }
  return copy;
}
