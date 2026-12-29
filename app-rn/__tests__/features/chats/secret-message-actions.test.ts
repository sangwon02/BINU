import { encrypt } from '@/crypto/message-crypto';
import { InMemorySecretMessageStore } from '@/features/chats/secret-message-store';
import { isMessageDeleteSignal, type SecretInboundFrame } from '@/features/chats/secret-room-model';

const KEY = new Uint8Array(32).fill(5);

function frame(id: string, plaintext = 'x'): SecretInboundFrame {
  const { ciphertextBody, bodyNonce } = encrypt(plaintext, KEY);
  return {
    id,
    senderUserId: 'alice',
    senderLabel: 'Alice',
    ciphertextBody,
    bodyNonce,
    ts: '2026-06-24T10:00:00+00:00',
  };
}

describe('isMessageDeleteSignal (message-scoped delete)', () => {
  it('flags only `delete` (NOT room_blast / module / room_* )', () => {
    expect(isMessageDeleteSignal('delete')).toBe(true);
    for (const s of ['room_blast', 'module_off', 'module_heartbeat', 'room_active', null, '']) {
      expect(isMessageDeleteSignal(s)).toBe(false);
    }
  });
});

describe('InMemorySecretMessageStore.removeMessage (secret delete)', () => {
  it('removes one message by id, leaving the rest of the room intact', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append('r1', frame('1'));
    await store.append('r1', frame('2'));
    await store.append('r2', frame('1'));

    await store.removeMessage('r1', '1');

    expect((await store.loadRoom('r1')).map((f) => f.id)).toEqual(['2']);
    // A same-id message in a different room is untouched.
    expect((await store.loadRoom('r2')).map((f) => f.id)).toEqual(['1']);
  });

  it('is a no-op when the message is absent', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append('r1', frame('1'));
    await store.removeMessage('r1', 'nope');
    expect((await store.loadRoom('r1')).map((f) => f.id)).toEqual(['1']);
  });
});
