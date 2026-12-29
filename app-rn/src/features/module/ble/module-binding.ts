import { bytesToHex, randomBytes } from '@noble/ciphers/utils.js';
import * as SecureStore from 'expo-secure-store';

/**
 * Module binding record, ported from the Kotlin `AppPrefsRepository` module
 * binding (`getModuleBinding` / `setModuleBinding`). After a successful ENROLL
 * the phone remembers WHICH physical module it trusts (fingerprint) and its BLE
 * address (for autoConnect on later attaches). A fingerprint mismatch on a later
 * auth means a DIFFERENT module → fail closed.
 *
 * Only ever cleared by an explicit module unbind / disable — never by the server.
 */

const FINGERPRINT_KEY = 'binu.module.binding.fingerprint';
const ADDRESS_KEY = 'binu.module.binding.address';
const DEVICE_ID_KEY = 'binu.device.id';

export interface ModuleBinding {
  fingerprint: string;
  bleAddress: string | null;
}

export async function getModuleBinding(): Promise<ModuleBinding | null> {
  const fingerprint = await SecureStore.getItemAsync(FINGERPRINT_KEY);
  if (fingerprint === null) return null;
  const bleAddress = await SecureStore.getItemAsync(ADDRESS_KEY);
  return { fingerprint, bleAddress };
}

export async function setModuleBinding(
  fingerprint: string,
  bleAddress: string | null,
): Promise<void> {
  await SecureStore.setItemAsync(FINGERPRINT_KEY, fingerprint);
  if (bleAddress !== null) await SecureStore.setItemAsync(ADDRESS_KEY, bleAddress);
}

export async function clearModuleBinding(): Promise<void> {
  await SecureStore.deleteItemAsync(FINGERPRINT_KEY);
  await SecureStore.deleteItemAsync(ADDRESS_KEY);
}

/**
 * Stable per-install `device_id` — Kotlin parity for
 * `AppPrefsRepository.getOrCreateDeviceId()`. Generated once on first ENROLL
 * (or first `/devices/register` attempt) and persisted in SecureStore. The
 * server treats `device_id` as the physical-device primary key: passing a
 * fresh id every session (as the old RN did — sending the module fingerprint
 * as the id) tricked the server into inserting a NEW device row on every
 * reflash, orphaning rooms whose K wraps targeted the previous fingerprint.
 * Same id across sessions → server upserts the SAME row and the peer's
 * `/keys/by-user` lookup always points at the current module key.
 */
export async function getOrCreateDeviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (existing !== null && existing.length > 0) return existing;
  const id = bytesToHex(randomBytes(16)); // 32 hex chars ≈ 128 bits
  await SecureStore.setItemAsync(DEVICE_ID_KEY, id);
  return id;
}

/** Wipe the persistent device id — dev/reset only. */
export async function clearDeviceId(): Promise<void> {
  await SecureStore.deleteItemAsync(DEVICE_ID_KEY);
}
