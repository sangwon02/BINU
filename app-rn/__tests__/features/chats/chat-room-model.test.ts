import {
  applyReceiptOverrides,
  applyUnreadReaders,
  dropExpiredMessages,
  expiredMineServerIds,
  formatClockTime,
  formatMessageTime,
  hasActiveTimers,
  isDocumentMime,
  isMine,
  makeOptimisticMessage,
  mapMessageResponse,
  mapWsMessageEvent,
  mergeReceiptOverride,
  mergeReceiptStatus,
  mergeUnreadReader,
  parseTimestampMillis,
  receiptRank,
  reconcileOptimistic,
  removeMessage,
  resolveExpiresAtMillis,
  shouldHideRevealText,
  sortMessages,
  upsertMessage,
  wsMessageBelongsToRoom,
  wsMessageToResponse,
  type ChatMessage,
  type ReceiptOverrides,
} from '@/features/chats/chat-room-model';

import { messageResponseSchema, type MessageResponse } from '@/api/schemas/messages';

const ROOM = 'r_1a2b3c4d';

function serverMessage(over: Partial<MessageResponse> = {}): MessageResponse {
  return {
    message_id: '42',
    conversation_id: ROOM,
    kind: 'text',
    sender_user_id: 'alice',
    sender_display_name: 'Alice',
    text: 'hello',
    view_once: false,
    requires_sender_approval: false,
    block_capture: false,
    block_download: false,
    disappear_mode: 'none',
    created_at: '2026-06-24T10:00:00+00:00',
    ...over,
  } as MessageResponse;
}

describe('isDocumentMime (이슈 #16)', () => {
  it('matches HWP/Word, not images', () => {
    expect(isDocumentMime('application/x-hwp')).toBe(true);
    expect(isDocumentMime('application/vnd.hancom.hwpx')).toBe(true);
    expect(isDocumentMime('application/msword')).toBe(true);
    expect(isDocumentMime('image/jpeg')).toBe(false);
    expect(isDocumentMime(undefined)).toBe(false);
  });
});

describe('mapMessageResponse — document preview (이슈 #16)', () => {
  it('parses a ready descriptor into previewStatus + previewPages, body "(문서)"', () => {
    const msg = mapMessageResponse(
      serverMessage({
        kind: 'media',
        text: null,
        media_url: '/media/doc',
        mime_type: 'application/x-hwp',
        thumbnail_url: '{"status":"ready","pages":["/media/p1","/media/p2"]}',
      }),
      'bob',
    );
    expect(msg.previewStatus).toBe('ready');
    expect(msg.previewPages).toEqual(['/media/p1', '/media/p2']);
    expect(msg.body).toBe('(Document)');
  });

  it('pending descriptor has no pages', () => {
    const msg = mapMessageResponse(
      serverMessage({
        kind: 'media',
        text: null,
        media_url: '/media/doc',
        mime_type: 'application/msword',
        thumbnail_url: '{"status":"pending"}',
      }),
      'bob',
    );
    expect(msg.previewStatus).toBe('pending');
    expect(msg.previewPages).toBeUndefined();
  });

  it('non-document media carries no preview fields', () => {
    const msg = mapMessageResponse(
      serverMessage({
        kind: 'media',
        text: null,
        media_url: '/media/img',
        mime_type: 'image/jpeg',
        thumbnail_url: null,
      }),
      'bob',
    );
    expect(msg.previewStatus).toBeUndefined();
    expect(msg.previewPages).toBeUndefined();
  });
});

describe('mapMessageResponse — server media (이슈 #10)', () => {
  it('maps kind="media" + media_url to a normal media bubble with a preview label', () => {
    const msg = mapMessageResponse(
      serverMessage({
        kind: 'media',
        text: null,
        media_url: '/media/abc',
        mime_type: 'image/jpeg',
        file_size: 4096,
      }),
      'bob',
    );
    expect(msg.kind).toBe('media');
    expect(msg.mediaUrl).toBe('/media/abc');
    expect(msg.mimeType).toBe('image/jpeg');
    expect(msg.fileSize).toBe(4096);
    expect(msg.body).toBe('(Photo)');
    // The secret-media marker is NOT used for server media.
    expect(msg.media).toBeUndefined();
  });

  it('leaves a plain text message free of media fields', () => {
    const msg = mapMessageResponse(serverMessage({ text: 'hi' }), 'bob');
    expect(msg.mediaUrl).toBeUndefined();
    expect(msg.body).toBe('hi');
  });

  it('uses a file label for a pdf media message', () => {
    const msg = mapMessageResponse(
      serverMessage({
        kind: 'media',
        text: null,
        media_url: '/media/p',
        mime_type: 'application/pdf',
      }),
      'bob',
    );
    expect(msg.body).toBe('(File)');
  });
});

describe('isMine', () => {
  it('matches the current user case-insensitively', () => {
    expect(isMine('alice', 'Alice')).toBe(true);
    expect(isMine('Alice', 'alice')).toBe(true);
    expect(isMine('alice', 'bob')).toBe(false);
  });

  it('is false for an empty / unknown current user', () => {
    expect(isMine('alice', '')).toBe(false);
    expect(isMine('', 'alice')).toBe(false);
  });
});

describe('mapMessageResponse — read receipt', () => {
  it('carries receipt_status through to the ChatMessage', () => {
    const m = mapMessageResponse(
      serverMessage({ receipt_status: 'read' } as Partial<MessageResponse>),
      'bob',
    );
    expect(m.receiptStatus).toBe('read');
  });

  it('leaves receiptStatus undefined when the server omits it', () => {
    const m = mapMessageResponse(serverMessage(), 'bob');
    expect(m.receiptStatus).toBeUndefined();
  });
});

describe('mapMessageResponse', () => {
  it('maps the wire fields to a ChatMessage', () => {
    const m = mapMessageResponse(serverMessage(), 'bob');
    expect(m).toMatchObject({
      id: '42',
      senderUserId: 'alice',
      senderLabel: 'Alice',
      body: 'hello',
      ts: '2026-06-24T10:00:00+00:00',
      isMine: false,
      pending: false,
    });
  });

  it('falls back to sender_user_id for the label and plaintext_body for the text', () => {
    const m = mapMessageResponse(
      serverMessage({ sender_display_name: null, text: null, plaintext_body: 'pt' }),
      'alice',
    );
    expect(m.senderLabel).toBe('alice');
    expect(m.body).toBe('pt');
    expect(m.isMine).toBe(true);
  });
});

describe('mapWsMessageEvent', () => {
  it('maps a normal-room message frame', () => {
    const m = mapWsMessageEvent(
      {
        type: 'message',
        message_id: 7,
        from: 'alice',
        from_nickname: 'Alice',
        text: 'yo',
        ts: '2026-06-24T10:05:00+00:00',
      },
      'bob',
    );
    expect(m).toMatchObject({ id: '7', senderUserId: 'alice', body: 'yo', isMine: false });
  });

  it('uses local_id when message_id is absent, and returns null when both are', () => {
    expect(mapWsMessageEvent({ type: 'message', local_id: 'lid', from: 'a' }, 'b')?.id).toBe('lid');
    expect(mapWsMessageEvent({ type: 'message', from: 'a' }, 'b')).toBeNull();
  });
});

describe('wsMessageToResponse — 로컬 히스토리 캐시용 WS→REST 변환', () => {
  it('maps a server-confirmed frame to a schema-valid MessageResponse', () => {
    const wire = wsMessageToResponse(
      {
        type: 'message',
        message_id: 7,
        from: 'alice',
        from_nickname: 'Alice',
        text: 'yo',
        ts: '2026-06-24T10:05:00+00:00',
        media_url: '/media/abc',
        mime_type: 'image/jpeg',
        kind: 'media',
      },
      ROOM,
    );
    expect(wire).not.toBeNull();
    // 캐시 로드가 재검증하는 스키마를 실제로 통과해야 한다.
    expect(messageResponseSchema.safeParse(wire).success).toBe(true);
    expect(wire).toMatchObject({
      message_id: '7',
      conversation_id: ROOM,
      sender_user_id: 'alice',
      sender_display_name: 'Alice',
      kind: 'media',
      media_url: '/media/abc',
      created_at: '2026-06-24T10:05:00+00:00',
    });
  });

  it('carries disappear fields so the cache filter can exclude them', () => {
    const wire = wsMessageToResponse(
      {
        type: 'message',
        message_id: 8,
        from: 'alice',
        text: 'vanishing',
        ts: '2026-06-24T10:05:00+00:00',
        disappear_mode: 'after_read',
        expire_after_sec: 5,
      },
      ROOM,
    );
    expect(wire?.disappear_mode).toBe('after_read');
    expect(wire?.expire_after_sec).toBe(5);
  });

  it('returns null for server-unconfirmed frames (message_id/from/ts 누락)', () => {
    const base = { type: 'message' as const, from: 'a', ts: '2026-06-24T10:05:00+00:00' };
    expect(wsMessageToResponse({ ...base, local_id: 'lid' }, ROOM)).toBeNull();
    expect(wsMessageToResponse({ type: 'message', message_id: 1, ts: base.ts }, ROOM)).toBeNull();
    expect(wsMessageToResponse({ type: 'message', message_id: 1, from: 'a' }, ROOM)).toBeNull();
  });
});

describe('wsMessageBelongsToRoom', () => {
  it('matches on conversation_id / room_id / room', () => {
    expect(wsMessageBelongsToRoom({ type: 'message', conversation_id: ROOM }, ROOM)).toBe(true);
    expect(wsMessageBelongsToRoom({ type: 'message', room_id: ROOM }, ROOM)).toBe(true);
    expect(wsMessageBelongsToRoom({ type: 'message', room: ROOM }, ROOM)).toBe(true);
    expect(wsMessageBelongsToRoom({ type: 'message', conversation_id: 'other' }, ROOM)).toBe(false);
  });
});

describe('makeOptimisticMessage', () => {
  it('creates a pending, mine, locally-ided placeholder', () => {
    const m = makeOptimisticMessage({
      conversationId: ROOM,
      body: 'draft',
      currentUserId: 'alice',
      currentLabel: 'Alice',
      nowMillis: 1_700_000_000_000,
    });
    expect(m.id).toBe('local-r_1a2b3c4d-1700000000000');
    expect(m).toMatchObject({ isMine: true, pending: true, ts: null, body: 'draft' });
    expect(m.createdAtMillis).toBe(1_700_000_000_000);
  });
});

describe('sortMessages', () => {
  it('orders ascending by timestamp, optimistic (null ts) last', () => {
    const a = mapMessageResponse(
      serverMessage({ message_id: '1', created_at: '2026-06-24T10:00:00+00:00' }),
      'x',
    );
    const b = mapMessageResponse(
      serverMessage({ message_id: '2', created_at: '2026-06-24T09:00:00+00:00' }),
      'x',
    );
    const opt = makeOptimisticMessage({
      conversationId: ROOM,
      body: 'new',
      currentUserId: 'alice',
      currentLabel: 'Alice',
      nowMillis: Date.parse('2026-06-24T12:00:00+00:00'),
    });
    const sorted = sortMessages([a, opt, b]);
    expect(sorted.map((m) => m.id)).toEqual(['2', '1', opt.id]);
  });
});

describe('upsertMessage', () => {
  const base = mapMessageResponse(serverMessage({ message_id: '1' }), 'me');

  it('appends a genuinely new message', () => {
    const next = upsertMessage(
      [base],
      mapMessageResponse(
        serverMessage({ message_id: '2', text: 'second', created_at: '2026-06-24T11:00:00+00:00' }),
        'me',
      ),
    );
    expect(next).toHaveLength(2);
  });

  it('replaces an existing message with the same id (idempotent WS re-delivery)', () => {
    const updated = mapMessageResponse(serverMessage({ message_id: '1', text: 'edited' }), 'me');
    const next = upsertMessage([base], updated);
    expect(next).toHaveLength(1);
    expect(next[0].body).toBe('edited');
  });

  it("skips a duplicate of someone else's message matched by sender+body+ts", () => {
    const dup: ChatMessage = { ...base, id: '999' };
    const next = upsertMessage([base], dup);
    expect(next).toHaveLength(1);
  });
});

describe('reconcileOptimistic', () => {
  it('replaces the optimistic placeholder with the server message', () => {
    const opt = makeOptimisticMessage({
      conversationId: ROOM,
      body: 'hi',
      currentUserId: 'alice',
      currentLabel: 'Alice',
      nowMillis: 1,
    });
    const server = mapMessageResponse(
      serverMessage({ message_id: '50', sender_user_id: 'alice', text: 'hi' }),
      'alice',
    );
    const next = reconcileOptimistic([opt], opt.id, server);
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe('50');
    expect(next[0].pending).toBe(false);
  });

  it('upserts the server message when no placeholder is found', () => {
    const server = mapMessageResponse(serverMessage({ message_id: '50' }), 'alice');
    expect(reconcileOptimistic([], 'missing', server)).toHaveLength(1);
  });
});

describe('removeMessage', () => {
  it('drops a message by id (send-failure rollback)', () => {
    const base = mapMessageResponse(serverMessage({ message_id: '1' }), 'me');
    expect(removeMessage([base], '1')).toHaveLength(0);
  });
});

describe('timestamp helpers', () => {
  it('parseTimestampMillis returns millis or null', () => {
    expect(parseTimestampMillis('2026-06-24T10:00:00+00:00')).toBe(
      Date.parse('2026-06-24T10:00:00+00:00'),
    );
    expect(parseTimestampMillis('nonsense')).toBeNull();
    expect(parseTimestampMillis(null)).toBeNull();
  });

  it('formatClockTime renders 12-hour clock labels', () => {
    expect(formatClockTime(13, 5)).toBe('1:05 PM');
    expect(formatClockTime(0, 30)).toBe('12:30 AM');
    expect(formatClockTime(12, 0)).toBe('12:00 PM');
    expect(formatClockTime(9, 40)).toBe('9:40 AM');
  });

  it('formatMessageTime returns "Just now" for a pending message and a clock label otherwise', () => {
    expect(formatMessageTime(null)).toBe('Just now');
    expect(formatMessageTime('not-a-date')).toBe('');
    expect(formatMessageTime('2026-06-24T13:05:00+00:00')).toMatch(/^\d{1,2}:\d{2} (AM|PM)$/);
  });
});

describe('사라지는 메시지 — resolveExpiresAtMillis', () => {
  it('prefers the server expires_at when present', () => {
    const at = '2026-06-24T10:00:03+00:00';
    expect(
      resolveExpiresAtMillis({
        expiresAt: at,
        disappearMode: 'after_read',
        expireAfterSec: 3,
        createdAtMillis: 1000,
      }),
    ).toBe(Date.parse(at));
  });

  it('falls back to createdAt + expireAfterSec*1000 when expires_at is absent', () => {
    expect(
      resolveExpiresAtMillis({
        expiresAt: null,
        disappearMode: 'after_read',
        expireAfterSec: 5,
        createdAtMillis: 1000,
      }),
    ).toBe(6000);
  });

  it('returns null when disabled (mode none) or no duration', () => {
    expect(
      resolveExpiresAtMillis({
        expiresAt: null,
        disappearMode: 'none',
        expireAfterSec: 5,
        createdAtMillis: 1000,
      }),
    ).toBeNull();
    expect(
      resolveExpiresAtMillis({
        expiresAt: null,
        disappearMode: 'after_read',
        expireAfterSec: null,
        createdAtMillis: 1000,
      }),
    ).toBeNull();
  });
});

describe('사라지는 메시지 — mapMessageResponse expiry', () => {
  it('maps expireAfterSec + fallback expiresAtMillis for a disappearing message', () => {
    const created = '2026-06-24T10:00:00+00:00';
    const msg = mapMessageResponse(
      serverMessage({ disappear_mode: 'after_read', expire_after_sec: 3, created_at: created }),
      'me',
    );
    expect(msg.expireAfterSec).toBe(3);
    expect(msg.expiresAtMillis).toBe(Date.parse(created) + 3000);
  });

  it('leaves expiry null for a normal (non-disappearing) message', () => {
    const msg = mapMessageResponse(serverMessage(), 'me');
    expect(msg.expireAfterSec).toBeNull();
    expect(msg.expiresAtMillis).toBeNull();
  });
});

describe('사라지는 메시지 — makeOptimisticMessage', () => {
  it('starts the fallback countdown from now when a timer is chosen', () => {
    const msg = makeOptimisticMessage({
      conversationId: 'r_1',
      body: 'hi',
      currentUserId: 'me',
      currentLabel: 'Me',
      nowMillis: 10_000,
      expireAfterSec: 5,
    });
    expect(msg.expireAfterSec).toBe(5);
    expect(msg.expiresAtMillis).toBe(15_000);
  });

  it('has no expiry when no timer is chosen', () => {
    const msg = makeOptimisticMessage({
      conversationId: 'r_1',
      body: 'hi',
      currentUserId: 'me',
      currentLabel: 'Me',
      nowMillis: 10_000,
    });
    expect(msg.expireAfterSec).toBeNull();
    expect(msg.expiresAtMillis).toBeNull();
  });
});

describe('사라지는 메시지 — list helpers', () => {
  const mk = (over: Partial<ChatMessage>): ChatMessage => ({
    id: 'x',
    senderUserId: 'me',
    senderLabel: 'Me',
    body: 'hi',
    ts: null,
    isMine: true,
    pending: false,
    createdAtMillis: 0,
    ...over,
  });

  it('dropExpiredMessages hides only messages past their expiry', () => {
    const kept = mk({ id: 'a', expiresAtMillis: 2000 });
    const gone = mk({ id: 'b', expiresAtMillis: 1000 });
    const noTimer = mk({ id: 'c', expiresAtMillis: null });
    const out = dropExpiredMessages([kept, gone, noTimer], 1500);
    expect(out.map((m) => m.id)).toEqual(['a', 'c']);
  });

  it('expiredMineServerIds targets only my expired server rows', () => {
    const mineExpired = mk({ id: '1', isMine: true, expiresAtMillis: 500 });
    const mineOptimistic = mk({ id: 'local-r-1', isMine: true, expiresAtMillis: 500 });
    const minePending = mk({ id: '2', isMine: true, pending: true, expiresAtMillis: 500 });
    const theirs = mk({ id: '3', isMine: false, expiresAtMillis: 500 });
    const mineFuture = mk({ id: '4', isMine: true, expiresAtMillis: 5000 });
    const ids = expiredMineServerIds(
      [mineExpired, mineOptimistic, minePending, theirs, mineFuture],
      1000,
    );
    expect(ids).toEqual(['1']);
  });

  it('hasActiveTimers is true when any message carries an expiry', () => {
    expect(hasActiveTimers([mk({ expiresAtMillis: 1000 })])).toBe(true);
    expect(hasActiveTimers([mk({ expiresAtMillis: null })])).toBe(false);
  });
});

describe('읽음/보냄 — receipt rank & merge', () => {
  it('ranks sent < delivered < read, unknown/null = -1', () => {
    expect(receiptRank('sent')).toBe(0);
    expect(receiptRank('delivered')).toBe(1);
    expect(receiptRank('read')).toBe(2);
    expect(receiptRank(null)).toBe(-1);
    expect(receiptRank('bogus')).toBe(-1);
  });

  it('mergeReceiptStatus only ratchets up, never down', () => {
    expect(mergeReceiptStatus('sent', 'read')).toBe('read');
    expect(mergeReceiptStatus('read', 'delivered')).toBe('read');
    expect(mergeReceiptStatus(null, 'sent')).toBe('sent');
    expect(mergeReceiptStatus('read', null)).toBe('read');
  });
});

describe('읽음/보냄 — override map', () => {
  it('mergeReceiptOverride adds a promotion and no-ops when not higher', () => {
    const a = mergeReceiptOverride({}, '42', 'read');
    expect(a).toEqual({ '42': 'read' });
    // A lower-rank event returns the SAME reference (no re-render).
    const b = mergeReceiptOverride(a, '42', 'delivered');
    expect(b).toBe(a);
  });

  it('applyReceiptOverrides promotes only my bubbles, ratcheting up', () => {
    const mineSent: ChatMessage = {
      id: '42',
      senderUserId: 'me',
      senderLabel: 'Me',
      body: 'hi',
      ts: null,
      isMine: true,
      pending: false,
      createdAtMillis: 0,
      receiptStatus: 'sent',
    };
    const theirs: ChatMessage = { ...mineSent, id: '43', isMine: false, receiptStatus: null };
    const overrides: ReceiptOverrides = { '42': 'read', '43': 'read' };
    const out = applyReceiptOverrides([mineSent, theirs], overrides);
    expect(out[0].receiptStatus).toBe('read'); // mine promoted
    expect(out[1].receiptStatus).toBeNull(); // theirs untouched (label never shown)
  });

  it('applyReceiptOverrides returns the same array when there are no overrides', () => {
    const list: ChatMessage[] = [];
    expect(applyReceiptOverrides(list, {})).toBe(list);
  });
});

describe('눌러서 보기 — shouldHideRevealText', () => {
  const text = (over: Partial<ChatMessage> = {}): ChatMessage => ({
    id: '1',
    senderUserId: 'me',
    senderLabel: 'Me',
    body: 'secret',
    ts: null,
    isMine: true,
    pending: false,
    createdAtMillis: 0,
    ...over,
  });

  it('hides a plain text bubble only when policy ON and not yet revealed', () => {
    expect(shouldHideRevealText(text(), true, false)).toBe(true);
    expect(shouldHideRevealText(text(), true, true)).toBe(false); // already revealed
    expect(shouldHideRevealText(text(), false, false)).toBe(false); // policy off
  });

  it('never hides media / locked / deleted bubbles', () => {
    expect(shouldHideRevealText(text({ mediaUrl: '/media/x' }), true, false)).toBe(false);
    expect(
      shouldHideRevealText(text({ media: { kind: 'image', name: 'p' } as never }), true, false),
    ).toBe(false);
    expect(shouldHideRevealText(text({ locked: true }), true, false)).toBe(false);
    expect(shouldHideRevealText(text({ deleted: true }), true, false)).toBe(false);
  });

  it('applies to both my and incoming text bubbles', () => {
    expect(shouldHideRevealText(text({ isMine: true }), true, false)).toBe(true);
    expect(shouldHideRevealText(text({ isMine: false }), true, false)).toBe(true);
  });
});
