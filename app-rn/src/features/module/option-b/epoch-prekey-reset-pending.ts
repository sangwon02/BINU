import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import * as SecureStore from 'expo-secure-store';

const KEY = 'binu.epoch.prekey.reset.pending.v1';

interface PendingReset {
  userId: string;
  resetId: string;
}

/** A durable idempotency token survives app termination between module reset and upload. */
export async function markEpochPrekeyResetPending(userId: string): Promise<void> {
  if (!userId) return;
  const existing = await getEpochPrekeyResetPending(userId);
  if (existing) return;
  await SecureStore.setItemAsync(
    KEY,
    JSON.stringify({ userId, resetId: bytesToHex(randomBytes(16)) }),
    { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY },
  );
}

export async function getEpochPrekeyResetPending(userId: string): Promise<PendingReset | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === 'object' &&
      value !== null &&
      'userId' in value &&
      value.userId === userId &&
      'resetId' in value &&
      typeof value.resetId === 'string' &&
      /^[0-9a-f]{32}$/.test(value.resetId)
    )
      return { userId, resetId: value.resetId };
  } catch {
    /* Leave malformed records fail closed to the normal inventory check. */
  }
  return null;
}

export async function clearEpochPrekeyResetPending(userId: string, resetId: string): Promise<void> {
  const current = await getEpochPrekeyResetPending(userId);
  if (current?.resetId === resetId) await SecureStore.deleteItemAsync(KEY);
}
