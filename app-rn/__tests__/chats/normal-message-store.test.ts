import {
  InMemoryNormalMessageStore,
  messageToRow,
  persistableNormalMessages,
  rowToMessage,
} from '@/features/chats/normal-message-store';

import type { MessageResponse } from '@/api/schemas/messages';

/**
 * Unit tests for the in-memory normal-chat history cache — SQLite/SQLCipher 실장은
 * dev build 통합 테스트 몫이고, 여기서는 규율(upsert 교체, per-room isolation,
 * 사라지는 메시지 제외, 깨진 row drop)을 검증한다.
 */

const ROOM_A = 'r_room_A';
const ROOM_B = 'r_room_B';

function wireMessage(over: Partial<MessageResponse> = {}): MessageResponse {
  return {
    message_id: '42',
    conversation_id: ROOM_A,
    kind: 'text',
    sender_user_id: 'alice',
    sender_display_name: 'Alice',
    text: 'hello',
    view_once: false,
    requires_sender_approval: false,
    block_capture: false,
    block_download: false,
    disappear_mode: 'none',
    created_at: '2026-07-17T10:00:00+00:00',
    ...over,
  } as MessageResponse;
}

describe('InMemoryNormalMessageStore', () => {
  it('upserts messages and loads them back for the same room', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [
      wireMessage({ message_id: 'm1', text: 'first' }),
      wireMessage({ message_id: 'm2', text: 'second' }),
    ]);

    const rows = await store.loadRoom(ROOM_A);
    expect(rows.map((r) => r.message_id)).toEqual(['m1', 'm2']);
    expect(rows[0].text).toBe('first');
    expect(rows[0].sender_user_id).toBe('alice');
  });

  it('same (room, message_id) upsert REPLACES — edit/tombstone 최신 payload 가 이긴다', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [wireMessage({ message_id: 'm1', text: 'original' })]);
    await store.upsertMany(ROOM_A, [
      wireMessage({ message_id: 'm1', text: 'edited', edited_at: '2026-07-17T10:05:00+00:00' }),
    ]);
    const rows = await store.loadRoom(ROOM_A);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe('edited');
    expect(rows[0].edited_at).toBe('2026-07-17T10:05:00+00:00');
  });

  it("isolates rooms — loadRoom returns only that room's messages", async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [wireMessage({ message_id: 'a1' })]);
    await store.upsertMany(ROOM_B, [wireMessage({ message_id: 'b1', conversation_id: ROOM_B })]);
    expect((await store.loadRoom(ROOM_A)).map((r) => r.message_id)).toEqual(['a1']);
    expect((await store.loadRoom(ROOM_B)).map((r) => r.message_id)).toEqual(['b1']);
  });

  it('clearRoom drops only the target room — 방 나가기', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [wireMessage({ message_id: 'a1' })]);
    await store.upsertMany(ROOM_B, [wireMessage({ message_id: 'b1' })]);
    await store.clearRoom(ROOM_A);
    expect(await store.loadRoom(ROOM_A)).toEqual([]);
    expect(await store.loadRoom(ROOM_B)).toHaveLength(1);
  });

  it('replaceRoom drops rows absent from the snapshot — 삭제 메시지 부활 방지', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [
      wireMessage({ message_id: 'kept' }),
      wireMessage({ message_id: 'deleted-on-server' }),
    ]);
    await store.replaceRoom(ROOM_A, [wireMessage({ message_id: 'kept' })]);
    expect((await store.loadRoom(ROOM_A)).map((r) => r.message_id)).toEqual(['kept']);
    // 빈 스냅샷이면 방 캐시가 통째로 비워진다.
    await store.replaceRoom(ROOM_A, []);
    expect(await store.loadRoom(ROOM_A)).toEqual([]);
  });

  it('replaceRoom leaves other rooms untouched', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_B, [wireMessage({ message_id: 'b1' })]);
    await store.replaceRoom(ROOM_A, [wireMessage({ message_id: 'a1' })]);
    expect(await store.loadRoom(ROOM_B)).toHaveLength(1);
  });

  it('insertIfAbsent keeps the existing (richer REST) row — WS 재구성이 정본을 못 덮는다', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [
      wireMessage({ message_id: 'm1', receipt_status: 'read', reply_to_snippet: 'quoted' }),
    ]);
    await store.insertIfAbsent(ROOM_A, [
      wireMessage({ message_id: 'm1', receipt_status: null, reply_to_snippet: null }),
      wireMessage({ message_id: 'm2', text: 'fresh via ws' }),
    ]);
    const rows = await store.loadRoom(ROOM_A);
    expect(rows.find((r) => r.message_id === 'm1')?.receipt_status).toBe('read');
    expect(rows.find((r) => r.message_id === 'm1')?.reply_to_snippet).toBe('quoted');
    expect(rows.find((r) => r.message_id === 'm2')?.text).toBe('fresh via ws');
  });

  it('clearAll wipes across rooms — logout regime', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [wireMessage({ message_id: 'a1' })]);
    await store.upsertMany(ROOM_B, [wireMessage({ message_id: 'b1' })]);
    await store.clearAll();
    expect(await store.loadRoom(ROOM_A)).toEqual([]);
    expect(await store.loadRoom(ROOM_B)).toEqual([]);
  });

  it('drops a corrupt payload row on load instead of blanking the room', async () => {
    const store = new InMemoryNormalMessageStore();
    await store.upsertMany(ROOM_A, [wireMessage({ message_id: 'ok' })]);
    // 저장 이후 파손된 row 를 흉내 — loadRoom 은 해당 row 만 조용히 건너뛴다.
    const internal = store as unknown as {
      rows: { room_id: string; message_id: string; ts: string | null; payload_json: string }[];
    };
    internal.rows.push({ room_id: ROOM_A, message_id: 'broken', ts: null, payload_json: '{no' });
    const rows = await store.loadRoom(ROOM_A);
    expect(rows.map((r) => r.message_id)).toEqual(['ok']);
  });
});

describe('messageToRow / rowToMessage', () => {
  it('round-trips a validated MessageResponse through row form', () => {
    const message = wireMessage({
      message_id: 'm9',
      kind: 'media',
      text: null,
      media_url: '/media/abc',
      mime_type: 'image/jpeg',
      file_size: 4096,
      receipt_status: 'read',
    });
    const back = rowToMessage(messageToRow(ROOM_A, message));
    expect(back).toEqual(message);
  });

  it('returns null for schema-invalid payload (created_at 누락)', () => {
    const row = messageToRow(ROOM_A, wireMessage());
    const invalid = { ...row, payload_json: JSON.stringify({ message_id: 'x' }) };
    expect(rowToMessage(invalid)).toBeNull();
  });

  it('returns null for non-JSON payload', () => {
    const row = messageToRow(ROOM_A, wireMessage());
    expect(rowToMessage({ ...row, payload_json: 'garbage' })).toBeNull();
  });
});

describe('persistableNormalMessages', () => {
  it('사라지는 메시지(disappear_mode != none)는 캐시 대상에서 제외한다', () => {
    const keep = wireMessage({ message_id: 'keep' });
    const vanish = wireMessage({
      message_id: 'vanish',
      disappear_mode: 'after_read',
      expire_after_sec: 5,
    });
    expect(persistableNormalMessages([keep, vanish]).map((m) => m.message_id)).toEqual(['keep']);
  });
});
