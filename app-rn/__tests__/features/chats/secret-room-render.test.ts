import { encrypt } from '@/crypto/message-crypto';
import {
  ENCRYPTED_PLACEHOLDER,
  buildSecretMessages,
  pendingToSecretInbound,
  wsFrameToSecretInbound,
  type SecretInboundFrame,
} from '@/features/chats/secret-room-model';

import type { ChatMessage } from '@/features/chats/chat-room-model';

const K = new Uint8Array(32).fill(3);
const resolveK = (sender: string): Uint8Array | null => (sender === 'alice' ? K : null);
const resolveNone = (): Uint8Array | null => null;

function inbound(over: Partial<SecretInboundFrame> = {}): SecretInboundFrame {
  const { ciphertextBody, bodyNonce } = encrypt('peer secret', K);
  return {
    id: '10',
    senderUserId: 'alice',
    senderLabel: 'Alice',
    ciphertextBody,
    bodyNonce,
    ts: '2026-06-24T10:00:00+00:00',
    ...over,
  };
}

describe('wsFrameToSecretInbound', () => {
  it('extracts a raw frame (no plaintext) from a WS secret message', () => {
    const { ciphertextBody, bodyNonce } = encrypt('x', K);
    const frame = wsFrameToSecretInbound({
      type: 'message',
      message_id: 5,
      from: 'alice',
      from_nickname: 'Alice',
      ciphertext_body: ciphertextBody,
      body_nonce: bodyNonce,
      ts: '2026-06-24T10:00:00+00:00',
    });
    expect(frame).toMatchObject({
      id: '5',
      senderUserId: 'alice',
      senderLabel: 'Alice',
      ciphertextBody,
      bodyNonce,
    });
    // The raw frame must NOT carry any plaintext field.
    expect(frame).not.toHaveProperty('text');
    expect(frame).not.toHaveProperty('body');
    expect(frame).not.toHaveProperty('plaintext');
  });

  it('returns null without ciphertext or an id', () => {
    expect(wsFrameToSecretInbound({ type: 'message', from: 'a' })).toBeNull();
    expect(
      wsFrameToSecretInbound({ type: 'message', message_id: 1, from: 'a', ciphertext_body: 'c' }),
    ).toBeNull();
  });
});

describe('pendingToSecretInbound', () => {
  it('maps a kind="message" pending item to a raw frame', () => {
    const { ciphertextBody, bodyNonce } = encrypt('queued', K);
    const frame = pendingToSecretInbound({
      kind: 'message',
      local_id: 'lid-1',
      from: 'alice',
      from_nickname: 'Alice',
      ciphertext_body: ciphertextBody,
      body_nonce: bodyNonce,
      ts: '2026-06-24T10:00:00+00:00',
    });
    expect(frame?.id).toBe('lid-1');
    expect(frame?.ciphertextBody).toBe(ciphertextBody);
  });

  it('ignores signal items and message items without ciphertext', () => {
    expect(pendingToSecretInbound({ kind: 'signal', signal_type: 'delete' })).toBeNull();
    expect(pendingToSecretInbound({ kind: 'message', local_id: 'x' })).toBeNull();
  });
});

describe('buildSecretMessages (decrypt-at-render, no stale plaintext)', () => {
  it('decrypts inbound frames when the key is present', () => {
    const messages = buildSecretMessages({
      inbound: [inbound()],
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: resolveK,
    });
    expect(messages).toHaveLength(1);
    expect(messages[0].body).toBe('peer secret');
    expect(messages[0].locked).toBe(false);
    expect(messages[0].isMine).toBe(false);
  });

  it('renders the SAME raw frames as locked once the key is gone (§S15: no cached plaintext)', () => {
    const frames = [inbound()];
    const unlocked = buildSecretMessages({
      inbound: frames,
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: resolveK,
    });
    expect(unlocked[0].body).toBe('peer secret');

    // Same frames, key now wiped → re-render must lock (plaintext only ever
    // existed transiently in the previous render, never stored on the frame).
    const locked = buildSecretMessages({
      inbound: frames,
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: resolveNone,
    });
    expect(locked[0].body).toBe(ENCRYPTED_PLACEHOLDER);
    expect(locked[0].locked).toBe(true);
    // The raw frame itself never held plaintext.
    expect(JSON.stringify(frames)).not.toContain('peer secret');
  });

  it('keeps my own outgoing (plaintext) messages and orders by ts', () => {
    const mine: ChatMessage = {
      id: 'local-1',
      senderUserId: 'bob',
      senderLabel: 'Bob',
      body: 'my draft',
      ts: null,
      isMine: true,
      pending: true,
      createdAtMillis: Date.parse('2026-06-24T11:00:00+00:00'),
    };
    const messages = buildSecretMessages({
      inbound: [inbound()],
      outgoing: [mine],
      currentUsername: 'bob',
      resolveKey: resolveK,
    });
    expect(messages.map((m) => m.id)).toEqual(['10', 'local-1']);
  });

  it('preserves progress + media on an optimistic large-media send bubble', () => {
    const sending: ChatMessage = {
      id: 'local-vid',
      senderUserId: 'bob',
      senderLabel: 'Bob',
      body: 'clip.mp4',
      ts: null,
      isMine: true,
      pending: true,
      createdAtMillis: Date.parse('2026-06-24T12:00:00+00:00'),
      media: { kind: 'VIDEO', name: 'clip.mp4' },
      progress: { phase: 'encrypting', fraction: 0.4 },
    };
    const [msg] = buildSecretMessages({
      inbound: [],
      outgoing: [sending],
      currentUsername: 'bob',
      resolveKey: resolveK,
    });
    // The bubble reads these to render the progress bar — a refactor that drops
    // unknown fields (rebuilding messages field-by-field) would silently break
    // the sending UI while every text test stayed green.
    expect(msg.progress).toEqual({ phase: 'encrypting', fraction: 0.4 });
    expect(msg.media).toEqual({ kind: 'VIDEO', name: 'clip.mp4' });
  });
});
