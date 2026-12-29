import { fixed, integer, u64, validateIdentifier } from './encoding';

export const EPOCH_PROFILE = 'binu-chat-epoch-v1' as const;
export const EPOCH_DURATION_MS = 300000n;

export interface EpochContext {
  /** 1=personal, 2=group. Older personal call sites may omit it and default to 1. */
  scope?: 1 | 2;
  roomId: string;
  authorId: string;
  recipientId: string;
  secretVersion: number;
  membershipEpoch: bigint;
  epochId: bigint;
}

export interface PersonalMessageHeader extends EpochContext {
  profile: typeof EPOCH_PROFILE;
  scope: 1;
  transportKind: 1;
  sentAtMs: bigint;
  messageId: Uint8Array;
  deliveryId: Uint8Array;
}

export interface GroupMessageHeader extends EpochContext {
  profile: typeof EPOCH_PROFILE;
  scope: 2;
  transportKind: 2 | 3;
  sentAtMs: bigint;
  messageId: Uint8Array;
  deliveryId: Uint8Array;
}

export type EpochMessageHeader = PersonalMessageHeader | GroupMessageHeader;

export interface SealedBytes {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

export function epochAt(sentAtMs: bigint): bigint {
  u64(sentAtMs);
  return sentAtMs / EPOCH_DURATION_MS;
}

export function validateEpochContext(context: EpochContext): void {
  const scope = context.scope ?? 1;
  if (scope !== 1 && scope !== 2) throw new Error('Unsupported epoch scope');
  validateIdentifier(context.roomId);
  validateIdentifier(context.authorId);
  validateIdentifier(context.recipientId);
  integer(context.secretVersion, 4);
  if (scope === 1 && context.membershipEpoch !== 0n)
    throw new Error('Personal membership epoch must be zero');
  if (scope === 2 && context.membershipEpoch < 0n)
    throw new Error('Group membership epoch must be non-negative');
  u64(context.epochId);
}

export function validateHeader(header: EpochMessageHeader): void {
  validateEpochContext(header);
  if (header.profile !== EPOCH_PROFILE) throw new Error('Unsupported epoch profile');
  if (header.scope === 1 && header.transportKind !== 1)
    throw new Error('Unsupported personal epoch transport');
  if (header.scope === 2 && header.transportKind !== 2 && header.transportKind !== 3)
    throw new Error('Unsupported group epoch transport');
  if (epochAt(header.sentAtMs) !== header.epochId) throw new Error('Epoch/timestamp mismatch');
  fixed(header.messageId, 16);
  fixed(header.deliveryId, 16);
}
