import { messageResponseSchema, type MessageResponse } from '@/api/schemas/messages';
import type { ChatMessage } from '@/features/chats/chat-room-model';
import {
  isRoomKeyProvisioner,
  mergeMediaHistory,
  normalPeer,
} from '@/features/chats/normal-e2e-model';

/** 최소 서버 미디어 응답 — 스키마 default 를 채워 유효한 MessageResponse 를 만든다. */
function mediaResponse(id: string, sender: string, ts: string): MessageResponse {
  return messageResponseSchema.parse({
    message_id: id,
    conversation_id: 'room-1',
    kind: 'media',
    sender_user_id: sender,
    media_url: `https://cdn/${id}.jpg`,
    mime_type: 'image/jpeg',
    created_at: ts,
  });
}

function textResponse(id: string, sender: string, ts: string): MessageResponse {
  return messageResponseSchema.parse({
    message_id: id,
    conversation_id: 'room-1',
    kind: 'text',
    sender_user_id: sender,
    text: 'server plaintext — must NOT leak into the E2E render',
    created_at: ts,
  });
}

function textMessage(id: string, ts: string): ChatMessage {
  return {
    id,
    senderUserId: 'alice',
    senderLabel: 'Alice',
    body: 'decrypted',
    ts,
    isMine: true,
    pending: false,
    createdAtMillis: Date.parse(ts),
  };
}

describe('normalPeer', () => {
  it('picks the participant that is not me (case-insensitive)', () => {
    expect(normalPeer(['alice', 'bob'], 'alice')).toBe('bob');
    expect(normalPeer(['Alice', 'Bob'], 'bob')).toBe('Alice');
  });

  it('returns null for a self-only or empty participant list', () => {
    expect(normalPeer(['alice'], 'alice')).toBeNull();
    expect(normalPeer([], 'alice')).toBeNull();
  });
});

describe('isRoomKeyProvisioner', () => {
  it('is deterministic and complementary between the two peers', () => {
    // 사전순 작은 쪽만 provisioner — 정확히 한 쪽만 true (race-free).
    expect(isRoomKeyProvisioner('alice', 'bob')).toBe(true);
    expect(isRoomKeyProvisioner('bob', 'alice')).toBe(false);
  });

  it('ignores case when ordering usernames', () => {
    expect(isRoomKeyProvisioner('Alice', 'bob')).toBe(true);
    expect(isRoomKeyProvisioner('BOB', 'alice')).toBe(false);
  });
});

describe('mergeMediaHistory', () => {
  const me = 'alice';

  it('keeps only server media and never server text plaintext', () => {
    const text: ChatMessage[] = [textMessage('t1', '2026-07-22T10:00:00Z')];
    const history = [
      textResponse('s1', 'bob', '2026-07-22T10:00:30Z'), // dropped — text comes from E2E frames only
      mediaResponse('m1', 'bob', '2026-07-22T10:01:00Z'),
    ];
    const merged = mergeMediaHistory(text, history, me);
    const ids = merged.map((m) => m.id);
    expect(ids).toContain('t1');
    expect(ids).toContain('m1');
    expect(ids).not.toContain('s1');
    // no rendered body ever carries the server plaintext
    expect(merged.some((m) => m.body.includes('must NOT leak'))).toBe(false);
  });

  it('interleaves media and text by timestamp', () => {
    const text: ChatMessage[] = [
      textMessage('t1', '2026-07-22T10:00:00Z'),
      textMessage('t2', '2026-07-22T10:02:00Z'),
    ];
    const history = [mediaResponse('m1', 'bob', '2026-07-22T10:01:00Z')];
    const merged = mergeMediaHistory(text, history, me);
    expect(merged.map((m) => m.id)).toEqual(['t1', 'm1', 't2']);
  });
});
