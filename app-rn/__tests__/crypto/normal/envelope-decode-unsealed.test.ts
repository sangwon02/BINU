/**
 * SignalEnvelopeCodec.decodeUnsealed · 이미 연 Sealed Sender 결과로 복호.
 *
 * 수신 경로는 보낸 사람을 알려고 바깥 봉투를 먼저 연다. 그 결과를 그대로 넘겨 같은 바이트를
 * 다시 열지 않는 것이 목적이다 (신원키 DH 한 번 · Android StrongBox 왕복 하나).
 *   1. decode 와 결과(평문 · 다음 세션)가 같다
 *   2. 신원키 DH 는 바깥 봉투를 열 때 한 번뿐이다
 *   3. senderCertValidator · 빈 conversationId · 다른 종류 봉투 검사는 그대로다
 */

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ed25519GenerateKeyPair,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import { ratchetInitInitiator, ratchetInitResponder } from '@/crypto/normal/ratchet';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import {
  EnvelopeCodecError,
  SignalEnvelopeCodec,
  type SenderCertValidator,
} from '@/crypto/normal/envelope';

interface Party {
  id: string;
  edPriv: Uint8Array;
  edPub: Uint8Array;
  provider: MockIdentityKeyProvider;
}

async function makeParty(id: string): Promise<Party> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  return { id, edPriv: new Uint8Array(kp.priv), edPub: new Uint8Array(kp.pub), provider };
}

function bootstrap(): { alice: SessionState; bob: SessionState } {
  const sk = randomBytes(32);
  const spk = x25519GenerateKeyPair();
  const ad = new Uint8Array(64).map((_, i) => i);
  return {
    alice: ratchetInitInitiator({ sk, bobSignedPrekeyPub: spk.pub, associatedData: ad }),
    bob: ratchetInitResponder({
      sk,
      bobSignedPrekeyPriv: spk.priv,
      bobSignedPrekeyPub: spk.pub,
      associatedData: ad,
    }),
  };
}

function aliceCodecFor(alice: Party, bob: Party): SignalEnvelopeCodec {
  return new SignalEnvelopeCodec({
    identityProvider: alice.provider,
    senderId: alice.id,
    recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
    now: () => 1_700_000_000_000,
  });
}

// 프로덕션과 같은 배선 — recipientPrivProvider 없이 identityProvider.dh 로 연다.
function bobCodecFor(
  alice: Party,
  bob: Party,
  senderCertValidator?: SenderCertValidator,
): SignalEnvelopeCodec {
  return new SignalEnvelopeCodec({
    identityProvider: bob.provider,
    senderId: bob.id,
    recipientLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
    now: () => 1_700_000_000_000,
    ...(senderCertValidator !== undefined && { senderCertValidator }),
  });
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const str = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('SignalEnvelopeCodec.decodeUnsealed', () => {
  it('decode 와 같은 평문을 내고, 그 세션으로 다음 메시지도 이어서 연다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const aliceCodec = aliceCodecFor(alice, bob);
    const bobCodec = bobCodecFor(alice, bob);
    const start = bootstrap();
    let aSess = start.alice;
    // 수신 측 래칫은 새 키를 무작위로 뽑으므로 다음 세션 바이트는 매번 다르다 — 두 경로를
    // 각자의 세션으로 끝까지 이어 가며 평문이 같은지 본다.
    let viaDecodeSess = start.bob;
    let viaUnsealedSess = start.bob;

    for (let i = 0; i < 5; i++) {
      const enc = await aliceCodec.encode(bob.id, text(`m-${i}`), aSess);
      aSess = enc.sessionNext;

      const viaDecode = await bobCodec.decode(alice.id, enc.wire, viaDecodeSess);
      const unsealed = await unsealSenderViaProvider(enc.wire, (p) => bob.provider.dh(p));
      const viaUnsealed = await bobCodec.decodeUnsealed(alice.id, unsealed, viaUnsealedSess);

      expect(str(viaUnsealed.plaintext)).toBe(`m-${i}`);
      expect(viaUnsealed.plaintext).toEqual(viaDecode.plaintext);
      viaDecodeSess = viaDecode.sessionNext;
      viaUnsealedSess = viaUnsealed.sessionNext;
    }
  });

  it('신원키 DH 는 바깥 봉투를 열 때 한 번뿐이다 (decode 는 다시 연다)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const aliceCodec = aliceCodecFor(alice, bob);
    const bobCodec = bobCodecFor(alice, bob);
    const sess = bootstrap();
    const enc = await aliceCodec.encode(bob.id, text('hi'), sess.alice);

    const dh = jest.spyOn(bob.provider, 'dh');
    const unsealed = await unsealSenderViaProvider(enc.wire, (p) => bob.provider.dh(p));
    expect(dh).toHaveBeenCalledTimes(1);
    await bobCodec.decodeUnsealed(alice.id, unsealed, sess.bob);
    expect(dh).toHaveBeenCalledTimes(1);

    dh.mockClear();
    await bobCodec.decode(alice.id, enc.wire, sess.bob);
    expect(dh).toHaveBeenCalledTimes(1);
    dh.mockRestore();
  });

  it('senderCertValidator 는 그대로 돈다 · throw 하면 거부', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const seen: string[] = [];
    const bobCodec = bobCodecFor(alice, bob, (cert) => {
      seen.push(cert.senderId);
      throw new Error('policy reject');
    });
    const sess = bootstrap();
    const enc = await aliceCodecFor(alice, bob).encode(bob.id, text('x'), sess.alice);
    const unsealed = await unsealSenderViaProvider(enc.wire, (p) => bob.provider.dh(p));

    await expect(bobCodec.decodeUnsealed(alice.id, unsealed, sess.bob)).rejects.toThrow(
      'policy reject',
    );
    expect(seen).toEqual([alice.id]);
  });

  it('빈 conversationId 는 거부', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const sess = bootstrap();
    const enc = await aliceCodecFor(alice, bob).encode(bob.id, text('x'), sess.alice);
    const unsealed = await unsealSenderViaProvider(enc.wire, (p) => bob.provider.dh(p));

    await expect(
      bobCodecFor(alice, bob).decodeUnsealed('', unsealed, sess.bob),
    ).rejects.toBeInstanceOf(EnvelopeCodecError);
  });

  it('세션이 다르면 열리지 않는다 (복호 단계는 건너뛰지 않는다)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const sess = bootstrap();
    const enc = await aliceCodecFor(alice, bob).encode(bob.id, text('x'), sess.alice);
    const unsealed = await unsealSenderViaProvider(enc.wire, (p) => bob.provider.dh(p));

    await expect(
      bobCodecFor(alice, bob).decodeUnsealed(alice.id, unsealed, bootstrap().bob),
    ).rejects.toThrow();
  });
});
