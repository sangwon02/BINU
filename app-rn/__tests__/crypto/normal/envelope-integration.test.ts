/**
 * SignalEnvelopeCodec / GroupEnvelopeCodec · 통합 테스트 (PROTOCOL_SPEC § 6 · § 7 · § 8 · § 12.4).
 *
 * 커버리지 (M7 task spec):
 *   1. Full 1:1 send/receive · Alice → Bob (X3DH init 후 hello 왕복)
 *   2. Multi-message 대화 · 10 메시지 back-and-forth · 모두 복호
 *   3. DH ratchet 활성 · Bob 응답 후 · Alice rootKey 회전
 *   4. Sealed Sender preserves sender identity · unwrap 후 cert.senderId 검증
 *   5. Wrong recipient · Carol · Alice→Bob wire 복호 실패
 *   6. Corrupted outer envelope · bit flip → InvalidWireFormat 또는 SealedSenderInvalid
 *   7. Group send + fan-out · Alice → Bob, Carol 각각 언씰 · 복호 성공
 *   8. Group replay defense · 같은 wire 두 번 · 두 번째는 Replay
 *   9. Group unknown sender · seed 배포 전 · UnknownSender
 *  10. conversationId not matching recipientLookup · MissingRecipientIdentity
 */

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ed25519GenerateKeyPair,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import { ratchetInitInitiator, ratchetInitResponder } from '@/crypto/normal/ratchet';
import {
  initOwnSenderChain,
  installSenderChainSeed,
  Replay as GroupReplay,
  UnknownSender,
} from '@/crypto/normal/sender-keys';
import { SealedSenderInvalid } from '@/crypto/normal/sealed-sender';
import { InvalidWireFormat } from '@/crypto/normal/wire';
import type { SenderChainState, SessionState } from '@/crypto/normal/session-store/session-store';
import {
  GroupEnvelopeCodec,
  InnerEnvelopeKindMismatch,
  MissingRecipientIdentity,
  SignalEnvelopeCodec,
  sealGroupEnvelopeForRecipientViaConfig,
  unsealGroupEnvelope,
} from '@/crypto/normal/envelope';

// ────────────────────────────────────────────────────────────────
// Test fixtures
// ────────────────────────────────────────────────────────────────

interface Party {
  id: string;
  edPriv: Uint8Array;
  edPub: Uint8Array;
  provider: MockIdentityKeyProvider;
}

async function makeParty(id: string): Promise<Party> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  return {
    id,
    // Keep local copies of priv for the sealed-sender priv provider hook.
    edPriv: new Uint8Array(kp.priv),
    edPub: new Uint8Array(kp.pub),
    provider,
  };
}

/**
 * Party 의 identity_priv 를 · fresh copy 로 반환하는 훅.
 * codec 내부는 · finally 에서 zeroize · 원본 (party.edPriv) 는 보존.
 */
function privProviderOf(party: Party): () => Promise<Uint8Array> {
  return async () => new Uint8Array(party.edPriv);
}

/**
 * 실제 X3DH 없이 · 32B SK 를 · 동일 값으로 · 양쪽에 주입 · Ratchet 세션 초기화.
 * (envelope-integration 은 · X3DH 자체를 · 재검증하지 않음 · SK equality 만 활용)
 */
function bootstrapRatchetSessions(): {
  alice: SessionState;
  bob: SessionState;
} {
  const sk = randomBytes(32);
  const bobSpk = x25519GenerateKeyPair();
  const ad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) ad[i] = i;

  const alice = ratchetInitInitiator({
    sk,
    bobSignedPrekeyPub: bobSpk.pub,
    associatedData: ad,
  });
  const bob = ratchetInitResponder({
    sk,
    bobSignedPrekeyPriv: bobSpk.priv,
    bobSignedPrekeyPub: bobSpk.pub,
    associatedData: ad,
  });
  return { alice, bob };
}

/**
 * senderId 하나에 · own chain 을 · initOwnSenderChain 으로 채우고
 * · 상대에게 배포할 seed 도 반환.
 */
function makeSenderChainMember(): {
  state: SenderChainState;
  seed: { chainKey: Uint8Array; signingPub: Uint8Array; messageNumber: number };
} {
  const own = initOwnSenderChain();
  const state: SenderChainState = {
    ownChain: {
      chainKey: own.chainKey,
      signingPriv: own.signingPriv,
      signingPub: own.signingPub,
      messageNumber: own.messageNumber,
    },
    otherChains: new Map(),
  };
  return {
    state,
    seed: {
      chainKey: own.chainKey.slice(),
      signingPub: own.signingPub.slice(),
      messageNumber: 0,
    },
  };
}

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function bytesText(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

// ────────────────────────────────────────────────────────────────
// Config builders
// ────────────────────────────────────────────────────────────────

interface OneToOneCodecPair {
  alice: SignalEnvelopeCodec;
  bob: SignalEnvelopeCodec;
}

/**
 * Alice 와 Bob 을 위한 · SignalEnvelopeCodec 을 · 각자 만든다.
 * - Alice codec: encode → Bob 에게 보낼 wire 생성
 * - Bob codec:   decode → Alice 로부터 온 wire 복호
 * (recipientLookup 은 · 방향성 있으므로 · 각 codec 은 · 상대방 identity_pub 를 반환)
 */
function makeOneToOneCodecs(
  alice: Party,
  bob: Party,
  nowValue = 1_700_000_000_000,
): OneToOneCodecPair {
  const now = () => nowValue;

  const aliceCodec = new SignalEnvelopeCodec({
    identityProvider: alice.provider,
    senderId: alice.id,
    recipientLookup: async (recipientId) => {
      if (recipientId === bob.id) return new Uint8Array(bob.edPub);
      return null;
    },
    now,
    senderIdentityPrivProvider: privProviderOf(alice),
    recipientPrivProvider: privProviderOf(alice),
  });

  const bobCodec = new SignalEnvelopeCodec({
    identityProvider: bob.provider,
    senderId: bob.id,
    recipientLookup: async (recipientId) => {
      if (recipientId === alice.id) return new Uint8Array(alice.edPub);
      return null;
    },
    now,
    senderIdentityPrivProvider: privProviderOf(bob),
    recipientPrivProvider: privProviderOf(bob),
  });

  return { alice: aliceCodec, bob: bobCodec };
}

// ────────────────────────────────────────────────────────────────
// 1. Full 1:1 send/receive
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · 1:1 full send/receive', () => {
  it('Alice → Bob hello · sealed sender wrap · Bob unwraps and decrypts', async () => {
    const alice = await makeParty('user-alice');
    const bob = await makeParty('user-bob');
    const codecs = makeOneToOneCodecs(alice, bob);
    let sess = bootstrapRatchetSessions();

    const encodeResult = await codecs.alice.encode(bob.id, textBytes('hello bob'), sess.alice);
    sess = { alice: encodeResult.sessionNext, bob: sess.bob };
    // wire 첫 바이트 = WIRE_VERSION_V1 = 0x01
    expect(encodeResult.wire[0]).toBe(0x01);

    const decodeResult = await codecs.bob.decode(alice.id, encodeResult.wire, sess.bob);
    sess = { alice: sess.alice, bob: decodeResult.sessionNext };
    expect(bytesText(decodeResult.plaintext)).toBe('hello bob');
  });
});

// ────────────────────────────────────────────────────────────────
// 2. Multi-message back-and-forth
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · 10 back-and-forth messages', () => {
  it('10 messages · alice-i / bob-i · all decode correctly', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const codecs = makeOneToOneCodecs(alice, bob);
    let sess = bootstrapRatchetSessions();

    for (let i = 0; i < 10; i++) {
      const aMsg = `alice-${i}`;
      const r1 = await codecs.alice.encode(bob.id, textBytes(aMsg), sess.alice);
      sess = { alice: r1.sessionNext, bob: sess.bob };
      const r2 = await codecs.bob.decode(alice.id, r1.wire, sess.bob);
      sess = { alice: sess.alice, bob: r2.sessionNext };
      expect(bytesText(r2.plaintext)).toBe(aMsg);

      const bMsg = `bob-${i}`;
      const r3 = await codecs.bob.encode(alice.id, textBytes(bMsg), sess.bob);
      sess = { alice: sess.alice, bob: r3.sessionNext };
      const r4 = await codecs.alice.decode(bob.id, r3.wire, sess.alice);
      sess = { alice: r4.sessionNext, bob: sess.bob };
      expect(bytesText(r4.plaintext)).toBe(bMsg);
    }
  });
});

// ────────────────────────────────────────────────────────────────
// 3. DH ratchet activation · root_key rotation
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · DH ratchet activates on reply', () => {
  it("Bob replies · Alice's rootKey rotates on receipt", async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const codecs = makeOneToOneCodecs(alice, bob);
    let sess = bootstrapRatchetSessions();

    // Alice → Bob msg1
    const r1 = await codecs.alice.encode(bob.id, textBytes('a1'), sess.alice);
    sess = { alice: r1.sessionNext, bob: sess.bob };
    const r2 = await codecs.bob.decode(alice.id, r1.wire, sess.bob);
    sess = { alice: sess.alice, bob: r2.sessionNext };
    expect(bytesText(r2.plaintext)).toBe('a1');

    const aliceRootBefore = new Uint8Array(sess.alice.rootKey);

    // Bob → Alice reply · DH ratchet · Alice 측 recv 시 rootKey 회전
    const r3 = await codecs.bob.encode(alice.id, textBytes('b1'), sess.bob);
    sess = { alice: sess.alice, bob: r3.sessionNext };
    const r4 = await codecs.alice.decode(bob.id, r3.wire, sess.alice);
    sess = { alice: r4.sessionNext, bob: sess.bob };
    expect(bytesText(r4.plaintext)).toBe('b1');

    // rootKey 변화 확인
    expect(Array.from(sess.alice.rootKey)).not.toEqual(Array.from(aliceRootBefore));
    // previousCounter · 이전 send chain 길이 = 1
    expect(sess.alice.previousCounter).toBe(1);
  });
});

// ────────────────────────────────────────────────────────────────
// 4. Sealed Sender preserves sender identity
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · sender cert visible to receiver', () => {
  it('Bob sees Alice cert.senderId · signature verified via unsealSender', async () => {
    const alice = await makeParty('alice-42');
    const bob = await makeParty('bob-99');

    // Capture sender cert via a validator hook.
    let observedSenderId: string | null = null;
    let observedTimestamp = 0;

    const alicePriv = privProviderOf(alice);
    const bobPriv = privProviderOf(bob);
    const now = () => 1_700_000_555_000;

    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now,
      senderIdentityPrivProvider: alicePriv,
    });

    const bobCodec = new SignalEnvelopeCodec({
      identityProvider: bob.provider,
      senderId: bob.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: bobPriv,
      senderCertValidator: (cert) => {
        observedSenderId = cert.senderId;
        observedTimestamp = cert.timestamp;
      },
    });

    const sess = bootstrapRatchetSessions();
    const r1 = await aliceCodec.encode(bob.id, textBytes('cert-check'), sess.alice);
    const r2 = await bobCodec.decode(alice.id, r1.wire, sess.bob);

    expect(bytesText(r2.plaintext)).toBe('cert-check');
    expect(observedSenderId).toBe(alice.id);
    expect(observedTimestamp).toBe(1_700_000_555_000);
  });
});

// ────────────────────────────────────────────────────────────────
// 5. Wrong recipient
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · wrong recipient rejected', () => {
  it("Carol can't decode Alice→Bob wire · SealedSenderInvalid", async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const carol = await makeParty('carol');
    const codecs = makeOneToOneCodecs(alice, bob);

    // Carol codec · 자기 priv · Alice → Bob wire 를 · 열려고 시도
    const carolCodec = new SignalEnvelopeCodec({
      identityProvider: carol.provider,
      senderId: carol.id,
      recipientLookup: async () => null,
      now: () => 1,
      recipientPrivProvider: privProviderOf(carol),
    });

    const sess = bootstrapRatchetSessions();
    const r1 = await codecs.alice.encode(bob.id, textBytes('secret'), sess.alice);

    // Carol · Alice 로 자칭 · 봉인 열기 시도 → SealedSenderInvalid
    await expect(carolCodec.decode(alice.id, r1.wire, sess.bob)).rejects.toBeInstanceOf(
      SealedSenderInvalid,
    );
  });
});

// ────────────────────────────────────────────────────────────────
// 6. Corrupted outer envelope
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · corrupted wire', () => {
  it('flip version byte · InvalidWireFormat', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const codecs = makeOneToOneCodecs(alice, bob);
    const sess = bootstrapRatchetSessions();

    const r1 = await codecs.alice.encode(bob.id, textBytes('x'), sess.alice);
    const bad = r1.wire.slice();
    bad[0] = 0xff;

    await expect(codecs.bob.decode(alice.id, bad, sess.bob)).rejects.toBeInstanceOf(
      InvalidWireFormat,
    );
  });

  it('flip byte inside encrypted sender cert · SealedSenderInvalid', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const codecs = makeOneToOneCodecs(alice, bob);
    const sess = bootstrapRatchetSessions();

    const r1 = await codecs.alice.encode(bob.id, textBytes('x'), sess.alice);
    // 후반부 · sealed cert 안 · ct 영역 근처 · bit flip.
    // Wire 는 · [ver(1)] || protobuf(OuterEnvelope). 첫 몇 바이트 이후에 encrypted_sender_cert 필드가 존재.
    // 정확한 offset 은 · protobuf field 순서에 의존 · 여기서는 · sealed cert 내부에 해당할 확률이
    // 매우 높은 · 중간 위치 · 지점을 · 플립하고 · SealedSenderInvalid 또는 InvalidWireFormat 를
    // 예상 (여러 위치를 시도 · fail-closed 만 요구).
    // 안정적 방식: sealed cert 영역이 · 확실히 존재하는 · 후반 절반 부근 (wire 길이 * 2/3).
    const bad = r1.wire.slice();
    const targetIdx = Math.floor((bad.length * 2) / 3);
    bad[targetIdx] = ((bad[targetIdx] as number) ^ 0x80) & 0xff;
    await expect(codecs.bob.decode(alice.id, bad, sess.bob)).rejects.toThrow();
  });
});

// ────────────────────────────────────────────────────────────────
// 7. Group send + fan-out
// ────────────────────────────────────────────────────────────────

describe('GroupEnvelopeCodec · fan-out to Bob and Carol', () => {
  it('Alice creates group, sends to Bob and Carol · each unseal independently', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const carol = await makeParty('carol');
    const groupId = 'group-x';
    const now = () => 1_700_000_777_000;

    // 1. 각 member · own sender chain 초기화
    const aliceMem = makeSenderChainMember();
    const bobMem = makeSenderChainMember();
    const carolMem = makeSenderChainMember();

    // 2. Alice 가 · Bob 과 Carol 에게 · 자기 seed 를 배포. Bob 과 Carol 은 · 자기 state
    //    · otherChains 에 · Alice seed 를 install.
    const bobStateAfterInstall = installSenderChainSeed(bobMem.state, alice.id, aliceMem.seed);
    const carolStateAfterInstall = installSenderChainSeed(carolMem.state, alice.id, aliceMem.seed);

    // 3. Alice codec (encode + fan-out helper 를 위해 · senderIdentityPrivProvider · recipientLookup 필요)
    const aliceCodec = new GroupEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => {
        if (id === bob.id) return new Uint8Array(bob.edPub);
        if (id === carol.id) return new Uint8Array(carol.edPub);
        return null;
      },
      now,
      senderIdentityPrivProvider: privProviderOf(alice),
    });

    // 4. Alice encodeGroup → InnerEnvelope bytes (unsealed)
    const encRes = await aliceCodec.encodeGroup(groupId, textBytes('hi group'), aliceMem.state);
    const aliceStateAfterSend = encRes.stateNext;
    expect(encRes.wire.length).toBeGreaterThan(0);

    // 5. Fan-out · 같은 messageId · timestamp 로 · Bob / Carol 을 위한 · sealed wire 생성
    const sharedMessageId = new Uint8Array(16).fill(0xaa);
    const sharedTs = now();

    const sealedForBob = await sealGroupEnvelopeForRecipientViaConfig(
      encRes.wire,
      bob.id,
      {
        identityProvider: alice.provider,
        senderId: alice.id,
        recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
        now,
        senderIdentityPrivProvider: privProviderOf(alice),
      },
      { messageId: sharedMessageId, timestamp: sharedTs },
    );

    const sealedForCarol = await sealGroupEnvelopeForRecipientViaConfig(
      encRes.wire,
      carol.id,
      {
        identityProvider: alice.provider,
        senderId: alice.id,
        recipientLookup: async (id) => (id === carol.id ? new Uint8Array(carol.edPub) : null),
        now,
        senderIdentityPrivProvider: privProviderOf(alice),
      },
      { messageId: sharedMessageId, timestamp: sharedTs },
    );

    // 6. Bob codec · unseal + decodeGroup
    const bobCodec = new GroupEnvelopeCodec({
      identityProvider: bob.provider,
      senderId: bob.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: privProviderOf(bob),
    });
    const bobUnseal = await unsealGroupEnvelope(sealedForBob, privProviderOf(bob));
    expect(bobUnseal.cert.senderId).toBe(alice.id);
    const bobDecoded = await bobCodec.decodeGroup(
      groupId,
      alice.id,
      bobUnseal.innerEnvelopeBytes,
      bobStateAfterInstall,
    );
    expect(bytesText(bobDecoded.plaintext)).toBe('hi group');

    // 7. Carol · unseal + decodeGroup
    const carolCodec = new GroupEnvelopeCodec({
      identityProvider: carol.provider,
      senderId: carol.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: privProviderOf(carol),
    });
    const carolUnseal = await unsealGroupEnvelope(sealedForCarol, privProviderOf(carol));
    expect(carolUnseal.cert.senderId).toBe(alice.id);
    const carolDecoded = await carolCodec.decodeGroup(
      groupId,
      alice.id,
      carolUnseal.innerEnvelopeBytes,
      carolStateAfterInstall,
    );
    expect(bytesText(carolDecoded.plaintext)).toBe('hi group');

    // Alice 자기 send 상태 · 1 증가
    expect(aliceStateAfterSend.ownChain.messageNumber).toBe(1);
    // 사용된 변수 참조 · lint 회피
    void bobMem;
    void carolMem;
  });
});

// ────────────────────────────────────────────────────────────────
// 8. Group replay defense
// ────────────────────────────────────────────────────────────────

describe('GroupEnvelopeCodec · replay defense', () => {
  it('same wire twice · second decodeGroup fails Replay', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const groupId = 'group-r';
    const now = () => 1;

    const aliceMem = makeSenderChainMember();
    const bobMem = makeSenderChainMember();
    let bobState = installSenderChainSeed(bobMem.state, alice.id, aliceMem.seed);

    const aliceCodec = new GroupEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now,
      senderIdentityPrivProvider: privProviderOf(alice),
    });
    const bobCodec = new GroupEnvelopeCodec({
      identityProvider: bob.provider,
      senderId: bob.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: privProviderOf(bob),
    });

    const encRes = await aliceCodec.encodeGroup(groupId, textBytes('m0'), aliceMem.state);

    // First decode · success · Bob state advances
    const r1 = await bobCodec.decodeGroup(groupId, alice.id, encRes.wire, bobState);
    expect(bytesText(r1.plaintext)).toBe('m0');
    bobState = r1.stateNext;

    // Second decode · same wire · Replay
    await expect(
      bobCodec.decodeGroup(groupId, alice.id, encRes.wire, bobState),
    ).rejects.toBeInstanceOf(GroupReplay);
  });
});

// ────────────────────────────────────────────────────────────────
// 9. Group unknown sender · seed 미배포
// ────────────────────────────────────────────────────────────────

describe('GroupEnvelopeCodec · unknown sender before seed distribution', () => {
  it('Carol receives from Alice before Alice seed installed · UnknownSender', async () => {
    const alice = await makeParty('alice');
    const carol = await makeParty('carol');
    const groupId = 'group-u';
    const now = () => 1;

    const aliceMem = makeSenderChainMember();
    const carolMem = makeSenderChainMember();

    // Carol 은 · Alice seed 를 · 아직 설치하지 않음 (otherChains 비어있음)

    const aliceCodec = new GroupEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === carol.id ? new Uint8Array(carol.edPub) : null),
      now,
      senderIdentityPrivProvider: privProviderOf(alice),
    });
    const carolCodec = new GroupEnvelopeCodec({
      identityProvider: carol.provider,
      senderId: carol.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: privProviderOf(carol),
    });

    const encRes = await aliceCodec.encodeGroup(groupId, textBytes('bootstrap'), aliceMem.state);

    await expect(
      carolCodec.decodeGroup(groupId, alice.id, encRes.wire, carolMem.state),
    ).rejects.toBeInstanceOf(UnknownSender);
  });
});

// ────────────────────────────────────────────────────────────────
// 10. Missing recipient identity
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · recipient lookup null', () => {
  it('recipientLookup returns null · MissingRecipientIdentity', async () => {
    const alice = await makeParty('alice');
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async () => null,
      now: () => 1,
      senderIdentityPrivProvider: privProviderOf(alice),
    });
    const sess = bootstrapRatchetSessions();

    await expect(
      aliceCodec.encode('unknown-user', textBytes('x'), sess.alice),
    ).rejects.toBeInstanceOf(MissingRecipientIdentity);
  });
});

// ────────────────────────────────────────────────────────────────
// Extra · InnerEnvelopeKindMismatch: 1:1 codec receives a group inner envelope
// ────────────────────────────────────────────────────────────────

describe('SignalEnvelopeCodec · inner envelope kind mismatch', () => {
  it('1:1 codec receiving group inner envelope · InnerEnvelopeKindMismatch', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const now = () => 1;

    // Alice sends a group message · Bob unseals but then feeds inner bytes to the 1:1 codec.
    const aliceMem = makeSenderChainMember();
    const groupCodec = new GroupEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now,
      senderIdentityPrivProvider: privProviderOf(alice),
    });
    const encRes = await groupCodec.encodeGroup('g', textBytes('grp'), aliceMem.state);
    const sealed = await sealGroupEnvelopeForRecipientViaConfig(encRes.wire, bob.id, {
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now,
      senderIdentityPrivProvider: privProviderOf(alice),
    });

    const oneToOneBobCodec = new SignalEnvelopeCodec({
      identityProvider: bob.provider,
      senderId: bob.id,
      recipientLookup: async () => null,
      now,
      recipientPrivProvider: privProviderOf(bob),
    });

    const bogusSession: SessionState = bootstrapRatchetSessions().bob;

    await expect(oneToOneBobCodec.decode(alice.id, sealed, bogusSession)).rejects.toBeInstanceOf(
      InnerEnvelopeKindMismatch,
    );
  });
});
