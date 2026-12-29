import type { ChatMsg } from '../executor/apply-plan';
import { SLOTS, type PlanItem } from '../memory/room-memory';
import { RULES } from '../rules/rule-engine';
import { clip } from './room-session';

/**
 * 약속 에피소드 — 열린 에피소드 하나에 원문 줄을 쌓고 그 위에서 판정한다(학습 쪽 `agent/session.py` 에피소드 형식,
 * 동적 창 설계안 2·3절). 여기는 입력 글과 줄 관리만 있는 순수 함수 · 클래스다. 열기 · 닫기 흐름은
 * `episode-session.ts`.
 *
 * 입력(`student-ep`)은 머리 + 줄 + 꼬리이고 학습 데이터 입력과 바이트까지 같아야 한다:
 *   [task] judge-ep
 *   [room] place 충장로, 무등산
 *   [ep]
 *   m1 peer: 비 안 온대 9시 어때?
 *   m2 me: 좋아 무등산 입구에서 봐
 *   [plan] p4 proposed | date 토요일 @mem | time 9시 @m1 | loc 무등산 @mem
 *   [target] m2
 *   [cand] schedule.agree_lead(좋아) travel.place(무등산) schedule.meet_see(에서 봐)
 *
 * 줄 번호(m1..)는 에피소드 안 번호다 — 덜어내도 다시 매기지 않는다. 글자 수는 Python 처럼 코드포인트로 센다.
 */

export const EP = RULES.episode;
/** 일정 · 이동 내용 태그 — 덜어내기에서 되도록 남기고, 이탈 개수를 되돌리는 줄. */
export const CONTENT: ReadonlySet<string> = new Set(EP.content_kinds);
/** 첫 판정이 이 사유의 미개입이고 약속이 없으면 잘못 연 것으로 닫는다. */
export const FALSE_OPEN: ReadonlySet<string> = new Set(EP.close.false_open);

const HOUR_MS = 60 * 60 * 1000;

export function cpLen(text: string): number {
  return Array.from(text).length;
}

/** 줄바꿈을 공백으로 — 한 메시지가 `[ep]` 의 여러 줄이 되거나 칸 머리(`[plan]` 등)를 흉내 내지 않게. */
export function oneLine(text: string): string {
  return text.replace(/\r\n/g, ' ').replace(/\r/g, ' ').replace(/\n/g, ' ');
}

export function epLine(k: number, sender: string, text: string): string {
  return `m${k} ${sender}: ${clip(oneLine(text), EP.line_max)}`;
}

/** 근거로 볼 수 있는 원문 — 입력에 그려진 만큼(줄 150자, 대상 500자). 잘림 표시 ‘…’ 는 넣지 않는다. */
export function drawn(text: string, target: boolean): string {
  return Array.from(oneLine(text))
    .slice(0, target ? EP.target_max : EP.line_max)
    .join('');
}

/** 열 때 정한 기억 속 최근 장소 [값, 방 안 번호] → `[room]` 값(값만). */
export function renderRoom(room: readonly (readonly [string, number])[]): string {
  return room.length > 0 ? `place ${room.map(([v]) => v).join(', ')}` : '-';
}

/** 진행 중 약속 → `[plan]` 값. 근거가 그린 줄이면 `@m<k>`, 아니면 `@mem`. `kOf` 방 안 번호 → 줄 번호. */
export function renderPlan(plan: PlanItem | null, kOf: ReadonlyMap<number, number>): string {
  if (!plan) return '-';
  const parts = [`p${plan.id} ${plan.status}`];
  for (const [key, name] of SLOTS) {
    const s = plan[key];
    if (!s) continue;
    const k = kOf.get(s.m);
    parts.push(`${name} ${s.v} @${k !== undefined ? `m${k}` : 'mem'}`);
  }
  return parts.join(' | ');
}

/** 입력 조각 — 입력은 셋을 이은 것이고, 이어 넣기 호출은 머리 + 줄까지다. */
export interface StudentV2Parts {
  head: string;
  body: string;
  tail: string;
}

export interface JudgeTargetLine {
  k: number;
  sender: string;
  text: string;
}

/**
 * 에피소드 입력(학습 쪽 `render_student_v2`). `lines` 는 그린 줄 문자열(대상 줄이 마지막). 대상 원문이 줄 상한을
 * 넘을 때만 `[target]` 에 500자까지 다시 쓴다. 꼬리 끝에는 줄바꿈이 없다.
 */
export function renderStudentV2(
  room: string,
  lines: readonly string[],
  plan: string,
  target: JudgeTargetLine,
  cand: string,
): StudentV2Parts {
  const head = `[task] judge-ep\n[room] ${room}\n[ep]\n`;
  const body = lines.map((ln) => `${ln}\n`).join('');
  const text = oneLine(target.text);
  const shown = cpLen(text) > EP.line_max ? ` ${target.sender}: ${clip(text, EP.target_max)}` : '';
  return { head, body, tail: `[plan] ${plan}\n[target] m${target.k}${shown}\n[cand] ${cand}` };
}

/**
 * 덜어내기(설계안 2-3, 학습 쪽 `trim`). `lines` [줄 번호, 줄 문자열] 순서대로, `keep` 꼭 남길 줄(약속 근거), `soft`
 * 되도록 남길 줄(내용 태그 줄). 30줄 또는 600자를 넘으면 20줄 · 420자 이하가 될 때까지 지운다. 첫 줄 · keep · 최근
 * 4줄은 늘 남긴다. 먼저 soft 아닌 줄을 오래된 것부터, 그래도 30줄 · 600자를 넘으면 soft 줄도 오래된 것부터 지운다.
 * 남는 줄 번호를 돌려준다.
 */
export function trimLines(
  lines: readonly (readonly [number, string])[],
  keep: ReadonlySet<number>,
  soft: ReadonlySet<number> = new Set(),
): number[] {
  const t = EP.trim;
  let n = lines.length;
  let chars = lines.reduce((sum, [, s]) => sum + cpLen(s), 0);
  if (n <= t.over_lines && chars <= t.over_chars) return lines.map(([k]) => k);
  const fixed = new Set<number>([
    ...keep,
    ...lines.slice(0, 1).map(([k]) => k),
    ...lines.slice(-t.keep_last).map(([k]) => k),
  ]);
  const drop = new Set<number>();
  for (const second of [false, true]) {
    if (second && n <= t.over_lines && chars <= t.over_chars) break;
    for (const [k, s] of lines) {
      if (n <= t.to_lines && chars <= t.to_chars) break;
      if (!fixed.has(k) && !drop.has(k) && (second || !soft.has(k))) {
        drop.add(k);
        n -= 1;
        chars -= cpLen(s);
      }
    }
  }
  return lines.filter(([k]) => !drop.has(k)).map(([k]) => k);
}

/**
 * 그린 줄 하나. `text` 는 다시 연 뒤 원문을 채우기(`hydrate`) 전에만 null 이다 — 저장에는 원문을 두지 않는다. 채우지
 * 못한 줄은 입력에 그리지 않고 남겨 둔다(`EpisodeRoomSession.begin`).
 */
export interface EpisodeLine {
  k: number;
  /** 방 안 번호. */
  mid: number;
  sender: ChatMsg['sender'];
  text: string | null;
  content: boolean;
}

/** 끝난 에피소드 기록(학습 쪽 `Episode.record`) — 시험 · 개발자 화면용. */
export interface EpisodeRecord {
  ep_id: number | null;
  start: number;
  n_lines: number;
  n_judged: number;
  close: string;
  opened_by: string;
  n_prev: number;
  trimmed: number;
}

/** 저장 모양 — 원문 없이 번호만 둔다(방 기록과 같은 봉인 DB). */
export interface EpisodeJSON {
  ep_id: number | null;
  opened_by: string;
  room: [string, number][];
  start: number;
  lines: { k: number; mid: number; sender: ChatMsg['sender']; content: boolean }[];
  n_lines: number;
  n_prev: number;
  trimmed: number;
  n_judged: number;
  idle: number;
  carried: number;
  open_ts: number | null;
  last_ts: number | null;
}

export class Episode {
  /** 그린 줄 — 덜어낸 줄은 빠진다. */
  lines: EpisodeLine[] = [];
  nLines = 0;
  nPrev = 0;
  trimmed = 0;
  nJudged = 0;
  idle = 0;
  /** replaced 로 연 에피소드 — 그 메시지의 판정을 첫 판정으로 본다(`nJudged` 에는 넣지 않음). */
  carried = 0;
  openTs: number | null;
  lastTs: number | null = null;

  constructor(
    public epId: number | null,
    readonly openedBy: string,
    /** 열 때 정한 `[room]` — 근거 메시지가 지워지거나 사용자가 기억을 지우면 빠진다(앱 전용). */
    public room: [string, number][],
    readonly start: number,
    ts: number | null,
  ) {
    this.openTs = ts;
  }

  /** 줄을 더한다. 앞 줄(`prev`)은 이탈 개수 · 연 시각에 넣지 않는다. */
  add(m: ChatMsg, kinds: ReadonlySet<string>, ts: number | null, prev = false): void {
    this.nLines += 1;
    const content = [...kinds].some((k) => CONTENT.has(k));
    this.lines.push({ k: this.nLines, mid: m.id, sender: m.sender, text: m.text, content });
    this.lastTs = ts;
    if (prev) {
      this.nPrev += 1;
      return;
    }
    this.openTs ??= ts;
    this.idle = content ? 0 : this.idle + 1;
  }

  /** 덜어내기 — 약속 슬롯의 근거 줄은 꼭, 내용 줄은 되도록 남긴다. */
  trim(plan: PlanItem | null): void {
    const src = new Set<number>();
    for (const [key] of SLOTS) {
      const s = plan?.[key];
      if (s) src.add(s.m);
    }
    const keep = new Set(this.lines.filter((x) => src.has(x.mid)).map((x) => x.k));
    const soft = new Set(this.lines.filter((x) => x.content).map((x) => x.k));
    const kept = new Set(
      trimLines(
        this.lines.map((x) => [x.k, epLine(x.k, x.sender, x.text ?? '')] as const),
        keep,
        soft,
      ),
    );
    this.trimmed += this.lines.length - kept.size;
    this.lines = this.lines.filter((x) => kept.has(x.k));
  }

  /**
   * 줄을 더한 뒤의 닫힘 — 이탈(E5), 상한(E6). 판정과 무관하다. 시각은 null 검사로 본다(Python 의 시각은 늘 참이지만
   * JS 의 0 은 거짓이다).
   */
  lapsed(ts: number | null, idleMax: number): string | null {
    if (this.idle >= idleMax) return 'lapsed_idle';
    if (
      this.nLines >= EP.close.max_lines ||
      (this.openTs !== null && ts !== null && ts - this.openTs >= EP.close.max_hours * HOUR_MS)
    )
      return 'lapsed_max';
    return null;
  }

  record(close: string): EpisodeRecord {
    return {
      ep_id: this.epId,
      start: this.start,
      n_lines: this.nLines,
      n_judged: this.nJudged,
      close,
      opened_by: this.openedBy,
      n_prev: this.nPrev,
      trimmed: this.trimmed,
    };
  }

  toJSON(): EpisodeJSON {
    return {
      ep_id: this.epId,
      opened_by: this.openedBy,
      room: this.room.map(([v, m]) => [v, m]),
      start: this.start,
      lines: this.lines.map(({ k, mid, sender, content }) => ({ k, mid, sender, content })),
      n_lines: this.nLines,
      n_prev: this.nPrev,
      trimmed: this.trimmed,
      n_judged: this.nJudged,
      idle: this.idle,
      carried: this.carried,
      open_ts: this.openTs,
      last_ts: this.lastTs,
    };
  }

  /** 저장에서 되살린다 — 줄 원문은 null 이고 `hydrate` 가 스레드 · 대화 저장소에서 채운다. */
  static fromJSON(json: EpisodeJSON): Episode {
    const ep = new Episode(
      json.ep_id,
      json.opened_by,
      json.room.map(([v, m]) => [v, m]),
      json.start,
      json.open_ts,
    );
    ep.lines = json.lines.map(({ k, mid, sender, content }) => ({
      k,
      mid,
      sender,
      text: null,
      content,
    }));
    ep.nLines = json.n_lines;
    ep.nPrev = json.n_prev;
    ep.trimmed = json.trimmed;
    ep.nJudged = json.n_judged;
    ep.idle = json.idle;
    ep.carried = json.carried;
    ep.lastTs = json.last_ts;
    return ep;
  }
}
