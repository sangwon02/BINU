import { useEffect } from 'react';

import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { useLanguageStore } from '@/features/i18n/language-store';
import { useModuleStore } from '@/store/module-store';

import { MODULE_STATUS, type ModuleStatus } from './types';

/**
 * Device-level history of when the security module attached (connected) and
 * detached (disconnected), shown on the settings 보안 모듈 page. Persisted so the
 * record survives an app restart; it carries only timestamps + an event tag, no
 * key material, so SecureStore (used for the rest of the module state) is a fine
 * home for it.
 *
 * Events are derived from the module-status transitions: reaching READY is a
 * "connected", and leaving READY for OFF/ERROR is a "disconnected" — see
 * {@link connectionEventForTransition}. Intermediate states (discovering /
 * authenticating / awaiting-enrollment) are not logged.
 */

export type ConnectionEvent = 'connected' | 'disconnected';

export interface ConnectionLogEntry {
  /** Epoch milliseconds when the event happened. */
  at: number;
  event: ConnectionEvent;
}

const STORAGE_KEY = 'binu.module.connection.log';
const MAX_ENTRIES = 50;

/**
 * Map a status transition to the loggable event, or null when it is not a
 * connect/disconnect edge. Pure so it is unit-testable without the store.
 */
export function connectionEventForTransition(
  prev: ModuleStatus,
  next: ModuleStatus,
): ConnectionEvent | null {
  if (prev === next) return null;
  if (next === MODULE_STATUS.ready && prev !== MODULE_STATUS.ready) return 'connected';
  if (
    prev === MODULE_STATUS.ready &&
    (next === MODULE_STATUS.off || next === MODULE_STATUS.error)
  ) {
    return 'disconnected';
  }
  return null;
}

interface ConnectionLogState {
  /** Newest first. */
  entries: ConnectionLogEntry[];
  hydrated: boolean;
  append(event: ConnectionEvent, at?: number): void;
  hydrate(): Promise<void>;
  clear(): void;
}

async function persist(entries: ConnectionLogEntry[]): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Best-effort — a failed write only loses history, never blocks the session.
  }
}

export const useModuleConnectionLog = create<ConnectionLogState>((set, get) => ({
  entries: [],
  hydrated: false,
  append: (event, at = Date.now()) => {
    const { entries } = get();
    // Collapse a repeat of the same event (e.g. ERROR then OFF both after READY)
    // so the list reads as clean connect/disconnect pairs.
    if (entries[0]?.event === event) return;
    const next = [{ at, event }, ...entries].slice(0, MAX_ENTRIES);
    set({ entries: next });
    void persist(next);
  },
  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      const entries = Array.isArray(parsed)
        ? parsed.filter(isConnectionLogEntry).slice(0, MAX_ENTRIES)
        : [];
      set({ entries, hydrated: true });
    } catch {
      set({ hydrated: true });
    }
  },
  clear: () => {
    set({ entries: [] });
    void SecureStore.deleteItemAsync(STORAGE_KEY);
  },
}));

function isConnectionLogEntry(value: unknown): value is ConnectionLogEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ConnectionLogEntry).at === 'number' &&
    ((value as ConnectionLogEntry).event === 'connected' ||
      (value as ConnectionLogEntry).event === 'disconnected')
  );
}

/**
 * Hydrate the persisted log once and record every connect/disconnect edge for
 * the lifetime of the mount. Installed globally (AppLayout) so events land no
 * matter which screen is up.
 */
export function useModuleConnectionLogRecorder(): void {
  useEffect(() => {
    void useModuleConnectionLog.getState().hydrate();
    const unsubscribe = useModuleStore.subscribe((state, prevState) => {
      const event = connectionEventForTransition(prevState.status, state.status);
      if (event) useModuleConnectionLog.getState().append(event);
    });
    return unsubscribe;
  }, []);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

const MONTH_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Human label for a log timestamp: "오늘 14:23" / "어제 09:10" / "7월 12일 14:23".
 * English mode: "Today 14:23" / "Yesterday 09:10" / "Jul 12 14:23".
 * `now` is injectable for deterministic tests.
 */
export function formatConnectionTime(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const ko = useLanguageStore.getState().language === 'ko';
  const today = new Date(now);
  if (sameDay(d, today)) return ko ? `오늘 ${hm}` : `Today ${hm}`;
  const yesterday = new Date(now - 24 * 60 * 60 * 1000);
  if (sameDay(d, yesterday)) return ko ? `어제 ${hm}` : `Yesterday ${hm}`;
  return ko
    ? `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm}`
    : `${MONTH_SHORT_EN[d.getMonth()]} ${d.getDate()} ${hm}`;
}
