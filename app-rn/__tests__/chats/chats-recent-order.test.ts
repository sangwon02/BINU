import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import {
  rowActivityAt,
  sortChatRowsByRecent,
  sortChatRowsWithPins,
} from '@/features/chats/chats-selectors';

/**
 * 목록은 **마지막으로 주고받은 시각** 순이어야 한다.
 *
 * 예전엔 서버 `last_message_at` 만 봤다. 그런데 E2EE 전송 경로(`POST /messages/send`)
 * 는 봉투를 중계만 하고 방의 `last_message_ts` 를 갱신하지 않는다(비밀 단톡만 정렬
 * 목적으로 따로 갱신). 그래서 방금 보낸/받은 메시지가 순서에 반영되지 않고 오래된
 * 방이 계속 위에 남았다. 이제 로컬 기록이 있으면 그 값을 함께 본다.
 */

function row(over: Partial<ChatRow> & { id: string }): ChatRow {
  const base = {
    title: over.id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

const NONE = () => null;

describe('sortChatRowsByRecent — 로컬 활동 시각 반영', () => {
  it('로컬 기록이 서버 값보다 최신이면 그 방이 위로 올라온다', () => {
    const stale = row({ id: 'A', lastMessageAt: '2026-08-01T00:00:00Z', peerUsername: 'bob' });
    const newer = row({ id: 'B', lastMessageAt: '2026-08-02T00:00:00Z', peerUsername: 'carol' });
    // A 방에서 방금 주고받았지만 서버 값은 그대로인 상황.
    const local = (r: ChatRow) => (r.id === 'A' ? Date.parse('2026-08-03T00:00:00Z') : null);

    expect(sortChatRowsByRecent([stale, newer], local).map((r) => r.id)).toEqual(['A', 'B']);
    // 로컬을 안 보던 옛 동작에서는 B 가 위였다 — 이게 사용자가 겪던 순서다.
    expect(sortChatRowsByRecent([stale, newer], NONE).map((r) => r.id)).toEqual(['B', 'A']);
  });

  it('보낸 쪽·받은 쪽을 가리지 않는다 — 저장된 마지막 시각 하나만 본다', () => {
    const a = row({ id: 'A' });
    const b = row({ id: 'B' });
    const local = (r: ChatRow) => (r.id === 'B' ? 2000 : 1000);
    expect(sortChatRowsByRecent([a, b], local).map((r) => r.id)).toEqual(['B', 'A']);
  });

  it('서버 값이 더 최신이면 그쪽을 쓴다 (둘 중 큰 값)', () => {
    const r = row({ id: 'A', lastMessageAt: '2026-08-05T00:00:00Z' });
    expect(rowActivityAt(r, () => 1)).toBe(Date.parse('2026-08-05T00:00:00Z'));
  });

  it('양쪽 다 없으면 맨 아래로 간다', () => {
    const known = row({ id: 'A', lastMessageAt: '2026-08-01T00:00:00Z' });
    const unknown = row({ id: 'B' });
    expect(rowActivityAt(unknown, NONE)).toBe(Number.NEGATIVE_INFINITY);
    expect(sortChatRowsByRecent([unknown, known], NONE).map((r) => r.id)).toEqual(['A', 'B']);
  });

  it('깨진 서버 타임스탬프는 무시하고 로컬 값을 쓴다', () => {
    const r = row({ id: 'A', lastMessageAt: 'not-a-date' });
    expect(rowActivityAt(r, () => 1234)).toBe(1234);
  });
});

describe('sortChatRowsWithPins — 고정은 그대로 위', () => {
  it('고정 방은 로컬 활동과 무관하게 항상 위에 남는다', () => {
    const pinnedOld = row({ id: 'P' });
    const busy = row({ id: 'B' });
    const local = (r: ChatRow) => (r.id === 'B' ? 9999 : 1);

    // 고정 키는 rowKey 축(`종류:id`) — bare id 는 일반/비밀 1:1 이 공유해 오염된다.
    const out = sortChatRowsWithPins([pinnedOld, busy], { 'normal:P': 1 }, local);
    expect(out.map((r) => r.id)).toEqual(['P', 'B']);
  });

  it('고정이 아닌 방들 사이에서는 로컬 활동 순으로 정렬된다', () => {
    const p = row({ id: 'P' });
    const a = row({ id: 'A' });
    const b = row({ id: 'B' });
    const local = (r: ChatRow) => (r.id === 'A' ? 5000 : r.id === 'B' ? 9000 : 0);

    const out = sortChatRowsWithPins([p, a, b], { 'normal:P': 1 }, local);
    expect(out.map((r) => r.id)).toEqual(['P', 'B', 'A']);
  });
});
