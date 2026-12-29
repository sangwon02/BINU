import { RoomAnalyzer, type ThreadMessage } from '@/features/assistant/analyzer/room-analyzer';
import { openSuggestions, useAssistantStore } from '@/features/assistant/assistant-store';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import {
  JudgeAbortedError,
  directOutput,
  parsePlanText,
  type AgentEngine,
  type JudgeOutput,
  type JudgeRequest,
} from '@/features/assistant/engine/agent-engine';
import { ScriptedEngine } from '@/features/assistant/engine/scripted-engine';
import type { ScheduledLike } from '@/features/assistant/executor/conflict';
import { norm, sourceSpan } from '@/features/assistant/executor/normalize';
import type { Suggestion } from '@/features/assistant/suggestion';
import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

/**
 * 분석기 — 데모 대화(캡디고 동창)를 고정 판정 엔진으로 흘려 순서 · 보이는 것만 · 메시지당 한 번 · 제안 종류 ·
 * 이동 30분 생략 · 취소 시 거두기를 본다.
 */

const T0 = wallClockToEpoch({ year: 2026, month: 12, day: 1, hour: 20, minute: 10 });
const NOW = T0 + 30 * 60 * 1000;

const script = new ScriptedEngine([
  {
    match: '토요일 저녁 6시 어때?',
    plan: {
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'm1'], h: ['저녁 6시', 'm1'] }],
    },
  },
  {
    match: '좋아! 을지로 3가 어때?',
    plan: {
      i: 1,
      p: 'same',
      t: [
        { n: 'sch', in: 'propose', l: ['을지로 3가', 'm2'] },
        { n: 'app1', tr: 'context', dst: ['을지로 3가', 'm2'] },
      ],
    },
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
        { n: 'app1', tr: 'confirm', dst: ['을지로 3가', 'mem'] },
      ],
    },
  },
  {
    match: /얼마나 걸려/,
    plan: { i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: ['을지로 3가', 'mem'] }] },
  },
  { match: '토요일 약속 취소됐어', plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'cancel' }] } },
  {
    match: '미안 7시로 미뤄도 돼?',
    plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'reschedule', h: ['7시', 'target'] }] },
  },
  {
    match: '그래 7시에 봐',
    plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', h: ['7시', 'target'] }] },
  },
]);

const msg = (
  id: string,
  sender: 'me' | 'peer',
  text: string | null,
  minute: number,
): ThreadMessage => ({
  id,
  sender,
  text,
  ts: T0 + minute * 60 * 1000,
});

const DEMO: ThreadMessage[] = [
  msg('a', 'me', '오 그럼 오랜만에 얼굴 보자!', 3),
  msg('b', 'peer', '토요일 저녁 6시 어때?', 6),
  msg('c', 'me', '좋아! 을지로 3가 어때?', 7),
  msg('photo', 'peer', null, 7),
  msg('d', 'peer', '좋아 그때 봐 ㅎㅎ', 8),
];

function setup(
  events: ScheduledLike[] = [],
  engine: AgentEngine = script,
  enabled?: () => { calendar: boolean; bus: boolean },
  historyEngine?: AgentEngine,
) {
  const dao = new InMemoryAssistantDao();
  const judge = jest.spyOn(engine, 'judge');
  const added: Suggestion[] = [];
  const analyzer = new RoomAnalyzer('g_capdigo', {
    dao,
    engine: () => engine,
    events: () => events,
    onSuggestion: (s) => {
      if (useAssistantStore.getState().add(s)) added.push(s);
    },
    onWithdraw: (planKey) => useAssistantStore.getState().withdrawPlan('g_capdigo', planKey),
    now: () => NOW,
    ...(enabled && { enabled }),
    ...(historyEngine && { historyEngine }),
  });
  return { dao, judge, added, analyzer };
}

const all = (list: ThreadMessage[]) => new Set(list.map((m) => m.id));

beforeEach(() => {
  useAssistantStore.getState().clearAll();
  jest.restoreAllMocks();
});

describe('RoomAnalyzer', () => {
  it('합의 순간에만 캘린더 제안 — 제안 단계 · 사진은 조용', async () => {
    const { analyzer, added, judge } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
    const s = added[0];
    expect(s.messageId).toBe('d');
    expect(s.startAt).toBe(
      wallClockToEpoch({ year: 2026, month: 12, day: 5, hour: 18, minute: 0 }),
    );
    expect(s.place).toBe('을지로 3가');
    expect(s.missing).toEqual([]);
    // 라우터가 보낸 메시지(b · c · d)만 엔진으로 — 일상 말 · 사진은 아니다.
    expect(judge.mock.calls.map((c) => c[0].target.text)).toEqual([
      '토요일 저녁 6시 어때?',
      '좋아! 을지로 3가 어때?',
      '좋아 그때 봐 ㅎㅎ',
    ]);
  });

  it('메시지당 한 번 — 다시 열어도(새 분석기) 엔진을 다시 부르지 않는다', async () => {
    const first = setup();
    await first.analyzer.sync(DEMO, all(DEMO));
    const again = new RoomAnalyzer('g_capdigo', {
      dao: first.dao,
      engine: () => script,
      events: () => [],
      onSuggestion: () => undefined,
      onWithdraw: () => undefined,
      now: () => NOW,
    });
    const judge = jest.spyOn(script, 'judge');
    judge.mockClear();
    await again.sync(DEMO, all(DEMO));
    expect(judge).not.toHaveBeenCalled();
  });

  it('아래쪽 새 메시지가 아직 안 보이면 거기서 기다렸다가 보일 때 판정한다', async () => {
    const { analyzer, added } = setup();
    await analyzer.sync(DEMO, new Set(['a', 'b', 'c']));
    expect(added).toEqual([]);
    await analyzer.sync(DEMO, all(DEMO));
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('위쪽으로 지나간 메시지는 규칙 엔진으로 기억만 쌓는다(처음 AI 를 켠 방)', async () => {
    const { analyzer, judge, added } = setup();
    await analyzer.sync(DEMO, new Set(['d']));
    // b · c 는 화면 위쪽 — 모델 대신 규칙 엔진, 제안 없음. d 는 보인다 — 모델 판정.
    expect(judge.mock.calls.map((c) => c[0].target.text)).toEqual(['좋아 그때 봐 ㅎㅎ']);
    // 지나간 제안(‘토요일 저녁 6시 어때?’)을 기억했기에 보이는 합의가 깨어나 캘린더 제안이 나온다.
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([['calendar', 'd']]);
  });

  it('겹치는 일정 · 이미 저장한 같은 약속', async () => {
    const sat6 = wallClockToEpoch({ year: 2026, month: 12, day: 5, hour: 18, minute: 0 });
    const other: ScheduledLike = {
      id: 'ev9',
      title: '할머니 댁',
      startAt: sat6,
      endAt: sat6 + 3600_000,
      conversationId: 'mom',
      planKey: 'mom:1',
    };
    const clash = setup([other]);
    await clash.analyzer.sync(DEMO, all(DEMO));
    expect(clash.added[0]).toMatchObject({ kind: 'conflict', conflicts: [{ id: 'ev9' }] });

    useAssistantStore.getState().clearAll();
    const saved: ScheduledLike = {
      ...other,
      id: 'ev1',
      conversationId: 'g_capdigo',
      planKey: 'g_capdigo:1',
    };
    const dup = setup([saved]);
    await dup.analyzer.sync(DEMO, all(DEMO));
    expect(dup.added[0]).toMatchObject({ kind: 'duplicate', sameEventId: 'ev1' });
  });

  it('이동 질문 → 라임이 버스 제안, 같은 목적지는 30분 동안 다시 말하지 않는다 · app1 은 모두 기록', async () => {
    const { analyzer, added, dao } = setup();
    const convo = [
      ...DEMO,
      msg('e', 'peer', '근데 너 을지로 3가까지 얼마나 걸려?', 10),
      msg('f', 'peer', '거기까지 얼마나 걸려?', 12),
    ];
    await analyzer.sync(convo, all(convo));
    expect(added.map((s) => s.kind)).toEqual(['calendar', 'travel']);
    expect(added[1]).toMatchObject({ destination: '을지로 3가', messageId: 'e' });
    const app1 = await dao.listLogs('app1');
    // c(장소 제안 context) · d(합의 confirm) · e(이동 질문 context) — f 는 30분 생략. 장소 제안의 context 가 먼저
    // 있어서 e 도 생략된다.
    expect(app1.map((l) => (l.data as { data: { trigger: string } }).data.trigger)).toEqual([
      'confirm',
      'context',
    ]);
  });

  it('설정에서 끈 제안은 만들지 않는다 — 버스를 끄면 app1 출력 대신 disabled 사유만 남긴다', async () => {
    const { analyzer, added, dao } = setup([], script, () => ({ calendar: false, bus: false }));
    const convo = [...DEMO, msg('e', 'peer', '근데 너 을지로 3가까지 얼마나 걸려?', 10)];
    await analyzer.sync(convo, all(convo));
    expect(added).toEqual([]);
    const app1 = await dao.listLogs('app1');
    expect(app1.map((l) => l.data)).toEqual([
      { app1_call: false, reason: 'disabled', source: 'e' },
      { app1_call: false, reason: 'disabled', source: 'd' },
      { app1_call: false, reason: 'disabled', source: 'c' },
    ]);
  });

  it('캘린더 제안만 끄면 버스 제안은 그대로', async () => {
    const { analyzer, added } = setup([], script, () => ({ calendar: false, bus: true }));
    const convo = [...DEMO, msg('e', 'peer', '근데 너 을지로 3가까지 얼마나 걸려?', 10)];
    await analyzer.sync(convo, all(convo));
    expect(added.map((s) => s.kind)).toEqual(['travel']);
  });

  it('약속이 취소되면 열린 제안을 거둔다', async () => {
    const { analyzer } = setup();
    const convo = [...DEMO, msg('g', 'peer', '토요일 약속 취소됐어', 20)];
    await analyzer.sync(convo, all(convo));
    expect(openSuggestions(useAssistantStore.getState(), 'g_capdigo')).toEqual([]);
  });

  it('메시지가 지워지면 그 메시지를 근거로 한 기억을 지운다', async () => {
    const { analyzer, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    await analyzer.forgetMessage('c');
    const room = await dao.loadRoom('g_capdigo');
    expect(room?.memory.places).toEqual([]);
    expect(room?.memory.plan?.l).toBeUndefined();
  });

  it('방을 닫아 둔 사이 고친 메시지 — 다시 열면(새 분석기) 옛 판정을 잊고 고친 글로 다시 판정한다', async () => {
    const { analyzer, dao, judge } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(judge.mock.calls.map((c) => c[0].target.text)).toContain('좋아! 을지로 3가 어때?');
    await analyzer.dispose();

    // 'c' 를 9분에 고쳤다 — 판정 시각은 고친 시각, 보낸 시각은 그대로.
    const edited = DEMO.map((m) =>
      m.id === 'c' ? { ...m, text: '좋아! 강남역 어때?', ts: T0 + 9 * 60 * 1000, sentAt: m.ts } : m,
    );
    judge.mockClear();
    const again = new RoomAnalyzer('g_capdigo', {
      dao,
      engine: () => script,
      events: () => [],
      onSuggestion: () => undefined,
      onWithdraw: () => undefined,
      now: () => NOW,
    });
    await again.sync(edited, all(edited));

    expect(judge.mock.calls.map((c) => c[0].target.text)).toEqual(['좋아! 강남역 어때?']);
    const refs = await dao.loadMessageRefs('g_capdigo');
    expect(refs.find((r) => r.messageId === 'c')?.ts).toBe(T0 + 9 * 60 * 1000);
    // 워터마크는 보낸 시각으로만 민다 — 고친 메시지가 그 사이 메시지를 건너뛰게 하지 않는다.
    expect((await dao.loadRoom('g_capdigo'))?.watermarkTs).toBe(T0 + 8 * 60 * 1000);

    // 한 번 더 열어도 같은 수정으로 다시 잊지 않는다.
    judge.mockClear();
    await again.sync(edited, all(edited));
    expect(judge).not.toHaveBeenCalled();
  });

  it('방을 닫아 둔 사이 가려진 메시지(일반 보호) — 다시 열면 그 글로 쌓은 기억을 잊는다', async () => {
    const { analyzer, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect((await dao.loadRoom('g_capdigo'))?.memory.places).not.toEqual([]);
    await analyzer.dispose();

    // 장소를 말한 'c' 가 가려져 글이 없다(라임이는 가린 글을 null 로 받는다).
    const veiled = DEMO.map((m) => (m.id === 'c' ? { ...m, text: null } : m));
    const again = new RoomAnalyzer('g_capdigo', {
      dao,
      engine: () => script,
      events: () => [],
      onSuggestion: () => undefined,
      onWithdraw: () => undefined,
      now: () => NOW,
    });
    await again.sync(veiled, all(veiled));

    expect((await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).not.toContain('c');
    expect((await dao.loadRoom('g_capdigo'))?.memory.places).toEqual([]);
  });
});

describe('RoomAnalyzer — codex 리뷰(2026-10-30, 4~6단계)', () => {
  it('모델 판정이 깨지면 그 메시지는 규칙 엔진으로 — 뒤 메시지를 막지 않는다', async () => {
    const broken: AgentEngine = {
      id: 'broken',
      stage: 'pretrained',
      warm: async () => undefined,
      release: async () => undefined,
      judge: async () => {
        throw new Error('model load failed');
      },
    };
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { analyzer, dao } = setup([], broken);
    await analyzer.sync(DEMO, all(DEMO));
    const refs = await dao.loadMessageRefs('g_capdigo');
    expect(refs.map((r) => r.messageId)).toEqual(['a', 'b', 'c', 'd']);
    const analyses = await dao.getAnalyses(['b']);
    expect(analyses.get('b')?.engineId).toBe('rules-fallback');
  });

  it('판정이 멈추면(방을 떠남) 번호를 주지 않고, 다음 sync 에서 다시 판정한다', async () => {
    let calls = 0;
    const flaky: AgentEngine = {
      ...script,
      id: 'flaky',
      stage: 'pretrained',
      warm: async () => undefined,
      release: async () => undefined,
      judge: async (req) => {
        calls += 1;
        if (calls === 1) throw new JudgeAbortedError();
        return script.judge(req);
      },
    };
    const { analyzer, dao, added } = setup([], flaky);
    await analyzer.sync(DEMO, all(DEMO));
    expect((await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).toEqual(['a']);
    await analyzer.sync(DEMO, all(DEMO));
    expect((await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('같은 시각의 메시지 — 아래쪽 안 보인 합의는 지나간 것으로 치지 않고 보일 때 판정한다', async () => {
    const { analyzer, added } = setup();
    const same = DEMO.map((m) => ({ ...m, ts: T0 + 6 * 60_000 }));
    await analyzer.sync(same, new Set(['a', 'b', 'c']));
    expect(added).toEqual([]);
    await analyzer.sync(same, all(same));
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('기다리는 동안 기억을 만료시키지 않는다 — 늦게 온 합의가 약속을 잃지 않는다', async () => {
    const { analyzer, added } = setup();
    // 74시간 뒤의 새 약속 제안(아직 안 보임) — 기다리는 사이 앞 약속을 만료시키면 안 된다.
    const far = msg('z', 'peer', '토요일 저녁 6시 어때?', 74 * 60);
    await analyzer.sync([...DEMO.slice(0, 3), far], new Set(['a', 'b', 'c']));
    // 그 사이 도착한 합의(8분)가 보인다.
    const convo = [...DEMO.slice(0, 3), DEMO[4], far];
    await analyzer.sync(convo, new Set(['a', 'b', 'c', 'd']));
    expect(added.map((x) => [x.kind, x.messageId])).toEqual([['calendar', 'd']]);
  });

  it('지나간 메시지의 취소도 열린 제안을 거둔다', async () => {
    const first = setup();
    await first.analyzer.sync(DEMO, all(DEMO));
    expect(openSuggestions(useAssistantStore.getState(), 'g_capdigo')).toHaveLength(1);
    const cancel = msg('g', 'peer', '토요일 약속 취소됐어', 20);
    const convo = [...DEMO, cancel, msg('h', 'me', 'ㅇㅋ', 21)];
    // 취소는 화면 위쪽으로 지나갔고 그 아래 메시지만 보인다.
    await first.analyzer.sync(convo, new Set(['h']));
    expect(openSuggestions(useAssistantStore.getState(), 'g_capdigo')).toEqual([]);
  });

  it('합의된 약속의 변경 요청은 조용히 협의 중 — 그 변경에 동의하면 그때 제안', async () => {
    const { analyzer, added } = setup();
    const ask = msg('e', 'peer', '미안 7시로 미뤄도 돼?', 12);
    const yes = msg('f', 'me', '그래 7시에 봐', 13);
    await analyzer.sync([...DEMO, ask], all([...DEMO, ask]));
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([['calendar', 'd']]);
    await analyzer.sync([...DEMO, ask, yes], all([...DEMO, ask, yes]));
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([
      ['calendar', 'd'],
      ['calendar', 'f'],
    ]);
    // 바뀐 시간의 제안이 앞 제안을 대신한다.
    expect(
      openSuggestions(useAssistantStore.getState(), 'g_capdigo').map((s) => s.messageId),
    ).toEqual(['f']);
  });

  it('메시지를 지우면 그 메시지의 제안도 화면 스토어에서 빠진다', async () => {
    const dao = new InMemoryAssistantDao();
    const forgotten: string[] = [];
    const analyzer = new RoomAnalyzer('g_capdigo', {
      dao,
      engine: () => script,
      events: () => [],
      onSuggestion: (s) => void useAssistantStore.getState().add(s),
      onWithdraw: () => undefined,
      onForget: (id) => forgotten.push(id),
      now: () => NOW,
    });
    await analyzer.sync(DEMO, all(DEMO));
    await analyzer.forgetMessage('d');
    expect(forgotten).toEqual(['d']);
  });

  it('저장한 약속의 장소만 바뀌어도 ‘변경’', async () => {
    const sat6 = wallClockToEpoch({ year: 2026, month: 12, day: 5, hour: 18, minute: 0 });
    const saved: ScheduledLike = {
      id: 'ev1',
      title: '모임',
      startAt: sat6,
      endAt: sat6 + 3600_000,
      conversationId: 'g_capdigo',
      planKey: 'g_capdigo:1',
      place: '송정역',
    };
    const { analyzer, added } = setup([saved]);
    await analyzer.sync(DEMO, all(DEMO));
    expect(added[0]).toMatchObject({ kind: 'reschedule', place: '을지로 3가', sameEventId: 'ev1' });
  });

  it('dispose 뒤에는 돌던 판정이 끝나도 아무것도 남기지 않는다', async () => {
    let release: () => void = () => undefined;
    const slow: AgentEngine = {
      id: 'slow',
      stage: 'pretrained',
      warm: async () => undefined,
      release: async () => undefined,
      judge: (req) =>
        new Promise((resolve) => {
          release = () => void script.judge(req).then(resolve);
        }),
    };
    const { analyzer, dao, added } = setup([], slow);
    const running = analyzer.sync(DEMO, all(DEMO));
    await new Promise((r) => setTimeout(r, 0));
    const drained = analyzer.dispose();
    release();
    await running;
    await drained;
    expect((await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).toEqual(['a']);
    expect(added).toEqual([]);
  });
});

describe('RoomAnalyzer — 버린 모델 답은 규칙으로', () => {
  const stub = (
    judge: (req: JudgeRequest, signal?: AbortSignal) => Promise<JudgeOutput>,
    id = 'model',
  ): AgentEngine => ({
    id,
    stage: 'sft',
    warm: async () => undefined,
    release: async () => undefined,
    judge,
  });
  /** 형식 버그가 있던 빌드의 출력 — 생성 프롬프트가 앞에 붙어 JSON 이 아니다. */
  const RAW = '<|im_start|>assistant\n{"i":0,"r":"casual_chat"}';
  const garbled = async (): Promise<JudgeOutput> => ({
    raw: RAW,
    ...parsePlanText(RAW),
    confidence: 0.9,
    timing: null,
  });
  const labelOf = async (dao: InMemoryAssistantDao, id: string) =>
    ((await dao.getAnalyses([id])).get(id)?.result as { label?: unknown } | undefined)?.label;
  const refsOf = async (dao: InMemoryAssistantDao) =>
    (await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId);

  it('버린 답은 규칙 판정으로 넘어가 제안이 나오고, 저장한 판정에 null 이 없다', async () => {
    const { analyzer, dao, added } = setup([], stub(garbled));
    await analyzer.sync(DEMO, all(DEMO));
    expect(added.map((s) => [s.kind, s.messageId])).toEqual([['calendar', 'd']]);
    const analyses = await dao.getAnalyses(['b', 'c', 'd']);
    expect(analyses.size).toBe(3);
    for (const a of analyses.values()) {
      expect(a.engineId).toBe('rules-fallback');
      expect((a.result as { label: unknown }).label).not.toBeNull();
      expect((a.result as { reject: unknown }).reject).toBe('format:json');
    }
  });

  it('버린 사실은 판정 · 폐기 기록에 그대로 남는다', async () => {
    const g = globalThis as unknown as { __DEV__: boolean };
    const dev = g.__DEV__;
    g.__DEV__ = true;
    try {
      const { analyzer, dao } = setup([], stub(garbled));
      await analyzer.sync(DEMO, all(DEMO));
      const judge = (await dao.listLogs('judge')).filter(
        (l) => (l.data as { messageId?: string }).messageId === 'd',
      );
      // 최근 것부터 — 규칙 판정, 그 앞에 모델이 버려진 판정.
      expect(judge.map((l) => l.data)).toEqual([
        expect.objectContaining({ engine: 'rules-fallback', reject: null }),
        expect.objectContaining({ engine: 'model', reject: 'format:json', raw: RAW, plan: null }),
      ]);
      const rejects = (await dao.listLogs('reject')).map((l) => l.data);
      expect(rejects).toContainEqual({
        messageId: 'd',
        route: 'sched.open',
        reason: 'format:json',
      });
    } finally {
      g.__DEV__ = dev;
    }
  });

  it('모델이 맞게 답한 i:0 은 규칙으로 넘기지 않는다', async () => {
    const quiet = stub(async () => directOutput({ i: 0, r: 'casual_chat' }));
    const history = stub(async () => {
      throw new Error('i:0 은 규칙으로 넘기지 않는다');
    }, 'history');
    const { analyzer, dao, added } = setup([], quiet, undefined, history);
    const convo = DEMO.slice(0, 2);
    await analyzer.sync(convo, all(convo));
    expect(await labelOf(dao, 'b')).toEqual({ i: 0, r: 'casual_chat' });
    expect((await dao.getAnalyses(['b'])).get('b')?.engineId).toBe('model');
    expect(await dao.listLogs('reject')).toEqual([]);
    expect(added).toEqual([]);
  });

  it('이미 저장된 null 판정은 없는 것으로 보고 다시 판정한다', async () => {
    const { analyzer, dao, judge, added } = setup();
    await dao.putAnalysis({
      messageId: 'd',
      roomId: 'g_capdigo',
      engineId: 'old-build',
      contractVersion: '0.2.2',
      route: 'sched.open',
      result: { label: null, reject: 'format:json', raw: 'x', timing: null },
      createdAt: NOW - 1000,
    });
    await analyzer.sync(DEMO, all(DEMO));
    expect(judge.mock.calls.map((c) => c[0].target.text)).toContain('좋아 그때 봐 ㅎㅎ');
    expect(await labelOf(dao, 'd')).toMatchObject({ i: 1, p: 'same' });
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });

  it('저장된 판정이 있으면(null 아님) 다시 묻지 않는다', async () => {
    const { analyzer, dao, judge } = setup();
    const label = { i: 0, r: 'casual_chat' };
    await dao.putAnalysis({
      messageId: 'b',
      roomId: 'g_capdigo',
      engineId: 'model',
      contractVersion: '0.2.2',
      route: 'sched.datetime',
      result: { label, reject: null, raw: '', timing: null },
      createdAt: NOW - 1000,
    });
    const convo = DEMO.slice(0, 2);
    await analyzer.sync(convo, all(convo));
    expect(judge).not.toHaveBeenCalled();
  });

  it('규칙 판정 중 멈추면 되돌린다 — 번호 · 판정 · 폐기 기록 없이 다음 sync 에서 다시', async () => {
    let aborted = true;
    const real = new ScriptedEngine([]);
    const history = stub(async (req) => {
      if (aborted) throw new JudgeAbortedError();
      return real.judge(req);
    }, 'history');
    const model = stub(garbled);
    const { analyzer, dao } = setup([], model, undefined, history);
    await analyzer.sync(DEMO, all(DEMO));
    expect(await refsOf(dao)).toEqual(['a']);
    expect((await dao.getAnalyses(['b'])).size).toBe(0);
    expect(await dao.listLogs('judge')).toEqual([]);
    expect(await dao.listLogs('reject')).toEqual([]);

    aborted = false;
    await analyzer.sync(DEMO, all(DEMO));
    expect(await refsOf(dao)).toEqual(['a', 'b', 'c', 'd']);
    expect((await dao.getAnalyses(['b'])).get('b')?.engineId).toBe('history');
  });

  it('규칙 판정 중 멈추면 기억도 되돌린다 — 판정 전에 만료시킨 약속을 잃지 않는다', async () => {
    let bad = false;
    const model = stub((req) => (bad ? garbled() : script.judge(req)));
    const history = stub(async () => {
      throw new JudgeAbortedError();
    }, 'history');
    const { analyzer } = setup([], model, undefined, history);
    const head = DEMO.slice(0, 3);
    await analyzer.sync(head, all(head));
    const before = await analyzer.memorySnapshot();
    expect(before.plan).not.toBeNull();

    // 약속 보관 시간(72시간)을 넘긴 메시지 — `begin` 이 약속을 만료시키므로 되돌리지 않으면 약속을 잃는다.
    bad = true;
    const far = [...head, msg('z', 'peer', '토요일 저녁 6시 어때?', 74 * 60)];
    await analyzer.sync(far, all(far));
    expect(await analyzer.memorySnapshot()).toEqual(before);
  });

  it('규칙 판정 중 dispose 하면 신호가 전해지고 아무것도 남기지 않는다', async () => {
    const history = stub(
      (_req, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new JudgeAbortedError()));
        }),
      'history',
    );
    const { analyzer, dao, added } = setup([], stub(garbled), undefined, history);
    const running = analyzer.sync(DEMO, all(DEMO));
    await new Promise((r) => setTimeout(r, 0));
    const drained = analyzer.dispose();
    await running;
    await drained;
    expect(await refsOf(dao)).toEqual(['a']);
    expect(await dao.listLogs('judge')).toEqual([]);
    expect(added).toEqual([]);
  });

  it('규칙 판정이 끝날 때 이미 dispose 됐으면(신호를 안 보는 엔진) 아무것도 남기지 않는다', async () => {
    let finish: (v: JudgeOutput) => void = () => undefined;
    const history = stub(() => new Promise((r) => (finish = r)), 'history');
    const { analyzer, dao, added } = setup([], stub(garbled), undefined, history);
    const running = analyzer.sync(DEMO, all(DEMO));
    await new Promise((r) => setTimeout(r, 0));
    const drained = analyzer.dispose();
    finish(directOutput({ i: 0, r: 'casual_chat' }));
    await running;
    await drained;
    expect(await refsOf(dao)).toEqual(['a']);
    expect(await dao.listLogs('judge')).toEqual([]);
    expect(await dao.listLogs('reject')).toEqual([]);
    expect(added).toEqual([]);
  });

  it('모델이 던진 뒤 규칙 판정이 멈춰도 되돌린다', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = stub(async () => {
      throw new Error('model load failed');
    });
    const history = stub(async () => {
      throw new JudgeAbortedError();
    }, 'history');
    const { analyzer, dao } = setup([], broken, undefined, history);
    await analyzer.sync(DEMO, all(DEMO));
    expect(await refsOf(dao)).toEqual(['a']);
    expect((await dao.getAnalyses(['b'])).size).toBe(0);
  });
});

describe('sourceSpan — 값을 원문 글자로', () => {
  it('원문에 없는 띄어쓰기를 뺀다', () => {
    expect(sourceSpan('좋아! 을지로3가 어때?', '을지로 3 가')).toBe('을지로3가');
    expect(sourceSpan('을지로 3가 어때', '을지로 3 가')).toBe('을지로 3가');
    expect(sourceSpan('저녁 6시에 봐', '저녁 6 시')).toBe('저녁 6시');
  });

  it('값에 없는 띄어쓰기도 원문대로 되살린다', () => {
    expect(sourceSpan('서울 시청 앞에서', '서울시청')).toBe('서울 시청');
  });

  it('구간 안쪽의 문장부호는 원문대로, 바깥쪽은 잘라 낸다', () => {
    expect(sourceSpan('(을지로·3가) 어때', '을지로 3 가')).toBe('을지로·3가');
    expect(sourceSpan('"스타벅스!" 어때', '스타벅스')).toBe('스타벅스');
    expect(sourceSpan('A-1 출구에서 봐', 'A1출구')).toBe('A-1 출구');
  });

  it('값이 원문에 글자 그대로 있으면 바깥 문장부호까지 값 그대로', () => {
    expect(sourceSpan('스타벅스(강남점)에서 보자', '스타벅스(강남점)')).toBe('스타벅스(강남점)');
    expect(sourceSpan('강남역(2번 출구) 앞', '강남역(2번 출구)')).toBe('강남역(2번 출구)');
    expect(sourceSpan('(구)서울역 어때', '(구)서울역')).toBe('(구)서울역');
    // 먼저 나온 다른 표기(전각)로 바꾸지 않는다.
    expect(sourceSpan('ＣＧＶ 강남 말고 CGV 강남', 'CGV 강남')).toBe('CGV 강남');
  });

  it('값이 그대로 없어도 값 끝의 괄호가 원문에 붙어 있으면 살린다', () => {
    expect(sourceSpan('스타벅스(강남점)에서 보자', '스타벅스 (강남점)')).toBe('스타벅스(강남점)');
    expect(sourceSpan('(구)서울역 어때', '(구) 서울역')).toBe('(구)서울역');
    // 값에 없는 원문 괄호는 넣지 않는다.
    expect(sourceSpan('(을지로3가) 어때', '을지로 3 가')).toBe('을지로3가');
    // 원문에 없는 값의 괄호는 만들지 않는다.
    expect(sourceSpan('을지로3가 어때', '을지로 3 가)')).toBe('을지로3가');
  });

  it('줄바꿈이 낀 구간은 쓰지 않는다 — 값 그대로', () => {
    expect(sourceSpan('을지로\n3가 어때', '을지로 3가')).toBe('을지로 3가');
    expect(sourceSpan('을지로\r\n3가 어때', '을지로 3 가')).toBe('을지로 3 가');
    // 뒤에 한 줄로 맞는 자리가 있으면 그쪽을 쓴다.
    expect(sourceSpan('을지로\n3가 말고 을지로3가', '을지로 3 가')).toBe('을지로3가');
  });

  it('NFKC 로 글자 수가 달라져도 위치가 맞는다', () => {
    // 전각 · 호환 글자 — 원문 글자를 돌려준다.
    expect(sourceSpan('을지로 ３가 어때', '을지로 3 가')).toBe('을지로 ３가');
    expect(sourceSpan('ＣＧＶ 강남 어때', 'CGV강남')).toBe('ＣＧＶ 강남');
    // 앞에 한 글자가 둘로 늘어나는 글자(㎏ → kg) · 문장부호를 품은 글자(㈜ → (주)) · 보조 평면 글자.
    expect(sourceSpan('㎏ 을지로3가', '을지로 3 가')).toBe('을지로3가');
    expect(sourceSpan('㈜비누 을지로3가', '을지로 3 가')).toBe('을지로3가');
    expect(sourceSpan('😀𝟑번 출구 앞', '3 번 출구')).toBe('𝟑번 출구');
  });

  it('글자 가운데서 잘리는 구간은 쓰지 않는다', () => {
    expect(sourceSpan('10㎏ 짜리', 'k')).toBe('k');
    // 뒤에 깨끗한 자리가 있으면 그쪽을 쓴다.
    expect(sourceSpan('㎏ 대신 k 짜리', 'k')).toBe('k');
    expect(sourceSpan('㎏ 대신 ｋ 짜리', 'k')).toBe('ｋ');
  });

  it('자모로 풀어 쓴 원문처럼 코드포인트별로 맞지 않으면 값 그대로', () => {
    const decomposed = '을지로 3가'.normalize('NFD');
    expect(norm(decomposed)).toBe(norm('을지로 3가'));
    expect(sourceSpan(decomposed, '을지로 3 가')).toBe('을지로 3 가');
  });

  it('맞는 구간이 없으면 · 값이 비었으면 값 그대로', () => {
    expect(sourceSpan('강남역에서 봐', '을지로 3 가')).toBe('을지로 3 가');
    expect(sourceSpan('', '을지로 3 가')).toBe('을지로 3 가');
    expect(sourceSpan('강남역', ' !! ')).toBe(' !! ');
  });
});

describe('RoomAnalyzer — 제안의 시각 근거', () => {
  it('시각을 만든 슬롯의 메시지를 적는다 — 제안이 달린 동의 메시지가 아니다', async () => {
    const { analyzer, added } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(added[0]).toMatchObject({ messageId: 'd', timeSources: ['b'] });
  });

  it('날짜와 시간이 다른 메시지에서 왔으면 둘 다 적는다', async () => {
    const engine = new ScriptedEngine([
      {
        match: '토요일 어때?',
        plan: { i: 1, p: 'new', t: [{ n: 'sch', in: 'propose', d: ['토요일', 'm0'] }] },
      },
      {
        match: '6시 어때?',
        plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'propose', h: ['6시', 'm1'] }] },
      },
      {
        match: '좋아 그때 봐',
        plan: {
          i: 1,
          p: 'same',
          t: [{ n: 'sch', in: 'confirm', d: ['토요일', 'mem'], h: ['6시', 'mem'] }],
        },
      },
    ]);
    const list = [
      msg('a', 'peer', '토요일 어때?', 3),
      msg('b', 'me', '6시 어때?', 4),
      msg('c', 'peer', '좋아 그때 봐', 5),
    ];
    const { analyzer, added } = setup([], engine);
    await analyzer.sync(list, all(list));
    expect(added[0].timeSources).toEqual(['a', 'b']);
  });
});

describe('RoomAnalyzer — 제안의 장소 · 목적지는 원문 글자로', () => {
  /** 원문은 붙여 썼는데(‘을지로3가’) 모델은 띄어 쓴 값을 낸다(실행기는 `norm` 으로 받아 준다). */
  const SPACED = '을지로 3 가';
  const spaced = (dstSrc: string) =>
    new ScriptedEngine([
      {
        match: '토요일 저녁 6시 어때?',
        plan: {
          i: 1,
          p: 'new',
          t: [{ n: 'sch', in: 'propose', d: ['토요일', 'm1'], h: ['저녁 6 시', 'm1'] }],
        },
      },
      {
        match: '좋아! 을지로3가 어때?',
        plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'propose', l: [SPACED, 'm2'] }] },
      },
      {
        match: '좋아 그때 봐 ㅎㅎ',
        plan: {
          i: 1,
          p: 'same',
          t: [{ n: 'sch', in: 'confirm', d: ['토요일', 'mem'], l: [SPACED, 'mem'] }],
        },
      },
      {
        match: /얼마나 걸려/,
        plan: { i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: [SPACED, dstSrc] }] },
      },
    ]);
  const convo = [
    msg('a', 'me', '오 그럼 오랜만에 얼굴 보자!', 3),
    msg('b', 'peer', '토요일 저녁 6시 어때?', 6),
    msg('c', 'me', '좋아! 을지로3가 어때?', 7),
    msg('d', 'peer', '좋아 그때 봐 ㅎㅎ', 8),
  ];
  const ask = (text: string) => msg('e', 'peer', text, 10);
  const lastPlace = async (dao: InMemoryAssistantDao) =>
    (await dao.loadRoom('g_capdigo'))?.memory.plan?.l;

  it('캘린더 제안 — 기억 슬롯이 가리키는 메시지에서 되살리고, 시각은 그대로 풀리고, 기억은 안 바뀐다', async () => {
    const { analyzer, dao, added } = setup([], spaced('mem'));
    await analyzer.sync(convo, all(convo));
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
    expect(added[0].place).toBe('을지로3가');
    expect(added[0].startAt).toBe(
      wallClockToEpoch({ year: 2026, month: 12, day: 5, hour: 18, minute: 0 }),
    );
    expect(await lastPlace(dao)).toEqual({ v: SPACED, m: 2 });
  });

  it('캘린더 제안 — 원문에 글자 그대로 있는 장소는 닫는 괄호까지 그대로', async () => {
    const PLACE = '스타벅스(강남점)';
    const engine = new ScriptedEngine([
      {
        match: /강남점/,
        plan: {
          i: 1,
          p: 'new',
          t: [{ n: 'sch', in: 'propose', d: ['토요일', 'm0'], l: [PLACE, 'm0'] }],
        },
      },
      {
        match: '좋아 그때 봐',
        plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', d: ['토요일', 'mem'] }] },
      },
    ]);
    const list = [
      msg('a', 'peer', `토요일 저녁 6시 ${PLACE}에서 어때?`, 3),
      msg('b', 'me', '좋아 그때 봐', 4),
    ];
    const { analyzer, added } = setup([], engine);
    await analyzer.sync(list, all(list));
    expect(added[0].place).toBe(PLACE);
  });

  it('이동 제안 — 대상 메시지를 가리킨 목적지', async () => {
    const list = [...convo, ask('근데 너 을지로3가까지 얼마나 걸려?')];
    const { analyzer, added, dao } = setup([], spaced('m4'));
    await analyzer.sync(list, all(list));
    const travel = added.find((s) => s.kind === 'travel');
    expect(travel).toMatchObject({ destination: '을지로3가', messageId: 'e' });
    // 앱 기록은 판정 값 그대로다 — 사용자에게 보이는 값만 바꾼다.
    const app1 = (await dao.listLogs('app1')).map(
      (l) => (l.data as { data: { destination: { text: string } } }).data.destination.text,
    );
    expect(app1).toEqual([SPACED]);
  });

  it('이동 제안 — 앞 메시지를 가리킨 목적지 · 기억을 가리킨 목적지', async () => {
    const list = [...convo, ask('거기까지 얼마나 걸려?')];
    for (const src of ['m2', 'mem']) {
      useAssistantStore.getState().clearAll();
      const { analyzer, added } = setup([], spaced(src));
      await analyzer.sync(list, all(list));
      expect(added.find((s) => s.kind === 'travel')?.destination).toBe('을지로3가');
    }
  });

  it('근거 메시지가 지워져 없으면 값 그대로', async () => {
    const first = setup([], spaced('mem'));
    const upToPlace = convo.slice(0, 3);
    await first.analyzer.sync(upToPlace, all(upToPlace));
    await first.analyzer.dispose();
    // 번호 대응까지 없어진 메시지 — 기억에는 슬롯이 남아 있다.
    await first.dao.deleteMessage('c');
    const gone = convo.filter((m) => m.id !== 'c');
    const added: Suggestion[] = [];
    const again = new RoomAnalyzer('g_capdigo', {
      dao: first.dao,
      engine: () => spaced('mem'),
      events: () => [],
      onSuggestion: (s) => void added.push(s),
      onWithdraw: () => undefined,
      now: () => NOW,
    });
    await again.sync(gone, all(gone));
    expect(added.map((s) => [s.kind, s.place])).toEqual([['calendar', SPACED]]);
  });

  it('번호는 남았는데 지금 목록에 없는 메시지도 값 그대로', async () => {
    const { analyzer, added } = setup([], spaced('mem'));
    const upToPlace = convo.slice(0, 3);
    await analyzer.sync(upToPlace, all(upToPlace));
    const gone = convo.filter((m) => m.id !== 'c');
    await analyzer.sync(gone, all(gone));
    expect(added.map((s) => [s.kind, s.place])).toEqual([['calendar', SPACED]]);
  });

  it('원문과 띄어쓰기가 같으면 바뀌지 않는다', async () => {
    const { analyzer, added } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(added[0].place).toBe('을지로 3가');
  });
});

describe('assistant store — 거둬진 제안은 다시 열 수 있다', () => {
  it('18시 → 19시 → 다시 18시', () => {
    const store = useAssistantStore.getState();
    const base: Suggestion = {
      id: 'g:1:calendar:18:',
      roomId: 'g',
      messageId: 'm1',
      kind: 'calendar',
      status: 'pending',
      planKey: 'g:1',
      createdAt: 1,
      startAt: 18,
    };
    expect(store.add(base)).toBe(true);
    expect(store.add({ ...base, id: 'g:1:calendar:19:', startAt: 19, createdAt: 2 })).toBe(true);
    expect(store.add({ ...base, createdAt: 3 })).toBe(true);
    const list = useAssistantStore.getState().byRoom.g!;
    expect(list.filter((s) => s.status === 'pending').map((s) => s.startAt)).toEqual([18]);
    // 같은 것을 또 받으면(이미 열려 있음) 무시.
    expect(useAssistantStore.getState().add({ ...base, createdAt: 4 })).toBe(false);
    useAssistantStore.getState().removeByMessage('g', 'm1');
    expect(useAssistantStore.getState().byRoom.g).toEqual([]);
  });
});

describe('RoomAnalyzer — codex 리뷰(2026-10-30, 재검증)', () => {
  it('저장이 실패하면 메모리도 그 전으로 — 다음 sync 가 같은 번호로 다시 반영한다', async () => {
    const { analyzer, dao } = setup();
    const real = dao.commitMessage.bind(dao);
    let failOnce = true;
    jest.spyOn(dao, 'commitMessage').mockImplementation(async (room, refs) => {
      if (failOnce && refs[0]?.messageId === 'b') {
        failOnce = false;
        throw new Error('SQLITE_BUSY');
      }
      return real(room, refs);
    });
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await analyzer.sync(DEMO, all(DEMO));
    expect((await dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).toEqual(['a']);
    await analyzer.sync(DEMO, all(DEMO));
    const refs = await dao.loadMessageRefs('g_capdigo');
    expect(refs.map((r) => [r.messageId, r.seq])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 3],
    ]);
  });

  it('이동 제안을 고르는 사이 dispose 하면 제안을 내지 않는다', async () => {
    const { analyzer, dao, added } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    let release: () => void = () => undefined;
    const real = dao.listSuggestions.bind(dao);
    jest.spyOn(dao, 'listSuggestions').mockImplementation(
      (roomId) =>
        new Promise((resolve) => {
          release = () => void real(roomId).then(resolve);
        }),
    );
    const convo = [...DEMO, msg('e', 'peer', '근데 너 을지로 3가까지 얼마나 걸려?', 10)];
    const running = analyzer.sync(convo, all(convo));
    await new Promise((r) => setTimeout(r, 0));
    const drained = analyzer.dispose();
    release();
    await running;
    await drained;
    expect(added.map((s) => s.kind)).toEqual(['calendar']);
  });
});

/**
 * 판정 기록 — 입력(대상 · 직전 메시지 원문)과 모델 출력은 개발 빌드에서만 남기고, 메시지를 지우면 그 방 판정 기록째
 * 지운다(지운 메시지의 원문이 개발자 화면에 남지 않게).
 */
describe('RoomAnalyzer · 판정 기록', () => {
  const g = globalThis as unknown as { __DEV__: boolean };
  const dev = g.__DEV__;
  afterEach(() => {
    g.__DEV__ = dev;
  });

  it('개발 빌드는 입력 · 출력을 남긴다', async () => {
    g.__DEV__ = true;
    const { analyzer, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    const d = (await dao.listLogs('judge')).find(
      (l) => (l.data as { messageId?: string }).messageId === 'd',
    );
    expect(d?.data).toMatchObject({
      engine: script.id,
      input: expect.stringContaining('좋아 그때 봐 ㅎㅎ'),
      raw: expect.any(String),
    });
  });

  it('출시 빌드는 대화 원문(입력 · 출력 · 판정)을 남기지 않는다', async () => {
    g.__DEV__ = false;
    const { analyzer, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    const logs = await dao.listLogs('judge');
    expect(logs).toHaveLength(3);
    for (const l of logs) {
      expect(Object.keys(l.data as object).sort()).toEqual(
        ['confidence', 'engine', 'messageId', 'reject', 'route', 'timing'].sort(),
      );
      expect(JSON.stringify(l.data)).not.toMatch(/토요일|을지로|그때 봐/);
    }
  });

  it('메시지를 지우면 그 방의 판정 기록이 모두 사라진다 — 뒤 메시지 입력에도 그 원문이 있다', async () => {
    g.__DEV__ = true;
    const { analyzer, dao } = setup();
    await analyzer.sync(DEMO, all(DEMO));
    expect(await dao.listLogs('judge')).toHaveLength(3);
    await analyzer.forgetMessage('c');
    expect(await dao.listLogs('judge')).toEqual([]);
  });
});
