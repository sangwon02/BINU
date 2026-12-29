import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

export const SECRET_EPOCH_STARTED_SIGNAL = 'secret_epoch_started';

/** Independent room IDs are never derived from a participant pair or reused after deletion. */
export function createEpochRoomId(): string {
  return `se_${bytesToHex(randomBytes(16))}`;
}

export function isEpochRoomId(value: string): boolean {
  return /^se_[a-f0-9]{32}$/.test(value);
}
