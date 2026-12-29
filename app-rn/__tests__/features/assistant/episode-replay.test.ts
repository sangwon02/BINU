import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import VERSION from '@/features/assistant/contract/contract-version.json';
import type { App1Emission, ChatMsg } from '@/features/assistant/executor/apply-plan';
import { RoomMemory, type RoomMemoryJSON } from '@/features/assistant/memory/room-memory';
import { RULES, RuleEngine } from '@/features/assistant/rules/rule-engine';
import {
  renderStudentV2,
  trimLines,
  type EpisodeLine,
  type EpisodeRecord,
} from '@/features/assistant/session/episode';
import {
  EpisodeRoomSession,
  applyEp,
  type EpisodeAfter,
  type EpisodeInfo,
} from '@/features/assistant/session/episode-session';

/**
 * 에피소드 형식 골든 — 학습 쪽 Python(`agent/session.py` EpisodeSession)이 같은 합성 대화에서 낸 값과 바이트까지
 * 같은지(`scripts/assistant-episode-golden.py` 가 만든 픽스처). 모델 입력(머리 · 줄 · 꼬리), 판정 적용(실행기 2판),
 * 열기 · 닫기, 에피소드 기록, 대화 끝 기억을 본다. 판정은 픽스처에 적힌 고정 판정이다.
 *
 * 규칙 엔진은 정규식 `d` 플래그가 있는 길과 없는 길(Hermes) 둘 다 돌린다.
 */

interface GoldenMessage {
  id: number;
  sender: 'me' | 'peer';
  text: string;
  ts: string | null;
}

interface GoldenJudge {
  target_id: number;
  route: string;
  parts: [string, string, string];
  episode: EpisodeInfo;
  mem_before: RoomMemoryJSON;
  label: unknown;
  app1: App1Emission[];
  rejects: string[];
  close: string | null;
  episode_after: EpisodeAfter;
}

interface GoldenConv {
  conv_id: string;
  note: string;
  speakers: number | null;
  messages: GoldenMessage[];
  labels: Record<string, unknown>;
  default: unknown;
  tags: Record<string, [string, string, string][]>;
  judges: GoldenJudge[];
  episodes: EpisodeRecord[];
  mem_final: RoomMemoryJSON;
}

interface Golden {
  rules: string;
  sources: Record<string, string>;
  convs: GoldenConv[];
  trim: { lines: [number, string][]; keep: number[]; soft: number[]; out: number[] }[];
  render: {
    room: string;
    lines: string[];
    plan: string;
    target: [number, string, string];
    cand: string;
    parts: [string, string, string];
  }[];
  apply_ep: {
    mem: RoomMemoryJSON;
    label: unknown;
    info: EpisodeInfo;
    msgs: { id: number; mid: number; sender: 'me' | 'peer'; text: string }[];
    target_id: number;
    ts: null;
    outputs: App1Emission[];
    rejects: string[];
    reason: string | null;
    after: Omit<EpisodeAfter, 'ep_id'>;
    mem_after: RoomMemoryJSON;
  }[];
}

// 큰 픽스처라 JSON import 대신 읽는다 — tsc 가 거대한 리터럴 타입을 추론하지 않게.
const GOLDEN = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'episode.golden.json'), 'utf8'),
) as Golden;

const toChat = (m: GoldenMessage): ChatMsg => ({
  id: m.id,
  sender: m.sender,
  text: m.text,
  ts: m.ts === null ? null : Date.parse(m.ts),
});

/** 글자 비교(`toBe`)를 따로 하는 입력 조각과 넣은 판정을 뺀 나머지. */
function comparable(j: Omit<GoldenJudge, 'label'>) {
  return {
    target_id: j.target_id,
    route: j.route,
    episode: j.episode,
    mem_before: j.mem_before,
    app1: j.app1,
    rejects: j.rejects,
    close: j.close,
    episode_after: j.episode_after,
  };
}

interface Replayed {
  judges: Omit<GoldenJudge, 'label'>[];
  inputs: string[];
  session: EpisodeRoomSession;
}

function replayConv(conv: GoldenConv, engine: RuleEngine): Replayed {
  const msgs = conv.messages.map(toChat);
  const session = new EpisodeRoomSession({ engine, group: (conv.speakers ?? 2) > 2 });
  const judges: Omit<GoldenJudge, 'label'>[] = [];
  const inputs: string[] = [];
  let truncated = false;
  for (let i = 0; i < msgs.length; i += 1) {
    const msg = msgs[i];
    const begun = session.begin(msg, msgs.slice(Math.max(0, i - 2), i));
    if (!begun.episode) {
      session.commit(begun);
      continue;
    }
    const label = conv.labels[String(msg.id)] ?? conv.default;
    if (label === null || label === undefined) {
      session.truncate();
      truncated = true;
      break;
    }
    const parts = begun.parts!;
    inputs.push(begun.input!);
    const memBefore = session.memory.toJSON();
    const c = session.commit(begun, label);
    judges.push({
      target_id: msg.id,
      route: begun.route!,
      parts: [parts.head, parts.body, parts.tail],
      episode: begun.episode,
      mem_before: memBefore,
      app1: c.outputs,
      rejects: c.rejects,
      close: c.close,
      episode_after: c.episodeAfter!,
    });
  }
  if (!truncated) session.finish();
  return { judges, inputs, session };
}

describe('에피소드 골든 픽스처', () => {
  it('앱 계약과 같은 Python 에서 만들었다', () => {
    expect(GOLDEN.rules).toBe(RULES.version);
    const sources = VERSION.sources as Record<string, string>;
    for (const [file, hash] of Object.entries(GOLDEN.sources)) expect(sources[file]).toBe(hash);
  });

  it('요구한 장면을 모두 담는다', () => {
    const closes = new Set(GOLDEN.convs.flatMap((c) => c.episodes.map((e) => e.close)));
    for (const close of [
      'settled',
      'cancelled',
      'false_open',
      'replaced',
      'lapsed_gap',
      'lapsed_idle',
      'lapsed_max',
      'conv_end',
      'truncated',
    ])
      expect(closes).toContain(close);
    const routes = new Set(GOLDEN.convs.flatMap((c) => c.judges.map((j) => j.route)));
    for (const route of ['ep.open', 'sched.open', 'sched.agreed', 'travel.ask', 'travel.place'])
      expect(routes).toContain(route);
    const intents = new Set(
      GOLDEN.convs.flatMap((c) =>
        c.judges.flatMap((j) =>
          ((j.label as { t?: { in?: string }[] } | null)?.t ?? []).map((t) => t.in),
        ),
      ),
    );
    for (const intent of ['propose', 'confirm', 'reschedule', 'cancel'])
      expect(intents).toContain(intent);
  });
});

describe.each([
  ['d 플래그', () => new RuleEngine()],
  ['d 플래그 없음(Hermes)', () => new RuleEngine(undefined, { useIndices: false })],
])('에피소드 재생 — %s', (_name, makeEngine) => {
  const engine = makeEngine();

  describe.each(GOLDEN.convs.map((c) => [c.conv_id, c] as const))('%s', (_id, conv) => {
    it('태그(종류 · 규칙 · 글자)가 같다', () => {
      for (const m of conv.messages) {
        const got = engine.tag(m.text).map((t) => [t.kind, t.ruleId, m.text.slice(t.start, t.end)]);
        expect(got).toEqual(conv.tags[String(m.id)]);
      }
    });

    it('판정 지점 · 입력(바이트) · 적용 · 닫힘 · 기록 · 기억이 같다', () => {
      const { judges, inputs, session } = replayConv(conv, engine);
      expect(judges.map((j) => j.target_id)).toEqual(conv.judges.map((j) => j.target_id));
      judges.forEach((got, i) => {
        const want = conv.judges[i];
        const [head, body, tail] = want.parts;
        expect(inputs[i]).toBe(head + body + tail);
        expect(got.parts[0]).toBe(head);
        expect(got.parts[1]).toBe(body);
        expect(got.parts[2]).toBe(tail);
        expect(comparable(got)).toEqual(comparable(want));
      });
      expect(session.log).toEqual(conv.episodes);
      expect(session.memory.toJSON()).toEqual(conv.mem_final);
    });
  });
});

describe('trimLines (학습 쪽 trim)', () => {
  it.each(GOLDEN.trim.map((c, i) => [i, c] as const))('#%s', (_i, c) => {
    expect(trimLines(c.lines, new Set(c.keep), new Set(c.soft))).toEqual(c.out);
  });
});

describe('renderStudentV2 (학습 쪽 render_student_v2)', () => {
  it.each(GOLDEN.render.map((c, i) => [i, c] as const))('#%s', (_i, c) => {
    const [k, sender, text] = c.target;
    const got = renderStudentV2(c.room, c.lines, c.plan, { k, sender, text }, c.cand);
    expect(got.head).toBe(c.parts[0]);
    expect(got.body).toBe(c.parts[1]);
    expect(got.tail).toBe(c.parts[2]);
  });
});

describe('applyEp (학습 쪽 apply_ep — 근거 범위 · 닫힘)', () => {
  it.each(GOLDEN.apply_ep.map((c, i) => [i, c] as const))('#%s', (_i, c) => {
    const mem = RoomMemory.fromJSON(c.mem);
    const lines: EpisodeLine[] = c.msgs.map((m) => ({
      k: m.id,
      mid: m.mid,
      sender: m.sender,
      text: m.text,
      content: false,
    }));
    const got = applyEp(mem, c.label, c.info, lines, c.target_id, c.ts);
    expect(got.outputs).toEqual(c.outputs);
    expect(got.rejects).toEqual(c.rejects);
    expect(got.reason).toBe(c.reason);
    expect(got.after).toEqual(c.after);
    expect(mem.toJSON()).toEqual(c.mem_after);
  });
});
