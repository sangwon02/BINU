/**
 * 라임이 — 켠 방의 대화에서 약속을 찾아 일정에 넣을지 묻는다. 판정은 휴대폰의 `RoomAnalyzer` + 규칙 엔진을 그대로 쓴다
 * (AI 모델은 PC 에 없다). 글은 이 PC 안에서만 읽고, 남는 것은 모두 암호화된 상태 파일에 있다.
 *
 * 일정은 휴대폰이 기준이다: 여기서 넣고 지우면 내 휴대폰에 부탁하고(`schedule`), 휴대폰은 바뀔 때마다 전체를 보낸다
 * (`settings.events`). 옛 휴대폰 앱은 부탁을 모르고 넘기므로 그때는 이 PC 에만 남는다.
 */

import { randomBytes } from 'node:crypto';

import { RoomAnalyzer, type AnalyzerDao, type ThreadMessage } from '@/features/assistant/analyzer/room-analyzer';
import type { MessageRef, RoomRecord } from '@/features/assistant/db/assistant-db';
import { RulesFallbackEngine } from '@/features/assistant/engine/rules-fallback-engine';
import { analyzableText } from '@/features/assistant/report/analyzable-text';
import { isOpen, type Suggestion } from '@/features/assistant/suggestion';
import { isCommentBodyText } from '@/features/chats/message-comment';
import { foldMessageEdits } from '@/features/chats/message-edit';
import type { DeviceEvent, DeviceScheduleBody } from '@/features/linked-devices/device-message-protocol';
import { DEFAULT_DURATION_MS, defaultEventTitle } from '@/features/schedule/schedule-model';

import type { PcMessage } from './engine';

// 휴대폰 코드가 보는 개발 빌드 표시 — 켜면 판정 기록에 대화 원문이 남는다.
globalThis.__DEV__ = false;

const LOOK_MS = 250;
const DAY_MS = 86_400_000;
const LEAD_MS = 3_600_000;
/** 이만큼의 최근 글에서만 묻는다 — 켠 방의 지난 대화는 기억만 한다. */
const RECENT_ROWS = 20;
const MAX_SUGGESTIONS = 50;

export interface PcEvent extends DeviceEvent {
  id: string;
  planKey?: string;
  /** 휴대폰에도 있다 — 휴대폰이 보낸 목록에서 빠지면 지운다. */
  phone?: true;
  /** 알린 데까지 — 1 = 한 시간 전, 2 = 시작. */
  told?: 1 | 2;
}

export interface LimeState {
  /** 라임이를 켠 방. */
  rooms: string[];
  events: PcEvent[];
  suggestions: Record<string, Suggestion[]>;
  memory: Record<string, { record: RoomRecord | null; refs: MessageRef[] }>;
}

export interface PcLime {
  rooms: string[];
  /** 다가올 일정, 가까운 순. */
  events: PcEvent[];
  /** 방마다 지금 물을 것 하나. */
  cards: Record<string, { s: Suggestion; title: string; place: string }>;
}

interface Deps {
  now: () => number;
  state: () => LimeState;
  rows: (room: string) => PcMessage[];
  /** 방 이름 · 셋 이상이 말하는 방인가. */
  roomOf: (room: string) => { name: string; group: boolean };
  save: () => void;
  changed: () => void;
  /** 내 휴대폰에 부탁한다. */
  share: (body: Pick<DeviceScheduleBody, 'room' | 'was' | 'title' | 'event'>) => void;
  alert: (title: string, body: string, room: string | null) => void;
}

export const emptyLime = (): LimeState => ({ rooms: [], events: [], suggestions: {}, memory: {} });

const keyOf = (e: Pick<DeviceEvent, 'room' | 'startAt'>) => `${e.room ?? ''}/${e.startAt}`;

/** 화면과 같은 글 — 수정본은 원래 글에 얹고, 댓글 · 사라지는 메시지 · 아직 안 나간 글은 뺀다. */
function threadOf(rows: readonly PcMessage[], since: number): ThreadMessage[] {
  const { rows: folded, editedAt } = foldMessageEdits(
    rows
      .filter((m) => m.ts >= since && m.ttl === undefined)
      .filter((m) => m.status !== 'sending' && m.status !== 'failed' && !isCommentBodyText(m.text))
      .map((m) => ({ messageId: m.id, senderId: m.from, bodyText: m.text, timestamp: m.ts, mine: m.mine })),
  );
  return folded.map((m) => ({
    id: m.messageId,
    sender: m.mine ? ('me' as const) : ('peer' as const),
    text: analyzableText(m.bodyText),
    ts: Math.max(m.timestamp, editedAt.get(m.messageId) ?? 0),
    sentAt: m.timestamp,
  }));
}

export class Lime {
  private readonly analyzers = new Map<string, RoomAnalyzer>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly d: Deps) {}

  /** 읽는 중인 방 수 · 그동안 미룬 것 — 글마다 상태 파일 전체를 쓰면 글이 많은 방에서 앱이 멈춘다. */
  private syncing = 0;
  private late = { save: false, changed: false };

  private save(): void {
    if (this.syncing > 0) this.late.save = true;
    else this.d.save();
  }

  private changed(): void {
    if (this.syncing > 0) this.late.changed = true;
    else this.d.changed();
  }

  /** 연결을 풀었다 — 돌던 판정은 버린 상태에 쓰고 끝난다. */
  reset(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const a of this.analyzers.values()) void a.dispose();
    this.analyzers.clear();
  }

  view(): PcLime {
    const s = this.d.state();
    const cards: PcLime['cards'] = {};
    for (const room of s.rooms) {
      const open = s.suggestions[room]?.find(isOpen);
      if (open === undefined) continue;
      const old = s.events.find((e) => e.id === open.sameEventId);
      cards[room] = {
        s: open,
        // 옮길 때는 저장해 둔 제목 · 장소를 그대로.
        title: old?.title ?? defaultEventTitle(this.d.roomOf(room).name),
        place: open.place ?? old?.place ?? '',
      };
    }
    const events = s.events
      .filter((e) => e.endAt > this.d.now())
      .sort((a, b) => a.startAt - b.startAt);
    return { rooms: s.rooms, events, cards };
  }

  turn(room: string, on: boolean): void {
    const s = this.d.state();
    s.rooms = s.rooms.filter((r) => r !== room);
    if (on) s.rooms.push(room);
    else this.close(room);
    this.save();
    this.changed();
    if (on) this.look(room);
  }

  /** 방을 나갔다. */
  forget(room: string): void {
    const s = this.d.state();
    this.close(room);
    s.rooms = s.rooms.filter((r) => r !== room);
    delete s.suggestions[room];
    delete s.memory[room];
  }

  private close(room: string): void {
    clearTimeout(this.timers.get(room));
    this.timers.delete(room);
    void this.analyzers.get(room)?.dispose();
    this.analyzers.delete(room);
  }

  /** 켠 방을 화면에서 봤다 — 새 글을 읽는다. */
  look(room: string): void {
    if (!this.d.state().rooms.includes(room)) return;
    clearTimeout(this.timers.get(room));
    this.timers.set(
      room,
      setTimeout(() => {
        this.timers.delete(room);
        void this.sync(room);
      }, LOOK_MS),
    );
  }

  private async sync(room: string): Promise<void> {
    this.syncing += 1;
    try {
      await this.read(room);
    } finally {
      this.syncing -= 1;
      if (this.syncing === 0) {
        const { save, changed } = this.late;
        this.late = { save: false, changed: false };
        if (save) this.d.save();
        if (changed) this.d.changed();
      }
    }
  }

  private async read(room: string): Promise<void> {
    const rows = this.d.rows(room);
    let analyzer = this.analyzers.get(room);
    if (analyzer === undefined) {
      analyzer = this.open(room);
      this.analyzers.set(room, analyzer);
    }
    // 지워진 글을 근거로 한 기억 · 제안부터 잊는다.
    const alive = new Set(rows.map((m) => m.id));
    for (const ref of [...(this.d.state().memory[room]?.refs ?? [])]) {
      if (!alive.has(ref.messageId)) await analyzer.forgetMessage(ref.messageId).catch(() => undefined);
    }
    const thread = threadOf(rows, this.d.now() - 8 * DAY_MS);
    await analyzer.sync(thread, new Set(thread.slice(-RECENT_ROWS).map((m) => m.id)));
  }

  private open(room: string): RoomAnalyzer {
    const rules = new RulesFallbackEngine();
    const dao = this.daoOf(room);
    return new RoomAnalyzer(room, {
      dao,
      engine: () => rules,
      events: () =>
        this.d.state().events.map(({ room: conversationId, ...e }) => ({
          ...e,
          ...(conversationId !== undefined && { conversationId }),
        })),
      onSuggestion: (s) => this.suggest(s),
      onWithdraw: (planKey) => this.withdraw(room, (s) => s.planKey === planKey && isOpen(s)),
      onForget: (id) => {
        const all = this.d.state().suggestions;
        all[room] = (all[room] ?? []).filter((s) => s.messageId !== id);
        this.save();
        this.changed();
      },
      now: this.d.now,
      // 버스 제안은 휴대폰에만 있다.
      enabled: () => ({ calendar: true, bus: false }),
      format: () => 'ep',
      group: this.d.roomOf(room).group,
    });
  }

  /** 휴대폰 `assistant-store` 와 같은 규칙 — 답한 제안은 다시 묻지 않고, 같은 약속의 새 제안이 옛것을 밀어낸다. */
  private suggest(s: Suggestion): void {
    if (s.kind === 'duplicate') {
      // 휴대폰에서 넣은 일정이다 — 약속 번호를 이어 둬야 시간이 바뀔 때 새로 넣지 않고 옮긴다.
      const saved = this.d.state().events.find((e) => e.id === s.sameEventId);
      if (saved === undefined || saved.planKey !== undefined || s.planKey === null) return;
      saved.planKey = s.planKey;
      return this.save();
    }
    if (s.startAt != null && s.startAt <= this.d.now()) return;
    const all = this.d.state().suggestions;
    const list = all[s.roomId] ?? [];
    if (list.some((x) => x.id === s.id && x.status !== 'withdrawn')) return;
    this.withdraw(s.roomId, (x) => x.planKey === s.planKey && isOpen(x));
    all[s.roomId] = [s, ...(all[s.roomId] ?? []).filter((x) => x.id !== s.id)].slice(0, MAX_SUGGESTIONS);
    this.save();
    this.changed();
  }

  private withdraw(room: string, which: (s: Suggestion) => boolean): void {
    for (const s of this.d.state().suggestions[room] ?? []) if (which(s)) s.status = 'withdrawn';
    this.save();
    this.changed();
  }

  /** 카드에 답했다. values = 넣을(옮길) 값, null = 넣지 않는다. */
  answer(room: string, id: string, values: { title: string; startAt: number; place: string } | null): void {
    const s = this.d.state().suggestions[room]?.find((x) => x.id === id && isOpen(x));
    if (s === undefined) return;
    s.status = values === null ? 'dismissed' : 'accepted';
    if (values !== null) {
      const { title, startAt, place } = values;
      const length = s.startAt != null && s.endAt != null ? s.endAt - s.startAt : DEFAULT_DURATION_MS;
      const event: DeviceEvent = {
        title,
        startAt,
        endAt: startAt + length,
        room,
        ...(place !== '' && { place }),
      };
      const events = this.d.state().events;
      const old = events.find((e) => s.kind === 'reschedule' && e.id === s.sameEventId);
      const saved = this.fresh(event, { ...(s.planKey !== null && { planKey: s.planKey }) });
      this.d.state().events = [...events.filter((e) => e !== old && keyOf(e) !== keyOf(event)), saved];
      this.d.share({ room, ...(old && { was: old.startAt, title: old.title }), event });
    }
    this.save();
    this.changed();
  }

  remove(id: string): void {
    const s = this.d.state();
    const e = s.events.find((x) => x.id === id);
    if (e === undefined) return;
    s.events = s.events.filter((x) => x !== e);
    const { room, startAt: was, title } = e;
    this.d.share({ ...(room !== undefined && { room }), was, title });
    this.save();
    this.changed();
  }

  /** 휴대폰이 보낸 일정 전체. 휴대폰이 아직 모르는, 여기서 막 넣은 것은 남긴다. */
  learn(list: readonly DeviceEvent[] | undefined): void {
    if (list === undefined) return; // 옛 휴대폰
    const s = this.d.state();
    const rest = new Set(s.events);
    const pair = new Map<DeviceEvent, PcEvent>();
    const match = (same: (old: PcEvent, e: DeviceEvent) => boolean) => {
      for (const e of list) {
        const old = [...rest].find((x) => !pair.has(e) && x.room === e.room && same(x, e));
        if (old === undefined) continue;
        pair.set(e, old);
        rest.delete(old);
      }
    };
    match((old, e) => old.startAt === e.startAt && old.title === e.title);
    match((old, e) => old.startAt === e.startAt);
    // 휴대폰에서 시각을 옮겼다 — 끝난 일정은 빼고(제목이 같은 다음 약속이 지난 약속에 이어지지 않게).
    const now = this.d.now();
    match((old, e) => old.phone === true && old.title === e.title && old.endAt > now);
    s.events = [
      ...list.map((e): PcEvent => {
        const old = pair.get(e);
        // 처음 보는 일정이 여기서도 물었던 약속이면(카드는 휴대폰에서 눌렀다) 그 약속으로 잇는다.
        const planKey =
          old?.planKey ??
          (e.room === undefined ? [] : (s.suggestions[e.room] ?? [])).find(
            (x) => x.startAt === e.startAt && x.planKey !== null,
          )?.planKey;
        const moved = old === undefined || old.startAt !== e.startAt;
        const told = moved ? this.fresh(e).told : old.told;
        const id = old?.id ?? this.fresh(e).id;
        return { ...e, id, phone: true, ...(planKey && { planKey }), ...(told && { told }) };
      }),
      ...[...rest].filter((e) => e.phone !== true),
    ];
  }

  /** 새 일정 — 이미 지난 알림은 알린 것으로. */
  private fresh(e: DeviceEvent, extra: Pick<PcEvent, 'planKey'> = {}): PcEvent {
    const left = e.startAt - this.d.now();
    const told = left <= 0 ? { told: 2 as const } : left <= LEAD_MS ? { told: 1 as const } : {};
    return { ...e, ...extra, id: randomBytes(8).toString('hex'), ...told };
  }

  /** 한 시간 전 · 시작할 때 알린다. 지난 일정은 하루 뒤 버린다. */
  tick(): void {
    const s = this.d.state();
    const now = this.d.now();
    let dirty = false;
    for (const e of s.events) {
      const step = now >= e.startAt ? 2 : now >= e.startAt - LEAD_MS ? 1 : 0;
      if (step === 0 || (e.told ?? 0) >= step) continue;
      e.told = step;
      dirty = true;
      const what = e.place === undefined ? e.title : `${e.title} · ${e.place}`;
      // 컴퓨터가 잠들었다 늦게 깼으면 시작 알림은 건너뛴다.
      if (step === 1) this.d.alert(what, '1시간 안에 약속이 있어요', e.room ?? null);
      else if (now - e.startAt < 600_000) this.d.alert(what, '지금 약속 시간이에요', e.room ?? null);
    }
    const kept = s.events.filter((e) => e.endAt > now - DAY_MS);
    if (!dirty && kept.length === s.events.length) return;
    s.events = kept;
    this.save();
    this.changed();
  }

  /** 분석기의 저장소 — 연 때의 상태를 붙잡는다(연결을 푼 뒤 늦게 끝난 판정이 새 계정 상태에 쓰지 않게). */
  private daoOf(room: string): AnalyzerDao {
    const m = (this.d.state().memory[room] ??= { record: null, refs: [] });
    m.refs = m.refs.filter((r) => (r.ts ?? 0) >= this.d.now() - 8 * DAY_MS);
    const put = async (record: RoomRecord) => {
      m.record = structuredClone(record);
      this.save();
    };
    return {
      loadRoom: async () => structuredClone(m.record),
      saveRoom: put,
      loadMessageRefs: async () => structuredClone(m.refs),
      commitMessage: (record, refs) => {
        m.refs = [...m.refs.filter((r) => !refs.some((x) => x.messageId === r.messageId)), ...refs];
        return put(record);
      },
      deleteMessage: async (id) => {
        m.refs = m.refs.filter((r) => r.messageId !== id);
      },
      // 규칙 판정은 금방이라 남기지 않는다(다시 열면 이미 반영한 글은 건너뛴다).
      getAnalyses: async () => new Map(),
      putAnalysis: async () => undefined,
      appendLog: async () => undefined,
      listLogs: async () => [],
      listSuggestions: async () => [],
    };
  }
}
