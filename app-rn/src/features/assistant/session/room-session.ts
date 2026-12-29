import { applyPlan, type ApplyResult, type ChatMsg } from '../executor/apply-plan';
import { RoomMemory, type MemoryEdit } from '../memory/room-memory';
import { RULES, RuleEngine, type Tag } from '../rules/rule-engine';
import { Router } from '../rules/router';
import type { StudentV2Parts } from './episode';
import type { EpisodeAfter, EpisodeInfo } from './episode-session';
import type { RoomFlow } from './room-flow';

/**
 * 방 하나의 메시지를 순서대로 흘리며 Agent 입력을 만들고 판정을 적용한다(학습 쪽 `agent/session.py`).
 *
 * 메시지마다 `begin` → (라우터가 보냈으면) Agent 판정 → `commit` 순서다. 장소 언급은 판정과 무관하게 모든
 * 메시지에서 기록한다. 기억이 순서에 의존하므로 메시지는 반드시 오래된 것부터 넣는다.
 *
 * `render` 의 문자열은 학습 데이터 입력과 글자까지 같아야 한다 — 다르면 학습한 모델이 처음 보는 입력을 받는다.
 * 길이는 Python 처럼 코드포인트로 센다.
 *
 * 이것은 고정 창(`student-v1`) 형식이다. 약속 에피소드 형식(`student-ep`)은 `episode-session.ts` 이고, 분석기는
 * 둘을 `RoomFlow` 로 같게 다룬다.
 */

export const TARGET_MAX = 500;
/** 직전 메시지 하나당 — 2개 합계 300자. */
export const RECENT_MAX = 150;
export const CAND_MAX = 8;

export interface Begun {
  msg: ChatMsg;
  recent: ChatMsg[];
  tags: Tag[];
  /** 라우터 경로 — null 이면 멈춤(모델을 깨우지 않는다). */
  route: string | null;
  /** 라우터가 보냈을 때만 — Agent 입력. */
  input: string | null;
  /**
   * 엔진에 넘길 대상 · 앞 메시지 — 근거 `m<번호>` 가 가리키는 번호를 단다. 고정 창은 방 안 번호 그대로, 에피소드
   * 형식은 에피소드 줄 번호다(판정하지 않으면 null · 빈 목록).
   */
  judgeTarget: ChatMsg | null;
  judgeRecent: ChatMsg[];
  /** 에피소드 형식의 입력 조각(머리 · 줄 · 꼬리) — 이어 넣기(KV 재사용)용. 고정 창은 null. */
  parts: StudentV2Parts | null;
  /** 에피소드 형식의 판정 정보. 고정 창 · 판정하지 않는 메시지는 null. */
  episode: EpisodeInfo | null;
  /** 판정 전 진행 중 약속 번호(만료 처리 뒤) — 취소가 거둘 제안을 찾는다. */
  planIdBefore: number | null;
}

export interface Committed extends ApplyResult {
  route: string | null;
  input: string | null;
  label: unknown;
  planIdBefore: number | null;
  /** 에피소드 형식: 판정에 그린 줄 번호 → 방 안 번호. 고정 창은 null(근거 번호가 곧 방 안 번호). */
  lineIds: ReadonlyMap<number, number> | null;
  /** 에피소드 형식: 이 메시지에서 닫힌 이유(판정했을 때만). */
  close: string | null;
  episodeAfter?: EpisodeAfter;
}

export function clip(text: string, limit: number): string {
  const cps = Array.from(text);
  return cps.length <= limit ? text : `${cps.slice(0, limit).join('')}…`;
}

export function messageLine(m: ChatMsg, limit: number): string {
  return `m${m.id} ${m.sender}: ${clip(m.text, limit)}`;
}

/** 종류 → 묶음(`schedule` · `travel`) — `[cand]` 의 `schedule.date(…)` 머리. */
export function groupMap(groups: Record<string, string[]>): Map<string, string> {
  return new Map(Object.entries(groups).flatMap(([g, kinds]) => kinds.map((k) => [k, g] as const)));
}

/**
 * 후보 줄 — `schedule.date(토요일) travel.place(송정역)` 처럼(학습 쪽 `Session.cand`). `[cand]` 에 보일 태그만
 * (`RuleEngine.shown`), 중복 없이 최대 8개.
 */
export function candidates(
  text: string,
  tags: Tag[],
  engine: RuleEngine,
  groupOf: ReadonlyMap<string, string>,
): string {
  const out: string[] = [];
  for (const t of engine.shown(tags)) {
    const group = groupOf.get(t.kind);
    const c = `${group ? `${group}.${t.kind}` : t.kind}(${text.slice(t.start, t.end)})`;
    if (!out.includes(c)) out.push(c);
  }
  return out.slice(0, CAND_MAX).join(' ') || '-';
}

export class RoomSession implements RoomFlow {
  readonly format = 'v1' as const;
  readonly memory: RoomMemory;
  private readonly groupOf: Map<string, string>;

  constructor(
    private readonly engine: RuleEngine = new RuleEngine(),
    private readonly router: Router = new Router(),
    memory: RoomMemory = new RoomMemory(),
    groups: Record<string, string[]> = RULES.groups,
  ) {
    this.memory = memory;
    this.groupOf = groupMap(groups);
  }

  candidates(text: string, tags: Tag[]): string {
    return candidates(text, tags, this.engine, this.groupOf);
  }

  render(target: ChatMsg, recent: ChatMsg[], tags: Tag[]): string {
    return [
      '[task] judge',
      `[mem] ${this.memory.render()}`,
      `[recent] ${recent.map((m) => messageLine(m, RECENT_MAX)).join(' / ') || '-'}`,
      `[target] ${messageLine(target, TARGET_MAX)}`,
      `[cand] ${this.candidates(target.text, tags)}`,
    ].join('\n');
  }

  /**
   * 메시지 하나를 시작한다 — 만료 처리 · 태그 · 라우팅 · (보낼 때) 입력 만들기. `recent` 는 바로 앞 메시지
   * 최대 2개(오래된 것부터).
   */
  begin(msg: ChatMsg, recent: ChatMsg[]): Begun {
    this.memory.expire(msg.ts);
    const tags = this.engine.tag(msg.text);
    const kinds = new Set(tags.map((t) => t.kind));
    const window = [...recent.map((m) => this.engine.tag(m.text)), tags];
    const place = window.some((ts) => ts.some((t) => t.kind === 'place')) || this.memory.hasPlace();
    const route = this.router.route(kinds, this.memory.planStatus(), place);
    return {
      msg,
      recent,
      tags,
      route,
      input: route ? this.render(msg, recent, tags) : null,
      judgeTarget: msg,
      judgeRecent: recent,
      parts: null,
      episode: null,
      planIdBefore: this.memory.plan?.id ?? null,
    };
  }

  /**
   * 판정을 적용하고 장소 언급을 기록한다. `label` 이 undefined 면(라우터가 멈췄거나 엔진이 답하지 못함)
   * 기억은 장소 기록만 바뀐다.
   */
  commit(begun: Begun, label?: unknown): Committed {
    const { msg, recent, route, input } = begun;
    const applied =
      route !== null && label !== undefined
        ? applyPlan(this.memory, label, msg, recent, msg.ts)
        : { outputs: [], rejects: [] };
    this.memory.addPlaces(
      msg.id,
      msg.ts,
      begun.tags.filter((t) => t.kind === 'place').map((t) => msg.text.slice(t.start, t.end)),
    );
    return {
      route,
      input,
      label: route !== null ? label : undefined,
      ...applied,
      planIdBefore: begun.planIdBefore,
      lineIds: null,
      close: null,
    };
  }

  forget(seq: number): void {
    this.memory.forget(seq);
  }

  drop(item: MemoryEdit): void {
    this.memory.drop(item);
  }

  /** 고정 창은 원문을 들고 있지 않다 — 채울 것이 없다. */
  unhydrated(): number[] {
    return [];
  }

  lineTexts(): Map<number, string> {
    return new Map();
  }

  hydrate(): void {}

  episodeState(): null {
    return null;
  }
}

/** 대화 전체를 재생한다 — 골든 테스트 · 개발자 화면의 픽스처 재생용. `judge` 는 라우터가 보낸 메시지에만 불린다. */
export function replay(
  messages: ChatMsg[],
  judge: (begun: Begun) => unknown,
  session: RoomSession = new RoomSession(),
): Committed[] {
  return messages.map((msg, i) => {
    const begun = session.begin(msg, messages.slice(Math.max(0, i - 2), i));
    return session.commit(begun, begun.route ? judge(begun) : undefined);
  });
}
