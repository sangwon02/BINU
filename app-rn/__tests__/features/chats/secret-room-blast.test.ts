import { encrypt } from '@/crypto/message-crypto';
import { InMemorySecretMessageStore } from '@/features/chats/secret-message-store';
import { isRoomTeardownSignal, type SecretInboundFrame } from '@/features/chats/secret-room-model';

const KEY = new Uint8Array(32).fill(5);

function frame(plaintext: string, over: Partial<SecretInboundFrame> = {}): SecretInboundFrame {
  const { ciphertextBody, bodyNonce } = encrypt(plaintext, KEY);
  return {
    id: '1',
    senderUserId: 'alice',
    senderLabel: 'Alice',
    ciphertextBody,
    bodyNonce,
    ts: '2026-06-24T10:00:00+00:00',
    ...over,
  };
}

describe('isRoomTeardownSignal (room_blast → purge)', () => {
  it('flags room_blast as a whole-room teardown (legacy purgeLocalSecretMessages)', () => {
    expect(isRoomTeardownSignal('room_blast')).toBe(true);
  });

  it('does NOT flag per-message delete, transient, or module signals', () => {
    // `delete` removes ONE message, not the room; module_*/room_* are gate/transient.
    for (const signalType of [
      'delete',
      'module_off',
      'module_heartbeat',
      'room_active',
      'room_inactive',
      null,
      undefined,
      '',
    ]) {
      expect(isRoomTeardownSignal(signalType)).toBe(false);
    }
  });
});

describe('blast → clearRoom purge (re-entry empty; other rooms intact)', () => {
  it('purges ONLY the blasted room — re-entry loads empty, other rooms untouched', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append('r_blast', frame('a', { id: '1' }));
    await store.append('r_blast', frame('b', { id: '2' }));
    await store.append('r_keep', frame('c', { id: '9' }));

    // The signal handler's decision + action: a room_blast for r_blast purges it.
    if (isRoomTeardownSignal('room_blast')) {
      await store.clearRoom('r_blast');
    }

    // Re-entry into the blasted room renders empty (no lingering ciphertext).
    expect(await store.loadRoom('r_blast')).toEqual([]);
    // A non-blasted room keeps its persisted frames.
    expect((await store.loadRoom('r_keep')).map((f) => f.id)).toEqual(['9']);
  });

  it('a non-teardown signal leaves persisted frames in place', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append('r_1', frame('a', { id: '1' }));

    if (isRoomTeardownSignal('module_off')) {
      await store.clearRoom('r_1');
    }

    expect((await store.loadRoom('r_1')).map((f) => f.id)).toEqual(['1']);
  });
});
