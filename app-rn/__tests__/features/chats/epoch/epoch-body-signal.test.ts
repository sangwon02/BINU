import { fromBase64, toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import { signSignedPrekey, type PreKeyBundle } from '@/crypto/normal/x3dh';
import type { PersonalMessageHeader } from '@/crypto/secret-epoch';
import {
  EpochBodySignalAdapter,
  type EpochRespondMaterial,
} from '@/features/chats/epoch/epoch-body-signal';
import type { EpochTransaction } from '@/features/chats/epoch/epoch-message-store';

function database() {
  let committed = new Map<string, string>();
  return {
    records: () => new Map(committed),
    async run<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> {
      const staged = new Map(committed);
      const tx: EpochTransaction = {
        get: async (key) => staged.get(key) ?? null,
        set: async (key, value) => {
          staged.set(key, value);
        },
        remove: async (key) => {
          staged.delete(key);
        },
        list: async (prefix) =>
          [...staged]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => ({ key, value })),
      };
      const result = await work(tx);
      committed = staged;
      return result;
    },
  };
}

function header(counter = 1, reverse = false): PersonalMessageHeader {
  return {
    profile: 'binu-chat-epoch-v1',
    scope: 1,
    transportKind: 1,
    roomId: 'room',
    authorId: reverse ? 'bob' : 'alice',
    recipientId: reverse ? 'alice' : 'bob',
    secretVersion: 1,
    membershipEpoch: 0n,
    epochId: 1n,
    sentAtMs: 300000n,
    messageId: new Uint8Array(16).fill(counter),
    deliveryId: new Uint8Array(16).fill(counter + 64),
  };
}
const body = new TextEncoder().encode('epoch body with context supplied by message engine');

async function pair(duplex = false) {
  const a = ed25519GenerateKeyPair();
  const b = ed25519GenerateKeyPair();
  const aliceIdentity = await MockIdentityKeyProvider.fromExisting(a.priv, a.pub);
  const bobIdentity = await MockIdentityKeyProvider.fromExisting(b.priv, b.pub);
  const spk = x25519GenerateKeyPair();
  const opk = x25519GenerateKeyPair();
  const aliceSpk = x25519GenerateKeyPair();
  const aliceOpk = x25519GenerateKeyPair();
  const bundle: PreKeyBundle = {
    userId: 'bob',
    identityPub: b.pub,
    signedPrekeyPub: spk.pub,
    signedPrekeySignature: signSignedPrekey(b.priv, spk.pub),
    signedPrekeyTimestamp: 300000,
    oneTimePrekeyId: 17,
    oneTimePrekeyPub: opk.pub,
  };
  const aliceDb = database();
  const bobDb = database();
  await bobDb.run((tx) => tx.set('body-prekey:17', toBase64(opk.priv)));
  if (duplex) await aliceDb.run((tx) => tx.set('body-prekey:23', toBase64(aliceOpk.priv)));
  let trustedAlice = a.pub;
  let bundleValue = bundle;
  const materials: EpochRespondMaterial[] = [];
  const fetchBundle = jest.fn(async () => bundleValue);
  const loadRespondMaterial = jest.fn(
    async (tx: EpochTransaction, _header: PersonalMessageHeader, id: number | null) => {
      if (id !== 17) throw new Error('unexpected OPK');
      const saved = await tx.get(`body-prekey:${id}`);
      if (saved === null) throw new Error('OPK unavailable');
      await tx.remove(`body-prekey:${id}`);
      const material = {
        identityPub: b.pub,
        signedPrekeyPriv: spk.priv.slice(),
        signedPrekeyPub: spk.pub,
        oneTimePrekeyPriv: fromBase64(saved),
      };
      materials.push(material);
      return material;
    },
  );
  const unavailable = async (): Promise<EpochRespondMaterial> => {
    throw new Error('dedicated body prekeys unavailable');
  };
  const alice = new EpochBodySignalAdapter({
    userId: 'alice',
    identityProvider: aliceIdentity,
    identityLookup: async (id) => (id === 'bob' ? b.pub : null),
    fetchBundle,
    loadRespondMaterial: duplex
      ? async (tx, _header, id) => {
          if (id !== 23) throw new Error('unexpected Alice OPK');
          const privateKey = await tx.get('body-prekey:23');
          if (!privateKey) throw new Error('Alice OPK unavailable');
          await tx.remove('body-prekey:23');
          return {
            identityPub: a.pub,
            signedPrekeyPriv: aliceSpk.priv.slice(),
            signedPrekeyPub: aliceSpk.pub,
            oneTimePrekeyPriv: fromBase64(privateKey),
          };
        }
      : unavailable,
    now: () => 300000,
  });
  const bob = new EpochBodySignalAdapter({
    userId: 'bob',
    identityProvider: bobIdentity,
    identityLookup: async (id) => (id === 'alice' ? trustedAlice : null),
    fetchBundle: async () => {
      if (!duplex) throw new Error('reply must reuse the body session');
      return {
        userId: 'alice',
        identityPub: a.pub,
        signedPrekeyPub: aliceSpk.pub,
        signedPrekeySignature: signSignedPrekey(a.priv, aliceSpk.pub),
        signedPrekeyTimestamp: 300000,
        oneTimePrekeyId: 23,
        oneTimePrekeyPub: aliceOpk.pub,
      };
    },
    loadRespondMaterial,
    now: () => 9000000000000,
  });
  return {
    alice,
    bob,
    aliceDb,
    bobDb,
    fetchBundle,
    loadRespondMaterial,
    materials,
    changeTrust: (key: Uint8Array) => {
      trustedAlice = key;
    },
    changeBundle: (value: PreKeyBundle) => {
      bundleValue = value;
    },
    bundle,
  };
}

it('round-trips first, subsequent and reverse-direction messages with isolated persisted sessions', async () => {
  const p = await pair();
  for (const index of [1, 2]) {
    const h = header(index);
    const wire = await p.aliceDb.run((tx) => p.alice.encrypt(tx, h, body));
    expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, h, wire))).toEqual(body);
  }
  const reply = header(3, true);
  const wire = await p.bobDb.run((tx) => p.bob.encrypt(tx, reply, body));
  expect(await p.aliceDb.run((tx) => p.alice.decrypt(tx, reply, wire))).toEqual(body);
  expect(p.fetchBundle).toHaveBeenCalledTimes(1);
  expect(p.loadRespondMaterial).toHaveBeenCalledTimes(1);
  expect(p.bobDb.records().has('body-prekey:17')).toBe(false);
  expect([...p.aliceDb.records().keys()]).toEqual([
    'epoch-body-session:["binu-chat-epoch-v1","body",1,"room","alice","bob"]',
  ]);
  expect(p.materials[0].signedPrekeyPriv.every((value) => value === 0)).toBe(true);
  expect(p.materials[0].oneTimePrekeyPriv?.every((value) => value === 0)).toBe(true);
});

it('rolls back both ratchet and OPK consumption when the surrounding message transaction fails', async () => {
  const p = await pair();
  const h = header();
  const wire = await p.aliceDb.run((tx) => p.alice.encrypt(tx, h, body));
  const before = p.bobDb.records();
  await expect(
    p.bobDb.run(async (tx) => {
      const plaintext = await p.bob.decrypt(tx, h, wire);
      plaintext.fill(0);
      throw new Error('message context rejected');
    }),
  ).rejects.toThrow('message context rejected');
  expect(p.bobDb.records()).toEqual(before);
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, h, wire))).toEqual(body);
  const after = p.bobDb.records();
  await expect(p.bobDb.run((tx) => p.bob.decrypt(tx, h, wire))).rejects.toThrow();
  expect(p.bobDb.records()).toEqual(after);
});

it('waits for a bootstrap envelope instead of resetting on reordered deliveries', async () => {
  const p = await pair();
  const first = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(1), body));
  const second = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(2), body));
  await expect(p.bobDb.run((tx) => p.bob.decrypt(tx, header(2), second))).rejects.toThrow(
    'epoch_body_bootstrap_required',
  );
  expect(p.loadRespondMaterial).not.toHaveBeenCalled();
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(1), first))).toEqual(body);
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(2), second))).toEqual(body);
});

it('rejects mismatched trusted identities and delivery IDs before consuming prekeys', async () => {
  const p = await pair();
  const wire = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(), body));
  await expect(p.bobDb.run((tx) => p.bob.decrypt(tx, header(2), wire))).rejects.toThrow(
    'epoch_body_sender_mismatch',
  );
  p.changeTrust(ed25519GenerateKeyPair().pub);
  await expect(p.bobDb.run((tx) => p.bob.decrypt(tx, header(), wire))).rejects.toThrow(
    'epoch_body_sender_mismatch',
  );
  expect(p.loadRespondMaterial).not.toHaveBeenCalled();
});

it('rejects a replaced bundle identity and corrupt persisted sessions without fallback', async () => {
  const p = await pair();
  p.changeBundle({ ...p.bundle, identityPub: ed25519GenerateKeyPair().pub });
  await expect(p.aliceDb.run((tx) => p.alice.encrypt(tx, header(), body))).rejects.toThrow(
    'epoch_body_bundle_identity_mismatch',
  );
  expect(p.aliceDb.records().size).toBe(0);
  p.changeBundle(p.bundle);
  await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(), body));
  const [key] = p.aliceDb.records().keys();
  await p.aliceDb.run((tx) => tx.set(key, '{bad'));
  const fetchCount = p.fetchBundle.mock.calls.length;
  await expect(p.aliceDb.run((tx) => p.alice.encrypt(tx, header(2), body))).rejects.toThrow();
  expect(p.fetchBundle.mock.calls.length).toBe(fetchCount);
  expect(p.aliceDb.records().get(key)).toBe('{bad');
});

it('requires an OPK for a new epoch body session instead of falling back to a different prekey path', async () => {
  const p = await pair();
  p.changeBundle({ ...p.bundle, oneTimePrekeyId: null, oneTimePrekeyPub: null });
  await expect(p.aliceDb.run((tx) => p.alice.encrypt(tx, header(), body))).rejects.toThrow(
    'epoch_body_one_time_prekey_required',
  );
  expect(p.aliceDb.records().size).toBe(0);
});

it('converges simultaneous initial sessions without losing delayed collision messages or bidirectional DH ratchets', async () => {
  const p = await pair(true);
  const aliceFirst = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(1), body));
  const bobFirst = await p.bobDb.run((tx) => p.bob.encrypt(tx, header(2, true), body));
  // Already in flight before either side knows that the other also initiated.
  const aliceDelayed = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(3), body));
  const bobDelayed = await p.bobDb.run((tx) => p.bob.encrypt(tx, header(4, true), body));
  expect(await p.aliceDb.run((tx) => p.alice.decrypt(tx, header(2, true), bobFirst))).toEqual(body);
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(1), aliceFirst))).toEqual(body);
  const beforeDh = [...p.aliceDb.records().values()]
    .map((raw) => JSON.parse(raw))
    .find((record) => record.state).state;
  for (const index of [5, 6, 7, 8]) {
    const reverse = index % 2 === 1;
    const sender = reverse ? p.bob : p.alice;
    const senderDb = reverse ? p.bobDb : p.aliceDb;
    const recipient = reverse ? p.alice : p.bob;
    const recipientDb = reverse ? p.aliceDb : p.bobDb;
    const h = header(index, reverse);
    const wire = await senderDb.run((tx) => sender.encrypt(tx, h, body));
    expect(await recipientDb.run((tx) => recipient.decrypt(tx, h, wire))).toEqual(body);
  }
  expect(await p.aliceDb.run((tx) => p.alice.decrypt(tx, header(4, true), bobDelayed))).toEqual(
    body,
  );
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(3), aliceDelayed))).toEqual(body);
  for (const db of [p.aliceDb, p.bobDb]) {
    const records = [...db.records()].filter(([key]) => key.startsWith('epoch-body-session:'));
    expect(records).toHaveLength(1);
    const stored = JSON.parse(records[0][1]);
    expect(stored.initiator).toBe('alice');
    expect(stored.secondary.initiator).toBe('bob');
  }
  const after = JSON.parse([...p.aliceDb.records().values()].find((raw) => JSON.parse(raw).state)!);
  expect(JSON.parse(after.state).sendChain.dhPub).not.toBe(JSON.parse(beforeDh).sendChain.dhPub);
  expect(p.aliceDb.records().has('body-prekey:23')).toBe(false);
  expect(p.bobDb.records().has('body-prekey:17')).toBe(false);
});

it('rolls back a collision receive and OPK consumption if the message commit is interrupted', async () => {
  const p = await pair(true);
  const aliceFirst = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(1), body));
  await p.bobDb.run((tx) => p.bob.encrypt(tx, header(2, true), body));
  const before = p.bobDb.records();
  await expect(
    p.bobDb.run(async (tx) => {
      const opened = await p.bob.decrypt(tx, header(1), aliceFirst);
      opened.fill(0);
      throw new Error('locked before commit');
    }),
  ).rejects.toThrow('locked before commit');
  expect(p.bobDb.records()).toEqual(before);
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(1), aliceFirst))).toEqual(body);
  expect(p.bobDb.records().has('body-prekey:17')).toBe(false);
});

it('does not replace or add collision state for a tampered initial envelope', async () => {
  const p = await pair(true);
  const aliceFirst = await p.aliceDb.run((tx) => p.alice.encrypt(tx, header(1), body));
  await p.bobDb.run((tx) => p.bob.encrypt(tx, header(2, true), body));
  const before = p.bobDb.records();
  const damaged = aliceFirst.slice();
  damaged[damaged.length - 1] ^= 1;
  await expect(p.bobDb.run((tx) => p.bob.decrypt(tx, header(1), damaged))).rejects.toThrow();
  expect(p.bobDb.records()).toEqual(before);
  expect(p.bobDb.records().has('body-prekey:17')).toBe(true);
  expect(await p.bobDb.run((tx) => p.bob.decrypt(tx, header(1), aliceFirst))).toEqual(body);
});
