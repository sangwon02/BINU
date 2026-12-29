import { AssistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import { DEFAULT_MODEL_ID } from '@/features/assistant/engine/model-registry';
import type { ModelState, ModelStore } from '@/features/assistant/engine/model-store';
import { wallClockToEpoch } from '@/features/schedule/appointment-parser';

/** 서비스 — 엔진 고르기, 제안을 스토어와 저장소에 함께 남기기, 로그아웃 때 비우기. */

const T0 = wallClockToEpoch({ year: 2026, month: 12, day: 1, hour: 20, minute: 16 });

/** 테스트가 만든 서비스 — 끝나면 3분 뒤 모델 내리기 타이머까지 정리한다. */
const services: AssistantService[] = [];

function service(opts: { ready?: boolean; lowPower?: boolean } = {}) {
  const dao = new InMemoryAssistantDao();
  const modelStore = {
    path: 'file:///doc/models/qwen.gguf',
    state: async () =>
      opts.ready ? { kind: 'ready' as const, path: 'x' } : { kind: 'absent' as const },
    pause: async () => undefined,
  } as unknown as ModelStore;
  const s = new AssistantService({
    openDao: async () => dao,
    events: () => [],
    modelStore,
    lowPower: () => opts.lowPower ?? false,
  });
  services.push(s);
  return { s, dao };
}

beforeEach(() => {
  useAssistantStore.getState().clearAll();
  // 오늘을 대본 날짜로 맞춘다(시간은 흐른다) — 오래된 대화는 분석하지 않아(ANALYZE_WINDOW_MS), 안 맞추면
  // 대본 날짜가 7일 지난 뒤부터 실패한다.
  const realNow = Date.now.bind(Date);
  const shift = T0 + 10 * 60_000 - realNow();
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
});

describe('새 모델 제안', () => {
  function offer(opts: { state?: ModelState; other?: boolean; answered?: string | null } = {}) {
    useAssistantSettingsStore.setState({
      modelOfferAnswered: opts.answered ?? null,
      hydrated: true,
    });
    const modelStore = {
      path: 'file:///doc/models/x.gguf',
      state: async () => opts.state ?? { kind: 'absent' as const },
      hasOtherModel: jest.fn(async () => opts.other ?? true),
      removeOtherModels: jest.fn(async () => undefined),
      download: jest.fn(async () => 'x'),
      pause: async () => undefined,
    };
    const s = new AssistantService({
      openDao: async () => new InMemoryAssistantDao(),
      events: () => [],
      modelStore: modelStore as unknown as ModelStore,
    });
    services.push(s);
    return { s, modelStore };
  }

  afterEach(() => {
    useAssistantSettingsStore.setState({ modelOfferAnswered: null });
  });

  it('지금 모델이 없고 옛 파일이 남았으면 권한다', async () => {
    await expect(offer().s.modelOfferDue()).resolves.toBe(true);
  });

  it.each<[string, Parameters<typeof offer>[0]]>([
    ['처음 쓰는 사람 — 옛 파일이 없다', { other: false }],
    ['지금 모델을 받는 중', { state: { kind: 'partial', received: 1, total: 2 } }],
    ['지금 모델이 있다', { state: { kind: 'ready', path: 'x' } }],
    ['이 모델에 이미 답했다', { answered: DEFAULT_MODEL_ID }],
  ])('권하지 않는다 — %s', async (_name, opts) => {
    await expect(offer(opts).s.modelOfferDue()).resolves.toBe(false);
  });

  it('옛 모델에 답했어도 모델이 바뀌면 다시 묻는다', async () => {
    await expect(offer({ answered: 'older-model' }).s.modelOfferDue()).resolves.toBe(true);
  });

  it('받기를 막 시작했으면 권하지 않는다 — 파일이 아직 없어도', async () => {
    const { s, modelStore } = offer();
    let finish: (path: string) => void = () => undefined;
    modelStore.download.mockReturnValue(new Promise((r) => (finish = r)));
    const started = s.downloadModel();
    await expect(s.modelOfferDue()).resolves.toBe(false);
    finish('x');
    await started;
  });

  it('저장된 답을 읽은 뒤에 정한다 — 안 읽었으면 먼저 읽는다', async () => {
    const { s } = offer();
    const actual = useAssistantSettingsStore.getState().hydrate;
    useAssistantSettingsStore.setState({
      hydrate: async () =>
        useAssistantSettingsStore.setState({ modelOfferAnswered: DEFAULT_MODEL_ID }),
    });
    await expect(s.modelOfferDue()).resolves.toBe(false);
    useAssistantSettingsStore.setState({ hydrate: actual });
  });

  it('[받기] — 답을 남기고 받기 시작한다(서버에 지금 모델을 물은 뒤)', async () => {
    const { s, modelStore } = offer();
    await s.answerModelOffer(true);
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(DEFAULT_MODEL_ID);
    await new Promise((r) => setTimeout(r, 0));
    expect(modelStore.download).toHaveBeenCalledTimes(1);
    expect(modelStore.removeOtherModels).not.toHaveBeenCalled();
  });

  it('[나중에] — 답을 남기고 옛 파일을 지운다, 받지는 않는다', async () => {
    const { s, modelStore } = offer();
    await s.answerModelOffer(false);
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(DEFAULT_MODEL_ID);
    expect(modelStore.removeOtherModels).toHaveBeenCalledTimes(1);
    expect(modelStore.download).not.toHaveBeenCalled();
  });

  it('답한 뒤로는 묻지 않는다', async () => {
    const { s } = offer();
    await s.answerModelOffer(false);
    await expect(s.modelOfferDue()).resolves.toBe(false);
  });
});

describe('AssistantService', () => {
  it('엔진: 모델이 없으면 규칙, 있으면 llama, 저전력이면 규칙, 시연이면 대본', async () => {
    const none = service();
    await none.s.refreshModelState();
    expect(none.s.currentEngine().id).toBe('rules-fallback');

    const ready = service({ ready: true });
    await ready.s.refreshModelState();
    expect(ready.s.currentEngine().id).toBe('llama:student-ep3-q35-0.8b-s1-q8_0');

    const low = service({ ready: true, lowPower: true });
    await low.s.refreshModelState();
    expect(low.s.currentEngine().id).toBe('rules-fallback');
    low.s.engineMode = 'llama';
    expect(low.s.currentEngine().id).toBe('llama:student-ep3-q35-0.8b-s1-q8_0');
    low.s.engineMode = 'scripted';
    expect(low.s.currentEngine().id).toBe('scripted');
  });

  it('시연 대본으로 데모 대화를 흘리면 캘린더 제안이 스토어와 저장소에 같이 남는다', async () => {
    const { s, dao } = service();
    s.engineMode = 'scripted';
    const analyzer = await s.openRoom('g_capdigo');
    const msgs = [
      { id: 'b', sender: 'peer' as const, text: '토요일 저녁 6시 어때?', ts: T0 },
      { id: 'c', sender: 'me' as const, text: '좋아! 을지로 3가 어때?', ts: T0 + 60_000 },
      { id: 'd', sender: 'peer' as const, text: '좋아 그때 봐 ㅎㅎ', ts: T0 + 120_000 },
    ];
    await analyzer.sync(msgs, new Set(msgs.map((m) => m.id)));
    await new Promise((r) => setTimeout(r, 0));
    const inStore = useAssistantStore.getState().byRoom.g_capdigo ?? [];
    expect(inStore.map((x) => [x.kind, x.place])).toEqual([['calendar', '을지로 3가']]);
    expect((await dao.listSuggestions('g_capdigo')).map((x) => x.kind)).toEqual(['calendar']);

    await s.setSuggestionStatus('g_capdigo', inStore[0].id, 'dismissed');
    expect((await dao.listSuggestions('g_capdigo'))[0].status).toBe('dismissed');

    // 다시 열면 저장된 제안이 스토어로 올라온다.
    useAssistantStore.getState().clearAll();
    s.closeRoom('g_capdigo');
    await s.openRoom('g_capdigo');
    expect(useAssistantStore.getState().byRoom.g_capdigo?.[0].status).toBe('dismissed');
    s.closeRoom('g_capdigo');
  });

  it('로그아웃은 메모리만 비우고, 방 지우기는 저장소에서도 지운다', async () => {
    const { s, dao } = service();
    s.engineMode = 'scripted';
    await s.openRoom('g1');
    await dao.saveRoom({
      roomId: 'g1',
      memory: { plan: null, places: [], n_plans: 0 },
      nextSeq: 1,
      watermarkTs: 1,
      updatedAt: 1,
    });
    await s.forgetRoom('g1');
    expect(await dao.loadRoom('g1')).toBeNull();
    await s.resetSession();
    expect(s.engineMode).toBe('auto');
    expect(useAssistantStore.getState().byRoom).toEqual({});
  });

  it('약속 전 알림 탭 → reminder 출력을 버스 열기(기록만)에 넘긴다(장소 없으면 아무것도 안 한다)', async () => {
    const { s, dao } = service({ lowPower: true });
    const startAt = wallClockToEpoch({ year: 2026, month: 12, day: 5, hour: 18, minute: 0 });
    const event = {
      id: 'ev1',
      title: '캡디고 동창 모임',
      startAt,
      endAt: startAt + 3_600_000,
      conversationId: 'g_capdigo',
      createdAt: 0,
      place: ' 을지로 3가 ',
      planKey: 'g_capdigo:p1',
      sourceMessageId: 'm3',
    };
    const out = await s.openBusFromReminder(event);
    expect(out?.data).toMatchObject({
      schema: 'app1.v0',
      trigger: 'reminder',
      plan_id: 'g_capdigo:p1',
      event_id: 'ev1',
      destination: { text: '을지로 3가', source: 'm3' },
      origin: null,
      origin_status: 'low_power',
    });
    expect(out?.data.arrive_by).toMatch(/^2026-12-05T18:00:00[+-]\d\d:\d\d$/);
    const logs = await dao.listLogs('app1');
    expect(logs).toHaveLength(1);
    expect(logs[0].roomId).toBe('g_capdigo');
    expect((logs[0].data as { tapped: string }).tapped).toBe('reminder');

    expect(await s.openBusFromReminder({ ...event, place: undefined })).toBeNull();
    expect(await dao.listLogs('app1')).toHaveLength(1);
  });

  it('이동 카드 ‘알아보기’ — 출력을 넘기고(연결 안 됨) 제안을 받아들인 것으로 둔다', async () => {
    const { s, dao } = service();
    const travel = {
      id: 'g_capdigo:travel:을지로3가:1',
      roomId: 'g_capdigo',
      messageId: 'e',
      kind: 'travel' as const,
      status: 'pending' as const,
      planKey: null,
      createdAt: 1,
      destination: '을지로 3가',
      arriveBy: null,
    };
    useAssistantStore.getState().add(travel);
    expect(await s.openBusFromSuggestion(travel)).toEqual({ connected: false });
    const [log] = await dao.listLogs('app1');
    expect(log.data).toMatchObject({
      tapped: 'card',
      data: { trigger: 'context', destination: { text: '을지로 3가', source: 'e' } },
    });
    expect(useAssistantStore.getState().byRoom.g_capdigo?.[0].status).toBe('accepted');
    expect((await dao.listSuggestions('g_capdigo'))[0].status).toBe('accepted');
    expect(await s.openBusFromSuggestion({ ...travel, kind: 'calendar' })).toBeNull();
  });

  it('같은 방을 동시에 두 번 열면 같은 분석기 · 여는 사이 닫으면 멈춘 분석기', async () => {
    const { s } = service();
    const [a, b] = await Promise.all([s.openRoom('g1'), s.openRoom('g1')]);
    expect(a).toBe(b);
    await s.closeRoom('g1');

    const opening = s.openRoom('g2');
    await s.closeRoom('g2');
    const late = await opening;
    // 멈춘 분석기는 아무것도 하지 않는다 — 서비스도 들고 있지 않다(다시 열면 새것).
    expect(await s.openRoom('g2')).not.toBe(late);
  });

  it('제안 상태 저장은 순서대로 — 늦게 끝난 첫 저장이 닫음을 덮지 않는다', async () => {
    const { s, dao } = service();
    s.engineMode = 'scripted';
    const slowPut = dao.putSuggestion.bind(dao);
    let first = true;
    jest.spyOn(dao, 'putSuggestion').mockImplementation(async (r) => {
      if (first) {
        first = false;
        await new Promise((res) => setTimeout(res, 20));
      }
      await slowPut(r);
    });
    const analyzer = await s.openRoom('g_capdigo');
    const msgs = [
      { id: 'b', sender: 'peer' as const, text: '토요일 저녁 6시 어때?', ts: T0 },
      { id: 'c', sender: 'me' as const, text: '좋아! 을지로 3가 어때?', ts: T0 + 60_000 },
      { id: 'd', sender: 'peer' as const, text: '좋아 그때 봐 ㅎㅎ', ts: T0 + 120_000 },
    ];
    await analyzer.sync(msgs, new Set(msgs.map((m) => m.id)));
    const [shown] = useAssistantStore.getState().byRoom.g_capdigo ?? [];
    await s.setSuggestionStatus('g_capdigo', shown.id, 'dismissed');
    await new Promise((res) => setTimeout(res, 40));
    expect((await dao.listSuggestions('g_capdigo'))[0].status).toBe('dismissed');
  });
});

describe('AssistantService — codex 리뷰(2026-10-30, 재검증)', () => {
  it('닫고 바로 다시 열면 멈춘 분석기가 아니라 새 분석기', async () => {
    const { s } = service();
    const first = s.openRoom('g1');
    await s.closeRoom('g1');
    const second = s.openRoom('g1');
    expect(second).not.toBe(first);
    const live = await second;
    expect(await s.openRoom('g1')).toBe(live);
    await first;
  });

  it('버스 제안을 껐으면 약속 전 알림을 눌러도 버스로 넘기지 않는다', async () => {
    const dao = new InMemoryAssistantDao();
    const s = new AssistantService({
      openDao: async () => dao,
      events: () => [],
      modelStore: { path: 'x', state: async () => ({ kind: 'absent' }) } as unknown as ModelStore,
      enabled: () => ({ calendar: true, bus: false }),
    });
    services.push(s);
    const out = await s.openBusFromReminder({
      id: 'ev1',
      title: '모임',
      startAt: T0,
      endAt: T0 + 3_600_000,
      conversationId: 'g1',
      createdAt: 0,
      place: '을지로 3가',
    });
    expect(out).toBeNull();
    expect(await dao.listLogs('app1')).toEqual([]);
  });

  it('닫힌 방의 메시지 삭제 — 저장된 기억 · 제안에서 지운다', async () => {
    const { s, dao } = service();
    s.engineMode = 'scripted';
    const analyzer = await s.openRoom('g_capdigo');
    const msgs = [
      { id: 'b', sender: 'peer' as const, text: '토요일 저녁 6시 어때?', ts: T0 },
      { id: 'c', sender: 'me' as const, text: '좋아! 을지로 3가 어때?', ts: T0 + 60_000 },
      { id: 'd', sender: 'peer' as const, text: '좋아 그때 봐 ㅎㅎ', ts: T0 + 120_000 },
    ];
    await analyzer.sync(msgs, new Set(msgs.map((m) => m.id)));
    await new Promise((r) => setTimeout(r, 0));
    await s.closeRoom('g_capdigo');
    await s.forgetMessage('g_capdigo', 'c');
    const room = await dao.loadRoom('g_capdigo');
    expect(room?.memory.places).toEqual([]);
    expect(room?.memory.plan?.l).toBeUndefined();
    await s.forgetMessage('g_capdigo', 'd');
    expect(await dao.listSuggestions('g_capdigo')).toEqual([]);
    expect(useAssistantStore.getState().byRoom.g_capdigo ?? []).toEqual([]);
  });
});

describe('AssistantService — codex 재검증 2(2026-10-30)', () => {
  const DEMO_MSGS = [
    { id: 'b', sender: 'peer' as const, text: '토요일 저녁 6시 어때?', ts: T0 },
    { id: 'c', sender: 'me' as const, text: '좋아! 을지로 3가 어때?', ts: T0 + 60_000 },
    { id: 'd', sender: 'peer' as const, text: '좋아 그때 봐 ㅎㅎ', ts: T0 + 120_000 },
  ];

  async function seeded() {
    const made = service();
    made.s.engineMode = 'scripted';
    const analyzer = await made.s.openRoom('g_capdigo');
    await analyzer.sync(DEMO_MSGS, new Set(DEMO_MSGS.map((m) => m.id)));
    await new Promise((r) => setTimeout(r, 0));
    return made;
  }

  it('닫힌 방에서 두 메시지를 한꺼번에 지워도 둘 다 기억에서 빠진다', async () => {
    const { s, dao } = await seeded();
    await s.closeRoom('g_capdigo');
    await Promise.all([s.forgetMessage('g_capdigo', 'b'), s.forgetMessage('g_capdigo', 'c')]);
    const room = await dao.loadRoom('g_capdigo');
    expect(room?.memory.places).toEqual([]);
    expect(room?.memory.plan?.d).toBeUndefined();
    expect(room?.memory.plan?.l).toBeUndefined();
  });

  it('지우자마자 방을 닫아도 지운 것이 기억에 남지 않는다', async () => {
    const { s, dao } = await seeded();
    const forgetting = s.forgetMessage('g_capdigo', 'c');
    await s.closeRoom('g_capdigo');
    await forgetting;
    expect((await dao.loadRoom('g_capdigo'))?.memory.places).toEqual([]);
  });

  it('여는 중에 로그아웃하면 닫은 저장소를 다시 만지지 않는다', async () => {
    const dao = new InMemoryAssistantDao();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const modelStore = {
      path: 'x',
      state: async () => {
        await gate;
        return { kind: 'absent' as const };
      },
      pause: async () => undefined,
    } as unknown as ModelStore;
    const s = new AssistantService({ openDao: async () => dao, events: () => [], modelStore });
    const calls: string[] = [];
    jest.spyOn(dao, 'close').mockImplementation(async () => void calls.push('close'));
    jest.spyOn(dao, 'listSuggestions').mockImplementation(async () => {
      calls.push('list');
      return [];
    });
    const opening = s.openRoom('g1');
    await new Promise((r) => setTimeout(r, 0));
    const reset = s.resetSession();
    release();
    await reset;
    await opening;
    expect(calls).toEqual(['close']);
  });
});

describe('AssistantService — 닫기와 늦게 줄 선 일(2026-10-30)', () => {
  it('닫는 사이 줄 선 삭제까지 끝난 뒤에 닫기가 끝나고, 닫힌 분석기는 일을 받지 않는다', async () => {
    const made = service();
    made.s.engineMode = 'scripted';
    const analyzer = await made.s.openRoom('g_capdigo');
    const msgs = [
      { id: 'b', sender: 'peer' as const, text: '토요일 저녁 6시 어때?', ts: T0 },
      { id: 'c', sender: 'me' as const, text: '좋아! 을지로 3가 어때?', ts: T0 + 60_000 },
    ];
    const syncing = analyzer.sync(msgs, new Set(msgs.map((m) => m.id)));
    const closing = made.s.closeRoom('g_capdigo');
    let forgotten = false;
    const forgetting = analyzer.forgetMessage('c').then(() => {
      forgotten = true;
    });
    await closing;
    // 닫기가 끝났을 때 그 뒤에 줄 선 삭제도 이미 끝나 있다.
    expect(forgotten).toBe(true);
    await syncing;
    await forgetting;
    await expect(analyzer.forgetMessage('b')).rejects.toThrow('room analyzer closed');
    // 서비스는 닫힌 방이면 저장된 기록에서 지운다.
    await made.s.forgetMessage('g_capdigo', 'b');
    expect((await made.dao.loadMessageRefs('g_capdigo')).map((r) => r.messageId)).not.toContain(
      'b',
    );
  });
});
