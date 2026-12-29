import type { AgentPlan } from '@/features/assistant/agent-plan';
import { RoomAnalyzer, type ThreadMessage } from '@/features/assistant/analyzer/room-analyzer';
import { AssistantService } from '@/features/assistant/assistant-service';
import type { LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import type { AgentEngine } from '@/features/assistant/engine/agent-engine';
import { DEFAULT_MODEL_ID } from '@/features/assistant/engine/model-registry';
import type { ModelStore } from '@/features/assistant/engine/model-store';
import { RulesFallbackEngine } from '@/features/assistant/engine/rules-fallback-engine';
import { ScriptedEngine } from '@/features/assistant/engine/scripted-engine';
import { buildReportBody, reportContext } from '@/features/assistant/report/report-model';
import type { Suggestion } from '@/features/assistant/suggestion';
import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

/**
 * 제보에 실을 판정 — 저장소에 남은 그 메시지의 판정을 읽는다. 그리고 진짜 분석기가 만든 제안 · 판정이 제보 본문으로
 * 나갈 때 싣지 않는 글의 내용이 값으로 새지 않는지 본다.
 */

it('저장된 판정을 돌려주고, 판정한 적 없으면 null', async () => {
  const dao = new InMemoryAssistantDao();
  const service = new AssistantService({
    openDao: async () => dao,
    modelStore: {} as unknown as ModelStore,
  });
  await dao.putAnalysis({
    messageId: 'm1',
    roomId: 'r1',
    engineId: 'rules-fallback',
    contractVersion: '0.2.2',
    route: 'sched.confirm',
    result: { label: { i: 1, t: [] }, reject: null, raw: '', timing: null },
    createdAt: 1,
  });

  const found = await service.analysisOf('m1');
  expect(found?.engineId).toBe('rules-fallback');
  expect(found?.result).toMatchObject({ label: { i: 1, t: [] } });
  expect(await service.analysisOf('gone')).toBeNull();
});

describe('싣지 않는 글에서 온 제안 값', () => {
  const ROOM = 'r1';
  const T0 = wallClockToEpoch({ year: 2026, month: 12, day: 1, hour: 20, minute: 10 });

  /** 오래된 것부터 — 스레드 목록은 이것을 뒤집은 것이다. */
  const row = (
    messageId: string,
    senderId: string,
    bodyText: string,
    minute: number,
    protectedAuthor = false,
  ): LimeRoomMessage => ({
    messageId,
    senderId,
    bodyText,
    timestamp: T0 + minute * 60_000,
    ...(protectedAuthor && { protectedAuthor: true as const }),
  });

  async function analyze(rows: LimeRoomMessage[], engine: AgentEngine) {
    const dao = new InMemoryAssistantDao();
    const suggestions: Suggestion[] = [];
    const analyzer = new RoomAnalyzer(ROOM, {
      dao,
      engine: () => engine,
      events: () => [],
      onSuggestion: (s) => suggestions.push(s),
      onWithdraw: () => {},
      now: () => T0 + 30 * 60_000,
    });
    const thread: ThreadMessage[] = rows.map((m) => ({
      id: m.messageId,
      sender: m.senderId === 'me' ? 'me' : 'peer',
      text: m.bodyText,
      ts: m.timestamp,
    }));
    await analyzer.sync(thread, new Set(thread.map((m) => m.id)));
    expect(suggestions).toHaveLength(1);
    return { dao, analyzer, suggestion: suggestions[0] };
  }

  async function bodyOf(
    dao: InMemoryAssistantDao,
    suggestion: Suggestion,
    rows: LimeRoomMessage[],
  ) {
    const saved = (await dao.getAnalyses([suggestion.messageId])).get(suggestion.messageId);
    return buildReportBody({
      suggestion,
      ...reportContext([...rows].reverse(), 'me', suggestion.messageId),
      category: 'other',
      detail: '',
      engine: 'rules-fallback',
      modelId: DEFAULT_MODEL_ID,
      label: (saved?.result as { label?: unknown } | undefined)?.label ?? null,
      appVersion: null,
    });
  }

  const asked = '내일 3시에 강남역에서 볼까?';
  const reply = '좋아 그때 봐';

  it('글이 모두 실리면 값 · 판정을 그대로 보낸다 — 보통의 합의를 막지 않는다', async () => {
    const rows = [row('m1', 'bob', asked, 1), row('m2', 'me', reply, 2)];
    const { dao, suggestion } = await analyze(rows, new RulesFallbackEngine());
    const body = await bodyOf(dao, suggestion, rows);
    expect(body.suggestion?.start_at).toBe(suggestion.startAt);
    expect(body.suggestion?.start_at).not.toBeNull();
    expect(body.suggestion?.place).toBe('강남역');
    expect(body.label).toMatchObject({ i: 1 });
  });

  it('동의만 내 글이고 약속은 보호 글이면 값 · 판정이 나가지 않는다', async () => {
    const rows = [row('m1', 'bob', asked, 1, true), row('m2', 'me', reply, 2)];
    const { dao, suggestion } = await analyze(rows, new RulesFallbackEngine());
    expect(suggestion).toMatchObject({ messageId: 'm2', place: '강남역' });
    const body = await bodyOf(dao, suggestion, rows);
    expect(body.messages.map((m) => m.text)).toEqual([reply]);
    expect(body.suggestion).toEqual({
      kind: 'calendar',
      start_at: null,
      place: null,
      destination: null,
    });
    expect(body.label).toBeNull();
  });

  it('근거가 사라진 뒤에도 남은 제안 · 판정으로 값이 나가지 않는다', async () => {
    const rows = [row('m1', 'bob', asked, 1), row('m2', 'me', reply, 2)];
    const { dao, analyzer, suggestion } = await analyze(rows, new RulesFallbackEngine());
    await analyzer.forgetMessage('m1');
    const body = await bodyOf(dao, suggestion, [rows[1]]);
    expect(body.suggestion).toMatchObject({ start_at: null, place: null });
    expect(body.label).toBeNull();
  });

  it('슬롯 없는 판정이 통과해도 보호 글에서 온 시각은 나가지 않는다', async () => {
    const propose = (slots: object): AgentPlan =>
      ({ i: 1, p: 'same', t: [{ n: 'sch', in: 'propose', ...slots }] }) as AgentPlan;
    const confirm: AgentPlan = { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm' }] };
    const engine = new ScriptedEngine([
      { match: '내일 3시 어때?', plan: propose({ d: ['내일', 'm0'], h: ['3시', 'm0'] }) },
      { match: '강남역 어때?', plan: propose({ l: ['강남역', 'm1'] }) },
      { match: '좋아', plan: confirm },
    ]);
    const rows = [
      row('m1', 'bob', '내일 3시 어때?', 1, true),
      row('m2', 'me', '강남역 어때?', 2),
      row('m3', 'bob', '좋아', 3),
    ];
    const { dao, suggestion } = await analyze(rows, engine);
    expect(suggestion.startAt).not.toBeNull();
    const body = await bodyOf(dao, suggestion, rows);
    expect(body.label).toEqual(confirm);
    expect(body.suggestion).toMatchObject({ start_at: null, place: '강남역' });
  });

  describe('제안 없는 제보 — 경계 메시지의 판정', () => {
    async function missedBodyOf(
      dao: InMemoryAssistantDao,
      rows: LimeRoomMessage[],
      boundaryId: string,
    ) {
      const saved = (await dao.getAnalyses([boundaryId])).get(boundaryId);
      return buildReportBody({
        suggestion: null,
        ...reportContext([...rows].reverse(), 'me', boundaryId),
        category: 'missed_plan',
        detail: '',
        engine: 'rules-fallback',
        modelId: DEFAULT_MODEL_ID,
        label: (saved?.result as { label?: unknown } | undefined)?.label ?? null,
        appVersion: null,
      });
    }

    it('글이 모두 실리면 판정을 보낸다', async () => {
      const rows = [row('m1', 'bob', asked, 1), row('m2', 'me', reply, 2)];
      const { dao } = await analyze(rows, new RulesFallbackEngine());
      const body = await missedBodyOf(dao, rows, 'm2');
      expect(body.suggestion).toBeNull();
      expect(body.label).toMatchObject({ i: 1 });
      expect(body.messages.map((m) => m.text)).toEqual([asked, reply]);
    });

    it('판정의 값이 보호 글에서 왔으면 판정을 뺀다 — 값이 판정으로 새어 나가지 않는다', async () => {
      const rows = [row('m1', 'bob', asked, 1, true), row('m2', 'me', reply, 2)];
      const { dao } = await analyze(rows, new RulesFallbackEngine());
      const body = await missedBodyOf(dao, rows, 'm2');
      expect(body.label).toBeNull();
      expect(body.messages.map((m) => m.text)).toEqual([reply]);
    });

    it('경계가 보호 글이면 판정을 빼고 남은 글은 보낸다', async () => {
      const rows = [row('m1', 'bob', asked, 1), row('m2', 'me', reply, 2, true)];
      const { dao } = await analyze(rows, new RulesFallbackEngine());
      const body = await missedBodyOf(dao, rows, 'm2');
      expect(body.label).toBeNull();
      expect(body.messages.map((m) => m.text)).toEqual([asked]);
    });
  });
});
