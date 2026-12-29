import { InMemorySecretMessageStore } from '@/features/chats/secret-message-store';
import { sentSecretFrame } from '@/features/chats/secret-room-model';

/**
 * Locks the sender-side persistence fix: MY sent secret message must survive a
 * room remount. The server keeps secret messages only as an ephemeral relay
 * (receipt = {local_id, ts}), so the sender's ciphertext frame is the ONLY copy
 * of their history — it must land in the encrypted-at-rest store.
 */
describe('sentSecretFrame', () => {
  const base = {
    localId: 'local-r1-123',
    senderUserId: 'alice',
    senderLabel: '앨리스',
    ciphertextBody: 'Y2lwaGVy',
    bodyNonce: 'bm9uY2U=',
  };

  it('builds my frame from the secret receipt (local_id shape, ts kept)', () => {
    const frame = sentSecretFrame({
      ...base,
      response: { local_id: 'local-r1-123', conversation_id: 'r1', ts: '2026-07-04T12:00:00Z' },
    });
    expect(frame).toEqual({
      id: 'local-r1-123', // stays the localId so a WS/pending echo dedupes
      senderUserId: 'alice',
      senderLabel: '앨리스',
      ciphertextBody: 'Y2lwaGVy',
      bodyNonce: 'bm9uY2U=',
      ts: '2026-07-04T12:00:00Z',
    });
  });

  it('takes created_at when the server answers with the full message shape', () => {
    const frame = sentSecretFrame({
      ...base,
      response: {
        message_id: '77',
        conversation_id: 'r1',
        kind: 'text',
        sender_user_id: 'alice',
        view_once: false,
        requires_sender_approval: false,
        block_capture: false,
        block_download: false,
        disappear_mode: 'none',
        created_at: '2026-07-04T13:00:00Z',
      },
    });
    expect(frame.ts).toBe('2026-07-04T13:00:00Z');
    expect(frame.id).toBe('local-r1-123');
  });

  it('carries the reply target id (metadata only, never a plaintext snippet)', () => {
    const frame = sentSecretFrame({
      ...base,
      response: { local_id: base.localId, conversation_id: 'r1', ts: null },
      replyToMessageId: '42',
    });
    expect(frame.replyToMessageId).toBe('42');
    expect(frame.ts).toBeNull();
  });

  it('persists + reloads through the secret store (the remount survival path)', async () => {
    const store = new InMemorySecretMessageStore();
    const frame = sentSecretFrame({
      ...base,
      response: { local_id: base.localId, conversation_id: 'r1', ts: '2026-07-04T12:00:00Z' },
    });
    await store.append('r1', frame);
    await store.append('r1', frame); // ack + WS echo → still one row
    const loaded = await store.loadRoom('r1');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      id: 'local-r1-123',
      senderUserId: 'alice',
      ciphertextBody: 'Y2lwaGVy',
    });
  });
});
