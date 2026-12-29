import { encrypt, encryptBytes } from '@/crypto/message-crypto';
import {
  buildSecretMessages,
  decryptSecretBody,
  encryptSecretText,
} from '@/features/chats/secret-room-model';
import { encodeMediaEnvelopeV1, MEDIA_KIND } from '@/features/media/media-envelope';

const K_SELF = new Uint8Array(32).fill(7);
const K_PEER = new Uint8Array(32).fill(9);

/** Key resolver that knows alice's key only (peer bob is "locked"). */
function resolveAliceOnly(sender: string): Uint8Array | null {
  return sender.toLowerCase() === 'alice' ? K_SELF : null;
}

describe('encryptSecretText', () => {
  it('produces base64 ciphertext_body + body_nonce that round-trips with the same key', () => {
    const enc = encryptSecretText('secret hello', K_SELF);
    expect(typeof enc.ciphertext_body).toBe('string');
    expect(typeof enc.body_nonce).toBe('string');
    const back = decryptSecretBody(
      { ciphertextBody: enc.ciphertext_body, bodyNonce: enc.body_nonce, senderUserId: 'alice' },
      resolveAliceOnly,
    );
    expect(back).toEqual({ text: 'secret hello', locked: false });
  });
});

describe('decryptSecretBody', () => {
  it('decrypts with the sender key', () => {
    const { ciphertextBody, bodyNonce } = encrypt('payload', K_SELF);
    expect(
      decryptSecretBody({ ciphertextBody, bodyNonce, senderUserId: 'alice' }, resolveAliceOnly),
    ).toEqual({ text: 'payload', locked: false });
  });

  it('locks (fail-closed) when the sender key is absent', () => {
    const { ciphertextBody, bodyNonce } = encrypt('payload', K_PEER);
    expect(
      decryptSecretBody({ ciphertextBody, bodyNonce, senderUserId: 'bob' }, resolveAliceOnly),
    ).toEqual({ text: null, locked: true });
  });

  it('locks when the key is present but the tag/key mismatches (tamper / wrong key)', () => {
    const { ciphertextBody, bodyNonce } = encrypt('payload', K_PEER);
    // alice key resolves, but the body was encrypted with K_PEER → GCM tag fails.
    expect(
      decryptSecretBody({ ciphertextBody, bodyNonce, senderUserId: 'alice' }, resolveAliceOnly),
    ).toEqual({ text: null, locked: true });
  });

  it('is not a secret payload when ciphertext/nonce are missing', () => {
    expect(
      decryptSecretBody(
        { ciphertextBody: null, bodyNonce: null, senderUserId: 'alice' },
        resolveAliceOnly,
      ),
    ).toEqual({ text: null, locked: false });
  });
});

describe('buildSecretMessages media decode-hook', () => {
  const MEDIA_JSON =
    '{"v":1,"kind":"media","type":"image","mime":"image/png","name":"a.png","size":3,"data":"AQID"}';

  it('classifies a decrypted media envelope as a preview-label bubble with a marker', () => {
    const { ciphertextBody, bodyNonce } = encrypt(MEDIA_JSON, K_SELF);
    const [msg] = buildSecretMessages({
      inbound: [
        {
          id: 'm1',
          senderUserId: 'alice',
          senderLabel: 'Alice',
          ciphertextBody,
          bodyNonce,
          ts: null,
        },
      ],
      outgoing: [],
      currentUsername: 'me',
      resolveKey: resolveAliceOnly,
    });
    expect(msg.body).toBe('🖼️ 사진'); // preview label, NOT the raw JSON
    expect(msg.media).toEqual({ kind: MEDIA_KIND.image, name: 'a.png' });
    expect(msg.locked).toBe(false);
  });

  it('classifies a decrypted BINARY (KLMD) video envelope as 🎬 동영상 with a marker', () => {
    const envelope = encodeMediaEnvelopeV1(
      { type: 'video', mime: 'video/mp4', name: 'clip.mp4', size: 3 },
      new Uint8Array([1, 2, 3]),
    );
    const { ciphertextBody, bodyNonce } = encryptBytes(envelope, K_SELF);
    const [msg] = buildSecretMessages({
      inbound: [
        {
          id: 'mv',
          senderUserId: 'alice',
          senderLabel: 'Alice',
          ciphertextBody,
          bodyNonce,
          ts: null,
        },
      ],
      outgoing: [],
      currentUsername: 'me',
      resolveKey: resolveAliceOnly,
    });
    expect(msg.body).toBe('🎬 동영상'); // preview label, NOT garbage from binary bytes
    expect(msg.media).toEqual({ kind: MEDIA_KIND.video, name: 'clip.mp4' });
    expect(msg.locked).toBe(false);
  });

  it('leaves plain text untouched (no media marker)', () => {
    const { ciphertextBody, bodyNonce } = encrypt('just text', K_SELF);
    const [msg] = buildSecretMessages({
      inbound: [
        {
          id: 'm2',
          senderUserId: 'alice',
          senderLabel: 'Alice',
          ciphertextBody,
          bodyNonce,
          ts: null,
        },
      ],
      outgoing: [],
      currentUsername: 'me',
      resolveKey: resolveAliceOnly,
    });
    expect(msg.body).toBe('just text');
    expect(msg.media).toBeUndefined();
  });

  it('a keyless media frame stays locked (no marker leak)', () => {
    const { ciphertextBody, bodyNonce } = encrypt(MEDIA_JSON, K_PEER);
    const [msg] = buildSecretMessages({
      inbound: [
        { id: 'm3', senderUserId: 'bob', senderLabel: 'Bob', ciphertextBody, bodyNonce, ts: null },
      ],
      outgoing: [],
      currentUsername: 'me',
      resolveKey: resolveAliceOnly,
    });
    expect(msg.locked).toBe(true);
    expect(msg.media).toBeUndefined();
  });
});
