import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

import { CONTEXT_SKIP_MS, buildApp1Output } from '../app1/app1-output';
import CONTRACT_VERSION from '../contract/contract-version.json';
import type { AnalysisRecord, AssistantDao, MessageRef, RoomRecord } from '../db/assistant-db';
import type { AgentEngine, JudgeOutput, JudgeRequest } from '../engine/agent-engine';
import { JudgeAbortedError } from '../engine/agent-engine';
import { RulesFallbackEngine } from '../engine/rules-fallback-engine';
import { explicitRoute, routeOf } from './travel-route';
import type { ChatMsg } from '../executor/apply-plan';
import { checkConflict, type ScheduledLike } from '../executor/conflict';
import { norm, sourceSpan } from '../executor/normalize';
import { resolveSlots } from '../executor/slot-parse';
import {
  RoomMemory,
  type MemoryEdit,
  type PlanItem,
  type RoomMemoryJSON,
} from '../memory/room-memory';
import { createRoomFlow, type RoomFlow, type SessionFormat } from '../session/room-flow';
import type { Committed } from '../session/room-session';
import type { Suggestion } from '../suggestion';

/**
 * 방 하나의 분석기 — 스레드 화면에 보이는 메시지를 순서대로 반영하고 라임이 제안을 만든다(설계 v1.8 1절).
 *
 * - **순서:** 방별 기억이 순서에 의존하므로 워터마크(여기까지 반영) 뒤의 메시지만 오래된 것부터 반영한다.
 *   위로 스크롤해 보이는 옛 메시지는 다시 반영하지 않는다.
 * - **보이는 것만 모델로:** 라우터가 보낸 메시지가 화면 아래쪽에 아직 안 보였으면(위를 보는 중에 온 새 메시지)
 *   그 앞에서 멈추고 보일 때 이어 간다. 화면 위쪽으로 지나간 메시지(AI 를 처음 켠 방의 지난 대화)는 모델 없이
 *   규칙 · 장소 기록만 반영하고 넘어간다. 라우터가 멈춘 메시지도 규칙 · 장소 기록만 반영한다.
 * - **메시지당 한 번:** 판정은 저장해 두고 다시 열어도 다시 돌리지 않는다.
 * - **제외:** 7일 넘은 메시지, 글이 없는 메시지. 비밀방 · AI 를 켜지 않은 방은 분석기를 만들지 않는다(호출부).
 * - **모델이 답하지 못하면 규칙으로:** 모델이 실패했거나 답이 형식 검사에서 버려지면 그 메시지는 규칙 엔진으로
 *   판정한다. 버린 답은 판정 · 폐기 기록에 남기고, 저장하는 판정은 규칙의 것이다(그 방이 조용해지지 않게).
 *
 * 제안은 `onSuggestion` 으로 내보낸다. 같은 약속(`planKey`)의 같은 종류 제안은 한 번만, 닫은 제안은 다시 내지
 * 않는다. 이동 연계 출력은 모두 기록하고, 이동 질문(`travel.ask`)의 문맥 출력만 라임이가 말한다. 제안의 장소 ·
 * 목적지는 근거 메시지 원문의 글자로 내보낸다(기억의 값은 그대로 둔다).
 *
 * 입력 형식(`format`)은 분석기를 만들 때 한 번 정한다 — 고정 창(`v1`) 또는 약속 에피소드(`ep`). 에피소드 형식은
 * 열린 에피소드의 줄 번호 · 방 안 번호만 저장하고(원문 없음), 다시 열면 스레드에서 원문을 채운다 — 목록이 최근 쪽만
 * 들고 있으면 옛 줄은 대화 저장소에서 읽는다(`loadTexts` — 저장소에 없거나 판정한 뒤 고친 메시지는 잊는다). 근거
 * `m<k>` 는 에피소드 줄 번호라 판정마다 줄 번호 → 방 안 번호 대응(`lineIds`)으로 바꿔 읽는다.
 */

export const ANALYZE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface ThreadMessage {
  /** 앱 메시지 id. */
  id: string;
  sender: 'me' | 'peer';
  /** 글이 없으면(사진 · 카드 · 가린 본문) null — 분석하지 않는다. */
  text: string | null;
  /** 판정 기준 시각 epoch ms — 고친 메시지는 고친 시각. */
  ts: number;
  /** 처음 보낸 시각 — 워터마크는 이것으로 민다(고친 메시지가 그 사이 미뤄 둔 메시지를 건너뛰지 않게). 없으면 `ts`. */
  sentAt?: number;
}

/** 분석기가 쓰는 저장 함수 — PC 비누는 이만큼만 갖춘 저장소를 준다. */
export type AnalyzerDao = Pick<
  AssistantDao,
  | 'loadRoom'
  | 'saveRoom'
  | 'loadMessageRefs'
  | 'commitMessage'
  | 'getAnalyses'
  | 'putAnalysis'
  | 'listSuggestions'
  | 'appendLog'
  | 'listLogs'
  | 'deleteMessage'
>;

export interface RoomAnalyzerDeps {
  dao: AnalyzerDao;
  /** 지금 쓸 엔진 — 저전력 · 모델 유무에 따라 호출마다 달라질 수 있다. */
  engine: () => AgentEngine;
  /** 저장한 일정(충돌 · 같은 약속 확인용). */
  events: () => readonly ScheduledLike[];
  onSuggestion: (s: Suggestion) => void;
  /** 진행 중 약속이 취소되면 그 약속의 열린 제안을 거둔다. */
  onWithdraw: (planKey: string) => void;
  /** 메시지가 지워져 그 메시지를 근거로 한 제안이 없어졌다 — 화면 스토어에서도 뺀다. */
  onForget?: (messageId: string) => void;
  /** 화면 위쪽으로 지나간 메시지의 판정 — 기본은 규칙 엔진(모델 비용 없음). */
  historyEngine?: AgentEngine;
  now?: () => number;
  lowPower?: () => boolean;
  /**
   * 설정의 제안 스위치 — 끄면 그 제안을 만들지 않는다(기억 · 판정은 그대로 쌓인다). 버스 제안을 끄면 이동 연계
   * 출력도 내지 않고 `disabled` 미호출 사유만 남긴다(설계 v1.8 1절). 없으면 모두 켜짐.
   */
  enabled?: () => { calendar: boolean; bus: boolean };
  /** 입력 형식 — 지금 모델의 템플릿에서. 없으면 고정 창. 분석기를 처음 쓸 때 한 번 읽는다. */
  format?: () => SessionFormat;
  /** 셋 이상이 말하는 방 — 에피소드 형식의 이탈 줄 수가 짧다. */
  group?: boolean;
  /**
   * 지금 목록에 없는 메시지의 분석할 글을 대화 저장소에서 — 열린 에피소드의 옛 줄(방을 나갔다 오면 목록은 최근 쪽만
   * 남는다)을 채운다. 값이 null 이면 이 기기에 없는 메시지(지워졌다 — 잊는다), 빠진 id 는 못 읽음(그 줄은 그리지 않고
   * 남긴다).
   */
  loadTexts?: (messageIds: string[]) => Promise<Map<string, StoredText | null>>;
}

/**
 * 대화 저장소에서 읽은 글 — `sentAt` 은 처음 보낸 시각(판정한 뒤 고친 글인지 가린다). 작성자가 고친 메시지는 글 대신
 * 마지막으로 고친 시각만 — 저장소의 원본 줄은 고치기 전 글이다(목록 밖 원본의 수정본은 목록이 접지 못한다).
 */
export type StoredText = { text: string; sentAt: number } | { editedAt: number };

/** 판정 결과 — 판정한 엔진, 판정, 그 전에 버린 모델 답(있으면). */
interface Judgement {
  engine: AgentEngine;
  judged: JudgeOutput;
  rejected: JudgeOutput | null;
}

interface Loaded {
  record: RoomRecord;
  session: RoomFlow;
  refs: Map<string, MessageRef>;
  bySeq: Map<number, MessageRef>;
}

/** 닫고 다 비운 분석기에 일을 맡겼다 — 부른 쪽이 저장된 기록에서 처리한다. */
export class AnalyzerClosedError extends Error {
  constructor() {
    super('room analyzer closed');
    this.name = 'AnalyzerClosedError';
  }
}

export class RoomAnalyzer {
  private loaded: Promise<Loaded> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private abort: AbortController | null = null;
  private disposed = false;
  /** 닫고 줄을 다 비웠다 — 이후의 기억 편집 · 삭제는 받지 않는다(부른 쪽이 저장된 기록에서). */
  private drained = false;
  private readonly historyEngine: AgentEngine;
  /** 이번 실행에서 라임이가 버스 이야기를 한 목적지 → 시각. */
  private readonly lastTravel = new Map<string, number>();
  /** 대화 저장소에서 읽지 못한 에피소드 줄의 메시지 — 이 분석기에서는 다시 묻지 않는다(sync 마다 읽지 않게). */
  private readonly unreadable = new Set<string>();

  constructor(
    readonly roomId: string,
    private readonly deps: RoomAnalyzerDeps,
  ) {
    this.historyEngine = deps.historyEngine ?? new RulesFallbackEngine();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** 스레드 메시지(오래된 것부터)와 지금 보이는 id 로 따라잡는다. 호출은 차례로 돈다. */
  sync(messages: readonly ThreadMessage[], visible: ReadonlySet<string>): Promise<void> {
    const run = this.chain.then(() => this.catchUp(messages, visible));
    this.chain = run.catch((err: unknown) => {
      if (!(err instanceof JudgeAbortedError))
        console.warn('[assistant] analyzer sync failed', err);
    });
    return this.chain;
  }

  /**
   * 방을 떠남 · AI 끔 — 돌던 판정을 멈춘다. 돌려준 약속은 돌던 일이 끝날 때 풀린다(방 기록을 지우기 전에 기다린다 —
   * 끝나지 않은 판정이 지운 기록을 되살리지 않게).
   */
  dispose(): Promise<void> {
    this.disposed = true;
    this.abort?.abort();
    return this.drain();
  }

  /** 줄이 빌 때까지 — 기다리는 사이 줄 선 일(삭제 · 기억 편집)까지 기다린다. */
  private async drain(): Promise<void> {
    for (;;) {
      const tail = this.chain;
      await tail;
      if (tail === this.chain) break;
    }
    this.drained = true;
  }

  /** 지금 기억(방 설정 화면) — 돌던 판정이 끝난 뒤의 값. */
  memorySnapshot(): Promise<RoomMemoryJSON> {
    if (this.drained) return Promise.reject(new AnalyzerClosedError());
    return this.chain.then(async () => (await this.load()).session.memory.toJSON());
  }

  /** 방 설정에서 기억을 지웠다 — 판정과 같은 줄에서(돌던 판정이 지운 값을 되살리지 않게). */
  editMemory(item: MemoryEdit): Promise<RoomMemoryJSON> {
    if (this.drained) return Promise.reject(new AnalyzerClosedError());
    const run = this.chain.then(async () => {
      const state = await this.load();
      state.session.drop(item);
      await this.save(state);
      return state.session.memory.toJSON();
    });
    this.chain = run.then(
      () => undefined,
      (err: unknown) => console.warn('[assistant] memory edit failed', err),
    );
    return run;
  }

  /** 메시지가 지워짐 — 그 메시지를 근거로 한 기억 항목 · 판정 · 제안을 지운다. */
  forgetMessage(messageId: string): Promise<void> {
    if (this.drained) return Promise.reject(new AnalyzerClosedError());
    const run = this.chain.then(async () => this.forgetLoaded(await this.load(), messageId));
    this.chain = run.catch((err: unknown) => console.warn('[assistant] forget failed', err));
    return run;
  }

  private async forgetLoaded(state: Loaded, messageId: string): Promise<void> {
    const ref = state.refs.get(messageId);
    await this.deps.dao.deleteMessage(messageId);
    this.deps.onForget?.(messageId);
    if (!ref) return;
    state.session.forget(ref.seq);
    state.refs.delete(messageId);
    state.bySeq.delete(ref.seq);
    await this.save(state);
  }

  private load(): Promise<Loaded> {
    if (!this.loaded) {
      this.loaded = (async () => {
        const record = (await this.deps.dao.loadRoom(this.roomId)) ?? {
          roomId: this.roomId,
          memory: new RoomMemory().toJSON(),
          nextSeq: 0,
          watermarkTs: null,
          updatedAt: this.now(),
        };
        const refs = new Map(
          (await this.deps.dao.loadMessageRefs(this.roomId)).map((r) => [r.messageId, r]),
        );
        const format = this.deps.format?.() ?? 'v1';
        return {
          record,
          session: this.flow(
            format,
            record.memory,
            format === 'ep' ? (record.episode ?? null) : null,
          ),
          refs,
          bySeq: new Map([...refs.values()].map((r) => [r.seq, r])),
        };
      })();
    }
    return this.loaded;
  }

  private flow(
    format: SessionFormat,
    memory: RoomMemoryJSON,
    episode: RoomRecord['episode'] | null,
  ): RoomFlow {
    return createRoomFlow(format, RoomMemory.fromJSON(memory), episode ?? null, {
      group: this.deps.group ?? false,
    });
  }

  private async save(state: Loaded): Promise<void> {
    state.record = {
      ...state.record,
      memory: state.session.memory.toJSON(),
      episode: state.session.episodeState(),
      updatedAt: this.now(),
    };
    await this.deps.dao.saveRoom(state.record);
  }

  /**
   * 원문을 못 채운 에피소드 줄 중 지금 목록에 없는 것의 글을 대화 저장소에서 읽어 `textById` 에 더한다. 고친 글로
   * 판정한 메시지(번호의 시각이 보낸 시각과 다름)는 저장소의 글이 판정한 글과 달라 쓰지 않는다. 돌려주는 것은 잊을
   * 메시지 — 저장소에 없거나(지워졌다) 판정한 뒤 작성자가 고쳤다(목록 안에서 고친 메시지처럼, 다시 판정할 글은 없다).
   */
  private async loadLineTexts(
    state: Loaded,
    textById: Map<string, string | null>,
  ): Promise<string[]> {
    const load = this.deps.loadTexts;
    if (!load) return [];
    const refs = state.session
      .unhydrated()
      .map((seq) => state.bySeq.get(seq))
      .filter(
        (r): r is MessageRef =>
          r !== undefined && !textById.has(r.messageId) && !this.unreadable.has(r.messageId),
      );
    if (refs.length === 0) return [];
    const loaded = await load(refs.map((r) => r.messageId)).catch(
      (err: unknown): Map<string, StoredText | null> => {
        console.warn('[assistant] episode line load failed', err);
        return new Map();
      },
    );
    const gone: string[] = [];
    for (const ref of refs) {
      const got = loaded.get(ref.messageId);
      if (got === null) gone.push(ref.messageId);
      else if (got !== undefined && 'editedAt' in got) {
        if (ref.ts !== null && got.editedAt > ref.ts) gone.push(ref.messageId);
        else this.unreadable.add(ref.messageId);
      } else if (got !== undefined && (ref.ts === null || ref.ts === got.sentAt))
        textById.set(ref.messageId, got.text);
      else this.unreadable.add(ref.messageId);
    }
    return gone;
  }

  private async catchUp(
    messages: readonly ThreadMessage[],
    visible: ReadonlySet<string>,
  ): Promise<void> {
    if (this.disposed) return;
    const state = await this.load();
    // 판정한 뒤 고친 메시지(방을 닫아 둔 사이 고친 것 포함) — 옛 판정 · 기억 · 제안을 잊고 고친 글로 다시 판정한다.
    // 다시 판정한 번호는 고친 시각으로 남으므로 수정 한 번에 한 번만 잊는다. 판정한 뒤 글이 사라진 메시지(일반
    // 보호로 가려짐 · 잠긴 수정본)는 잊기만 한다 — 가린 글로 쌓은 기억이 남지 않게.
    for (const m of messages) {
      const ref = state.refs.get(m.id);
      if (!ref) continue;
      const edited = m.text !== null && ref.ts !== null && m.ts > ref.ts;
      if (m.text === null || edited) await this.forgetLoaded(state, m.id);
    }
    const cutoff = this.now() - ANALYZE_WINDOW_MS;
    const watermark = state.record.watermarkTs;
    // 다시 연 에피소드의 줄 원문 — 저장에는 번호만 있다. 지금 목록(최근 쪽)에 없는 줄은 대화 저장소에서 읽는다.
    // 번호 대응이 없으면 잊은 메시지(null), 어디서도 못 찾았으면 지금은 모른다(undefined — 줄은 남는다).
    const textById = new Map<string, string | null>(messages.map((m) => [m.id, m.text]));
    const gone = await this.loadLineTexts(state, textById);
    if (this.disposed) return;
    // 방을 비운 사이 지워졌거나(상대의 모두에게서 삭제 · 사라지는 메시지) 고친 줄 메시지 — 방 안에서 지운 것처럼
    // 판정 · 기억 · 제안을 잊는다(그 줄이 있는 에피소드는 `edited` 로 닫힌다).
    for (const id of gone) await this.forgetLoaded(state, id);
    const textOf = (seq: number) => {
      const ref = state.bySeq.get(seq);
      return ref ? textById.get(ref.messageId) : null;
    };
    state.session.hydrate(textOf);
    const pending = messages.filter(
      (m) =>
        m.text !== null &&
        m.text.trim() !== '' &&
        m.ts >= cutoff &&
        !state.refs.has(m.id) &&
        (watermark === null || m.ts >= watermark),
    );
    if (pending.length === 0) return;

    // 직전 메시지 2개는 이미 반영한 것까지 포함해 원래 순서대로 고른다.
    const ordered = messages.filter((m) => m.text !== null && m.text.trim() !== '');
    // 화면에 보이는 가장 아래(새) 메시지의 자리 — 이보다 위(이미 지나간) 메시지는 안 보여도 규칙만 반영하고
    // 넘어가고, 아래(아직 안 본) 메시지는 보일 때까지 기다린다. 시각이 아니라 목록 자리로 비교한다(같은 시각 메시지).
    const position = new Map(messages.map((m, i) => [m.id, i]));
    let newestVisible = -1;
    for (const id of visible) newestVisible = Math.max(newestVisible, position.get(id) ?? -1);

    for (const msg of pending) {
      if (this.disposed) return;
      const seq = state.record.nextSeq;
      const index = ordered.indexOf(msg);
      const recent = ordered
        .slice(Math.max(0, index - 2), index)
        .map((m) => this.toChat(state, m))
        .filter((m): m is ChatMsg => m !== null);
      // `begin` 은 기억의 만료 · 에피소드 줄을 바꾼다(에피소드는 줄을 더하고 연다 — 두 번 하면 줄이 겹친다). 반영을
      // 저장하기 전에 빠져나가면(기다림 · 멈춤 · 판정 · 저장 실패) 번호 대응 · 기록 · 흐름을 모두 그 전으로 되돌린다 —
      // 다음 sync 가 이 메시지를 처음부터 다시 반영한다.
      const format = state.session.format;
      const snapshot = {
        memory: state.session.memory.toJSON(),
        episode: state.session.episodeState(),
        // 저장 모양에는 원문이 없다 — 되돌릴 때 채운 줄을 그대로 다시 채운다(저장소에서 읽은 옛 줄을 또 읽지 않게).
        texts: state.session.lineTexts(),
      };
      const recordBefore = state.record;
      let kept = false;
      try {
        const begun = state.session.begin(
          { id: seq, sender: msg.sender, text: msg.text ?? '', ts: msg.ts },
          recent,
        );
        const seen = visible.has(msg.id);
        if (begun.route !== null && !seen && (position.get(msg.id) ?? -1) > newestVisible) return;

        // 화면 위쪽으로 지나간 메시지(처음 AI 를 켠 방의 지난 대화) — 모델 대신 규칙 엔진으로 기억만 쌓고 제안은
        // 내지 않는다. 지나간 제안을 기억해야 화면에 보이는 ‘좋아 그때 봐’ 를 깨울 수 있다.
        const history = begun.route !== null && !seen;
        let judged: JudgeOutput | null = null;
        /** 모델이 냈지만 형식 검사에서 버려진 답 — 판정은 규칙이 했어도 왜 버렸는지 남긴다. */
        let rejected: JudgeOutput | null = null;
        /** 이번에 저장한 판정 — 에피소드 형식은 반영 뒤 닫힘 이유를 더한다. */
        let stored: AnalysisRecord | null = null;
        if (begun.route !== null) {
          const cached = (await this.deps.dao.getAnalyses([msg.id])).get(msg.id);
          const cachedResult = cached?.result as
            | { label?: unknown; format?: SessionFormat }
            | undefined;
          // 다른 형식으로 낸 판정은 다시 쓰지 않는다 — 근거 번호(`m<번호>`)가 가리키는 것이 다르다.
          const cachedLabel =
            (cachedResult?.format ?? 'v1') === format ? cachedResult?.label : undefined;
          // null 은 판정이 없는 것과 같다 — 버린 답을 null 로 저장하던 빌드의 기록은 다시 판정한다.
          if (cachedLabel !== undefined && cachedLabel !== null) {
            judged = {
              raw: '',
              plan: cachedLabel as JudgeOutput['plan'],
              reject: null,
              confidence: null,
              timing: null,
            };
          } else {
            const asked = history ? this.historyEngine : this.deps.engine();
            const request: JudgeRequest = {
              input: begun.input!,
              route: begun.route,
              target: begun.judgeTarget!,
              recent: begun.judgeRecent,
              tags: begun.tags,
              plan: state.session.memory.plan,
              format,
              ...(begun.parts && { parts: begun.parts }),
            };
            this.abort = new AbortController();
            let outcome: Judgement;
            try {
              // 멈추면(방을 떠남) 던진다 — 이 메시지는 반영하지 않은 채로 두고 다음 sync 에서 다시.
              outcome = await this.judgeOrFallback(asked, request, this.abort.signal);
            } finally {
              this.abort = null;
            }
            if (this.disposed) return;
            const { engine } = outcome;
            judged = outcome.judged;
            rejected = outcome.rejected;
            // 입력(대상 · 직전 메시지 원문 · 기억)과 모델 출력은 개발 빌드에서만 남긴다 — 출시 빌드 기기에 대화
            // 원문 사본을 두지 않는다. 남긴 것도 메시지를 지우면 그 방 판정 기록째 지운다(`deleteMessage`).
            const logJudge = (engineId: string, out: JudgeOutput) =>
              this.deps.dao.appendLog({
                kind: 'judge',
                roomId: this.roomId,
                data: {
                  messageId: msg.id,
                  engine: engineId,
                  route: begun.route,
                  reject: out.reject,
                  confidence: out.confidence,
                  timing: out.timing,
                  ...(__DEV__ && { input: begun.input, raw: out.raw, plan: out.plan }),
                },
                createdAt: this.now(),
              });
            if (rejected) await logJudge(asked.id, rejected);
            stored = {
              messageId: msg.id,
              roomId: this.roomId,
              engineId: engine.id,
              contractVersion: CONTRACT_VERSION.rules,
              route: begun.route,
              result: {
                label: judged.plan,
                reject: rejected?.reject ?? judged.reject,
                raw: judged.raw,
                timing: judged.timing,
                // 근거 번호를 읽는 법 — 에피소드 형식은 줄 번호 → 방 안 번호 대응을 같이 둔다(제보 · 개발자 화면).
                format,
                ...(begun.episode && { lineIds: begun.episode.line_ids }),
              },
              createdAt: this.now(),
            };
            await this.deps.dao.putAnalysis(stored);
            await logJudge(engine.id, judged);
          }
        }

        if (this.disposed) return;
        // 번호는 반영할 때 준다 — 번호 대응 · 기억 · 다음 번호 · 워터마크를 한 번에 남긴다.
        // 저장이 실패하면(잠김 등) 메모리도 그 전으로 — 다음 sync 가 이 메시지를 다시 반영한다.
        const ref: MessageRef = { roomId: this.roomId, messageId: msg.id, seq, ts: msg.ts };
        state.refs.set(msg.id, ref);
        state.bySeq.set(seq, ref);
        const committed = state.session.commit(begun, judged?.plan ?? undefined);
        state.record = {
          ...state.record,
          nextSeq: seq + 1,
          watermarkTs: Math.max(
            state.record.watermarkTs ?? Number.NEGATIVE_INFINITY,
            msg.sentAt ?? msg.ts,
          ),
          memory: state.session.memory.toJSON(),
          episode: state.session.episodeState(),
          updatedAt: this.now(),
        };
        await this.deps.dao.commitMessage(state.record, [ref]);
        kept = true;
        // 닫힘 이유는 덧붙이는 기록일 뿐이다 — 실패해도 이미 반영한 메시지의 제안(합의의 캘린더 제안)은 낸다.
        if (stored && committed.close !== null) {
          await this.deps.dao
            .putAnalysis({
              ...stored,
              result: { ...(stored.result as object), close: committed.close },
            })
            .catch((err: unknown) => console.warn('[assistant] close save failed', err));
        }
        if (this.disposed) return;
        const reject = rejected?.reject ?? judged?.reject;
        if (reject) committed.rejects.unshift(reject);
        await this.afterCommit(state, msg, committed, history, messages);
      } finally {
        if (!kept) {
          state.refs.delete(msg.id);
          state.bySeq.delete(seq);
          state.record = recordBefore;
          state.session = this.flow(format, snapshot.memory, snapshot.episode);
          state.session.hydrate((s) => snapshot.texts.get(s) ?? textOf(s));
        }
      }
    }
  }

  /**
   * 엔진에 묻는다. 모델이 실패했거나(throw) 답이 형식 검사에서 버려졌으면(plan null) 같은 요청을 규칙 엔진으로 — 뒤
   * 메시지를 막지 않고, 답을 못 쓰는 모델 때문에 방이 조용해지지 않게. 멈춤(`JudgeAbortedError`) · 규칙 엔진의
   * 실패는 그대로 던진다(부른 쪽이 되돌린다).
   */
  private async judgeOrFallback(
    engine: AgentEngine,
    request: JudgeRequest,
    signal: AbortSignal,
  ): Promise<Judgement> {
    const rules = this.historyEngine;
    let judged: JudgeOutput;
    try {
      judged = await engine.judge(request, signal);
    } catch (err) {
      if (err instanceof JudgeAbortedError || engine === rules) throw err;
      // 모델을 못 올렸거나 답이 깨졌다 — 이 메시지는 규칙 엔진으로(뒤 메시지를 막지 않게).
      console.warn('[assistant] model judge failed — rules fallback', err);
      return { engine: rules, judged: await rules.judge(request, signal), rejected: null };
    }
    if (
      judged.plan !== null &&
      engine !== rules &&
      request.route === 'travel.ask' &&
      !(judged.plan.i === 1 && judged.plan.t.some((c) => c.n === 'app1')) &&
      explicitRoute(request.target.text, request.tags)
    ) {
      // 출발지 · 목적지를 밝힌 이동 질문인데 모델이 이동 연계를 내지 않았다 — 규칙 판정(목적지로 context)을 쓴다.
      // 모델 답은 버린 답으로 남긴다(사유 override:explicit_route).
      return {
        engine: rules,
        judged: await rules.judge(request, signal),
        rejected: { ...judged, reject: 'override:explicit_route' },
      };
    }
    if (judged.plan !== null || engine === rules) return { engine, judged, rejected: null };
    return { engine: rules, judged: await rules.judge(request, signal), rejected: judged };
  }

  /** 이미 반영한 앱 메시지 → 방 안 번호를 단 메시지(반영 전이면 null — 직전 메시지에서 빠진다). */
  private toChat(state: Loaded, msg: ThreadMessage): ChatMsg | null {
    const ref = state.refs.get(msg.id);
    return ref ? { id: ref.seq, sender: msg.sender, text: msg.text ?? '', ts: msg.ts } : null;
  }

  /**
   * 슬롯 값을 근거 메시지(방 안 번호 `seq`) 원문의 글자로 — 사용자에게 보이는 값에만 쓴다. 메시지가 지워졌거나
   * 지금 목록에 없으면 값 그대로.
   */
  private asWritten(
    state: Loaded,
    thread: readonly ThreadMessage[],
    value: string,
    seq: number | null,
  ): string {
    const ref = seq === null ? undefined : state.bySeq.get(seq);
    const text = ref && thread.find((m) => m.id === ref.messageId)?.text;
    return text ? sourceSpan(text, value) : value;
  }

  /**
   * 약속 시각을 만든 슬롯의 근거 메시지(앱 메시지 id) — 하나라도 못 찾으면(지워졌다) 없는 것으로 둔다. 제보는 근거를
   * 모르는 시각을 싣지 않는다(`Suggestion.timeSources`).
   */
  private timeSources(state: Loaded, plan: PlanItem): string[] | null {
    const ids = new Set<string>();
    for (const slot of [plan.d, plan.h]) {
      if (!slot) continue;
      const ref = state.bySeq.get(slot.m);
      if (!ref) return null;
      ids.add(ref.messageId);
    }
    return [...ids];
  }

  /**
   * 이동 연계 값의 근거 메시지 번호 — 실행기 출력에는 값만 있어 판정에서 읽는다. `mem` 근거면 실행기처럼 기억에서
   * 같은 값을 찾는다(없으면 null). 에피소드 형식의 `m<k>` 는 줄 번호라 방 안 번호로 바꾼다.
   */
  private dstSeq(state: Loaded, c: Committed, dst: string): number | null {
    const calls = (c.label as { t?: { n?: string; dst?: string[] }[] } | undefined)?.t ?? [];
    const src = calls.find((t) => t.n === 'app1' && t.dst?.[0] === dst)?.dst?.[1] ?? '';
    const cited = /^m([0-9]+)$/.exec(src);
    if (cited) {
      const k = Number(cited[1]);
      return c.lineIds ? (c.lineIds.get(k) ?? null) : k;
    }
    const key = norm(dst);
    return state.session.memory.values().find(([v]) => norm(v).includes(key))?.[1] ?? null;
  }

  /** 판정 반영 뒤 — 폐기 기록, 라임이 제안, app1 기록. 지나간 메시지(`history`)는 폐기 기록만. */
  private async afterCommit(
    state: Loaded,
    msg: ThreadMessage,
    c: Committed,
    history: boolean,
    thread: readonly ThreadMessage[],
  ): Promise<void> {
    const now = this.now();
    for (const reason of c.rejects) {
      await this.deps.dao.appendLog({
        kind: 'reject',
        roomId: this.roomId,
        data: { messageId: msg.id, route: c.route, reason },
        createdAt: now,
      });
    }
    // 방을 떠났거나 지웠다 — 제안 · 기록을 더 내지 않는다(아래도 기다린 뒤마다 다시 본다).
    if (this.disposed) return;
    const plan = state.session.memory.plan;
    const planKey = plan ? `${this.roomId}:${plan.id}` : null;
    const enabled = this.deps.enabled?.() ?? { calendar: true, bus: true };
    const label = c.label as
      | { i?: number; p?: string; t?: { n?: string; in?: string }[] }
      | undefined;
    const sch = label?.i === 1 ? label.t?.find((t) => t.n === 'sch') : undefined;

    if (sch?.in === 'cancel') {
      // 다른 약속(p=new)의 취소는 기억을 바꾸지 않는다(실행기와 같은 규칙). 지나간 메시지의 취소도 거둔다.
      const last =
        label?.p !== 'new' && c.planIdBefore !== null ? `${this.roomId}:${c.planIdBefore}` : null;
      if (last) this.deps.onWithdraw(last);
    }
    if (history) return;

    // 합의했을 때만 — 변경 요청(reschedule)은 약속을 협의 중으로 되돌릴 뿐이고, 그 변경에 동의(confirm)하면
    // 그때 ‘일정 바꾸기’(같은 약속을 저장했으면) 또는 저장 제안이 나온다.
    if (enabled.calendar && plan && planKey && sch?.in === 'confirm') {
      const tsOf = (m: number) => state.bySeq.get(m)?.ts ?? null;
      const slots = resolveSlots(plan, tsOf, now);
      const conflict =
        slots.startAt !== null && slots.endAt !== null
          ? checkConflict(this.deps.events(), {
              startAt: slots.startAt,
              endAt: slots.endAt,
              conversationId: this.roomId,
              place: slots.place,
              planKey,
            })
          : { sameEvent: null, conflicts: [] };
      const same = conflict.sameEvent;
      const timeSources = this.timeSources(state, plan);
      // 장소는 둘 다 알 때만 비교한다 — 장소 없이 넣어 둔 일정에 장소가 새로 나온 것은 ‘바뀜’ 이 아니다.
      const placeChanged =
        same !== null &&
        norm(slots.place ?? '') !== '' &&
        norm(same.place ?? '') !== '' &&
        norm(same.place ?? '') !== norm(slots.place ?? '');
      const moved =
        same !== null &&
        ((slots.startAt !== null && same.startAt !== slots.startAt) || placeChanged);
      const kind = moved
        ? 'reschedule'
        : same
          ? 'duplicate'
          : conflict.conflicts.length > 0
            ? 'conflict'
            : 'calendar';
      this.deps.onSuggestion({
        id: `${planKey}:${kind}:${slots.startAt ?? 'x'}:${norm(slots.place ?? '')}`,
        roomId: this.roomId,
        messageId: msg.id,
        kind,
        status: 'pending',
        planKey,
        createdAt: now,
        startAt: slots.startAt,
        endAt: slots.endAt,
        dayAt: slots.date && slots.startAt === null ? wallClockToEpoch(slots.date) : null,
        guessAt: slots.guessAt,
        ...(timeSources && { timeSources }),
        place: plan.l ? this.asWritten(state, thread, plan.l.v, plan.l.m) : null,
        missing: slots.missing,
        meridiemGuessed: slots.meridiemGuessed,
        conflicts: conflict.conflicts.map(({ id, title, startAt, endAt, place }) => ({
          id,
          title,
          startAt,
          endAt,
          ...(place !== undefined && { place }),
        })),
        ...(same && { sameEventId: same.id }),
      });
    }

    const since = now - CONTEXT_SKIP_MS;
    if (this.disposed) return;
    if (!enabled.bus && c.outputs.length > 0) {
      await this.deps.dao.appendLog({
        kind: 'app1',
        roomId: this.roomId,
        data: { app1_call: false, reason: 'disabled', source: msg.id },
        createdAt: now,
      });
      return;
    }
    for (const out of c.outputs) {
      const destination = out.dst;
      const startAt =
        plan && planKey
          ? resolveSlots(plan, (m) => state.bySeq.get(m)?.ts ?? null, now).startAt
          : null;
      // 기록: 문맥 출력은 같은 목적지로 30분 안에 나간 출력이 있으면(트리거 무관) 생략한다(설계 v1.8 1절).
      const skipLog = out.trigger === 'context' && (await this.recentApp1(destination, since));
      if (this.disposed) return;
      if (!skipLog) {
        await this.deps.dao.appendLog({
          kind: 'app1',
          roomId: this.roomId,
          data: buildApp1Output({
            trigger: out.trigger,
            destination,
            sourceMessageId: msg.id,
            planKey,
            eventId: null,
            arriveBy: startAt,
            lowPower: this.deps.lowPower?.() ?? false,
          }),
          createdAt: now,
        });
      }
      // 라임이: 이동 질문에만 말한다(장소 제안은 기록만). 같은 목적지로 30분 안에 말했으면 다시 말하지 않는다.
      const speak =
        out.trigger === 'context' &&
        c.route === 'travel.ask' &&
        !(await this.recentTravelSuggestion(destination, since));
      if (this.disposed) return;
      if (speak) {
        this.lastTravel.set(norm(destination), now);
        // 같은 줄에 출발지를 밝혔으면(‘항공대에서 국민대까지’) 라임이가 두 곳을 다 말한다.
        const route = routeOf(msg.text ?? '');
        const origin = route && norm(route.destination) === norm(destination) ? route.origin : null;
        this.deps.onSuggestion({
          id: `${this.roomId}:travel:${norm(destination)}:${now}`,
          roomId: this.roomId,
          messageId: msg.id,
          kind: 'travel',
          status: 'pending',
          planKey: null,
          createdAt: now,
          destination: this.asWritten(
            state,
            thread,
            destination,
            this.dstSeq(state, c, destination),
          ),
          ...(origin && { origin }),
          arriveBy: startAt,
        });
      }
    }
  }

  /** 같은 방 · 같은 목적지로 이 시각 뒤에 나간 app1 출력이 있나(트리거 무관). */
  private async recentApp1(destination: string, since: number): Promise<boolean> {
    const logs = await this.deps.dao.listLogs('app1');
    return logs.some((l) => {
      const data = (l.data as { data?: { destination?: { text?: string } } }).data;
      return (
        l.roomId === this.roomId &&
        l.createdAt >= since &&
        norm(data?.destination?.text ?? '') === norm(destination)
      );
    });
  }

  /** 같은 방 · 같은 목적지로 이 시각 뒤에 라임이가 버스 이야기를 했나 — 이번 실행 · 저장된 제안 모두 본다. */
  private async recentTravelSuggestion(destination: string, since: number): Promise<boolean> {
    const key = norm(destination);
    if ((this.lastTravel.get(key) ?? -Infinity) >= since) return true;
    const saved = await this.deps.dao.listSuggestions(this.roomId);
    return saved.some(
      (s) =>
        s.kind === 'travel' &&
        Math.max(s.createdAt, s.status === 'dismissed' ? s.updatedAt : 0) >= since &&
        norm((s.payload as { destination?: string } | null)?.destination ?? '') === key,
    );
  }
}
