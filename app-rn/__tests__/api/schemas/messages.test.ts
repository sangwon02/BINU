import {
  messageResponseSchema,
  readReceiptRequestSchema,
  readReceiptResponseSchema,
  secretSendResponseSchema,
  sendMessageRequestSchema,
  sendMessageResponseSchema,
} from '@/api/schemas/messages';

import messageResponseFixture from '../fixtures/rest/message_response.json';
import secretSendFixture from '../fixtures/rest/secret_send_response.json';
import readReceiptFixture from '../fixtures/rest/read_receipt_response.json';

describe('messageResponseSchema', () => {
  it('1. parses a real MessageResponse; message_id stays a STRING', () => {
    const parsed = messageResponseSchema.parse(messageResponseFixture);
    expect(parsed.message_id).toBe('42');
    expect(typeof parsed.message_id).toBe('string');
    expect(parsed.reply_to_message_id).toBeNull();
    expect(parsed.file_size).toBeNull();
    expect(parsed.created_at).toBe('2026-06-24T10:00:00+00:00');
  });

  it('2. applies booleans / disappear_mode defaults on a minimal payload', () => {
    const parsed = messageResponseSchema.parse({
      message_id: '7',
      conversation_id: 'r_1a2b3c4d',
      kind: 'text',
      sender_user_id: 'alice',
      created_at: '2026-06-24T10:00:00+00:00',
    });
    expect(parsed.view_once).toBe(false);
    expect(parsed.block_capture).toBe(false);
    expect(parsed.disappear_mode).toBe('none');
    expect(parsed.text).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = messageResponseSchema.parse({ ...messageResponseFixture, todo: 'x' });
    expect(parsed).not.toHaveProperty('todo');
  });

  it('4. rejects when the required created_at is missing', () => {
    const { created_at: _omit, ...rest } = messageResponseFixture;
    expect(() => messageResponseSchema.parse(rest)).toThrow();
  });
});

describe('secretSendResponseSchema', () => {
  it('parses the ephemeral secret-send receipt', () => {
    const parsed = secretSendResponseSchema.parse(secretSendFixture);
    expect(parsed.local_id).toBe('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
    expect(parsed.status).toBe('sent');
  });

  it('rejects when the required local_id is missing', () => {
    expect(() => secretSendResponseSchema.parse({ conversation_id: 'r_1a2b3c4d' })).toThrow();
  });
});

describe('sendMessageResponseSchema (POST /messages union)', () => {
  it('resolves a normal-room reply to the MessageResponse arm', () => {
    const parsed = sendMessageResponseSchema.parse(messageResponseFixture);
    expect('message_id' in parsed && parsed.message_id).toBe('42');
  });

  it('resolves a secret-room reply to the SecretSendResponse arm', () => {
    const parsed = sendMessageResponseSchema.parse(secretSendFixture);
    expect('local_id' in parsed && parsed.local_id).toBe('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
    expect(parsed).not.toHaveProperty('message_id');
  });
});

describe('readReceiptResponseSchema', () => {
  it('parses a ReadReceipt; message_id is a NUMBER (asymmetry vs MessageResponse)', () => {
    const parsed = readReceiptResponseSchema.parse(readReceiptFixture);
    expect(parsed.message_id).toBe(42);
    expect(typeof parsed.message_id).toBe('number');
    expect(parsed.username).toBe('bob');
  });

  it('rejects when the required username is missing', () => {
    const { username: _omit, ...rest } = readReceiptFixture;
    expect(() => readReceiptResponseSchema.parse(rest)).toThrow();
  });
});

describe('request schemas', () => {
  it('sendMessageRequest applies wire defaults and requires conversation_id + kind', () => {
    const parsed = sendMessageRequestSchema.parse({
      conversation_id: 'r_1a2b3c4d',
      kind: 'text',
      text: 'hi',
    });
    expect(parsed.view_once).toBe(false);
    expect(parsed.requires_sender_approval).toBe(false);
    expect(parsed.disappear_mode).toBe('none');
    expect(() => sendMessageRequestSchema.parse({ kind: 'text' })).toThrow();
  });

  it('readReceiptRequest defaults status to "read"', () => {
    expect(readReceiptRequestSchema.parse({}).status).toBe('read');
  });
});
