import {
  ratchetInitInitiator,
  ratchetInitResponder,
  ratchetRecv,
  ratchetSend,
} from '@/crypto/normal/ratchet';
import { randomBytes, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import * as serialization from '@/crypto/normal/session-store/serialization';
import type { SessionState } from '@/crypto/normal/session-store';

function pair() {
  const sk = randomBytes(32);
  const spk = x25519GenerateKeyPair();
  const associatedData = randomBytes(64);
  return {
    alice: ratchetInitInitiator({ sk, bobSignedPrekeyPub: spk.pub, associatedData }),
    bob: ratchetInitResponder({
      sk,
      bobSignedPrekeyPriv: spk.priv,
      bobSignedPrekeyPub: spk.pub,
      associatedData,
    }),
  };
}
function secretBuffers(state: SessionState): Uint8Array[] {
  return [
    state.rootKey,
    state.sendChain.dhPriv,
    state.sendChain.chainKey,
    ...(state.recvChain ? [state.recvChain.chainKey] : []),
    ...state.skippedMessageKeys.values(),
  ];
}
afterEach(() => {
  jest.restoreAllMocks();
});
it('wipes a failed DH-ratchet clone and preserves the original session for a valid retry', async () => {
  const p = pair();
  const plaintext = new TextEncoder().encode('message');
  const sent = await ratchetSend(p.alice, plaintext);
  const before = serialization.encodeSessionState(p.bob);
  const wipe = jest.spyOn(serialization, 'zeroizeSessionState');
  const damaged = sent.envelope.ciphertext.slice();
  damaged[0] ^= 1;
  await expect(ratchetRecv(p.bob, { ...sent.envelope, ciphertext: damaged })).rejects.toThrow();
  expect(wipe).toHaveBeenCalledTimes(1);
  expect(secretBuffers(wipe.mock.calls[0][0]).every((key) => key.every((byte) => byte === 0))).toBe(
    true,
  );
  expect(serialization.encodeSessionState(p.bob)).toBe(before);
  expect((await ratchetRecv(p.bob, sent.envelope)).plaintext).toEqual(plaintext);
});
it('failed skipped-key authentication leaves the caller key usable and only wipes its private copy', async () => {
  const p = pair();
  const plaintext = new TextEncoder().encode('out of order');
  const first = await ratchetSend(p.alice, plaintext);
  const second = await ratchetSend(first.sessionNext, plaintext);
  const third = await ratchetSend(second.sessionNext, plaintext);
  const received = await ratchetRecv(p.bob, third.envelope);
  const state = received.sessionNext;
  expect(state.skippedMessageKeys.size).toBe(2);
  const before = serialization.encodeSessionState(state);
  const originalKeys = [...state.skippedMessageKeys.values()];
  const copies = originalKeys.map((key) => key.slice());
  const damaged = first.envelope.ciphertext.slice();
  damaged[0] ^= 1;
  await expect(ratchetRecv(state, { ...first.envelope, ciphertext: damaged })).rejects.toThrow();
  expect(serialization.encodeSessionState(state)).toBe(before);
  expect(originalKeys).toEqual(copies);
  const retry = await ratchetRecv(state, first.envelope);
  expect(retry.plaintext).toEqual(plaintext);
  expect(retry.sessionNext.skippedMessageKeys.size).toBe(1);
  expect(originalKeys).toEqual(copies);
  serialization.zeroizeSessionState(retry.sessionNext);
  expect(serialization.encodeSessionState(state)).toBe(before);
  expect((await ratchetRecv(state, second.envelope)).plaintext).toEqual(plaintext);
});
it('wipes clones rejected before AEAD because the skip bound is exceeded', async () => {
  const p = pair();
  const sent = await ratchetSend(p.alice, new Uint8Array([1]));
  const wipe = jest.spyOn(serialization, 'zeroizeSessionState');
  const before = serialization.encodeSessionState(p.bob);
  await expect(
    ratchetRecv(p.bob, {
      ...sent.envelope,
      header: { ...sent.envelope.header, messageNumber: 0xffffffff },
    }),
  ).rejects.toThrow();
  expect(wipe).toHaveBeenCalledTimes(1);
  expect(secretBuffers(wipe.mock.calls[0][0]).every((key) => key.every((byte) => byte === 0))).toBe(
    true,
  );
  expect(serialization.encodeSessionState(p.bob)).toBe(before);
});
