import { INTENTS, isOneOf, isRecord, type Intent } from '../agent-plan';
import { applyPlan, type ApplyResult, type ChatMsg } from '../executor/apply-plan';
import { norm } from '../executor/normalize';
import { RoomMemory, SLOTS, type MemoryEdit, type PlanStatus } from '../memory/room-memory';
import { RULES, RuleEngine, type Tag } from '../rules/rule-engine';
import { Router, type PrevKinds } from '../rules/router';
import {
  EP,
  Episode,
  FALSE_OPEN,
  drawn,
  epLine,
  renderPlan,
  renderRoom,
  renderStudentV2,
  type EpisodeJSON,
  type EpisodeLine,
  type EpisodeRecord,
} from './episode';
import { candidates, groupMap, type Begun, type Committed } from './room-session';
import type { RoomFlow } from './room-flow';

/**
 * 약속 에피소드 형식의 판정 흐름(학습 쪽 `agent/session.py` `EpisodeSession.steps` · `apply_ep`).
 *
 * 열린 에피소드가 없으면 여는 표(`opens`)로 열고, 열린 에피소드 안에서는 줄을 쌓으며 라우터 경로나 판정 종류가 있는
 * 메시지를 판정한다. 닫힘은 판정 뒤(settled · cancelled · false_open · replaced · 한 번 판정 창의 discard)와 줄을 더한
 * 뒤(이탈 · 상한 · 60분 공백)에 정해진다. 실행기는 2판이다(`applyPlan`).
 *
 * `begin` 이 판정 지점까지의 변경(만료 · 공백 닫힘 · 줄 더하기 · 덜어내기 · 열기)을 모두 하고, `commit` 이 판정을
 * 적용하고 닫는다 — Python 생성기가 판정을 기다리는(yield) 자리와 같은 상태다. 분석기는 판정을 기다리다 멈추면 저장한
 * 상태로 흐름을 다시 만든다.
 *
 * 앱 전용(학습 쪽에 없음): 메시지가 지워지거나 고쳐지면 그 줄이 있는 에피소드를 `edited` 로 닫고, 지운 메시지 · 기억의
 * 장소는 `[room]` 에서 뺀다. 다시 연 뒤 원문은 스레드 · 대화 저장소에서 채운다(`hydrate`) — 없는 메시지의 줄은 빼고,
 * 못 채운 줄은 그리지 않고 남긴다.
 */

/** 판정 정보(학습 쪽 ctx 의 `episode`). */
export interface EpisodeInfo {
  ep_id: number | null;
  turn_idx: number;
  first: boolean;
  opened_by: string;
  prev_lines: number;
  /** [줄 번호, 방 안 번호] — 그린 줄 순서. */
  line_ids: [number, number][];
  n_lines: number;
  trimmed: number;
  start: number;
  room: [string, number][];
  /** 줄을 더한 뒤 이미 정해진 닫힘(이탈 · 상한). */
  post_close: string | null;
}

/** 판정 뒤 에피소드 상태 — 기억과 이것이 같으면 이후 열기 · 닫기와 줄이 같다. */
export interface EpisodeAfter {
  close: string | null;
  open: boolean;
  start: number | null;
  ep_id: number | null;
}

/** 저장 모양 — 방 기록에 기억과 함께 둔다. `closed` 는 방금 닫힌 에피소드의 마지막 방 안 번호. */
export interface EpisodeStateJSON {
  ep: EpisodeJSON | null;
  n_ep: number;
  closed: number;
}

/** 실행기가 받아들이는 일정 호출의 의도, 없으면 null — 실행기처럼 뒤의 유효한 호출이 이긴다. */
export function schOf(label: unknown): Intent | null {
  if (!isRecord(label) || label.i !== 1) return null;
  let intent: Intent | null = null;
  for (const c of Array.isArray(label.t) ? label.t : []) {
    if (isRecord(c) && c.n === 'sch' && isOneOf(c.in, INTENTS)) intent = c.in;
  }
  return intent;
}

/**
 * 판정 뒤 닫힘(설계안 2-5, 위에서부터) — `before` 판정 전 약속 상태, `mem` 적용 뒤 기억, `changed` 적용으로 약속
 * 항목이 바뀌었는지. 한 번 판정 창(`ep_id` null)은 받아들인 일정 호출이 없으면 discard. 거절 · 변경은 닫지 않는다.
 */
export function judgedClose(
  info: EpisodeInfo,
  label: unknown,
  before: PlanStatus | null,
  mem: RoomMemory,
  changed: boolean,
): string | null {
  const intent = changed ? schOf(label) : null;
  const p = isRecord(label) ? label.p : undefined;
  // 합의는 바뀌지 않았어도(이미 합의된 약속에 다시 confirm) 닫는다.
  if (schOf(label) === 'confirm' && mem.planStatus() === 'agreed') return 'settled';
  if (intent === 'cancel' && p !== 'new' && before === 'agreed') return 'cancelled';
  if (info.ep_id === null) return intent ? null : 'discard';
  if (
    info.first &&
    isRecord(label) &&
    label.i === 0 &&
    typeof label.r === 'string' &&
    FALSE_OPEN.has(label.r) &&
    mem.plan === null
  )
    return 'false_open';
  if (!info.first && intent && p === 'new' && before !== null) return 'replaced';
  return null;
}

export function epAfter(
  info: EpisodeInfo,
  reason: string | null,
  targetId: number,
): Omit<EpisodeAfter, 'ep_id'> {
  if (reason === 'discard') return { close: null, open: false, start: null };
  if (reason === 'replaced') return { close: 'replaced', open: true, start: targetId };
  const close = reason ?? info.post_close;
  if (close) return { close, open: false, start: null };
  return { close: null, open: true, start: info.start };
}

export interface EpisodeApplied extends ApplyResult {
  reason: string | null;
  after: Omit<EpisodeAfter, 'ep_id'>;
}

/**
 * 에피소드 판정 하나를 적용한다(학습 쪽 `apply_ep`). `lines` 는 그린 줄(대상이 마지막) — `m<k>` 는 그 줄에 그려진
 * 글자(대상 500자, 나머지 150자), `mem` 은 `[room]` · `[plan]` 에 그린 값만 가리킨다.
 */
export function applyEp(
  mem: RoomMemory,
  label: unknown,
  info: EpisodeInfo,
  lines: readonly EpisodeLine[],
  targetId: number,
  ts: number | null,
): EpisodeApplied {
  const last = lines[lines.length - 1];
  const scopeLines = new Map(
    lines.map((x) => [x.k, { mid: x.mid, text: drawn(x.text ?? '', x === last) }] as const),
  );
  const memValues: [string, number][] = info.room.map(([v, m]) => [v, m]);
  if (mem.plan) {
    for (const [key] of SLOTS) {
      const s = mem.plan[key];
      if (s) memValues.push([s.v, s.m]);
    }
  }
  const before = mem.planStatus();
  const snap = mem.snapshotKey();
  const applied = applyPlan(
    mem,
    label,
    { id: last.k, sender: last.sender, text: last.text ?? '', ts },
    [],
    ts,
    { lines: scopeLines, memValues },
  );
  const reason = judgedClose(info, label, before, mem, mem.snapshotKey() !== snap);
  return { ...applied, reason, after: epAfter(info, reason, targetId) };
}

export interface EpisodeSessionOptions {
  engine?: RuleEngine;
  router?: Router;
  memory?: RoomMemory;
  /** 셋 이상이 말하는 방 — 이탈 줄 수가 짧다(`idle_lines_group`). */
  group?: boolean;
  groups?: Record<string, string[]>;
  state?: EpisodeStateJSON | null;
}

/** `begin` 과 `commit` 사이에 들고 있는 것. */
interface Pending {
  msgId: number;
  branch: 'ep' | 'open' | 'none';
  ep: Episode | null;
  kinds: ReadonlySet<string>;
  oneOff: boolean;
  post: string | null;
  touched: boolean;
  /** 판정에 그린 줄(원문 포함) — 판정하지 않으면 빈 목록. */
  lines: EpisodeLine[];
  info: EpisodeInfo | null;
}

const MINUTE_MS = 60 * 1000;

export class EpisodeRoomSession implements RoomFlow {
  readonly format = 'ep' as const;
  readonly memory: RoomMemory;
  /** 끝난 에피소드 기록(학습 쪽 `episodes`) — 시험 · 개발자 화면용, 저장하지 않는다. */
  readonly log: EpisodeRecord[] = [];
  private readonly engine: RuleEngine;
  private readonly router: Router;
  private readonly groupOf: Map<string, string>;
  private readonly idleMax: number;
  private ep: Episode | null;
  private nEp: number;
  private closedSeq: number;
  private pending: Pending | null = null;

  constructor({
    engine = new RuleEngine(),
    router = new Router(),
    memory = new RoomMemory(),
    group = false,
    groups = RULES.groups,
    state = null,
  }: EpisodeSessionOptions = {}) {
    this.engine = engine;
    this.router = router;
    this.memory = memory;
    this.groupOf = groupMap(groups);
    this.idleMax = group ? EP.close.idle_lines_group : EP.close.idle_lines;
    this.ep = state?.ep ? Episode.fromJSON(state.ep) : null;
    this.nEp = state?.n_ep ?? 0;
    this.closedSeq = state?.closed ?? -1;
  }

  private kindsOf(text: string): Set<string> {
    return new Set(this.engine.tag(text).map((t) => t.kind));
  }

  /** 앞 줄 창 — 직전 `prev_lines` 개, 두 시각을 알면 대상보다 30분 넘게 앞선 것은 뺀다. */
  private prevWindow(recent: readonly ChatMsg[], ts: number | null): ChatMsg[] {
    return recent
      .slice(-EP.prev_lines)
      .filter((m) => !(ts !== null && m.ts !== null && ts - m.ts > EP.prev_max_min * MINUTE_MS));
  }

  /**
   * 여는 표의 앞 줄 조건용 종류 — 창은 `open` 의 앞 줄과 같되 방금 닫힌 에피소드까지의 줄은 뺀다(합의 직후의
   * 맞장구로 다시 열지 않게).
   */
  private prevKinds(msg: ChatMsg, recent: readonly ChatMsg[], ts: number | null): PrevKinds {
    const every = new Set<string>();
    const other = new Set<string>();
    for (const m of this.prevWindow(recent, ts)) {
      if (m.id <= this.closedSeq) continue;
      for (const k of this.kindsOf(m.text)) {
        every.add(k);
        if (m.sender !== msg.sender) other.add(k);
      }
    }
    return { every, other };
  }

  /** 대상 메시지로 연다 — `[room]` 은 이 메시지의 장소를 기록하기 전 기억의 최근 장소다. */
  private open(
    epId: number | null,
    openedBy: string,
    msg: ChatMsg,
    recent: readonly ChatMsg[],
    kinds: ReadonlySet<string>,
  ): Episode {
    const room = this.memory.places.slice(-EP.room_places).map((p): [string, number] => [p.v, p.m]);
    const ep = new Episode(epId, openedBy, room, msg.id, msg.ts);
    for (const m of this.prevWindow(recent, msg.ts)) ep.add(m, this.kindsOf(m.text), m.ts, true);
    ep.add(msg, kinds, msg.ts);
    ep.trim(this.memory.plan);
    return ep;
  }

  begin(msg: ChatMsg, recent: ChatMsg[]): Begun {
    const ts = msg.ts;
    this.memory.expire(ts);
    const tags = this.engine.tag(msg.text);
    const kinds = new Set(tags.map((t) => t.kind));
    const place =
      [...recent.map((m) => this.engine.tag(m.text)), tags].some((list) =>
        list.some((t) => t.kind === 'place'),
      ) || this.memory.hasPlace();
    const planIdBefore = this.memory.plan?.id ?? null;

    if (
      this.ep &&
      this.ep.lastTs !== null &&
      ts !== null &&
      ts - this.ep.lastTs >= EP.close.gap_min * MINUTE_MS
    ) {
      this.log.push(this.ep.record('lapsed_gap'));
      this.ep = null;
    }

    let touched = this.ep !== null;
    let branch: Pending['branch'] = 'none';
    let route: string | null = null;
    let post: string | null = null;
    let oneOff = false;
    if (this.ep) {
      branch = 'ep';
      this.ep.add(msg, kinds, ts);
      this.ep.trim(this.memory.plan);
      post = this.ep.lapsed(ts, this.idleMax);
      route = this.router.epRoute(kinds, this.memory.planStatus(), place);
    } else {
      const routed = this.router.route(kinds, this.memory.planStatus(), place);
      const o = this.router.opener(routed, kinds, this.prevKinds(msg, recent, ts));
      if (o) {
        branch = 'open';
        touched = true;
        // 한 번 판정 창 — 일정 호출이 받아들여질 때만 에피소드가 된다(번호는 그때 준다).
        oneOff = o.open === 'on_sch';
        if (!oneOff) this.nEp += 1;
        this.ep = this.open(oneOff ? null : this.nEp, o.id, msg, recent, kinds);
        post = this.ep.lapsed(ts, this.idleMax);
        // 앞 줄 조건으로 연 행은 라우터 경로가 없으므로 행 id 를 경로로 쓴다.
        if (o.judge) route = routed ?? o.id;
      }
    }

    const ep = this.ep;
    const pending: Pending = {
      msgId: msg.id,
      branch,
      ep,
      kinds,
      oneOff,
      post,
      touched,
      lines: [],
      info: null,
    };
    this.pending = pending;
    const none: Begun = {
      msg,
      recent,
      tags,
      route: null,
      input: null,
      judgeTarget: null,
      judgeRecent: [],
      parts: null,
      episode: null,
      planIdBefore,
    };
    if (route === null || ep === null) return none;

    // 원문을 못 채운 줄(옛 쪽에 있고 저장소에서도 못 읽음)은 이번 입력에 그리지 않는다 — 에피소드에는 남긴다.
    const lines = ep.lines.filter((x) => x.text !== null).map((x) => ({ ...x }));
    const last = lines[lines.length - 1];
    const kOf = new Map(lines.map((x) => [x.mid, x.k]));
    const parts = renderStudentV2(
      renderRoom(ep.room),
      lines.map((x) => epLine(x.k, x.sender, x.text ?? '')),
      renderPlan(this.memory.plan, kOf),
      { k: last.k, sender: msg.sender, text: msg.text },
      candidates(msg.text, tags, this.engine, this.groupOf),
    );
    const turn = ep.nJudged + ep.carried;
    const info: EpisodeInfo = {
      ep_id: ep.epId,
      turn_idx: turn,
      first: turn === 0,
      opened_by: ep.openedBy,
      prev_lines: ep.nPrev,
      line_ids: lines.map((x) => [x.k, x.mid]),
      n_lines: ep.nLines,
      trimmed: ep.trimmed,
      start: ep.start,
      room: ep.room.map(([v, m]) => [v, m]),
      post_close: post,
    };
    pending.lines = lines;
    pending.info = info;
    return {
      ...none,
      route,
      input: parts.head + parts.body + parts.tail,
      // 엔진이 보는 번호는 줄 번호다 — 규칙 엔진 · 대본 엔진의 `m<번호>` 근거가 그 줄을 가리키게.
      judgeTarget: { ...msg, id: last.k },
      judgeRecent: lines
        .slice(0, -1)
        .map((x): ChatMsg => ({ id: x.k, sender: x.sender, text: x.text ?? '', ts: null })),
      parts,
      episode: info,
    };
  }

  /**
   * 판정을 적용하고 닫기를 정한 뒤 장소 언급을 기록한다. 판정 지점인데 `label` 이 undefined 면 학습 쪽 `send(None)`
   * 과 같다(형식 폐기 · 한 번 판정 창은 discard).
   */
  commit(begun: Begun, label?: unknown): Committed {
    const pending = this.pending;
    if (!pending || pending.msgId !== begun.msg.id) {
      throw new Error('episode session: commit without matching begin');
    }
    this.pending = null;
    const { msg } = begun;
    const ts = msg.ts;
    const ep = pending.ep;
    const info = pending.info;
    const judged = begun.route !== null && info !== null && ep !== null;

    let outputs: Committed['outputs'] = [];
    let rejects: string[] = [];
    let reason: string | null = null;
    let after: Omit<EpisodeAfter, 'ep_id'> | null = null;
    if (judged) {
      const applied = applyEp(this.memory, label, info, pending.lines, msg.id, ts);
      ({ outputs, rejects, reason, after } = applied);
      ep.nJudged += 1;
    }

    if (ep && pending.branch === 'ep') {
      if (reason === 'replaced') {
        this.log.push(ep.record('replaced'));
        this.nEp += 1;
        this.ep = this.open(this.nEp, 'replaced', msg, begun.recent, pending.kinds);
        this.ep.carried = 1;
      } else {
        const close = reason ?? pending.post;
        if (close) {
          this.log.push(ep.record(close));
          this.ep = null;
        }
      }
    } else if (ep && pending.branch === 'open') {
      if (reason === 'discard') {
        this.ep = null;
      } else {
        if (pending.oneOff) {
          this.nEp += 1;
          ep.epId = this.nEp;
        }
        const close = reason ?? pending.post;
        if (close) {
          this.log.push(ep.record(close));
          this.ep = null;
        }
      }
    }

    this.memory.addPlaces(
      msg.id,
      ts,
      begun.tags.filter((t: Tag) => t.kind === 'place').map((t) => msg.text.slice(t.start, t.end)),
    );
    if (pending.touched && this.ep === null) this.closedSeq = msg.id;

    return {
      route: begun.route,
      input: begun.input,
      label: judged ? label : undefined,
      outputs,
      rejects,
      planIdBefore: begun.planIdBefore,
      lineIds: judged ? new Map(pending.lines.map((x) => [x.k, x.mid])) : null,
      close: judged && info ? (reason === 'discard' ? null : (reason ?? info.post_close)) : null,
      ...(judged && after && { episodeAfter: { ...after, ep_id: this.ep?.epId ?? null } }),
    };
  }

  /** 대화 끝 — 열린 에피소드를 `conv_end` 로 남긴다(시험용). */
  finish(): void {
    if (this.ep) this.log.push(this.ep.record('conv_end'));
    this.ep = null;
  }

  /** 판정을 기다리다 멈춤(시험용) — 한 번 판정 창은 에피소드가 아니므로 남기지 않는다. */
  truncate(): void {
    if (this.ep && this.ep.epId !== null) this.log.push(this.ep.record('truncated'));
    this.ep = null;
    this.pending = null;
  }

  /**
   * 메시지가 지워졌거나 고쳐졌다 — 그 줄이 있는 에피소드는 `edited` 로 닫고, 아니면 `[room]` 에서 그 메시지의 장소를
   * 뺀다(앱 전용 — 지운 장소가 입력 · `mem` 근거로 되살아나지 않게).
   */
  forget(seq: number): void {
    this.memory.forget(seq);
    if (this.ep?.lines.some((x) => x.mid === seq)) {
      this.log.push(this.ep.record('edited'));
      this.ep = null;
    }
    if (this.ep) this.ep.room = this.ep.room.filter(([, m]) => m !== seq);
  }

  /**
   * 방 설정에서 기억을 지웠다 — 열린 에피소드의 `[room]` 에서도 뺀다(앱 전용). 장소는 값으로 뺀다 — `[room]` 은 열 때
   * 기억에서 베꼈고, 그 뒤 같은 장소를 다시 말하면 기억에는 새 번호만 남는다(`addPlaces`).
   */
  drop(item: MemoryEdit): void {
    this.memory.drop(item);
    const ep = this.ep;
    if (!ep) return;
    if (item.kind === 'all') ep.room = [];
    else if (item.kind === 'place') ep.room = ep.room.filter(([v]) => norm(v) !== norm(item.v));
  }

  unhydrated(): number[] {
    return this.ep?.lines.filter((x) => x.text === null).map((x) => x.mid) ?? [];
  }

  lineTexts(): Map<number, string> {
    const out = new Map<number, string>();
    for (const x of this.ep?.lines ?? []) if (x.text !== null) out.set(x.mid, x.text);
    return out;
  }

  /**
   * 다시 연 뒤 줄 원문을 채운다(앱 전용). 메시지가 없는 줄(null)은 빼고 — 다 빠지면 `edited` 로 닫는다 — 지금 모르는
   * 줄(undefined)은 남겨 둔다. 목록에 없는 것만으로는 지워진 것이 아니다(지움은 `forget` 으로 온다).
   */
  hydrate(textOf: (seq: number) => string | null | undefined): void {
    const ep = this.ep;
    if (!ep) return;
    const gone = new Set<number>();
    for (const x of ep.lines) {
      if (x.text !== null) continue;
      const text = textOf(x.mid);
      if (text === null) gone.add(x.k);
      else if (text !== undefined) x.text = text;
    }
    if (gone.size === 0) return;
    ep.lines = ep.lines.filter((x) => !gone.has(x.k));
    if (ep.lines.length === 0) {
      this.log.push(ep.record('edited'));
      this.ep = null;
    }
  }

  episodeState(): EpisodeStateJSON {
    return { ep: this.ep?.toJSON() ?? null, n_ep: this.nEp, closed: this.closedSeq };
  }
}
