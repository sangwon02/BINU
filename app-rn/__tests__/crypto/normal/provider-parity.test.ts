/**
 * Provider-based crypto parity tests · Phase 1 M9 refactor.
 *
 * Locks the invariant that the raw-priv APIs and the provider-based APIs
 * produce byte-identical outputs (or, for sealed-sender, mutually decryptable
 * wires) for the same identity keypair. Guards against future drift when we
 * move production callers off the raw-priv APIs.
 *
 * Covered:
 *   1. `x3dhRespond` vs `x3dhRespondViaProvider` — same 32B SK.
 *   2. `sealSender` (raw) → `unsealSenderViaProvider` (provider) round-trips.
 *   3. `sealSenderViaProvider` (provider) → `unsealSender` (raw) round-trips.
 *   4. `sealSenderCert` (raw) and `sealSenderCertViaSign` (provider) both
 *      produce byte-equal signatures for the same body (Ed25519 is
 *      deterministic per RFC 8032).
 */

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  eciesDecryptSenderCert,
  eciesDecryptSenderCertViaDh,
  eciesEncryptSenderCert,
  sealSender,
  sealSenderCert,
  sealSenderCertViaSign,
  sealSenderViaProvider,
  unsealSender,
  unsealSenderViaProvider,
} from '@/crypto/normal/sealed-sender';
import {
  x3dhInitiate,
  x3dhRespond,
  x3dhRespondViaProvider,
  signSignedPrekey,
  type PreKeyBundle,
} from '@/crypto/normal/x3dh';

interface Party {
  edPriv: Uint8Array;
  edPub: Uint8Array;
  provider: MockIdentityKeyProvider;
  id: string;
}

async function makeParty(id: string): Promise<Party> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  return {
    edPriv: new Uint8Array(kp.priv),
    edPub: new Uint8Array(kp.pub),
    provider,
    id,
  };
}

function bytesEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function buildBundle(
  bob: Party,
  withOtp: boolean,
): Promise<{
  bundle: PreKeyBundle;
  spkPriv: Uint8Array;
  spkPub: Uint8Array;
  otpPriv: Uint8Array | null;
}> {
  const spk = x25519GenerateKeyPair();
  const sig = signSignedPrekey(bob.edPriv, spk.pub);
  const otp = withOtp ? x25519GenerateKeyPair() : null;
  const bundle: PreKeyBundle = {
    userId: bob.id,
    identityPub: bob.edPub,
    signedPrekeyPub: spk.pub,
    signedPrekeySignature: sig,
    signedPrekeyTimestamp: 1_700_000_000_000,
    oneTimePrekeyPub: otp !== null ? otp.pub : null,
    oneTimePrekeyId: otp !== null ? 7 : null,
  };
  return { bundle, spkPriv: spk.priv, spkPub: spk.pub, otpPriv: otp !== null ? otp.priv : null };
}

describe('x3dhRespond vs x3dhRespondViaProvider · SK parity', () => {
  it('produces the same 32B SK for the same inputs (with OTP)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const built = await buildBundle(bob, true);

    const initiator = await x3dhInitiate(built.bundle, alice.edPriv, alice.edPub);

    const rawSk = await x3dhRespond({
      ekPub: initiator.ekPub,
      senderIdentityPub: alice.edPub,
      usedOneTimePrekeyId: initiator.usedOneTimePrekeyId,
      bobIdentityPriv: bob.edPriv,
      bobIdentityPub: bob.edPub,
      bobSignedPrekeyPriv: built.spkPriv,
      bobOneTimePrekeyPriv: built.otpPriv,
    });
    const providerSk = await x3dhRespondViaProvider({
      ekPub: initiator.ekPub,
      senderIdentityPub: alice.edPub,
      usedOneTimePrekeyId: initiator.usedOneTimePrekeyId,
      bobIdentityDh: (peerPub) => bob.provider.dh(peerPub),
      bobIdentityPub: bob.edPub,
      bobSignedPrekeyPriv: built.spkPriv,
      bobOneTimePrekeyPriv: built.otpPriv,
    });
    expect(bytesEq(rawSk, providerSk)).toBe(true);
    // Alice matches too.
    expect(bytesEq(rawSk, initiator.sharedSecret)).toBe(true);
  });

  it('produces the same 32B SK when OTP is absent (DH4 omitted)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const built = await buildBundle(bob, false);
    const initiator = await x3dhInitiate(built.bundle, alice.edPriv, alice.edPub);
    const rawSk = await x3dhRespond({
      ekPub: initiator.ekPub,
      senderIdentityPub: alice.edPub,
      usedOneTimePrekeyId: null,
      bobIdentityPriv: bob.edPriv,
      bobIdentityPub: bob.edPub,
      bobSignedPrekeyPriv: built.spkPriv,
      bobOneTimePrekeyPriv: null,
    });
    const providerSk = await x3dhRespondViaProvider({
      ekPub: initiator.ekPub,
      senderIdentityPub: alice.edPub,
      usedOneTimePrekeyId: null,
      bobIdentityDh: (peerPub) => bob.provider.dh(peerPub),
      bobIdentityPub: bob.edPub,
      bobSignedPrekeyPriv: built.spkPriv,
      bobOneTimePrekeyPriv: null,
    });
    expect(bytesEq(rawSk, providerSk)).toBe(true);
  });
});

describe('sealSender · raw ↔ provider round-trip', () => {
  const messageId = new Uint8Array(16).fill(0xab);
  const innerBytes = new Uint8Array(64).fill(0xcd);
  const ts = 1_700_000_555_000;

  it('raw sealSender → unsealSenderViaProvider decodes with the same cert', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: innerBytes,
      timestamp: ts,
      messageId,
    });
    const result = await unsealSenderViaProvider(wire, (peerPub) => bob.provider.dh(peerPub));
    expect(result.cert.senderId).toBe(alice.id);
    expect(bytesEq(result.cert.senderIdentityPub, alice.edPub)).toBe(true);
    expect(bytesEq(result.innerEnvelopeBytes, innerBytes)).toBe(true);
    expect(bytesEq(result.messageId, messageId)).toBe(true);
  });

  it('sealSenderViaProvider → unsealSender decodes with the same cert', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const wire = await sealSenderViaProvider({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderSign: (msg) => alice.provider.sign(msg),
      innerEnvelopeBytes: innerBytes,
      timestamp: ts,
      messageId,
    });
    const result = unsealSender(wire, bob.edPriv);
    expect(result.cert.senderId).toBe(alice.id);
    expect(bytesEq(result.cert.senderIdentityPub, alice.edPub)).toBe(true);
    expect(bytesEq(result.innerEnvelopeBytes, innerBytes)).toBe(true);
  });
});

describe('SenderCert signature parity (Ed25519 is deterministic)', () => {
  it('sealSenderCert and sealSenderCertViaSign yield the same 64B signature', async () => {
    const alice = await makeParty('alice');
    const ts = 1_700_000_777_000;
    const rawCert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
    });
    const providerCert = await sealSenderCertViaSign({
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
      sign: (msg) => alice.provider.sign(msg),
    });
    expect(bytesEq(rawCert.signature, providerCert.signature)).toBe(true);
  });
});

describe('eciesDecryptSenderCert · raw ↔ provider parity', () => {
  it('provider-based decrypt returns the same cert as raw', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 1,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    const rawResult = eciesDecryptSenderCert(bob.edPriv, sealed);
    const providerResult = await eciesDecryptSenderCertViaDh(
      (peerPub) => bob.provider.dh(peerPub),
      sealed,
    );
    expect(rawResult.senderId).toBe(providerResult.senderId);
    expect(bytesEq(rawResult.senderIdentityPub, providerResult.senderIdentityPub)).toBe(true);
    expect(bytesEq(rawResult.signature, providerResult.signature)).toBe(true);
    expect(rawResult.timestamp).toBe(providerResult.timestamp);
  });
});
