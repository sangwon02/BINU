import { utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as SecureStore from 'expo-secure-store';

import { toBase64 } from '@/crypto/encoding';

/**
 * Local secret-room PIN lock. The PIN HASH (never the plaintext PIN) is kept in
 * expo-secure-store (Keychain/Keystore), one entry per conversation.
 *
 * Hashing matches the legacy `GateViewModel.hashPin` exactly:
 *   Base64(SHA-256(utf8(pin)))  — unsalted, no iteration, no lockout/attempt cap.
 * This is behavior parity (the PIN is a LOCAL convenience second-factor; true
 * brute-force hardening belongs to the §8 native keystore, out of scope). The RN
 * improvement over legacy is storing the hash in secure-store (Keychain/Keystore)
 * instead of plain DataStore prefs.
 */

const PIN_KEY_PREFIX = 'binu.secret-pin.';

/** SecureStore keys allow only [A-Za-z0-9._-]; sanitize the conversation id into it. */
function pinKey(conversationId: string): string {
  return PIN_KEY_PREFIX + conversationId.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** Base64(SHA-256(utf8(pin))) — identical to the legacy `hashPin`. */
export function hashPin(pin: string): string {
  return toBase64(sha256(utf8ToBytes(pin)));
}

/** Set (or replace) the room's PIN — only the hash is persisted. */
export async function setPin(conversationId: string, pin: string): Promise<void> {
  await SecureStore.setItemAsync(pinKey(conversationId), hashPin(pin));
}

/** True when a PIN is set for the room. */
export async function hasPin(conversationId: string): Promise<boolean> {
  return (await SecureStore.getItemAsync(pinKey(conversationId))) !== null;
}

/** True only when a PIN is set AND the entered PIN matches it (legacy compare). */
export async function verifyPin(conversationId: string, pin: string): Promise<boolean> {
  const stored = await SecureStore.getItemAsync(pinKey(conversationId));
  return stored !== null && stored === hashPin(pin);
}

/** Remove the room's PIN. */
export async function clearPin(conversationId: string): Promise<void> {
  await SecureStore.deleteItemAsync(pinKey(conversationId));
}

export type GateEntryDecision = 'require-pin' | 'enter';
export type GateVerifyDecision = 'enter' | 'reject';

/**
 * The secret-room ACCESS BOUNDARY at module-READY: a set PIN blocks entry until a
 * correct PIN is verified; no PIN auto-enters (legacy `observeStageForAutoUnlock`).
 * Pure so the boundary is asserted in isolation — a wiring mutation that bypasses
 * the lock fails the test.
 */
export function resolveGateEntry(params: { pinSet: boolean }): GateEntryDecision {
  return params.pinSet ? 'require-pin' : 'enter';
}

/** Post-attempt decision: a verified PIN enters; a wrong PIN stays blocked. */
export function resolveGateVerify(verified: boolean): GateVerifyDecision {
  return verified ? 'enter' : 'reject';
}
