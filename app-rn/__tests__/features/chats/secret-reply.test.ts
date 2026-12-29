import { encrypt } from '@/crypto/message-crypto';
import { frameToRow } from '@/features/chats/secret-message-store';
import {
  buildSecretMessages,
  wsFrameToSecretInbound,
  type SecretInboundFrame,
} from '@/features/chats/secret-room-model';

const KEY = new Uint8Array(32).fill(5);

function frame(
  id: string,
  plaintext: string,
  over: Partial<SecretInboundFrame> = {},
): SecretInboundFrame {
  const { ciphertextBody, bodyNonce } = encrypt(plaintext, KEY);
  return {
    id,
    senderUserId: 'alice',
    senderLabel: 'Alice',
    ciphertextBody,
    bodyNonce,
    ts: `2026-06-24T10:00:0${id}+00:00`,
    ...over,
  };
}

describe('wsFrameToSecretInbound — reply linkage', () => {
  it('captures reply_to_message_id (metadata, not ciphertext) from the WS frame', () => {
    const { ciphertextBody, bodyNonce } = encrypt('hi', KEY);
    const f = wsFrameToSecretInbound({
      type: 'message',
      message_id: 7,
      from: 'alice',
      ciphertext_body: ciphertextBody,
      body_nonce: bodyNonce,
      reply_to_message_id: '3',
    });
    expect(f?.replyToMessageId).toBe('3');
  });
});

describe('secret reply quote — decrypt-at-render (no plaintext snippet stored)', () => {
  it('resolves the quoted snippet from the referenced message when the key is present', () => {
    const target = frame('3', 'ORIGINAL SECRET');
    const reply = frame('4', 'my reply', { replyToMessageId: '3' });

    const built = buildSecretMessages({
      inbound: [target, reply],
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: () => KEY,
    });

    const replyMsg = built.find((m) => m.id === '4');
    expect(replyMsg?.replyTo).toEqual({
      messageId: '3',
      senderLabel: 'Alice',
      snippet: 'ORIGINAL SECRET',
    });
  });

  it('locks the quote (snippet null) when the key is gone — no stale plaintext', () => {
    const target = frame('3', 'ORIGINAL SECRET');
    const reply = frame('4', 'my reply', { replyToMessageId: '3' });

    const built = buildSecretMessages({
      inbound: [target, reply],
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: () => null, // module_off → no key
    });

    const replyMsg = built.find((m) => m.id === '4');
    expect(replyMsg?.replyTo?.messageId).toBe('3');
    expect(replyMsg?.replyTo?.snippet).toBeNull();
  });

  it('snippet is null when the referenced message is outside the loaded window', () => {
    const reply = frame('4', 'my reply', { replyToMessageId: '999' });
    const built = buildSecretMessages({
      inbound: [reply],
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: () => KEY,
    });
    expect(built.find((m) => m.id === '4')?.replyTo).toEqual({
      messageId: '999',
      senderLabel: null,
      snippet: null,
    });
  });

  it('persists reply_to_message_id at rest but NEVER the plaintext snippet (ciphertext-only)', () => {
    const reply = frame('4', 'my reply', { replyToMessageId: '3' });
    const row = frameToRow('r1', reply);
    expect(row.reply_to_message_id).toBe('3');
    // The quoted plaintext of the target is never in the row.
    expect(JSON.stringify(row)).not.toContain('ORIGINAL SECRET');
    expect(row).not.toHaveProperty('reply_to_snippet');
  });
});
