import {
  blastResponseSchema,
  conversationPolicySchema,
  perSenderKeyPutRequestSchema,
  perSenderKeyPutResponseSchema,
  perSenderKeyResponseSchema,
  secretKeyMetaSchema,
  updateConversationPolicyRequestSchema,
  updateSecretKeyMetaRequestSchema,
} from '@/api/schemas/conversations';

import policyFixture from '../fixtures/rest/conversation_policy.json';
import secretKeyFixture from '../fixtures/rest/secret_key_meta.json';
import perSenderKeyFixture from '../fixtures/rest/per_sender_key.json';
import perSenderKeyPutFixture from '../fixtures/rest/per_sender_key_put.json';
import blastFixture from '../fixtures/rest/blast.json';

describe('conversationPolicySchema', () => {
  it('1. parses the policy preserving types', () => {
    const parsed = conversationPolicySchema.parse(policyFixture);
    expect(parsed.disappearing_enabled).toBe(true);
    expect(parsed.default_disappear_after_sec).toBe(86400);
    expect(parsed.screen_lock_required).toBe(true);
    expect(parsed.updated_at).toBe('2026-06-24T10:00:00+00:00');
  });

  it('2. applies the legacy defaults on a minimal payload', () => {
    const parsed = conversationPolicySchema.parse({ conversation_id: 'r_x' });
    expect(parsed.disappearing_enabled).toBe(false);
    expect(parsed.read_receipt_enabled).toBe(true);
    expect(parsed.tap_to_reveal_enabled).toBe(false);
    expect(parsed.block_capture).toBe(false);
    expect(parsed.default_disappear_after_sec).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = conversationPolicySchema.parse({ ...policyFixture, server_extra: 1 });
    expect(parsed).not.toHaveProperty('server_extra');
  });

  it('4. rejects when conversation_id is missing', () => {
    const { conversation_id: _omit, ...rest } = policyFixture;
    expect(() => conversationPolicySchema.parse(rest)).toThrow();
  });
});

describe('updateConversationPolicyRequestSchema', () => {
  it('fills the server defaults so a partial update is well-formed', () => {
    const parsed = updateConversationPolicyRequestSchema.parse({});
    expect(parsed.disappearing_enabled).toBe(false);
    expect(parsed.read_receipt_enabled).toBe(true);
    expect(parsed.block_download).toBe(false);
  });

  it('rejects default_disappear_after_sec below 1 (server ge=1)', () => {
    expect(() =>
      updateConversationPolicyRequestSchema.parse({ default_disappear_after_sec: 0 }),
    ).toThrow();
  });
});

describe('secretKeyMetaSchema', () => {
  it('parses meta with per-side wraps + wrapped_room_key_for_me', () => {
    const parsed = secretKeyMetaSchema.parse(secretKeyFixture);
    expect(parsed.room_key_version).toBe(1);
    expect(parsed.wrapped_room_key_for_me).toBe('V1JBUF9TRU5ERVI=');
    expect(parsed.created_by).toBe('alice');
  });

  it('defaults room_key_version and leaves wraps nullish when absent', () => {
    const parsed = secretKeyMetaSchema.parse({ conversation_id: 'r_x' });
    expect(parsed.room_key_version).toBe(1);
    expect(parsed.wrapped_room_key_for_sender).toBeUndefined();
  });

  it('rejects when conversation_id is missing', () => {
    const { conversation_id: _omit, ...rest } = secretKeyFixture;
    expect(() => secretKeyMetaSchema.parse(rest)).toThrow();
  });
});

describe('updateSecretKeyMetaRequestSchema', () => {
  it('requires both non-empty wraps and defaults room_key_version to 1', () => {
    const parsed = updateSecretKeyMetaRequestSchema.parse({
      wrapped_room_key_for_sender: 'S',
      wrapped_room_key_for_recipient: 'R',
    });
    expect(parsed.room_key_version).toBe(1);
    expect(() =>
      updateSecretKeyMetaRequestSchema.parse({ wrapped_room_key_for_sender: 'S' }),
    ).toThrow();
    expect(() =>
      updateSecretKeyMetaRequestSchema.parse({
        wrapped_room_key_for_sender: '',
        wrapped_room_key_for_recipient: 'R',
      }),
    ).toThrow();
  });
});

describe('perSenderKey schemas (v3 context gate)', () => {
  it('GET response parses {room_id,sender,wrapped_for_me,key_version}', () => {
    const parsed = perSenderKeyResponseSchema.parse(perSenderKeyFixture);
    expect(parsed.wrapped_for_me).toBe('V1JBUF9GT1JfTUU=');
    expect(parsed.key_version).toBe(1);
  });

  it('GET response rejects a missing wrapped_for_me', () => {
    const { wrapped_for_me: _omit, ...rest } = perSenderKeyFixture;
    expect(() => perSenderKeyResponseSchema.parse(rest)).toThrow();
  });

  it('PUT request requires sender + both wraps (non-empty), defaults key_version', () => {
    const parsed = perSenderKeyPutRequestSchema.parse({
      sender: 'alice',
      wrapped_for_sender: 'S',
      wrapped_for_recipient: 'R',
    });
    expect(parsed.key_version).toBe(1);
    expect(() =>
      perSenderKeyPutRequestSchema.parse({ sender: 'alice', wrapped_for_sender: 'S' }),
    ).toThrow();
  });

  it('PUT response parses {status,room_id,sender}', () => {
    const parsed = perSenderKeyPutResponseSchema.parse(perSenderKeyPutFixture);
    expect(parsed.status).toBe('ok');
    expect(parsed.sender).toBe('alice');
  });
});

describe('blastResponseSchema', () => {
  it('parses {status:"blasted", room_id}', () => {
    const parsed = blastResponseSchema.parse(blastFixture);
    expect(parsed.status).toBe('blasted');
    expect(parsed.room_id).toBe('r_1a2b3c4d');
  });
});
