import { BleModuleSession } from '@/features/module/ble/ble-module-session';
import type { BleGattClient } from '@/features/module/ble/ble-gatt-client';
import { createModuleStore } from '@/store/module-store';

/**
 * The liveness poller must never stack probes.
 *
 * `TIMEOUTS.livenessInterval` (800ms) is SHORTER than `TIMEOUTS.liveness` (2000ms),
 * so a slow `certChar` read outlives the tick that started it. ble-plx serialises
 * GATT operations onto a queue, so a stacked read would sit behind the slow one
 * and then time out on its own — the poller would manufacture the very liveness
 * failures it exists to detect, and one hiccup would cascade to the failure
 * threshold and tear down a perfectly healthy session.
 */

/** A promise plus the handles to settle it later. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** `probeLiveness` is private; the poller is the only production caller. */
function probeOf(session: BleModuleSession): () => Promise<void> {
  const priv = session as unknown as { probeLiveness(): Promise<void> };
  return priv.probeLiveness.bind(session);
}

function buildSession(read: jest.Mock) {
  const gatt = { read } as unknown as BleGattClient;
  const session = new BleModuleSession({
    store: createModuleStore(),
    currentUser: 'alice',
    gatt,
  });
  return { session, probe: probeOf(session) };
}

describe('BleModuleSession liveness probe', () => {
  it('skips a tick while the previous probe is still in flight', async () => {
    const pending = deferred<void>();
    const read = jest.fn().mockReturnValue(pending.promise);
    const { probe } = buildSession(read);

    const first = probe(); // occupies the slot
    const second = probe(); // must be dropped, not queued behind `first`
    await second;

    expect(read).toHaveBeenCalledTimes(1);

    pending.resolve();
    await first;
  });

  it('probes again once the in-flight probe settles', async () => {
    const first = deferred<void>();
    const read = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
    const { probe } = buildSession(read);

    const inFlight = probe();
    first.resolve();
    await inFlight;

    await probe();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('releases the slot when the probe rejects', async () => {
    const read = jest.fn().mockRejectedValueOnce(new Error('gatt read failed'));
    // Failures below the threshold must not tear the session down, so a single
    // rejection is safe here (MAX_CONSECUTIVE_LIVENESS_FAILURES is 3).
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { probe } = buildSession(read);

    await probe();
    read.mockResolvedValueOnce(undefined);
    await probe();

    expect(read).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('skips the probe while liveness is paused (ROOM_OPEN owns the GATT queue)', async () => {
    const read = jest.fn().mockResolvedValue(undefined);
    const { session, probe } = buildSession(read);
    // A ROOM_OPEN sets this; the poller must not fire a competing read.
    (session as unknown as { livenessPaused: boolean }).livenessPaused = true;

    await probe();

    expect(read).not.toHaveBeenCalled();
  });
});
