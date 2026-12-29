import {
  InMemoryConversationsCacheStore,
  conversationToRow,
  persistableConversations,
  rowToConversation,
} from '@/features/chats/conversations-cache-store';

import type { ConversationSummary } from '@/api/schemas/conversations';

/**
 * Unit tests for the in-memory 채팅 목록 오프라인 캐시 — SQLite/SQLCipher 실장은 dev
 * build 통합 테스트 몫이고, 여기서는 규율(스냅샷 교체, 최근 우선 정렬, 비밀방 제외,
 * 깨진 row drop)을 검증한다.
 */

function summary(over: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    conversation_id: 'c1',
    type: 'direct',
    participant_user_ids: [],
    unread_count: 0,
    ...over,
  } as ConversationSummary;
}

describe('InMemoryConversationsCacheStore', () => {
  it('replaceAll then loadAll round-trips summaries', async () => {
    const store = new InMemoryConversationsCacheStore();
    await store.replaceAll([
      summary({
        conversation_id: 'c1',
        title: 'Alice',
        last_message_at: '2026-07-20T10:00:00+00:00',
      }),
      summary({
        conversation_id: 'c2',
        title: 'Bob',
        last_message_at: '2026-07-21T10:00:00+00:00',
      }),
    ]);
    const loaded = await store.loadAll();
    // 최근(last_message_at DESC) 우선 — c2 가 앞.
    expect(loaded.map((s) => s.conversation_id)).toEqual(['c2', 'c1']);
    expect(loaded[0].title).toBe('Bob');
  });

  it('sorts null last_message_at to the end', async () => {
    const store = new InMemoryConversationsCacheStore();
    await store.replaceAll([
      summary({ conversation_id: 'no-ts', last_message_at: null }),
      summary({ conversation_id: 'has-ts', last_message_at: '2026-07-21T10:00:00+00:00' }),
    ]);
    expect((await store.loadAll()).map((s) => s.conversation_id)).toEqual(['has-ts', 'no-ts']);
  });

  it('replaceAll drops rows absent from the snapshot — 서버에서 사라진 방 부활 방지', async () => {
    const store = new InMemoryConversationsCacheStore();
    await store.replaceAll([summary({ conversation_id: 'a' }), summary({ conversation_id: 'b' })]);
    await store.replaceAll([summary({ conversation_id: 'a' })]);
    expect((await store.loadAll()).map((s) => s.conversation_id)).toEqual(['a']);
    // 빈 스냅샷이면 캐시가 통째로 비워진다.
    await store.replaceAll([]);
    expect(await store.loadAll()).toEqual([]);
  });

  it('clearAll wipes the cache — logout regime', async () => {
    const store = new InMemoryConversationsCacheStore();
    await store.replaceAll([summary({ conversation_id: 'a' })]);
    await store.clearAll();
    expect(await store.loadAll()).toEqual([]);
  });

  it('drops a corrupt payload row on load instead of blanking the list', async () => {
    const store = new InMemoryConversationsCacheStore();
    await store.replaceAll([summary({ conversation_id: 'ok' })]);
    const internal = store as unknown as {
      rows: {
        conversation_id: string;
        type: string;
        last_message_at: string | null;
        payload_json: string;
      }[];
    };
    internal.rows.push({
      conversation_id: 'broken',
      type: 'direct',
      last_message_at: null,
      payload_json: '{no',
    });
    expect((await store.loadAll()).map((s) => s.conversation_id)).toEqual(['ok']);
  });
});

describe('persistableConversations', () => {
  it('비밀·비밀단체 방(secret / secret_group)은 디스크 캐시에서 제외한다', () => {
    const kept = persistableConversations([
      summary({ conversation_id: 'direct', type: 'direct' }),
      summary({ conversation_id: 'group', type: 'group' }),
      summary({ conversation_id: 'secret', type: 'secret' }),
      summary({ conversation_id: 'sgroup', type: 'secret_group' }),
      summary({ conversation_id: 'SECRET-UPPER', type: 'SECRET' }),
    ]);
    expect(kept.map((s) => s.conversation_id)).toEqual(['direct', 'group']);
  });
});

describe('conversationToRow / rowToConversation', () => {
  it('round-trips a validated ConversationSummary through row form', () => {
    const s = summary({
      conversation_id: 'c9',
      title: 'Room',
      last_message_at: '2026-07-20T10:00:00+00:00',
    });
    expect(rowToConversation(conversationToRow(s))).toEqual(s);
  });

  it('returns null for schema-invalid payload (conversation_id 누락)', () => {
    const row = conversationToRow(summary());
    expect(
      rowToConversation({ ...row, payload_json: JSON.stringify({ type: 'direct' }) }),
    ).toBeNull();
  });

  it('returns null for non-JSON payload', () => {
    const row = conversationToRow(summary());
    expect(rowToConversation({ ...row, payload_json: 'garbage' })).toBeNull();
  });
});
