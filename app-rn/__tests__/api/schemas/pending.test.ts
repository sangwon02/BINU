import { pendingMessageItemSchema } from '@/api/schemas/messages';

import pendingMessage from '../fixtures/rest/pending_message.json';
import pendingSignal from '../fixtures/rest/pending_signal.json';

/**
 * GET /conversations/{id}/pending returns a heterogeneous list: each item is
 * either a queued message or a queued signal, discriminated by `kind`.
 */
describe('pendingMessageItemSchema', () => {
  it('1. parses the message form (kind="message")', () => {
    const parsed = pendingMessageItemSchema.parse(pendingMessage);
    expect(parsed.kind).toBe('message');
    if (parsed.kind === 'message') {
      expect(parsed.from).toBe('alice');
      expect(parsed.ciphertext_body).toBe('Y2lwaGVydGV4dC1iYXNlNjQ=');
      expect(parsed.room_key_version).toBe(1);
    }
  });

  it('1b. parses the signal form (kind="signal")', () => {
    const parsed = pendingMessageItemSchema.parse(pendingSignal);
    expect(parsed.kind).toBe('signal');
    if (parsed.kind === 'signal') {
      expect(parsed.signal_type).toBe('delete');
      expect(parsed.sender).toBe('alice');
      expect(parsed.local_message_id).toBe('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
    }
  });

  it('2. accepts a minimal message item (optionals absent)', () => {
    const parsed = pendingMessageItemSchema.parse({ kind: 'message' });
    expect(parsed.kind).toBe('message');
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = pendingMessageItemSchema.parse({ ...pendingSignal, server_extra: true });
    expect(parsed).not.toHaveProperty('server_extra');
  });

  it('4. rejects an item with an unrecognized kind discriminator', () => {
    expect(() => pendingMessageItemSchema.parse({ kind: 'mystery' })).toThrow();
  });
});
