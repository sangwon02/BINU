import { z } from 'zod';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { ratchetRecv } from '@/crypto/normal/ratchet';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import type { SessionState } from '@/crypto/normal/session-store';
import {
  decodeSessionState,
  encodeSessionState,
  zeroizeSessionState,
} from '@/crypto/normal/session-store/serialization';
import { decodeInnerEnvelope } from '@/crypto/normal/wire';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import { validateHeader, type PersonalMessageHeader } from '@/crypto/secret-epoch';

import {
  encodeFirstEnvelope,
  initiateOutboundSession,
  respondInboundSession,
} from '../normal-session-bootstrap';
import type { EpochTransaction } from './epoch-message-store';
import type { EpochBodySignal } from './epoch-messages';

export interface EpochRespondMaterial {
  identityPub: Uint8Array;
  signedPrekeyPriv: Uint8Array;
  signedPrekeyPub: Uint8Array;
  oneTimePrekeyPriv: Uint8Array | null;
}

export interface EpochBodySignalOptions {
  userId: string;
  identityProvider: IdentityKeyProvider;
  /** Returns a previously trusted/pinned identity; a newly fetched self-signed cert is insufficient. */
  identityLookup(peerId: string): Promise<Uint8Array | null>;
  /** Must use the dedicated epoch-body prekey namespace, never normal/control prekeys. */
  fetchBundle(header: PersonalMessageHeader): Promise<PreKeyBundle>;
  /**
   * Loads dedicated body prekeys and stages OPK removal in this exact transaction.
   * Returns owned private-key copies, which the adapter zeroizes. Missing OPKs must reject.
   * Do not call the legacy popOneTimePrekeyForRespond or persist outside tx.
   */
  loadRespondMaterial(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    oneTimePrekeyId: number | null,
  ): Promise<EpochRespondMaterial>;
  now(): number;
}

const uint32 = z.number().int().min(0).max(0xffff_ffff);
function base64Bytes(length: number) {
  return z.string().refine((value) => {
    try {
      const bytes = fromBase64(value);
      const valid = bytes.length === length && toBase64(bytes) === value;
      bytes.fill(0);
      return valid;
    } catch {
      return false;
    }
  }, `expected canonical base64 for ${length} bytes`);
}
const key32 = base64Bytes(32);
const persistedStateSchema = z
  .object({
    rootKey: key32,
    sendChain: z
      .object({ dhPriv: key32, dhPub: key32, chainKey: key32, messageNumber: uint32 })
      .strict(),
    recvChain: z
      .object({ dhPub: key32, chainKey: key32, messageNumber: uint32 })
      .strict()
      .nullable(),
    skippedMessageKeys: z.record(z.string(), key32),
    previousCounter: uint32,
    associatedData: base64Bytes(64),
  })
  .strict();
const recordSchema = z
  .object({
    ownIdentity: key32,
    peerIdentity: key32,
    initiator: z.string().min(1),
    state: z.string(),
    secondary: z
      .object({ initiator: z.string().min(1), state: z.string() })
      .strict()
      .nullable(),
  })
  .strict();

interface BodySession {
  initiator: string;
  state: SessionState;
  secondary: { initiator: string; state: SessionState } | null;
}
function wipeBodySession(session: BodySession | null): void {
  if (!session) return;
  zeroizeSessionState(session.state);
  if (session.secondary) zeroizeSessionState(session.secondary.state);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

/**
 * Body-only Double Ratchet adapter. The caller owns the encompassing SQLCipher transaction,
 * so ratchet advancement, OPK consumption, message rows and inbox/outbox commit together.
 * Missing/corrupt sessions never fall back to normal Signal or reset an existing ratchet.
 */
export class EpochBodySignalAdapter implements EpochBodySignal {
  constructor(private readonly options: EpochBodySignalOptions) {
    if (!options.userId) throw new Error('epoch_body_user_required');
  }

  private axis(header: PersonalMessageHeader, outbound: boolean): { key: string; peer: string } {
    validateHeader(header);
    const own = outbound ? header.authorId : header.recipientId;
    const peer = outbound ? header.recipientId : header.authorId;
    if (own !== this.options.userId || peer === own) throw new Error('epoch_body_party_mismatch');
    return {
      key: `epoch-body-session:${JSON.stringify([header.profile, 'body', header.scope, header.roomId, own, peer])}`,
      peer,
    };
  }

  private async identities(peer: string): Promise<{ own: Uint8Array; remote: Uint8Array }> {
    const [own, remote] = await Promise.all([
      this.options.identityProvider.identityPub(),
      this.options.identityLookup(peer),
    ]);
    if (own.length !== 32 || remote === null || remote.length !== 32) {
      throw new Error('epoch_body_trusted_identity_required');
    }
    return { own, remote };
  }

  private async load(
    tx: EpochTransaction,
    key: string,
    identities: { own: Uint8Array; remote: Uint8Array },
    peer: string,
  ): Promise<BodySession | null> {
    const raw = await tx.get(key);
    if (raw === null) return null;
    const saved = recordSchema.parse(JSON.parse(raw));
    if (
      saved.ownIdentity !== toBase64(identities.own) ||
      saved.peerIdentity !== toBase64(identities.remote)
    ) {
      throw new Error('epoch_body_identity_changed');
    }
    if (
      ![this.options.userId, peer].includes(saved.initiator) ||
      (saved.secondary &&
        (saved.secondary.initiator === saved.initiator ||
          ![this.options.userId, peer].includes(saved.secondary.initiator) ||
          saved.initiator > saved.secondary.initiator))
    )
      throw new Error('epoch_body_invalid_session_role');
    persistedStateSchema.parse(JSON.parse(saved.state));
    if (saved.secondary) persistedStateSchema.parse(JSON.parse(saved.secondary.state));
    return {
      initiator: saved.initiator,
      state: decodeSessionState(saved.state),
      secondary: saved.secondary
        ? { initiator: saved.secondary.initiator, state: decodeSessionState(saved.secondary.state) }
        : null,
    };
  }

  private async save(
    tx: EpochTransaction,
    key: string,
    identities: { own: Uint8Array; remote: Uint8Array },
    session: BodySession,
  ): Promise<void> {
    await tx.set(
      key,
      JSON.stringify({
        ownIdentity: toBase64(identities.own),
        peerIdentity: toBase64(identities.remote),
        initiator: session.initiator,
        state: encodeSessionState(session.state),
        secondary: session.secondary
          ? {
              initiator: session.secondary.initiator,
              state: encodeSessionState(session.secondary.state),
            }
          : null,
      }),
    );
  }

  async encrypt(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    body: Uint8Array,
  ): Promise<Uint8Array> {
    const { key, peer } = this.axis(header, true);
    const identities = await this.identities(peer);
    let session = await this.load(tx, key, identities, peer);
    let next: SessionState | undefined;
    let wire: Uint8Array | undefined;
    try {
      if (session === null) {
        const bundle = await this.options.fetchBundle(header);
        if (bundle.userId !== peer || !sameBytes(bundle.identityPub, identities.remote)) {
          throw new Error('epoch_body_bundle_identity_mismatch');
        }
        if (bundle.oneTimePrekeyId === null || bundle.oneTimePrekeyPub === null)
          throw new Error('epoch_body_one_time_prekey_required');
        uint32.min(1).parse(bundle.oneTimePrekeyId);
        const bootstrap = await initiateOutboundSession({
          bundle,
          identityProvider: this.options.identityProvider,
          identityPub: identities.own,
        });
        session = { initiator: this.options.userId, state: bootstrap.session, secondary: null };
        const result = await encodeFirstEnvelope({
          session: session.state,
          plaintext: body,
          ekPub: bootstrap.ekPub,
          usedOneTimePrekeyId: bootstrap.usedOneTimePrekeyId,
          senderId: this.options.userId,
          senderIdentityPub: identities.own,
          senderIdentityProvider: this.options.identityProvider,
          recipientId: peer,
          recipientIdentityPub: identities.remote,
          timestamp: this.options.now(),
          messageId: header.deliveryId,
        });
        next = result.sessionNext;
        wire = result.wire;
      } else {
        const codec = new SignalEnvelopeCodec({
          identityProvider: this.options.identityProvider,
          senderId: this.options.userId,
          recipientLookup: async (id) => (id === peer ? identities.remote : null),
          now: this.options.now,
        });
        const result = await codec.encode(peer, body, session.state, {
          messageId: header.deliveryId,
        });
        next = result.sessionNext;
        wire = result.wire;
      }
      await this.save(tx, key, identities, { ...session, state: next });
      return wire;
    } catch (error) {
      wire?.fill(0);
      throw error;
    } finally {
      wipeBodySession(session);
      if (next) zeroizeSessionState(next);
    }
  }

  async decrypt(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    wire: Uint8Array,
  ): Promise<Uint8Array> {
    const { key, peer } = this.axis(header, false);
    const identities = await this.identities(peer);
    const opened = await unsealSenderViaProvider(wire, (publicKey) =>
      this.options.identityProvider.dh(publicKey),
    );
    if (
      opened.recipientId !== this.options.userId ||
      opened.cert.senderId !== peer ||
      !sameBytes(opened.cert.senderIdentityPub, identities.remote) ||
      !sameBytes(opened.messageId, header.deliveryId)
    ) {
      throw new Error('epoch_body_sender_mismatch');
    }
    const inner = decodeInnerEnvelope(opened.innerEnvelopeBytes);
    if (!inner.oneToOne || inner.group) throw new Error('epoch_body_one_to_one_required');
    const message = inner.oneToOne;
    const session = await this.load(tx, key, identities, peer);
    let next: SessionState | undefined;
    let initial: SessionState | undefined;
    let plaintext: Uint8Array | undefined;
    let material: EpochRespondMaterial | undefined;
    const envelope = {
      header: {
        dhPub: message.dhPub,
        previousCounter: message.previousCounter,
        messageNumber: message.messageNumber,
      },
      ciphertext: message.ciphertext,
    };
    try {
      // Both users may independently send a first message before receiving the other.
      // Try existing authenticated states first; only a first-bootstrap collision can add
      // one alternate. Never overwrite a valid ratchet on an ordinary decryption failure.
      let failure: unknown;
      if (session) {
        for (const secondary of [false, true]) {
          const candidate = secondary ? session.secondary : session;
          if (!candidate) continue;
          try {
            const result = await ratchetRecv(candidate.state, envelope);
            next = result.sessionNext;
            plaintext = result.plaintext;
          } catch (error) {
            failure = error;
            continue;
          }
          await this.save(
            tx,
            key,
            identities,
            secondary
              ? { ...session, secondary: { initiator: candidate.initiator, state: next } }
              : { ...session, state: next },
          );
          return plaintext;
        }
        if (
          session.initiator !== this.options.userId ||
          session.secondary !== null ||
          !message.ekPub
        )
          throw failure ?? new Error('epoch_body_session_mismatch');
      }
      if (!message.ekPub || message.ekPub.length !== 32)
        throw new Error('epoch_body_bootstrap_required');
      const opkId = message.oneTimePrekeyId ?? null;
      if (opkId === null) throw new Error('epoch_body_one_time_prekey_required');
      uint32.min(1).parse(opkId);
      material = await this.options.loadRespondMaterial(tx, header, opkId);
      if (
        !sameBytes(material.identityPub, identities.own) ||
        material.signedPrekeyPriv.length !== 32 ||
        material.signedPrekeyPub.length !== 32 ||
        material.oneTimePrekeyPriv?.length !== 32
      )
        throw new Error('epoch_body_prekey_material_invalid');
      const bootstrap = await respondInboundSession({
        ekPub: message.ekPub,
        senderIdentityPub: identities.remote,
        usedOneTimePrekeyId: opkId,
        bobIdentityProvider: this.options.identityProvider,
        bobIdentityPub: identities.own,
        bobSignedPrekeyPriv: material.signedPrekeyPriv,
        bobSignedPrekeyPub: material.signedPrekeyPub,
        bobOneTimePrekeyPriv: material.oneTimePrekeyPriv,
      });
      initial = bootstrap.session;
      const result = await ratchetRecv(initial, envelope);
      next = result.sessionNext;
      plaintext = result.plaintext;
      const incoming = { initiator: peer, state: next };
      // Both phones select the same primary, preserving bidirectional DH ratchet progress.
      // The alternate is receive-only and retains already in-flight collision messages.
      const combined: BodySession =
        session === null
          ? { ...incoming, secondary: null }
          : session.initiator < peer
            ? { ...session, secondary: incoming }
            : { ...incoming, secondary: { initiator: session.initiator, state: session.state } };
      await this.save(tx, key, identities, combined);
      return plaintext;
    } catch (error) {
      plaintext?.fill(0);
      throw error;
    } finally {
      wipeBodySession(session);
      if (initial) zeroizeSessionState(initial);
      if (next) zeroizeSessionState(next);
      material?.signedPrekeyPriv.fill(0);
      material?.oneTimePrekeyPriv?.fill(0);
    }
  }
}
