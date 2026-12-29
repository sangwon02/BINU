import { initLlama } from 'llama.rn';

import {
  RoomAnalyzer,
  type RoomAnalyzerDeps,
  type ThreadMessage,
} from '@/features/assistant/analyzer/room-analyzer';
import { AssistantService } from '@/features/assistant/assistant-service';
import { openSuggestions, useAssistantStore } from '@/features/assistant/assistant-store';
import { sayText } from '@/features/assistant/companion/lime-copy';
import { InMemoryAssistantDao, type AnalysisRecord } from '@/features/assistant/db/assistant-db';
import type { AgentEngine, JudgeRequest } from '@/features/assistant/engine/agent-engine';
import { LlamaEngine } from '@/features/assistant/engine/llama-engine';
import { modelSpec } from '@/features/assistant/engine/model-registry';
import type { ModelStore } from '@/features/assistant/engine/model-store';
import { RulesFallbackEngine } from '@/features/assistant/engine/rules-fallback-engine';
import { ScriptedEngine } from '@/features/assistant/engine/scripted-engine';
import type { SessionFormat } from '@/features/assistant/session/room-flow';
import type { Suggestion } from '@/features/assistant/suggestion';
import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

/**
 * 분석기 — 약속 에피소드 형식(`student-ep` 모델). 같은 데모 대화가 에피소드 입력으로 판정되고, 근거 `m<k>` 가 에피소드
 * 줄 번호로 읽히고, 다시 열기 · 기다리기 · 지우기 · 지나간 메시지에서도 에피소드 상태가 끊기지 않는지 본다.
 */

const T0 = wallClockToEpoch({ year: 2026, month: 12, day: 1, hour: 20, minute: 10 });
const NOW = T0 + 30 * 60 * 1000;
const ROOM = 'g_ep';

// 근거 `'target'` 은 대상의 에피소드 줄 번호로 바뀐다(엔진이 받는 대상 id).
const script = new ScriptedEngine([
  {
    match: '토요일 저녁 6시 어때?',
    plan: {
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'target'], h: ['저녁 6시', 'target'] }],
    },
  },
  {
    match: '좋아! 을지로 3가 어때?',
    plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'propose', l: ['을지로 3가', 'target'] }] },
  },
  {
    match: '좋아 그때 봐 ㅎㅎ',
    plan: {
      i: 1,
      p: 'same',
      t: [
        {
          n: 'sch',
          in: 'confirm',
          d: ['토요일', 'mem'],
          h: ['저녁 6시', 'mem'],
          l: ['을지로 3가', 'mem'],
        },
      ],
    },
  },
  // 앞 줄(에피소드 줄 1)을 가리킨 목적지 — 방 안 번호로 바꿔야 원문 글자를 찾는다.
  {
    match: /얼마나 걸려/,
    plan: { i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: ['을지로 3가', 'm1'] }] },
  },
  { match: '토요일 약속 취소됐어', plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'cancel' }] } },
]);

const msg = (
  id: string,
  sender: 'me' | 'peer',
  text: string | null,
  minute: number,
): ThreadMessage => ({ id, sender, text, ts: T0 + minute * 60 * 1000 });

const DEMO: ThreadMessage[] = [
  msg('a', 'me', '오 그럼 오랜만에 얼굴 보자!', 3),
  msg('b', 'peer', '토요일 저녁 6시 어때?', 6),
  msg('c', 'me', '좋아! 을지로 3가 어때?', 7),
  msg('photo', 'peer', null, 7),
  msg('d', 'peer', '좋아 그때 봐 ㅎㅎ', 8),
];

const all = (list: ThreadMessage[]) => new Set(list.map((m) => m.id));

/** 받은 요청을 남기는 엔진 — 대본 엔진에 그대로 넘긴다. */
function recording(inner: AgentEngine = script) {
  const requests: JudgeRequest[] = [];
  const engine: AgentEngine = {
    id: inner.id,
    stage: inner.stage,
    warm: () => inner.warm(),
    release: () => inner.release(),
    judge: (req, signal) => {
      requests.push(req);
      return inner.judge(req, signal);
    },
  };
  return { engine, requests };
}

function setup(
  opts: {
    dao?: InMemoryAssistantDao;
    engine?: AgentEngine;
    format?: SessionFormat;
    historyEngine?: AgentEngine;
    loadTexts?: RoomAnalyzerDeps['loadTexts'];
  } = {},
) {
  const dao = opts.dao ?? new InMemoryAssistantDao();
  const { engine, requests } = recording(opts.engine);
  const added: Suggestion[] = [];
  const forgotten: string[] = [];
  const analyzer = new RoomAnalyzer(ROOM, {
    dao,
    engine: () => engine,
    events: () => [],
    onSuggestion: (s) => {
      if (useAssistantStore.getState().add(s)) added.push(s);
    },
    onWithdraw: (planKey) => useAssistantStore.getState().withdrawPlan(ROOM, planKey),
    onForget: (messageId) => forgotten.push(messageId),
    now: () => NOW,
    format: () => opts.format ?? 'ep',
    ...(opts.historyEngine && { historyEngine: opts.historyEngine }),
    ...(opts.loadTexts && { loadTexts: opts.loadTexts }),
  });
  return { dao, analyzer, added, requests, forgotten };
}

const inputOf = (requests: JudgeRequest[], text: string) =>
  requests.find((r) => r.target.text === text)?.input;

beforeEach(() => {
  useAssistantStore.getState().clearAll();
  jest.restoreAllMocks();
});

describe('RoomAnalyzer — 에피소드 형식', () => {
  it('(a) 제안 → 동의: 에피소드 입력으로 판정하고 합의에서 캘린더 제안, 합의로 에피소드가 닫힌다', async () => {
    const { analyzer, added, requests, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(requests.map((r) => r.target.text)).toEqual([
      '토요일 저녁 6시 어때?',
      '좋아! 을지로 3가 어때?',
      '좋아 그때 봐 ㅎㅎ',
    ]);
    for (const r of requests) {
      expect(r.input.startsWith('[task] judge-ep\n')).toBe(true);
      expect(r.format).toBe('ep');
      expect(r.input).toBe(r.parts!.head + r.parts!.body + r.parts!.tail);
    }
    // 앞 줄(a)을 붙여 열었으므로 대상은 줄 2 — 엔진이 받는 대상 id 도 줄 번호다.
    expect(requests[0].target.id).toBe(2);
    expect(inputOf(requests, '좋아 그때 봐 ㅎㅎ')).toBe(
      [
        '[task] judge-ep',
        '[room] -',
        '[ep]',
        'm1 me: 오 그럼 오랜만에 얼굴 보자!',
        'm2 peer: 토요일 저녁 6시 어때?',
        'm3 me: 좋아! 을지로 3가 어때?',
        'm4 peer: 좋아 그때 봐 ㅎㅎ',
        '[plan] p1 proposed | date 토요일 @m2 | time 저녁 6시 @m2 | loc 을지로 3가 @m3',
        '[target] m4',
        '[cand] schedule.agree(좋아 그때 봐) schedule.meet_see(그때 봐)',
      ].join('\n'),
    );
    expect(added.map((s) => [s.kind, s.messageId, s.place])).toEqual([
      ['calendar', 'd', '을지로 3가'],
    ]);
    const room = await dao.loadRoom(ROOM);
    expect(room?.memory.plan).toMatchObject({
      status: 'agreed',
      d: { v: '토요일', m: 1 },
      l: { v: '을지로 3가', m: 2 },
    });
    expect(room?.episode).toEqual({ ep: null, n_ep: 1, closed: 3 });
    // 저장한 판정에는 형식과 줄 번호 대응 · 닫힘 이유를 남긴다.
    const stored = (await dao.getAnalyses(['d'])).get('d')?.result;
    expect(stored).toMatchObject({
      format: 'ep',
      lineIds: [
        [1, 0],
        [2, 1],
        [3, 2],
        [4, 3],
      ],
      close: 'settled',
    });
  });

  it('(b) 일정 호출 없는 이동 질문(한 번 판정 창) — 에피소드는 남지 않고, 목적지는 줄 번호를 방 안 번호로 바꿔 원문 글자로', async () => {
    const { analyzer, added, dao, requests } = setup();
    const convo = [
      msg('x', 'peer', '나 을지로3가 근처야', 1),
      msg('y', 'me', '거기까지 얼마나 걸려?', 2),
    ];
    await analyzer.sync(convo, all(convo));
    expect(requests).toHaveLength(1);
    expect(requests[0].route).toBe('travel.ask');
    expect(requests[0].input).toContain(
      'm1 peer: 나 을지로3가 근처야\nm2 me: 거기까지 얼마나 걸려?\n',
    );
    // m1 = 에피소드 줄 1 = 방 안 번호 0(x) — 번호를 그대로 쓰면 y 의 글에서 찾아 값 그대로(‘을지로 3가’)가 된다.
    expect(added.map((s) => [s.kind, s.destination])).toEqual([['travel', '을지로3가']]);
    expect((await dao.loadRoom(ROOM))?.episode).toEqual({ ep: null, n_ep: 0, closed: 1 });
  });

  it('(b2) 출발지 · 목적지를 밝힌 이동 질문 — 모델이 개입 안 함이라 해도 규칙 판정으로 라임이가 두 곳을 다 말한다', async () => {
    const quiet = new ScriptedEngine([
      { match: '항공대에서 국민대까지 얼마나 걸려?', plan: { i: 0, r: 'casual_chat' } },
    ]);
    const { analyzer, added, requests, dao } = setup({ engine: quiet });
    const convo = [msg('u', 'me', '항공대에서 국민대까지 얼마나 걸려?', 1)];
    await analyzer.sync(convo, all(convo));
    expect(requests.map((r) => r.route)).toEqual(['travel.ask']);
    expect(added.map((s) => [s.kind, s.origin, s.destination])).toEqual([
      ['travel', '항공대', '국민대'],
    ]);
    // 언어 설정에 따라 한국어 · 영어 — 둘 다 출발지와 목적지를 말한다.
    expect([
      '항공대에서 국민대까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?',
      'Want me to check how long a self-driving bus takes from 항공대 to 국민대?',
    ]).toContain(sayText(added[0], null));
    // 저장한 판정은 규칙 엔진 것이고, 모델 답은 버린 답(override:explicit_route)으로 남는다.
    const stored = (await dao.getAnalyses(['u'])).get('u');
    expect(stored?.engineId).toBe('rules-fallback');
    expect((stored?.result as { reject?: string }).reject).toBe('override:explicit_route');
  });

  it('(b3) 모델이 이동 연계를 냈으면 덮어쓰지 않는다 — 출발지는 같은 줄에서 읽는다', async () => {
    const travel = new ScriptedEngine([
      {
        match: '항공대에서 국민대까지 얼마나 걸려?',
        plan: { i: 1, p: 'new', t: [{ n: 'app1', tr: 'context', dst: ['국민대', 'target'] }] },
      },
    ]);
    const { analyzer, added, dao } = setup({ engine: travel });
    const convo = [msg('u', 'me', '항공대에서 국민대까지 얼마나 걸려?', 1)];
    await analyzer.sync(convo, all(convo));
    expect(added.map((s) => [s.kind, s.origin, s.destination])).toEqual([
      ['travel', '항공대', '국민대'],
    ]);
    const stored = (await dao.getAnalyses(['u'])).get('u');
    expect(stored?.engineId).toBe(travel.id);
    expect((stored?.result as { reject?: string }).reject ?? null).toBeNull();
  });

  it('(c) 에피소드 중간에 방을 나갔다 다시 열어도(새 분석기) 다음 입력이 끊기지 않은 흐름과 같다 — 저장에는 원문이 없다', async () => {
    const straight = setup();
    await straight.analyzer.sync(DEMO, all(DEMO));
    const want = inputOf(straight.requests, '좋아 그때 봐 ㅎㅎ');
    // 같은 방 id 라 화면 스토어가 같은 제안을 이미 들고 있다 — 비우고 다시 본다.
    useAssistantStore.getState().clearAll();

    const first = setup();
    const head = DEMO.slice(0, 3);
    await first.analyzer.sync(head, all(head));
    await first.analyzer.dispose();
    const saved = await first.dao.loadRoom(ROOM);
    expect(saved?.episode?.ep?.lines.map((l) => l.mid)).toEqual([0, 1, 2]);
    const json = JSON.stringify(saved);
    for (const m of head) expect(json).not.toContain(m.text);

    const again = setup({ dao: first.dao });
    await again.analyzer.sync(DEMO, all(DEMO));
    expect(again.requests.map((r) => r.target.text)).toEqual(['좋아 그때 봐 ㅎㅎ']);
    expect(inputOf(again.requests, '좋아 그때 봐 ㅎㅎ')).toBe(want);
    expect(again.added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('(c) 다시 연 목록에 없고 저장소에서도 못 읽은 줄은 그리지 않되 에피소드에는 남긴다(앱 전용) — 번호는 그대로', async () => {
    const first = setup();
    const head = DEMO.slice(0, 3);
    await first.analyzer.sync(head, all(head));
    await first.analyzer.dispose();
    const again = setup({ dao: first.dao });
    // 맨 앞 메시지(a)가 지금 목록에 없다(더 불러오기 전) — 그 사이 말이 오가도 그 줄은 지운 것이 아니라 남는다.
    const thread = [...DEMO.slice(1, 3), msg('e', 'peer', 'ㅋㅋ', 7.5)];
    await again.analyzer.sync(thread, all(thread));
    expect((await first.dao.loadRoom(ROOM))?.episode?.ep?.lines.map((l) => l.mid)).toEqual([
      0, 1, 2, 3,
    ]);
    const next = [...thread, DEMO[4]];
    await again.analyzer.sync(next, all(next));
    expect(inputOf(again.requests, '좋아 그때 봐 ㅎㅎ')).toContain(
      '[ep]\nm2 peer: 토요일 저녁 6시 어때?\nm3 me: 좋아! 을지로 3가 어때?\nm4 peer: ㅋㅋ\nm5 peer: 좋아 그때 봐 ㅎㅎ\n',
    );
  });

  it('(d) 열린 에피소드의 줄을 지우면 에피소드를 닫고 그 근거 기억을 잊는다 — 열린 방', async () => {
    const { analyzer, dao } = setup();
    const head = DEMO.slice(0, 3);
    await analyzer.sync(head, all(head));
    expect((await dao.loadRoom(ROOM))?.episode?.ep).not.toBeNull();
    await analyzer.forgetMessage('b');
    const room = await dao.loadRoom(ROOM);
    expect(room?.episode?.ep).toBeNull();
    expect(room?.memory.plan?.d).toBeUndefined();
    expect(room?.memory.plan?.l).toEqual({ v: '을지로 3가', m: 2 });
  });

  it('(d) 열린 에피소드의 줄을 지우면 에피소드를 닫는다 — 닫힌 방(저장된 기록)', async () => {
    const dao = new InMemoryAssistantDao();
    const modelStore = {
      path: 'file:///doc/models/x.gguf',
      state: async () => ({ kind: 'absent' as const }),
      pause: async () => undefined,
    } as unknown as ModelStore;
    const s = new AssistantService({ openDao: async () => dao, events: () => [], modelStore });
    // 닫힌 방 경로는 저장된 기록만 고친다 — 에피소드 상태를 직접 심는다.
    const { analyzer } = setup({ dao });
    const head = DEMO.slice(0, 3);
    await analyzer.sync(head, all(head));
    await analyzer.dispose();
    const before = await dao.loadRoom(ROOM);
    expect(before?.episode?.ep?.lines.map((l) => l.mid)).toEqual([0, 1, 2]);
    await s.forgetMessage(ROOM, 'c');
    const room = await dao.loadRoom(ROOM);
    expect(room?.episode).toEqual({ ...before?.episode, ep: null });
    expect(room?.memory.plan?.l).toBeUndefined();
    await s.resetSession();
  });

  it('(e) 아래쪽 판정 지점이 아직 안 보이면 에피소드 상태까지 되돌리고, 보이면 같은 입력으로 판정한다', async () => {
    const straight = setup();
    await straight.analyzer.sync(DEMO, all(DEMO));
    const want = inputOf(straight.requests, '좋아 그때 봐 ㅎㅎ');
    // 같은 방 id 라 화면 스토어가 같은 제안을 이미 들고 있다 — 비우고 다시 본다.
    useAssistantStore.getState().clearAll();

    const { analyzer, dao, requests, added } = setup();
    await analyzer.sync(DEMO, new Set(['a', 'b', 'c']));
    expect(added).toEqual([]);
    const waiting = await dao.loadRoom(ROOM);
    expect(waiting?.episode?.ep?.n_lines).toBe(3);
    await analyzer.sync(DEMO, all(DEMO));
    expect(inputOf(requests, '좋아 그때 봐 ㅎㅎ')).toBe(want);
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('(f0) 모델 없이(규칙 대체 엔진) — 제안 뒤 끝말 동의 ‘난 좋아’ 에서 캘린더 제안(rules 0.3.3)', async () => {
    const chat: ThreadMessage[] = [
      msg('s1', 'me', '상원아 내일 9시 을지로 어때', 1),
      msg('s2', 'peer', '난 좋아', 2),
    ];
    const { analyzer, requests, added } = setup({ engine: new RulesFallbackEngine() });
    await analyzer.sync(chat, all(chat));
    expect(requests.map((r) => [r.target.text, r.route])).toEqual([
      ['상원아 내일 9시 을지로 어때', 'sched.strong'],
      ['난 좋아', 'ep.open'],
    ]);
    expect(added.map((s) => [s.kind, s.messageId, s.place])).toEqual([
      ['calendar', 's2', '을지로'],
    ]);
  });

  it('(f0) 모델 없이 — 전라도 사투리 동의 ‘알겄어’ · ‘그러제’ 에서도 캘린더 제안(rules 0.3.4)', async () => {
    for (const reply of ['알겄어', '그러제']) {
      useAssistantStore.getState().clearAll();
      const chat: ThreadMessage[] = [
        msg('s1', 'me', '상원아 내일 9시 을지로 어때', 1),
        msg('s2', 'peer', reply, 2),
      ];
      const { analyzer, requests, added } = setup({ engine: new RulesFallbackEngine() });
      await analyzer.sync(chat, all(chat));
      expect(requests.map((r) => r.target.text)).toEqual(['상원아 내일 9시 을지로 어때', reply]);
      expect(added.map((s) => [s.kind, s.messageId, s.place])).toEqual([
        ['calendar', 's2', '을지로'],
      ]);
    }
  });

  it('(f) 화면 위로 지나간 메시지(규칙 엔진)도 에피소드를 이어 간다', async () => {
    const history = recording(new RulesFallbackEngine());
    const { analyzer, requests, added } = setup({ historyEngine: history.engine });
    await analyzer.sync(DEMO, new Set(['d']));
    expect(history.requests.map((r) => [r.target.text, r.target.id, r.format])).toEqual([
      ['토요일 저녁 6시 어때?', 2, 'ep'],
      ['좋아! 을지로 3가 어때?', 3, 'ep'],
    ]);
    expect(requests.map((r) => r.target.text)).toEqual(['좋아 그때 봐 ㅎㅎ']);
    const input = inputOf(requests, '좋아 그때 봐 ㅎㅎ')!;
    expect(input).toContain('m1 me: 오 그럼 오랜만에 얼굴 보자!\nm2 peer: 토요일 저녁 6시 어때?\n');
    // 규칙 엔진이 낸 제안(줄 2 근거)이 그려진다.
    expect(input).toContain('[plan] p1 proposed | date 토요일 @m2 | time 저녁 6시 @m2\n');
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([['calendar', 'd']]);
  });

  it('(g) 고정 창으로 저장한 판정은 에피소드 형식에서 다시 쓰지 않는다 · 같은 형식이면 다시 쓴다', async () => {
    const dao = new InMemoryAssistantDao();
    const old = { i: 0, r: 'casual_chat' };
    const put = (messageId: string, result: object) =>
      dao.putAnalysis({
        messageId,
        roomId: ROOM,
        engineId: 'scripted',
        contractVersion: '0.2.2',
        route: 'sched.strong',
        result,
        createdAt: T0,
      });
    // 형식 표시가 없는 옛 기록은 고정 창 판정이다.
    await put('b', { label: old });
    await put('c', { label: old, format: 'v1' });
    await put('d', {
      label: { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', d: ['토요일', 'mem'] }] },
      format: 'ep',
    });
    const { analyzer, requests, added } = setup({ dao });
    await analyzer.sync(DEMO, all(DEMO));
    expect(requests.map((r) => r.target.text)).toEqual([
      '토요일 저녁 6시 어때?',
      '좋아! 을지로 3가 어때?',
    ]);
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([['calendar', 'd']]);
  });

  it('(h) 합의된 약속의 취소는 판정 전 약속 번호로 열린 제안을 거둔다', async () => {
    const { analyzer, requests } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(openSuggestions(useAssistantStore.getState(), ROOM)).toHaveLength(1);
    const convo = [...DEMO, msg('g', 'peer', '토요일 약속 취소됐어', 20)];
    await analyzer.sync(convo, all(convo));
    expect(requests[requests.length - 1]?.input).toContain('[plan] p1 agreed |');
    expect(openSuggestions(useAssistantStore.getState(), ROOM)).toEqual([]);
  });

  it('형식을 정하지 않으면 고정 창 그대로다', async () => {
    const { analyzer, requests, dao } = setup({ format: 'v1' });
    await analyzer.sync(DEMO, all(DEMO));
    expect(requests.every((r) => r.input.startsWith('[task] judge\n'))).toBe(true);
    expect(requests.every((r) => r.format === 'v1')).toBe(true);
    expect((await dao.loadRoom(ROOM))?.episode ?? null).toBeNull();
  });
});

/** 토요일 2시 제안 → 합의 대본. 합의는 `[room]` 의 장소를 `mem` 으로 가리킨다(지운 장소가 되살아나는지 보려고). */
const SAT = new ScriptedEngine([
  {
    match: '토요일 2시 어때?',
    plan: {
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'target'], h: ['2시', 'target'] }],
    },
  },
  {
    match: '좋아 그때 봐',
    plan: {
      i: 1,
      p: 'same',
      t: [
        {
          n: 'sch',
          in: 'confirm',
          d: ['토요일', 'mem'],
          h: ['2시', 'mem'],
          l: ['송정역', 'mem'],
        },
      ],
    },
  },
]);

describe('앱 전용 — 옛 쪽 줄 · 지운 장소 · 저장 실패', () => {
  // 제안 한 줄 뒤로 잡담 · 시각 묻기 35줄 — 열린 에피소드가 목록 한 쪽(30줄)보다 길다.
  const FILLERS = ['ㅋㅋ', '배고프다', '진짜?', '아 그거 웃기다'];
  const LONG: ThreadMessage[] = [msg('x0', 'peer', '토요일 2시 어때?', 0)];
  for (let i = 1; i <= 35; i += 1) {
    LONG.push(
      msg(`x${i}`, i % 2 ? 'me' : 'peer', i % 5 === 0 ? '몇 시에 볼까?' : FILLERS[i % 4], i),
    );
  }
  LONG.push(msg('x36', 'me', '좋아 그때 봐', 36));
  const PAGE = 30;
  /** 대화 저장소 — 목록과 같은 글, `gone` 은 이 기기에 없는 메시지. */
  const stored =
    (gone: ReadonlySet<string> = new Set()): NonNullable<RoomAnalyzerDeps['loadTexts']> =>
    async (ids) =>
      new Map(
        ids.map((id) => {
          const m = LONG.find((x) => x.id === id);
          return [id, gone.has(id) || !m?.text ? null : { text: m.text, sentAt: m.ts }];
        }),
      );

  /** 끊기지 않은 흐름의 합의 입력과, 합의 전에 방을 나가 저장만 남긴 기록. */
  async function beforeReopen() {
    const straight = setup({ engine: SAT });
    await straight.analyzer.sync(LONG, all(LONG));
    const want = inputOf(straight.requests, '좋아 그때 봐')!;
    useAssistantStore.getState().clearAll();
    const first = setup({ engine: SAT });
    const head = LONG.slice(0, -1);
    await first.analyzer.sync(head, all(head));
    await first.analyzer.dispose();
    return { want, dao: first.dao };
  }

  it('다시 연 목록이 최근 30줄뿐이면 옛 줄을 대화 저장소에서 읽는다 — 끊기지 않은 흐름과 같은 입력', async () => {
    const { want, dao } = await beforeReopen();
    expect(want).toContain('\nm1 peer: 토요일 2시 어때?\n');
    expect(want).toContain('[plan] p1 proposed | date 토요일 @m1 | time 2시 @m1\n');
    const again = setup({ dao, engine: SAT, loadTexts: stored() });
    const page = LONG.slice(-PAGE);
    await again.analyzer.sync(page, all(page));
    expect(inputOf(again.requests, '좋아 그때 봐')).toBe(want);
    expect(again.added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('목록이 아직 비었을 때의 sync 는 에피소드를 닫지 않는다 — 목록이 차면 같은 입력', async () => {
    const { want, dao } = await beforeReopen();
    const again = setup({ dao, engine: SAT });
    await again.analyzer.sync([], new Set());
    await again.analyzer.sync(LONG, all(LONG));
    expect(inputOf(again.requests, '좋아 그때 봐')).toBe(want);
  });

  /** 다시 연 방에서 x0(제안)을 잊었는지 — 판정 · 번호 대응 · 근거 약속 · 제안이 모두 없고 에피소드는 닫혔다. */
  async function expectX0Forgotten({ dao, requests, added, forgotten }: ReturnType<typeof setup>) {
    expect(forgotten).toEqual(['x0']);
    expect((await dao.loadMessageRefs(ROOM)).some((r) => r.messageId === 'x0')).toBe(false);
    expect((await dao.getAnalyses(['x0'])).has('x0')).toBe(false);
    const room = await dao.loadRoom(ROOM);
    expect(room?.memory.plan).toBeNull();
    expect(room?.episode?.ep).toBeNull();
    for (const r of requests) expect(r.input).not.toContain('토요일 2시');
    expect(added).toEqual([]);
  }

  it('방을 비운 사이 지워진 줄 메시지(저장소에 없음)는 방 안에서 지운 것처럼 잊는다 — 지운 제안으로 합의 제안을 내지 않는다', async () => {
    const { dao } = await beforeReopen();
    const again = setup({ dao, engine: SAT, loadTexts: stored(new Set(['x0'])) });
    const page = LONG.slice(-PAGE);
    await again.analyzer.sync(page, all(page));
    await expectX0Forgotten(again);
  });

  it('방을 비운 사이 작성자가 고친 줄 메시지(목록 밖 원본)는 잊는다 — 고치기 전 글을 그리지 않는다', async () => {
    const { dao } = await beforeReopen();
    const again = setup({
      dao,
      engine: SAT,
      // 원본은 목록 밖이라 목록은 수정본을 숨기기만 한다 — 저장소가 고친 시각을 알려 준다.
      loadTexts: async (ids) => {
        const out = await stored()(ids);
        if (out.has('x0')) out.set('x0', { editedAt: LONG[0].ts + 50 * 60 * 1000 });
        return out;
      },
    });
    const page = LONG.slice(-PAGE);
    await again.analyzer.sync(page, all(page));
    await expectX0Forgotten(again);
  });

  it('고친 글로 판정한 줄(번호의 시각 ≠ 보낸 시각 · 판정 뒤 고침 없음)은 저장소 글을 쓰지 않는다 — 그리지 않고 남긴다', async () => {
    const { dao } = await beforeReopen();
    const again = setup({
      dao,
      engine: SAT,
      // x5 는 저장소의 보낸 시각이 판정 때와 다르다(판정한 글은 고친 글). x3 은 마지막 수정이 판정한 시각과 같다.
      loadTexts: async (ids) => {
        const out = await stored()(ids);
        const x5 = out.get('x5');
        if (x5 && 'sentAt' in x5) out.set('x5', { ...x5, sentAt: x5.sentAt - 1 });
        if (out.has('x3')) out.set('x3', { editedAt: LONG[3].ts });
        return out;
      },
    });
    const page = LONG.slice(-PAGE);
    await again.analyzer.sync(page, all(page));
    const input = inputOf(again.requests, '좋아 그때 봐')!;
    expect(input).toContain('\nm1 peer: 토요일 2시 어때?\n');
    expect(input).not.toContain('m4 me: 아 그거 웃기다');
    expect(input).not.toContain('m6 me: 몇 시에 볼까?');
    expect(input).toContain('[plan] p1 proposed | date 토요일 @m1 | time 2시 @m1\n');
    // 그 줄은 에피소드에 남는다 — 번호는 그대로(x3 · x5 의 방 안 번호 3 · 5).
    const refs = await dao.loadMessageRefs(ROOM);
    expect(refs.some((r) => r.messageId === 'x3')).toBe(true);
    expect(refs.some((r) => r.messageId === 'x5')).toBe(true);
  });

  it('아래 판정 지점을 기다리며 sync 마다 되돌려도 저장소에서 읽은 옛 줄은 한 번만 읽는다 — 보이면 끊기지 않은 흐름과 같은 입력', async () => {
    const { want, dao } = await beforeReopen();
    const calls: string[][] = [];
    const again = setup({
      dao,
      engine: SAT,
      loadTexts: async (ids) => {
        calls.push(ids);
        return stored()(ids);
      },
    });
    const page = LONG.slice(-PAGE);
    // 사용자는 위쪽을 보고 있다 — 맨 아래(x36, 합의)는 아직 안 보인다.
    const above = all(page.slice(0, 10));
    for (let i = 0; i < 4; i += 1) await again.analyzer.sync(page, above);
    expect(again.requests).toEqual([]);
    expect(calls).toHaveLength(1);
    await again.analyzer.sync(page, all(page));
    expect(calls).toHaveLength(1);
    expect(inputOf(again.requests, '좋아 그때 봐')).toBe(want);
  });

  const p = msg('p', 'peer', '송정역 앞이야', -110);
  const q = msg('q', 'me', '토요일 2시 어때?', 1);
  const r = msg('r', 'peer', '좋아 그때 봐', 2);

  it('장소 메시지를 지우면 열린 에피소드의 [room] 에서도 빠진다 — 합의가 지운 장소를 mem 으로 되살리지 않는다', async () => {
    const { analyzer, dao, requests, added } = setup({ engine: SAT });
    await analyzer.sync([p, q], all([p, q]));
    expect((await dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([['송정역', 0]]);
    await analyzer.forgetMessage('p');
    expect((await dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([]);
    await analyzer.sync([q, r], all([q, r]));
    expect(inputOf(requests, '좋아 그때 봐')).toContain('[room] -\n');
    expect((await dao.loadRoom(ROOM))?.memory.plan?.l).toBeUndefined();
    expect(added.map((s) => [s.kind, s.place])).toEqual([['calendar', null]]);
  });

  it('방 설정에서 장소 하나 · 전부를 지우면 열린 에피소드의 [room] 에서도 빠진다', async () => {
    const one = setup({ engine: SAT });
    await one.analyzer.sync([p, q], all([p, q]));
    await one.analyzer.editMemory({ kind: 'place', v: '송정역', m: 0 });
    expect((await one.dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([]);

    const every = setup({ engine: SAT });
    await every.analyzer.sync([p, q], all([p, q]));
    await every.analyzer.editMemory({ kind: 'all' });
    expect((await every.dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([]);
    await every.analyzer.sync([p, q, r], all([p, q, r]));
    expect((await every.dao.loadRoom(ROOM))?.memory.plan?.l).toBeUndefined();
  });

  const modelStore = {
    path: 'file:///doc/models/x.gguf',
    state: async () => ({ kind: 'absent' as const }),
    pause: async () => undefined,
  } as unknown as ModelStore;

  it('연 뒤 같은 장소를 다시 말해 기억의 번호가 바뀌어도 방 설정에서 그 장소를 지우면 [room] 에서 빠진다 — 열린 방 · 닫힌 방', async () => {
    const s = msg('s', 'peer', '송정역 근처 카페 괜찮더라', 1.5);
    const open = setup({ engine: SAT });
    await open.analyzer.sync([p, q, s], all([p, q, s]));
    const before = await open.dao.loadRoom(ROOM);
    // [room] 은 열 때(q) 기억에서 베낀 옛 번호, 기억에는 다시 말한 새 번호만 — 방 설정은 기억의 것을 보낸다.
    expect(before?.episode?.ep?.room).toEqual([['송정역', 0]]);
    expect(before?.memory.places.map((x) => [x.v, x.m])).toEqual([['송정역', 2]]);
    const [place] = before!.memory.places;
    await open.analyzer.editMemory({ kind: 'place', v: place.v, m: place.m });
    expect((await open.dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([]);
    await open.analyzer.sync([p, q, s, r], all([p, q, s, r]));
    expect(inputOf(open.requests, '좋아 그때 봐')).toContain('[room] -\n');
    expect((await open.dao.loadRoom(ROOM))?.memory.plan?.l).toBeUndefined();
    expect(open.added.map((x) => [x.kind, x.place])).toEqual([['calendar', null]]);

    const closed = setup({ engine: SAT });
    await closed.analyzer.sync([p, q, s], all([p, q, s]));
    await closed.analyzer.dispose();
    const svc = new AssistantService({
      openDao: async () => closed.dao,
      events: () => [],
      modelStore,
    });
    await svc.editMemory(ROOM, { kind: 'place', v: place.v, m: place.m });
    expect((await closed.dao.loadRoom(ROOM))?.episode?.ep?.room).toEqual([]);
    await svc.resetSession();
  });

  it('닫힌 방(저장된 기록)에서 지우기 · 기억 지우기도 [room] 에서 뺀다', async () => {
    for (const edit of ['forget', 'place', 'all'] as const) {
      const { analyzer, dao } = setup({ engine: SAT });
      await analyzer.sync([p, q], all([p, q]));
      await analyzer.dispose();
      const s = new AssistantService({ openDao: async () => dao, events: () => [], modelStore });
      if (edit === 'forget') await s.forgetMessage(ROOM, 'p');
      else
        await s.editMemory(
          ROOM,
          edit === 'all' ? { kind: 'all' } : { kind: edit, v: '송정역', m: 0 },
        );
      const room = await dao.loadRoom(ROOM);
      expect(room?.episode?.ep?.room).toEqual([]);
      // 에피소드 줄(q)은 그대로 — 열린 에피소드는 닫히지 않는다.
      expect(room?.episode?.ep?.lines.map((l) => l.mid)).toEqual([1]);
      await s.resetSession();
    }
  });

  /** 판정 저장이 실패하는 저장소. */
  class FlakyDao extends InMemoryAssistantDao {
    failNext: ((r: AnalysisRecord) => boolean) | null = null;
    override async putAnalysis(r: AnalysisRecord): Promise<void> {
      const fail = this.failNext?.(r);
      if (fail) {
        this.failNext = null;
        throw new Error('SQLITE_FULL');
      }
      return super.putAnalysis(r);
    }
  }

  it('판정 저장이 실패하면 에피소드까지 되돌린다 — 다음 sync 의 입력에 같은 줄이 두 번 들지 않는다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dao = new FlakyDao();
    const { analyzer, requests } = setup({ dao, engine: SAT });
    const convo = [msg('a', 'me', '오랜만에 보자', 0), msg('b', 'me', '토요일 2시 어때?', 1)];
    dao.failNext = () => true;
    await analyzer.sync(convo, all(convo));
    expect(requests).toHaveLength(1);
    await analyzer.sync(convo, all(convo));
    expect(requests).toHaveLength(2);
    expect(requests[1].input).toBe(requests[0].input);
    expect((await dao.loadRoom(ROOM))?.episode?.ep?.lines.map((l) => l.mid)).toEqual([0, 1]);
    expect(warn).toHaveBeenCalled();
  });

  it('닫힘 이유를 덧붙이는 저장이 실패해도 합의의 캘린더 제안은 낸다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dao = new FlakyDao();
    const { analyzer, added } = setup({ dao, engine: SAT });
    dao.failNext = (rec) => (rec.result as { close?: string }).close !== undefined;
    await analyzer.sync([q, r], all([q, r]));
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
    expect((await dao.loadRoom(ROOM))?.episode?.ep).toBeNull();
    expect(warn).toHaveBeenCalledWith('[assistant] close save failed', expect.any(Error));
  });
});

describe('(i) LlamaEngine — 입력 형식과 모델 템플릿이 다르면 모델을 부르지 않는다', () => {
  const completion = jest.fn();
  const getFormattedChat = jest.fn();

  beforeEach(() => {
    completion.mockReset();
    getFormattedChat.mockReset().mockResolvedValue({ prompt: 'PROMPT' });
    (initLlama as jest.Mock).mockReset().mockResolvedValue({
      completion,
      getFormattedChat,
      stopCompletion: jest.fn(),
      release: jest.fn(() => Promise.resolve()),
    });
  });

  it('student-v1 모델에 에피소드 입력 → 던지고, 분석기는 규칙 엔진으로 판정한다', async () => {
    const llama = new LlamaEngine(modelSpec('student-v1-q3-0.6b-lr5e-5-q8_0'), {
      modelPath: '/models/x.gguf',
    });
    const { analyzer, added, dao } = setup({ engine: llama });
    await analyzer.sync(DEMO, all(DEMO));
    expect(getFormattedChat).not.toHaveBeenCalled();
    expect(completion).not.toHaveBeenCalled();
    const analyses = await dao.getAnalyses(['b', 'c', 'd']);
    expect([...analyses.values()].map((a) => a.engineId)).toEqual([
      'rules-fallback',
      'rules-fallback',
      'rules-fallback',
    ]);
    // 규칙 엔진의 ‘제안 중 + 동의 → 합의’ 로 캘린더 제안은 그대로 나온다.
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('student-ep 모델에 에피소드 입력 → 모델이 판정한다', async () => {
    completion.mockResolvedValue({
      text: '{"i":0,"r":"casual_chat"}',
      content: '{"i":0,"r":"casual_chat"}',
      interrupted: false,
      tokens_evaluated: 10,
      timings: null,
    });
    const spec = modelSpec('student-ep3-q35-0.8b-s1-q8_0');
    const llama = new LlamaEngine(spec, { modelPath: '/models/ep.gguf' });
    const head = DEMO.slice(0, 2);
    const { analyzer, dao } = setup({ engine: llama });
    await analyzer.sync(head, all(head));
    expect(getFormattedChat).toHaveBeenCalledTimes(1);
    const [messages] = getFormattedChat.mock.calls[0];
    expect(messages).toEqual([
      {
        role: 'user',
        content: expect.stringMatching(/^\[task\] judge-ep\n\[room\] -\n\[ep\]\n/),
      },
    ]);
    expect((await dao.getAnalyses(['b'])).get('b')?.engineId).toBe(`llama:${spec.id}`);
  });

  it('고정 창 입력을 에피소드 모델에 넣지 않는다', async () => {
    const llama = new LlamaEngine(modelSpec('student-ep3-q35-0.8b-s1-q8_0'), {
      modelPath: '/models/ep.gguf',
    });
    await expect(
      llama.judge({
        input: '[task] judge\n…',
        route: 'sched.strong',
        target: { id: 1, sender: 'peer', text: 'x', ts: 0 },
        recent: [],
        tags: [],
        plan: null,
      }),
    ).rejects.toThrow('format mismatch');
    expect(getFormattedChat).not.toHaveBeenCalled();
  });
});
