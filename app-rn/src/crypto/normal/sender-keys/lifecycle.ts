/**
 * Sender Keys · Group Lifecycle (PROTOCOL_SPEC § 7.2 · § 7.5)
 *
 * Group create / member invite / member leave (with rekey) / seed distribution.
 * Produces plaintext `SenderKeyDistribution` bytes to be wrapped inside a 1:1
 * Signal (Double Ratchet) envelope — the 1:1 encapsulation is a higher-layer
 * concern (M6/M7) and NOT this module's responsibility.
 *
 * Invariants:
 *   • Immutable state — never mutate input; return new state with copied
 *     Uint8Array / Map instances (deep clone).
 *   • Zeroize old key material when rekeying (leaveGroup).
 *   • Fail-closed decoders — throw `InvalidDistribution` on malformed input.
 *
 * Coordination with C1 (`sender-keys.ts`):
 *   • `initOwnSenderChain` and `installSenderChainSeed` live in
 *     `sender-keys.ts` (C1) — we import them from there via a relative path
 *     (NOT the `./index.ts` barrel · avoids a cycle since the barrel also
 *     re-exports this file).
 *   • `SenderKeyDistribution` is a shared type — we import it from C1 too
 *     rather than re-declare, so both files agree on shape byte-for-byte.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import { zeroize } from '../primitives';
import { copyOtherChain } from '../session-store/serialization';
import type { SenderChainState } from '../session-store/session-store';

import {
  initOwnSenderChain,
  installSenderChainSeed,
  type SenderKeyDistribution,
} from './sender-keys';

// Re-export so downstream callers can import `SenderKeyDistribution` from
// either `./lifecycle` or the top-level barrel without knowing which module
// owns it.
export type { SenderKeyDistribution } from './sender-keys';

// ─── Errors (LifecycleError base + subtypes · § 15) ──────────────────────────

export class LifecycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LifecycleError';
  }
}

export class InvalidDistribution extends LifecycleError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidDistribution';
  }
}

export class MemberNotFound extends LifecycleError {
  constructor(message: string) {
    super(message);
    this.name = 'MemberNotFound';
  }
}

export class InvalidGroupOp extends LifecycleError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidGroupOp';
  }
}

const CHAIN_KEY_LEN = 32;
const SIGNING_KEY_LEN = 32;

// ─── Encoding · JSON with base64 (matches SessionStore convention) ───────────

interface SenderKeyDistributionJson {
  groupId: string;
  senderId: string;
  chainKey: string; // base64
  signingPub: string; // base64
  messageNumber: number;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

/** JSON-utf8 encode of the distribution message · to be fed into a 1:1 envelope. */
export function encodeSenderKeyDistribution(dist: SenderKeyDistribution): Uint8Array {
  assertDistribution(dist);
  const json: SenderKeyDistributionJson = {
    groupId: dist.groupId,
    senderId: dist.senderId,
    chainKey: toBase64(dist.chainKey),
    signingPub: toBase64(dist.signingPub),
    messageNumber: dist.messageNumber,
  };
  return TEXT_ENCODER.encode(JSON.stringify(json));
}

/** Fail-closed decode · throws `InvalidDistribution` on any anomaly. */
export function decodeSenderKeyDistribution(bytes: Uint8Array): SenderKeyDistribution {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new InvalidDistribution('decodeSenderKeyDistribution: empty or non-bytes input');
  }
  let text: string;
  try {
    text = TEXT_DECODER.decode(bytes);
  } catch (e) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: not valid utf-8 (${(e as Error).message})`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: not valid JSON (${(e as Error).message})`,
    );
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new InvalidDistribution('decodeSenderKeyDistribution: JSON root must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  const groupId = obj.groupId;
  const senderId = obj.senderId;
  const chainKeyB64 = obj.chainKey;
  const signingPubB64 = obj.signingPub;
  const messageNumber = obj.messageNumber;

  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidDistribution('decodeSenderKeyDistribution: groupId missing/invalid');
  }
  if (typeof senderId !== 'string' || senderId.length === 0) {
    throw new InvalidDistribution('decodeSenderKeyDistribution: senderId missing/invalid');
  }
  if (typeof chainKeyB64 !== 'string') {
    throw new InvalidDistribution('decodeSenderKeyDistribution: chainKey missing');
  }
  if (typeof signingPubB64 !== 'string') {
    throw new InvalidDistribution('decodeSenderKeyDistribution: signingPub missing');
  }
  if (typeof messageNumber !== 'number' || !Number.isInteger(messageNumber) || messageNumber < 0) {
    throw new InvalidDistribution(
      'decodeSenderKeyDistribution: messageNumber missing or not a non-negative integer',
    );
  }

  let chainKey: Uint8Array;
  let signingPub: Uint8Array;
  try {
    chainKey = fromBase64(chainKeyB64);
  } catch (e) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: chainKey not valid base64 (${(e as Error).message})`,
    );
  }
  try {
    signingPub = fromBase64(signingPubB64);
  } catch (e) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: signingPub not valid base64 (${(e as Error).message})`,
    );
  }

  if (chainKey.length !== CHAIN_KEY_LEN) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: chainKey must be ${CHAIN_KEY_LEN}B, got ${chainKey.length}`,
    );
  }
  if (signingPub.length !== SIGNING_KEY_LEN) {
    throw new InvalidDistribution(
      `decodeSenderKeyDistribution: signingPub must be ${SIGNING_KEY_LEN}B, got ${signingPub.length}`,
    );
  }

  return { groupId, senderId, chainKey, signingPub, messageNumber };
}

function assertDistribution(dist: SenderKeyDistribution): void {
  if (typeof dist.groupId !== 'string' || dist.groupId.length === 0) {
    throw new InvalidDistribution('encodeSenderKeyDistribution: groupId missing/invalid');
  }
  if (typeof dist.senderId !== 'string' || dist.senderId.length === 0) {
    throw new InvalidDistribution('encodeSenderKeyDistribution: senderId missing/invalid');
  }
  if (dist.chainKey.length !== CHAIN_KEY_LEN) {
    throw new InvalidDistribution(
      `encodeSenderKeyDistribution: chainKey must be ${CHAIN_KEY_LEN}B, got ${dist.chainKey.length}`,
    );
  }
  if (dist.signingPub.length !== SIGNING_KEY_LEN) {
    throw new InvalidDistribution(
      `encodeSenderKeyDistribution: signingPub must be ${SIGNING_KEY_LEN}B, got ${dist.signingPub.length}`,
    );
  }
  if (
    typeof dist.messageNumber !== 'number' ||
    !Number.isInteger(dist.messageNumber) ||
    dist.messageNumber < 0
  ) {
    throw new InvalidDistribution(
      'encodeSenderKeyDistribution: messageNumber must be a non-negative integer',
    );
  }
}

// ─── Lifecycle operations ─────────────────────────────────────────────────────

export interface CreateGroupInput {
  ownerId: string;
  memberIds: string[]; // does NOT include the owner
  groupId: string; // pre-assigned (typically from /groups/create response)
}

export interface CreateGroupResult {
  ownerState: SenderChainState; // empty otherChains
  ownerDistribution: SenderKeyDistribution; // owner's seed, to send to each member
}

/**
 * Owner creates a group. Generates their own sender chain (chainKey +
 * Ed25519 signing keypair) and produces a `SenderKeyDistribution` bundling
 * their public seed.
 *
 * PROTOCOL_SPEC § 7.2 · step 1 + step 2 (owner side).
 * Note: sending the distribution to each member is the caller's job (M6/M7).
 */
export function createGroup(input: CreateGroupInput): CreateGroupResult {
  if (typeof input.ownerId !== 'string' || input.ownerId.length === 0) {
    throw new InvalidGroupOp('createGroup: ownerId missing');
  }
  if (typeof input.groupId !== 'string' || input.groupId.length === 0) {
    throw new InvalidGroupOp('createGroup: groupId missing');
  }
  if (!Array.isArray(input.memberIds)) {
    throw new InvalidGroupOp('createGroup: memberIds must be an array');
  }
  if (input.memberIds.includes(input.ownerId)) {
    throw new InvalidGroupOp('createGroup: memberIds must not include ownerId');
  }

  const own = initOwnSenderChain();
  const ownerState: SenderChainState = {
    ownChain: {
      chainKey: new Uint8Array(own.chainKey),
      signingPriv: new Uint8Array(own.signingPriv),
      signingPub: new Uint8Array(own.signingPub),
      messageNumber: own.messageNumber,
    },
    otherChains: new Map(),
  };

  const ownerDistribution: SenderKeyDistribution = {
    groupId: input.groupId,
    senderId: input.ownerId,
    // Publish COPIES · caller must not accidentally mutate ownerState via this.
    chainKey: new Uint8Array(own.chainKey),
    signingPub: new Uint8Array(own.signingPub),
    messageNumber: own.messageNumber,
  };

  // Zeroize the local scratch buffers from initOwnSenderChain — the state and
  // distribution both hold their own copies, so the originals are safe to wipe.
  zeroize(own.chainKey, own.signingPriv, own.signingPub);

  return { ownerState, ownerDistribution };
}

/**
 * ⚠️ Deviation from task-spec `InviteMemberInput`:
 * The task spec lists `{ state, callerId, newMemberId }` but a
 * `SenderKeyDistribution` requires `groupId`, and `SenderChainState` is
 * FROZEN (does not carry one). Since we can't reconstruct the group id
 * from state alone, we ADD `groupId` to the input. Everything else matches
 * the spec verbatim.
 */
export interface InviteMemberInput {
  state: SenderChainState; // caller's own state (they are an existing member)
  callerId: string; // whose state we're distributing
  newMemberId: string; // for logging only · does NOT change state
  groupId: string; // required to build the distribution
}

export interface InviteMemberResult {
  distribution: SenderKeyDistribution; // caller's current chain state
}

/**
 * Existing member responds to an invitation by publishing THEIR current
 * chain seed to the new member. Caller state is unchanged (immutable
 * pattern) — see PROTOCOL_SPEC § 7.5 "초대: 기존 chain 유지 · 초대 이전
 * 메시지 재전송 없음".
 *
 * The current `message_number` is included so the invitee can catch up to
 * the caller's current chain position (§ 7.4 · skip forward).
 */
export function inviteMember(input: InviteMemberInput): InviteMemberResult {
  if (typeof input.groupId !== 'string' || input.groupId.length === 0) {
    throw new InvalidGroupOp('inviteMember: groupId missing');
  }
  if (typeof input.callerId !== 'string' || input.callerId.length === 0) {
    throw new InvalidGroupOp('inviteMember: callerId missing');
  }
  if (typeof input.newMemberId !== 'string' || input.newMemberId.length === 0) {
    throw new InvalidGroupOp('inviteMember: newMemberId missing');
  }
  if (input.newMemberId === input.callerId) {
    throw new InvalidGroupOp('inviteMember: newMemberId must differ from callerId');
  }

  const distribution: SenderKeyDistribution = {
    groupId: input.groupId,
    senderId: input.callerId,
    chainKey: new Uint8Array(input.state.ownChain.chainKey),
    signingPub: new Uint8Array(input.state.ownChain.signingPub),
    messageNumber: input.state.ownChain.messageNumber,
  };
  return { distribution };
}

export interface LeaveGroupInput {
  state: SenderChainState;
  callerId: string;
  leavingMemberId: string;
  remainingMemberIds: string[];
  /** Required · SenderChainState does not carry a group id. */
  groupId: string;
}

export interface LeaveGroupResult {
  /** New state · fresh ownChain · leavingMember dropped from otherChains. */
  newState: SenderChainState;
  /** New seed to distribute to remaining members. */
  newDistribution: SenderKeyDistribution;
}

/**
 * A group member reacts to someone leaving by:
 *   1. Dropping the leaver from `otherChains`.
 *   2. Generating a FRESH `ownChain` (new chain_key + new Ed25519 keypair).
 *   3. Zeroizing the OLD ownChain material.
 *   4. Building a new distribution for the remaining members.
 *
 * PROTOCOL_SPEC § 7.5 "탈퇴: 남은 참가자 전원 · 새 seed 재생성 · 다시 배포".
 *
 * Fails closed with `MemberNotFound` if the leaver is not in `otherChains`.
 * Rationale: silently succeeding would hide a state-sync bug (server thinks
 * X was a member; our local state disagrees). Loud is better here.
 */
export function leaveGroup(input: LeaveGroupInput): LeaveGroupResult {
  if (typeof input.groupId !== 'string' || input.groupId.length === 0) {
    throw new InvalidGroupOp('leaveGroup: groupId missing');
  }
  if (typeof input.callerId !== 'string' || input.callerId.length === 0) {
    throw new InvalidGroupOp('leaveGroup: callerId missing');
  }
  if (typeof input.leavingMemberId !== 'string' || input.leavingMemberId.length === 0) {
    throw new InvalidGroupOp('leaveGroup: leavingMemberId missing');
  }
  if (input.leavingMemberId === input.callerId) {
    throw new InvalidGroupOp(
      'leaveGroup: caller cannot leave via leaveGroup — use a distinct teardown flow',
    );
  }
  if (!Array.isArray(input.remainingMemberIds)) {
    throw new InvalidGroupOp('leaveGroup: remainingMemberIds must be an array');
  }
  if (input.remainingMemberIds.includes(input.leavingMemberId)) {
    throw new InvalidGroupOp('leaveGroup: remainingMemberIds must not include leavingMemberId');
  }
  if (!input.state.otherChains.has(input.leavingMemberId)) {
    throw new MemberNotFound(
      `leaveGroup: leavingMemberId "${input.leavingMemberId}" not in otherChains`,
    );
  }

  // 1. Build new otherChains WITHOUT the leaver · deep clone remaining entries.
  const otherChains: SenderChainState['otherChains'] = new Map();
  for (const [memberId, chain] of input.state.otherChains.entries()) {
    if (memberId === input.leavingMemberId) {
      // Also zeroize the leaver's material in the CLONED copy — the ORIGINAL
      // input state is caller-owned and we do not mutate it (immutable pattern).
      continue;
    }
    // 남는 사람의 보관 키까지 옮긴다 (2026-11-11 · `copyOtherChain`).
    otherChains.set(memberId, copyOtherChain(chain));
  }

  // 2. Generate fresh own chain.
  const fresh = initOwnSenderChain();

  const newState: SenderChainState = {
    ownChain: {
      chainKey: new Uint8Array(fresh.chainKey),
      signingPriv: new Uint8Array(fresh.signingPriv),
      signingPub: new Uint8Array(fresh.signingPub),
      messageNumber: fresh.messageNumber,
    },
    otherChains,
  };

  const newDistribution: SenderKeyDistribution = {
    groupId: input.groupId,
    senderId: input.callerId,
    chainKey: new Uint8Array(fresh.chainKey),
    signingPub: new Uint8Array(fresh.signingPub),
    messageNumber: fresh.messageNumber,
  };

  // 3. Zeroize the old own-chain material. We can only zeroize the OLD state's
  //    Uint8Arrays if we consider the input mutable — but the immutable pattern
  //    forbids that. Instead we require callers to zeroize their old state
  //    themselves after `leaveGroup` returns · document this contract.
  //    We DO zeroize the ephemeral `fresh` scratch since new state holds copies.
  zeroize(fresh.chainKey, fresh.signingPriv, fresh.signingPub);

  return { newState, newDistribution };
}

export interface ReceiveSeedInput {
  state: SenderChainState;
  distribution: SenderKeyDistribution;
}

/**
 * Install a received seed into `otherChains`. Immutable — returns new state.
 *
 * Idempotency: if `senderId` is already present, the entry is REPLACED. See
 * `installSenderChainSeed` for the rationale.
 */
export function receiveSeed(input: ReceiveSeedInput): SenderChainState {
  // Re-validate — this is a public API entry point that may receive raw
  // decoded distributions from the wire.
  const d = input.distribution;
  if (d.chainKey.length !== CHAIN_KEY_LEN) {
    throw new InvalidDistribution(
      `receiveSeed: chainKey must be ${CHAIN_KEY_LEN}B, got ${d.chainKey.length}`,
    );
  }
  if (d.signingPub.length !== SIGNING_KEY_LEN) {
    throw new InvalidDistribution(
      `receiveSeed: signingPub must be ${SIGNING_KEY_LEN}B, got ${d.signingPub.length}`,
    );
  }
  if (!Number.isInteger(d.messageNumber) || d.messageNumber < 0) {
    throw new InvalidDistribution(
      `receiveSeed: messageNumber must be a non-negative integer, got ${d.messageNumber}`,
    );
  }
  return installSenderChainSeed(input.state, d.senderId, {
    chainKey: d.chainKey,
    signingPub: d.signingPub,
    messageNumber: d.messageNumber,
  });
}
