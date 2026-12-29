import {
  applyMessageOverlays,
  messageMenuActions,
  type ChatMessage,
} from '@/features/chats/chat-room-model';
import { MEDIA_KIND } from '@/features/media/media-envelope';

function msg(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    senderUserId: 'me',
    senderLabel: 'Me',
    body: 'hi',
    ts: '2026-06-24T10:00:00+00:00',
    isMine: true,
    pending: false,
    createdAtMillis: 1,
    ...over,
  };
}

describe('messageMenuActions — long-press menu gating', () => {
  it('normal · my text → edit + delete + reply', () => {
    expect(messageMenuActions(msg(), false)).toEqual({
      canEdit: true,
      canDelete: true,
      canReply: true,
      canForward: true,
    });
  });

  it('normal · my MEDIA → delete + reply, NO edit', () => {
    const m = msg({ media: { kind: MEDIA_KIND.image, name: 'photo.png' } });
    expect(messageMenuActions(m, false)).toMatchObject({ canEdit: false, canDelete: true });
  });

  it("normal · peer's message → reply only", () => {
    expect(messageMenuActions(msg({ isMine: false }), false)).toEqual({
      canEdit: false,
      canDelete: false,
      canReply: true,
      canForward: true,
    });
  });

  it('SECRET · my text → delete + reply, NEVER edit (no ciphertext-edit path)', () => {
    expect(messageMenuActions(msg(), true)).toEqual({
      canEdit: false,
      canDelete: true,
      canReply: true,
      canForward: false,
    });
  });

  it("secret · peer's message → reply only", () => {
    expect(messageMenuActions(msg({ isMine: false }), true)).toMatchObject({
      canEdit: false,
      canDelete: false,
      canReply: true,
    });
  });

  it('pending (optimistic) → no actions at all', () => {
    expect(messageMenuActions(msg({ pending: true }), false)).toEqual({
      canEdit: false,
      canDelete: false,
      canReply: false,
      canForward: false,
    });
  });

  it('deleted tombstone → no actions', () => {
    expect(messageMenuActions(msg({ deleted: true }), false)).toEqual({
      canEdit: false,
      canDelete: false,
      canReply: false,
      canForward: false,
    });
  });

  it('locked secret message → can still delete (mine), but NOT reply or edit', () => {
    expect(messageMenuActions(msg({ locked: true }), true)).toEqual({
      canEdit: false,
      canDelete: true,
      canReply: false,
      canForward: false,
    });
  });
});

describe('applyMessageOverlays — optimistic edit/delete', () => {
  const base = [msg({ id: 'a', body: 'one' }), msg({ id: 'b', body: 'two' })];

  it('overrides the body + marks edited for an optimistic edit', () => {
    const out = applyMessageOverlays(base, { edits: { a: 'one-edited' }, deletedIds: new Set() });
    expect(out[0]).toMatchObject({ id: 'a', body: 'one-edited', isEdited: true });
    expect(out[1]).toMatchObject({ id: 'b', body: 'two' });
  });

  it('marks an optimistically-deleted message as a tombstone (body cleared)', () => {
    const out = applyMessageOverlays(base, { edits: {}, deletedIds: new Set(['b']) });
    expect(out[1]).toMatchObject({ id: 'b', deleted: true, body: '' });
  });

  it('delete takes precedence over a pending edit on the same id', () => {
    const out = applyMessageOverlays(base, {
      edits: { a: 'x' },
      deletedIds: new Set(['a']),
    });
    expect(out[0]).toMatchObject({ id: 'a', deleted: true, body: '' });
  });

  it('returns messages untouched when there are no overlays', () => {
    const out = applyMessageOverlays(base, { edits: {}, deletedIds: new Set() });
    expect(out).toEqual(base);
  });
});
