import type { ChatMsg } from '@/features/assistant/executor/apply-plan';
import { RoomSession, replay } from '@/features/assistant/session/room-session';

import CONVERSATIONS from './fixtures/conversations.json';
import GOLDEN from './fixtures/replay.golden.json';

/**
 * 골든 재생 — 같은 대화 · 같은 판정을 학습 쪽 Python 과 앱 TS 로 돌려 메시지마다 결과가 글자까지 같은지 본다.
 *
 * 비교하는 것: 라우터 경로, Agent 입력 문자열(학습 데이터 입력과 같아야 한다), 버린 사유, 이동 연계 출력,
 * 적용 뒤 방별 기억. 골든은 `py scripts/assistant-golden.py` 로 다시 만든다.
 */

interface Conversation {
  conv_id: string;
  messages: { id: number; sender: 'me' | 'peer'; text: string; ts: string | null }[];
  labels?: Record<string, unknown>;
}

interface GoldenRow {
  id: number;
  route: string | null;
  input: string | null;
  label: unknown;
  app1: unknown[];
  rejects: string[];
  mem: unknown;
}

const golden = GOLDEN as Record<string, GoldenRow[]>;

describe.each((CONVERSATIONS as Conversation[]).map((c) => [c.conv_id, c]))(
  'replay %s',
  (convId, conv) => {
    const messages: ChatMsg[] = conv.messages.map((m) => ({
      id: m.id,
      sender: m.sender,
      text: m.text,
      ts: m.ts ? Date.parse(m.ts) : null,
    }));
    const judge = (id: number) => conv.labels?.[String(id)] ?? { i: 0, r: 'casual_chat' };

    // begin/commit 을 직접 돌려 메시지마다 적용 뒤 기억을 찍는다.
    const session = new RoomSession();
    const rows = messages.map((msg, i) => {
      const begun = session.begin(msg, messages.slice(Math.max(0, i - 2), i));
      const committed = session.commit(begun, begun.route ? judge(msg.id) : undefined);
      return { ...committed, mem: session.memory.toJSON() };
    });
    const expected = golden[convId];

    it('메시지 수가 같다', () => {
      expect(rows).toHaveLength(expected.length);
    });

    it.each(expected.map((g, i) => [g.id, i]))('m%s', (_id, i) => {
      const got = rows[i];
      const want = expected[i];
      expect(got.route).toBe(want.route);
      expect(got.input).toBe(want.input);
      expect(got.rejects).toEqual(want.rejects);
      expect(got.outputs).toEqual(want.app1);
      expect(got.label ?? null).toEqual(want.label);
      expect(got.mem).toEqual(want.mem);
    });

    it('replay() 도 같은 결과를 낸다', () => {
      const viaReplay = replay(messages, (begun) => judge(begun.msg.id));
      expect(viaReplay.map((r) => [r.route, r.input, r.rejects])).toEqual(
        rows.map((r) => [r.route, r.input, r.rejects]),
      );
    });
  },
);
