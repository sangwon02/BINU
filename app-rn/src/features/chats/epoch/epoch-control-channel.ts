import { z } from 'zod';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519Verify, randomBytes, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import { ratchetRecv } from '@/crypto/normal/ratchet';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import type { SessionState } from '@/crypto/normal/session-store';
import { zeroizeSessionState } from '@/crypto/normal/session-store/serialization';
import { decodeInnerEnvelope } from '@/crypto/normal/wire';
import {
  encodeFirstEnvelope,
  initiateOutboundSession,
  respondInboundSession,
} from '../normal-session-bootstrap';
import type { EpochControlTransport } from './epoch-grants';

const PROFILE = 'binu-epoch-control-v1';
const TIMEOUT = 5000;
const LIMIT = 128;
const MAX_FRAME = 65536;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const id = z.string().min(1).max(128);
function bytesSchema(length: number) {
  return z.string().refine((value) => {
    try {
      const bytes = fromBase64(value);
      return bytes.length === length && toBase64(bytes) === value;
    } catch {
      return false;
    }
  });
}
const nonce = bytesSchema(16);
const key = bytesSchema(32);
const signature = bytesSchema(64);
const helloSchema = z
  .object({
    profile: z.literal(PROFILE),
    kind: z.literal('hello'),
    initiator: id,
    responder: id,
    channel: nonce,
    initiatorIdentity: key,
    responderIdentity: key,
    signature,
  })
  .strict();
const bundleSchema = z
  .object({
    profile: z.literal(PROFILE),
    kind: z.literal('bundle'),
    initiator: id,
    responder: id,
    channel: nonce,
    challenge: nonce,
    initiatorIdentity: key,
    responderIdentity: key,
    spk: key,
    opk: key,
    spkSignature: signature,
    signature,
  })
  .strict();
const dataSchema = z
  .object({
    profile: z.literal(PROFILE),
    kind: z.literal('data'),
    channel: nonce,
    challenge: nonce,
    wire: z.string().min(1).max(MAX_FRAME),
  })
  .strict();
const frameSchema = z.discriminatedUnion('kind', [helloSchema, bundleSchema, dataSchema]);
const rpcSchema = z
  .object({
    profile: z.literal(PROFILE),
    channel: nonce,
    challenge: nonce,
    requestId: nonce,
    kind: z.enum(['request', 'response', 'error']),
    payload: z.unknown(),
  })
  .strict();

export interface EpochControlWire {
  /** Live-only, bounded transport: resolve after handing off, never wait for a peer reply. */
  send(peer: string, payload: unknown): Promise<void>;
  subscribe(handler: (senderId: string, payload: unknown) => void): () => void;
}
export interface EpochControlChannelOptions {
  userId: string;
  identityProvider: IdentityKeyProvider;
  /** Previously authenticated/pinned account identity, not an arbitrary handshake public key. */
  identityLookup(peer: string): Promise<Uint8Array | null>;
  wire: EpochControlWire;
  isReady(): boolean;
  now(): number;
  handleRequest(peer: string, payload: unknown): Promise<unknown>;
  onPeerReset?(peer: string): void;
}
export interface EpochControlChannel extends EpochControlTransport {
  transport: EpochControlTransport;
  /** Run on lock, detach, logout, connection replacement and peer revocation. */
  clear(peer?: string): void;
  close(): void;
}
interface Channel {
  peer: string;
  id: string;
  challenge: string | null;
  outbound: boolean;
  ownIdentity: Uint8Array;
  remoteIdentity: Uint8Array;
  state: SessionState | null;
  bootstrap?: { ekPub: Uint8Array; usedOneTimePrekeyId: number | null };
  material?: {
    spk: { priv: Uint8Array; pub: Uint8Array };
    opk: { priv: Uint8Array; pub: Uint8Array };
  };
  live: boolean;
  expires: ReturnType<typeof setTimeout> | null;
  queue: Promise<void>;
  ready: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
  seen: Set<string>;
}
interface Pending {
  peer: string;
  channel: Channel | null;
  timer: ReturnType<typeof setTimeout>;
  resolve(result: { senderId: string; payload: unknown }): void;
  reject(error: Error): void;
}
function json(value: unknown): Uint8Array {
  const result = encoder.encode(JSON.stringify(value));
  if (result.length > MAX_FRAME / 2) throw new Error('epoch_control_payload_too_large');
  return result;
}
function helloTranscript(frame: z.infer<typeof helloSchema>): Uint8Array {
  return json([
    PROFILE,
    'hello',
    frame.initiator,
    frame.responder,
    frame.channel,
    frame.initiatorIdentity,
    frame.responderIdentity,
  ]);
}
function bundleTranscript(frame: z.infer<typeof bundleSchema>): Uint8Array {
  return json([
    PROFILE,
    'bundle',
    frame.initiator,
    frame.responder,
    frame.channel,
    frame.challenge,
    frame.initiatorIdentity,
    frame.responderIdentity,
    frame.spk,
    frame.opk,
    frame.spkSignature,
  ]);
}

/**
 * A separate, live-only Signal conversation. No session, prekey, grant, plaintext or control
 * ciphertext is persisted. Each direction can initiate its own channel, so simultaneous RPCs
 * cannot overwrite each other's Double Ratchet. The signed challenge binds fresh RAM prekeys
 * to both trusted identities; the first encrypted RPC proves possession and binds both nonces.
 */
export function createEpochControlChannel(
  options: EpochControlChannelOptions,
): EpochControlChannel {
  id.parse(options.userId);
  // options.now() is a monotonic timeout clock (performance.now in the app).
  // Signal protobuf timestamps and prekey freshness require integer epoch milliseconds.
  const wireNow = () => Date.now();
  const channels = new Map<string, Channel>();
  const outbound = new Map<string, Promise<Channel>>();
  const pending = new Map<string, Pending>();
  const revisions = new Map<string, object>();
  let closed = false;
  let receiving = 0;
  function assertReady() {
    if (closed || !options.isReady()) throw new Error('epoch_control_locked');
  }
  function check(channel: Channel) {
    assertReady();
    if (!channel.live || channels.get(channel.id) !== channel)
      throw new Error('epoch_control_cleared');
  }
  function retire(channel: Channel, reason = 'epoch_control_cleared') {
    if (!channel.live) return;
    channel.live = false;
    channels.delete(channel.id);
    if (channel.expires) clearTimeout(channel.expires);
    channel.expires = null;
    if (channel.state) zeroizeSessionState(channel.state);
    channel.state = null;
    channel.material?.spk.priv.fill(0);
    channel.material?.opk.priv.fill(0);
    channel.material = undefined;
    channel.bootstrap = undefined;
    channel.seen.clear();
    channel.reject(new Error(reason));
    for (const [requestId, request] of pending) {
      if (request.channel !== channel) continue;
      clearTimeout(request.timer);
      pending.delete(requestId);
      request.reject(new Error(reason));
    }
    if (channel.outbound) outbound.delete(channel.peer);
  }
  function clear(peer?: string) {
    if (peer === undefined) {
      revisions.clear();
      outbound.clear();
    } else {
      revisions.delete(peer);
      outbound.delete(peer);
    }
    for (const channel of [...channels.values()])
      if (peer === undefined || channel.peer === peer) retire(channel);
    for (const [requestId, request] of pending) {
      if (peer !== undefined && request.peer !== peer) continue;
      pending.delete(requestId);
      clearTimeout(request.timer);
      request.reject(new Error('epoch_control_cleared'));
    }
  }
  function revision(peer: string): object {
    let value = revisions.get(peer);
    if (!value) {
      if (revisions.size >= LIMIT) throw new Error('epoch_control_capacity');
      value = {};
      revisions.set(peer, value);
    }
    return value;
  }
  function checkRevision(peer: string, value: object) {
    assertReady();
    if (revisions.get(peer) !== value) throw new Error('epoch_control_cleared');
  }
  async function identities(peer: string) {
    id.parse(peer);
    if (peer === options.userId) throw new Error('epoch_control_peer_invalid');
    const [own, remote] = await Promise.all([
      options.identityProvider.identityPub(),
      options.identityLookup(peer),
    ]);
    if (own.length !== 32 || remote?.length !== 32)
      throw new Error('epoch_control_trusted_identity_required');
    return { own, remote };
  }
  function makeChannel(
    peer: string,
    channelId: string,
    outgoing: boolean,
    own: Uint8Array,
    remote: Uint8Array,
  ) {
    if (channels.size >= LIMIT || channels.has(channelId))
      throw new Error('epoch_control_capacity');
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const ready = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void ready.catch(() => undefined);
    const channel: Channel = {
      peer,
      id: channelId,
      challenge: null,
      outbound: outgoing,
      ownIdentity: own,
      remoteIdentity: remote,
      state: null,
      live: true,
      expires: null,
      queue: Promise.resolve(),
      ready,
      resolve,
      reject,
      seen: new Set(),
    };
    channels.set(channelId, channel);
    channel.expires = setTimeout(() => retire(channel, 'epoch_control_handshake_timeout'), TIMEOUT);
    return channel;
  }
  function serial<T>(channel: Channel, operation: () => Promise<T>): Promise<T> {
    const result = channel.queue.then(() => {
      check(channel);
      return operation();
    });
    channel.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  function commit(channel: Channel, next: SessionState) {
    try {
      check(channel);
    } catch (error) {
      zeroizeSessionState(next);
      throw error;
    }
    if (channel.state) zeroizeSessionState(channel.state);
    channel.state = next;
  }
  function established(channel: Channel) {
    if (channel.expires) clearTimeout(channel.expires);
    channel.expires = null;
    channel.resolve();
  }
  async function sendFrame(channel: Channel, frame: unknown) {
    check(channel);
    try {
      await options.wire.send(channel.peer, frame);
      check(channel);
    } catch (error) {
      retire(channel, 'epoch_control_send_failed');
      throw error;
    }
  }
  async function getOutbound(peer: string): Promise<Channel> {
    assertReady();
    const existing = outbound.get(peer);
    if (existing) return existing;
    const token = revision(peer);
    const promise = (async () => {
      const { own, remote } = await identities(peer);
      checkRevision(peer, token);
      if (![...pending.values()].some((entry) => entry.peer === peer))
        throw new Error('epoch_control_timeout');
      const channel = makeChannel(peer, toBase64(randomBytes(16)), true, own, remote);
      try {
        const hello: z.infer<typeof helloSchema> = {
          profile: PROFILE,
          kind: 'hello',
          initiator: options.userId,
          responder: peer,
          channel: channel.id,
          initiatorIdentity: toBase64(own),
          responderIdentity: toBase64(remote),
          signature: '',
        };
        hello.signature = toBase64(await options.identityProvider.sign(helloTranscript(hello)));
        await sendFrame(channel, hello);
        await channel.ready;
        check(channel);
        return channel;
      } catch (error) {
        retire(channel);
        throw error;
      }
    })();
    outbound.set(peer, promise);
    void promise.catch(() => {
      if (outbound.get(peer) === promise) outbound.delete(peer);
    });
    return promise;
  }
  async function receiveHello(peer: string, hello: z.infer<typeof helloSchema>) {
    if (
      hello.initiator !== peer ||
      hello.responder !== options.userId ||
      channels.has(hello.channel)
    )
      return;
    const token = revision(peer);
    const { own, remote } = await identities(peer);
    checkRevision(peer, token);
    if (
      hello.initiatorIdentity !== toBase64(remote) ||
      hello.responderIdentity !== toBase64(own) ||
      !ed25519Verify(remote, helloTranscript(hello), fromBase64(hello.signature))
    )
      throw new Error('epoch_control_hello_invalid');
    // Bound pending allocations; an old signed hello cannot replace an established channel.
    if (
      [...channels.values()].some(
        (entry) => entry.peer === peer && !entry.outbound && entry.expires !== null,
      )
    )
      return;
    const channel = makeChannel(peer, hello.channel, false, own, remote);
    try {
      channel.challenge = toBase64(randomBytes(16));
      channel.material = { spk: x25519GenerateKeyPair(), opk: x25519GenerateKeyPair() };
      const spkInput = new Uint8Array(33);
      spkInput[0] = 5;
      spkInput.set(channel.material.spk.pub, 1);
      const bundle: z.infer<typeof bundleSchema> = {
        profile: PROFILE,
        kind: 'bundle',
        initiator: peer,
        responder: options.userId,
        channel: channel.id,
        challenge: channel.challenge,
        initiatorIdentity: toBase64(remote),
        responderIdentity: toBase64(own),
        spk: toBase64(channel.material.spk.pub),
        opk: toBase64(channel.material.opk.pub),
        spkSignature: toBase64(await options.identityProvider.sign(spkInput)),
        signature: '',
      };
      check(channel);
      bundle.signature = toBase64(await options.identityProvider.sign(bundleTranscript(bundle)));
      await sendFrame(channel, bundle);
    } catch (error) {
      retire(channel);
      throw error;
    }
  }
  async function receiveBundle(peer: string, bundle: z.infer<typeof bundleSchema>) {
    const channel = channels.get(bundle.channel);
    if (!channel || channel.peer !== peer || !channel.outbound) return;
    await serial(channel, async () => {
      if (channel.state || channel.challenge) return;
      if (
        bundle.initiator !== options.userId ||
        bundle.responder !== peer ||
        bundle.initiatorIdentity !== toBase64(channel.ownIdentity) ||
        bundle.responderIdentity !== toBase64(channel.remoteIdentity) ||
        !ed25519Verify(
          channel.remoteIdentity,
          bundleTranscript(bundle),
          fromBase64(bundle.signature),
        )
      )
        throw new Error('epoch_control_bundle_invalid');
      const started = await initiateOutboundSession({
        identityProvider: options.identityProvider,
        identityPub: channel.ownIdentity,
        bundle: {
          userId: peer,
          identityPub: channel.remoteIdentity,
          signedPrekeyPub: fromBase64(bundle.spk),
          signedPrekeySignature: fromBase64(bundle.spkSignature),
          signedPrekeyTimestamp: wireNow(),
          oneTimePrekeyId: 1,
          oneTimePrekeyPub: fromBase64(bundle.opk),
        },
      });
      commit(channel, started.session);
      channel.bootstrap = { ekPub: started.ekPub, usedOneTimePrekeyId: 1 };
      channel.challenge = bundle.challenge;
      established(channel);
    });
  }
  async function sendRpc(
    channel: Channel,
    requestId: string,
    kind: 'request' | 'response' | 'error',
    payload: unknown,
  ) {
    await serial(channel, async () => {
      if (!channel.state || !channel.challenge) throw new Error('epoch_control_not_established');
      const plain = json({
        profile: PROFILE,
        channel: channel.id,
        challenge: channel.challenge,
        requestId,
        kind,
        payload,
      });
      let encoded: { wire: Uint8Array; sessionNext: SessionState } | undefined;
      try {
        if (channel.bootstrap) {
          encoded = await encodeFirstEnvelope({
            session: channel.state,
            plaintext: plain,
            ...channel.bootstrap,
            senderId: options.userId,
            senderIdentityPub: channel.ownIdentity,
            senderIdentityProvider: options.identityProvider,
            recipientId: channel.peer,
            recipientIdentityPub: channel.remoteIdentity,
            timestamp: wireNow(),
            messageId: randomBytes(16),
          });
        } else {
          const codec = new SignalEnvelopeCodec({
            identityProvider: options.identityProvider,
            senderId: options.userId,
            recipientLookup: async (peer) =>
              peer === channel.peer ? channel.remoteIdentity : null,
            now: wireNow,
          });
          encoded = await codec.encode(channel.peer, plain, channel.state);
        }
        commit(channel, encoded.sessionNext);
        channel.bootstrap = undefined;
        await sendFrame(channel, {
          profile: PROFILE,
          kind: 'data',
          channel: channel.id,
          challenge: channel.challenge,
          wire: toBase64(encoded.wire),
        });
      } finally {
        plain.fill(0);
        encoded?.wire.fill(0);
      }
    });
  }
  async function receiveData(peer: string, frame: z.infer<typeof dataSchema>) {
    const channel = channels.get(frame.channel);
    if (!channel || channel.peer !== peer || frame.challenge !== channel.challenge) return;
    const rpc = await serial(channel, async () => {
      const wire = fromBase64(frame.wire);
      if (toBase64(wire) !== frame.wire) throw new Error('epoch_control_wire_invalid');
      const opened = await unsealSenderViaProvider(wire, (pub) => options.identityProvider.dh(pub));
      check(channel);
      if (
        opened.recipientId !== options.userId ||
        opened.cert.senderId !== peer ||
        toBase64(opened.cert.senderIdentityPub) !== toBase64(channel.remoteIdentity)
      )
        throw new Error('epoch_control_sender_invalid');
      const inner = decodeInnerEnvelope(opened.innerEnvelopeBytes);
      if (!inner.oneToOne || inner.group) throw new Error('epoch_control_signal_required');
      const message = inner.oneToOne;
      let initial: SessionState | undefined;
      let next: SessionState | undefined;
      let plaintext: Uint8Array | undefined;
      try {
        if (!channel.state) {
          const material = channel.material;
          if (!material || !message.ekPub || message.oneTimePrekeyId !== 1)
            throw new Error('epoch_control_bootstrap_required');
          const spk = material.spk.priv.slice();
          const opk = material.opk.priv.slice();
          try {
            const result = await respondInboundSession({
              ekPub: message.ekPub,
              senderIdentityPub: channel.remoteIdentity,
              usedOneTimePrekeyId: 1,
              bobIdentityProvider: options.identityProvider,
              bobIdentityPub: channel.ownIdentity,
              bobSignedPrekeyPriv: spk,
              bobSignedPrekeyPub: material.spk.pub,
              bobOneTimePrekeyPriv: opk,
            });
            initial = result.session;
          } finally {
            spk.fill(0);
            opk.fill(0);
          }
        }
        check(channel);
        const state = channel.state ?? initial;
        if (!state) throw new Error('epoch_control_state_missing');
        const decoded = await ratchetRecv(state, {
          header: {
            dhPub: message.dhPub,
            previousCounter: message.previousCounter,
            messageNumber: message.messageNumber,
          },
          ciphertext: message.ciphertext,
        });
        next = decoded.sessionNext;
        plaintext = decoded.plaintext;
        const value = rpcSchema.parse(JSON.parse(decoder.decode(plaintext)));
        if (
          value.channel !== channel.id ||
          value.challenge !== channel.challenge ||
          (channel.outbound ? value.kind === 'request' : value.kind !== 'request')
        )
          throw new Error('epoch_control_context_mismatch');
        check(channel);
        // Consume RAM prekeys only after the full ratchet ciphertext/context authenticates.
        commit(channel, next);
        next = undefined;
        channel.material?.spk.priv.fill(0);
        channel.material?.opk.priv.fill(0);
        channel.material = undefined;
        if (channel.expires) {
          let replaced = false;
          for (const previous of [...channels.values()]) {
            if (
              previous !== channel &&
              previous.peer === peer &&
              !previous.outbound &&
              previous.expires === null
            ) {
              retire(previous);
              replaced = true;
            }
          }
          established(channel);
          if (replaced) options.onPeerReset?.(peer);
          check(channel);
        }
        return value;
      } finally {
        if (initial) zeroizeSessionState(initial);
        if (next) zeroizeSessionState(next);
        plaintext?.fill(0);
      }
    });
    check(channel);
    if (rpc.kind !== 'request') {
      const request = pending.get(rpc.requestId);
      if (!request || request.channel !== channel) return;
      pending.delete(rpc.requestId);
      clearTimeout(request.timer);
      if (rpc.kind === 'error') request.reject(new Error('epoch_control_remote_rejected'));
      else request.resolve({ senderId: peer, payload: rpc.payload });
      return;
    }
    if (channel.seen.has(rpc.requestId)) return;
    if (channel.seen.size >= 4096) {
      retire(channel, 'epoch_control_rotate_required');
      return;
    }
    channel.seen.add(rpc.requestId);
    const receivedAt = options.now();
    try {
      const response = await options.handleRequest(peer, rpc.payload);
      check(channel);
      if (options.now() - receivedAt >= TIMEOUT) return;
      await sendRpc(channel, rpc.requestId, 'response', response);
    } catch {
      if (channel.live && options.isReady()) await sendRpc(channel, rpc.requestId, 'error', null);
    }
  }
  async function receive(peer: string, payload: unknown) {
    assertReady();
    if (
      typeof payload !== 'object' ||
      payload === null ||
      JSON.stringify(payload).length > MAX_FRAME
    )
      return;
    const frame = frameSchema.parse(payload);
    if (frame.kind === 'hello') await receiveHello(peer, frame);
    else if (frame.kind === 'bundle') await receiveBundle(peer, frame);
    else await receiveData(peer, frame);
  }
  const unsubscribe = options.wire.subscribe((peer, payload) => {
    // Stale/unauthenticated traffic cannot mutate grants or reset a valid session.
    if (receiving >= LIMIT) return;
    receiving += 1;
    void receive(peer, payload)
      .catch(() => undefined)
      .finally(() => {
        receiving -= 1;
      });
  });
  function request(
    peer: string,
    payload: unknown,
  ): Promise<{ senderId: string; payload: unknown }> {
    try {
      assertReady();
      id.parse(peer);
      json(payload).fill(0);
    } catch (error) {
      return Promise.reject(error);
    }
    if (pending.size >= LIMIT) return Promise.reject(new Error('epoch_control_capacity'));
    const requestId = toBase64(randomBytes(16));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = pending.get(requestId);
        pending.delete(requestId);
        // A live-only channel has no recovery queue. Reconnect with fresh RAM prekeys next time.
        if (entry?.channel) retire(entry.channel, 'epoch_control_timeout');
        reject(new Error('epoch_control_timeout'));
      }, TIMEOUT);
      const entry: Pending = { peer, channel: null, timer, resolve, reject };
      pending.set(requestId, entry);
      void (async () => {
        const channel = await getOutbound(peer);
        check(channel);
        if (pending.get(requestId) !== entry) return;
        entry.channel = channel;
        await sendRpc(channel, requestId, 'request', payload);
      })().catch((error: unknown) => {
        if (pending.get(requestId) !== entry) return;
        pending.delete(requestId);
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  return {
    request,
    transport: { request },
    clear,
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      clear();
    },
  };
}
