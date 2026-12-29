import { encrypt } from '@/crypto/message-crypto';
import {
  FailClosedSecretMessageStore,
  InMemorySecretMessageStore,
  frameToRow,
  rowToFrame,
} from '@/features/chats/secret-message-store';
import { buildSecretMessages, type SecretInboundFrame } from '@/features/chats/secret-room-model';

const ROOM = 'r_1a2b3c4d';
const KEY = new Uint8Array(32).fill(5);

function secretFrame(
  plaintext: string,
  over: Partial<SecretInboundFrame> = {},
): SecretInboundFrame {
  const { ciphertextBody, bodyNonce } = encrypt(plaintext, KEY);
  return {
    id: '42',
    senderUserId: 'alice',
    senderLabel: 'Alice',
    ciphertextBody,
    bodyNonce,
    ts: '2026-06-24T10:00:00+00:00',
    ...over,
  };
}

describe('frameToRow / rowToFrame (ciphertext-only at rest)', () => {
  it('persists ONLY ciphertext fields — never the plaintext (CLAUDE.md §5)', () => {
    const row = frameToRow(ROOM, secretFrame('TOP SECRET PLAINTEXT'));
    // No plaintext column exists.
    expect(row).not.toHaveProperty('text');
    expect(row).not.toHaveProperty('body');
    expect(row).not.toHaveProperty('plaintext');
    // The serialized row never contains the plaintext bytes.
    expect(JSON.stringify(row)).not.toContain('TOP SECRET PLAINTEXT');
    expect(Object.keys(row).sort()).toEqual(
      [
        'body_nonce',
        'ciphertext_body',
        'message_id',
        'reply_to_message_id',
        'room_id',
        'sender_label',
        'sender_user_id',
        'ts',
      ].sort(),
    );
  });

  it('round-trips a frame through a row', () => {
    const frame = secretFrame('hi');
    expect(rowToFrame(frameToRow(ROOM, frame))).toEqual(frame);
  });
});

describe('InMemorySecretMessageStore', () => {
  it('appends + loads frames per room and dedupes by (room, message_id)', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append(ROOM, secretFrame('a', { id: '1' }));
    await store.append(ROOM, secretFrame('a', { id: '1' })); // duplicate id
    await store.append(ROOM, secretFrame('b', { id: '2' }));
    await store.append('other', secretFrame('c', { id: '9' }));

    const loaded = await store.loadRoom(ROOM);
    expect(loaded.map((f) => f.id)).toEqual(['1', '2']);
    expect((await store.loadRoom('other')).map((f) => f.id)).toEqual(['9']);
  });

  it('stores only ciphertext rows (no plaintext bytes on "disk")', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append(ROOM, secretFrame('DISK PLAINTEXT'));
    expect(JSON.stringify(store.rawRows())).not.toContain('DISK PLAINTEXT');
  });

  it('clearAll drops every persisted row across all rooms (logout wipe)', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append(ROOM, secretFrame('a', { id: '1' }));
    await store.append('other', secretFrame('b', { id: '2' }));
    await store.clearAll();
    expect(store.rawRows()).toHaveLength(0);
    expect(await store.loadRoom(ROOM)).toEqual([]);
    expect(await store.loadRoom('other')).toEqual([]);
  });
});

describe('re-entry: persisted frames decrypt-at-render (parity gap fix)', () => {
  it('decrypts past messages when the key is present, locks when it is gone', async () => {
    const store = new InMemorySecretMessageStore();
    await store.append(ROOM, secretFrame('welcome back', { id: '7' }));
    const inbound = await store.loadRoom(ROOM);

    const withKey = buildSecretMessages({
      inbound,
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: (s) => (s === 'alice' ? KEY : null),
    });
    expect(withKey[0].body).toBe('welcome back');
    expect(withKey[0].locked).toBe(false);

    // module_off → key gone → same persisted frames render locked (no stale plaintext).
    const noKey = buildSecretMessages({
      inbound,
      outgoing: [],
      currentUsername: 'bob',
      resolveKey: () => null,
    });
    expect(noKey[0].locked).toBe(true);
  });
});

describe('FailClosedSecretMessageStore (no unencrypted disk fallback)', () => {
  it('uses the encrypted store when SQLCipher is available', async () => {
    const encrypted = new InMemorySecretMessageStore();
    const store = new FailClosedSecretMessageStore(async () => encrypted);
    await store.append(ROOM, secretFrame('a', { id: '1' }));
    expect((await store.loadRoom(ROOM)).map((f) => f.id)).toEqual(['1']);
    expect(encrypted.rawRows()).toHaveLength(1);
  });

  it('FAILS CLOSED to memory when SQLCipher is inactive (factory → null) — never a disk store', async () => {
    const fallback = new InMemorySecretMessageStore();
    const factory = jest.fn(async () => null); // cipher_version absent
    const store = new FailClosedSecretMessageStore(factory, fallback);

    await store.append(ROOM, secretFrame('b', { id: '2' }));
    expect((await store.loadRoom(ROOM)).map((f) => f.id)).toEqual(['2']);
    // Persisted to the in-memory fallback, not an unencrypted DB.
    expect(fallback.rawRows()).toHaveLength(1);
  });

  it('decides the backend once and caches it', async () => {
    const factory = jest.fn(async () => null);
    const store = new FailClosedSecretMessageStore(factory, new InMemorySecretMessageStore());
    await store.append(ROOM, secretFrame('c', { id: '3' }));
    await store.loadRoom(ROOM);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('clearAll wipes the resolved backend (logout)', async () => {
    const encrypted = new InMemorySecretMessageStore();
    const store = new FailClosedSecretMessageStore(async () => encrypted);
    await store.append(ROOM, secretFrame('a', { id: '1' }));
    await store.clearAll();
    expect(encrypted.rawRows()).toHaveLength(0);
  });
});
