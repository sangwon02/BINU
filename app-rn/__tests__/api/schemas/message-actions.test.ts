import { endpoints } from '@/api/endpoints';
import { editMessageRequestSchema, postSignalRequestSchema } from '@/api/schemas/message-actions';

describe('editMessageRequestSchema (PATCH /messages/{id} — plaintext only)', () => {
  it('accepts a plain { text } body (the frozen EditMessageRequest)', () => {
    expect(editMessageRequestSchema.parse({ text: 'edited' })).toEqual({ text: 'edited' });
  });

  it('rejects a missing text', () => {
    expect(editMessageRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('postSignalRequestSchema (POST /signals — secret delete etc.)', () => {
  it('accepts { type, local_message_id, room_id } on the snake_case wire', () => {
    const body = { type: 'delete', local_message_id: 'm_42', room_id: 'r_1' };
    expect(postSignalRequestSchema.parse(body)).toEqual(body);
  });

  it('requires all three fields', () => {
    expect(postSignalRequestSchema.safeParse({ type: 'delete' }).success).toBe(false);
  });
});

describe('message-action endpoints', () => {
  it('messageById → /messages/{id} (PATCH edit / DELETE)', () => {
    expect(endpoints.messageById('m_42')).toBe('/messages/m_42');
  });

  it('signals → /signals', () => {
    expect(endpoints.signals).toBe('/signals');
  });
});
