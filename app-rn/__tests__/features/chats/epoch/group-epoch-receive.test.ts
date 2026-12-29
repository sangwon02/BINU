import { toBase64 } from '@/crypto/encoding';
import {
  deriveGroupId,
  isEpochGroupId,
  isGroupConversationId,
  isKAuthorGroupId,
} from '@/crypto/group/group-identity';
import {
  GroupEnvelopeCodec,
  sealGroupEnvelopeForRecipientViaProvider,
} from '@/crypto/normal/envelope';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import { createGroup, receiveSeed } from '@/crypto/normal/sender-keys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { EpochRoomRuntime } from '@/features/chats/epoch-room-runtime';
import type { EpochMessageDatabase } from '@/features/chats/epoch/epoch-message-store';
import { createGroupEpochChat } from '@/features/chats/epoch/group-epoch-chat';
import {
  clearPendingGroupEpoch,
  registerGroupEpochReplay,
  retryPendingGroupEpoch,
} from '@/features/chats/epoch/group-epoch-pending';
import {
  subscribeNormalGroupMessages,
  type NormalGroupWsConfig,
} from '@/features/chats/normal-group-ws';

const mockAck = jest.fn();
let mockDeliver: ((frame: unknown) => void) | undefined;
jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: () => undefined,
    ack: (receiptId: string) => mockAck(receiptId),
    onDelivery: (handler: (frame: unknown) => void) => {
      mockDeliver = handler;
      return () => undefined;
    },
  },
}));
jest.mock('@/features/chats/normal-group-api', () => ({ requestSenderKeyDist: jest.fn() }));

const ROOM = deriveGroupId(new Uint8Array(32).fill(5), 'sg_e');
const SENT_AT = 1_710_000_000_000;
const MESSAGE_ID = new Uint8Array(16).fill(3);

function memoryDatabase(): EpochMessageDatabase {
  const rows = new Map<string, string>();
  return {
    transaction: async (work) =>
      work({
        get: async (key) => rows.get(key) ?? null,
        set: async (key, value) => void rows.set(key, value),
        remove: async (key) => void rows.delete(key),
        list: async (prefix) =>
          [...rows]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => ({ key, value })),
      }),
    close: async () => undefined,
  };
}

function epochChats() {
  const chats = new Map<string, ReturnType<typeof createGroupEpochChat>>();
  for (const [userId, root] of [
    ['alice', 7],
    ['bob', 11],
  ] as const) {
    const scope = { accountId: userId, authorId: userId, moduleId: `${userId}-m`, roomId: ROOM };
    const rooms = {
      service: {
        isUnlocked: () => true,
        withRoomKey: <T>(_scope: unknown, consume: (key: Uint8Array) => T) =>
          consume(new Uint8Array(32).fill(root)),
        getMetadata: async () => ({ state: 'ready', secretVersion: 1 }),
        lock: jest.fn(),
      },
      scopeFor: async () => scope,
      setup: async () => undefined,
      unlock: async () => undefined,
    } as unknown as EpochRoomRuntime;
    chats.set(
      userId,
      createGroupEpochChat({
        userId,
        database: memoryDatabase(),
        rooms,
        control: {
          request: async (peer, payload) => ({
            senderId: peer,
            payload: await chats.get(peer)!.handleControl(userId, payload),
          }),
        },
        isReady: () => true,
        preparePeer: async () => undefined,
        monotonicNow: () => 0,
        onLock: jest.fn(),
      }),
    );
  }
  return { alice: chats.get('alice')!, bob: chats.get('bob')! };
}

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function world() {
  const aliceKeys = ed25519GenerateKeyPair();
  const bobKeys = ed25519GenerateKeyPair();
  const alicePub = new Uint8Array(aliceKeys.pub);
  const bobPub = new Uint8Array(bobKeys.pub);
  const alice = await MockIdentityKeyProvider.fromExisting(aliceKeys.priv, aliceKeys.pub);
  const bob = await MockIdentityKeyProvider.fromExisting(bobKeys.priv, bobKeys.pub);
  const chats = epochChats();
  await chats.alice.open(ROOM, 'pw', 1n, ['alice', 'bob'], 'pw');

  const group = createGroup({ ownerId: 'alice', memberIds: ['bob'], groupId: ROOM });
  const bobBase = createGroup({ ownerId: 'bob', memberIds: ['alice'], groupId: ROOM });
  const bobStore = new InMemorySessionStore();
  await bobStore.saveSenderChain(
    ROOM,
    receiveSeed({ state: bobBase.ownerState, distribution: group.ownerDistribution }),
  );

  const header = chats.alice.createCommonHeader(ROOM, BigInt(SENT_AT), MESSAGE_ID);
  const codec = new GroupEnvelopeCodec({
    identityProvider: alice,
    senderId: 'alice',
    recipientLookup: async () => bobPub,
    now: () => SENT_AT,
  });
  const encoded = await codec.encodeGroup(
    ROOM,
    chats.alice.encodeCommonBody(header, new TextEncoder().encode('안녕')),
    group.ownerState,
  );
  const sealed = await sealGroupEnvelopeForRecipientViaProvider({
    innerEnvelopeBytes: encoded.wire,
    recipientId: 'bob',
    recipientIdentityPub: bobPub,
    timestamp: SENT_AT,
    messageId: MESSAGE_ID,
    senderId: 'alice',
    senderIdentityPub: alicePub,
    senderSign: (message) => alice.sign(message),
  });

  const onDecodedGroupMessage = jest.fn();
  const onError = jest.fn();
  const config: NormalGroupWsConfig = {
    currentUserId: 'bob',
    identityProvider: bob,
    sessionStore: bobStore,
    prekeyStore: new InMemoryPrekeyStore(),
    respondPrekeyMaterial: {
      loadRespondMaterial: async () => {
        throw new Error('unused');
      },
    },
    identityLookup: async () => alicePub,
    now: () => SENT_AT,
    onDecodedGroupMessage,
    onError,
    openGroupEpochWire: (frame) => chats.bob.openWire(frame),
    decodeGroupEpochBody: (h, body) => chats.bob.decodeCommonBody(h, body),
  };
  subscribeNormalGroupMessages(config);

  const sealEpoch = () =>
    chats.alice.sealWire({
      roomId: ROOM,
      recipientId: 'bob',
      membershipEpoch: header.membershipEpoch,
      secretVersion: header.secretVersion,
      sentAtMs: header.sentAtMs,
      messageId: MESSAGE_ID,
      sealedSender: sealed,
    });
  const deliver = async (wire: Uint8Array) => {
    mockDeliver!({
      delivery_receipt_id: 'r1',
      envelope_base64: toBase64(wire),
      conversation_id: ROOM,
    });
    await flush();
  };
  return { chats, sealed, sealEpoch, deliver, onDecodedGroupMessage, onError };
}

beforeEach(() => {
  mockAck.mockReset();
  clearPendingGroupEpoch();
});

it('opens a new-format group frame that arrives through the real delivery route', async () => {
  const w = await world();
  await w.chats.bob.open(ROOM, 'pw', 1n, ['alice', 'bob'], 'pw');
  await w.deliver(await w.sealEpoch());

  expect(w.onError).not.toHaveBeenCalled();
  expect(w.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
  const message = w.onDecodedGroupMessage.mock.calls[0][0];
  expect(message).toMatchObject({ groupId: ROOM, senderId: 'alice', timestamp: SENT_AT });
  expect(new TextDecoder().decode(message.plaintext)).toBe('안녕');
  expect(message.epochHeader).toBeDefined();
  expect(mockAck).toHaveBeenCalledWith('r1');
});

it('keeps a frame unacknowledged while the room is locked and opens it after unlock', async () => {
  const w = await world();
  await w.deliver(await w.sealEpoch());
  expect(w.onDecodedGroupMessage).not.toHaveBeenCalled();
  expect(mockAck).not.toHaveBeenCalled();

  registerGroupEpochReplay(async (entry) => {
    mockDeliver!({
      delivery_receipt_id: entry.receiptId,
      envelope_base64: entry.envelopeBase64,
      conversation_id: entry.roomId,
    });
  });
  await w.chats.bob.open(ROOM, 'pw', 1n, ['alice', 'bob'], 'pw');
  await retryPendingGroupEpoch(ROOM);
  await flush();
  expect(w.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
  expect(mockAck).toHaveBeenCalledWith('r1');
});

it('never shows a message sent to the new room without the epoch seal', async () => {
  const w = await world();
  await w.chats.bob.open(ROOM, 'pw', 1n, ['alice', 'bob'], 'pw');
  await w.deliver(w.sealed);
  expect(w.onDecodedGroupMessage).not.toHaveBeenCalled();
});

it('sends only sg_e_ rooms down the new path', () => {
  const old = deriveGroupId(new Uint8Array(32).fill(5), 'sg');
  expect([isEpochGroupId(ROOM), isKAuthorGroupId(ROOM)]).toEqual([true, false]);
  expect([isEpochGroupId(old), isKAuthorGroupId(old)]).toEqual([false, true]);
  expect([isEpochGroupId('g_a'), isKAuthorGroupId('g_a')]).toEqual([false, false]);
  expect(isGroupConversationId(ROOM)).toBe(true);
});
