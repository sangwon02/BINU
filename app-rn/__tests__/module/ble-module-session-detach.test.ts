import { BleModuleSession } from '@/features/module/ble/ble-module-session';
import type { BleGattClient } from '@/features/module/ble/ble-gatt-client';
import { OPCODE_DETACH_IMMINENT } from '@/features/module/ble/ble-constants';
import { SessionCipher } from '@/features/module/ble/session-cipher';
import { chatSocket } from '@/api/ws/socket-client';
import { createModuleStore } from '@/store/module-store';

/**
 * DETACH_IMMINENT — the module's "magnet just came off" push.
 *
 * Without it the phone only learns the link is gone via supervision timeout
 * (up to 4s), and the 6s `module_off` debounce stacks on top: the peer's screen
 * stays unlocked for ~10s after a detach. The signal collapses both waits, so
 * the one thing these tests must pin down is that a VALID frame sends
 * `module_off` IMMEDIATELY (not on the debounce) while a forged one is ignored
 * — letting a forged frame tear the session down would just move the DoS.
 */

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { connect: jest.fn(), send: jest.fn() },
}));

const KEY = new Uint8Array(32).fill(7);

/** The module→phone direction, i.e. what the firmware encrypts with. */
function moduleCipher(): SessionCipher {
  return new SessionCipher(KEY, SessionCipher.DIRECTION_MODULE_TO_PHONE);
}

function buildSession() {
  const gatt = {
    read: jest.fn().mockResolvedValue(undefined),
    teardown: jest.fn().mockResolvedValue(undefined),
  } as unknown as BleGattClient;
  const store = createModuleStore();
  const session = new BleModuleSession({ store, currentUser: 'alice', gatt });
  // The receive cipher normally comes from the handshake; inject the peer of
  // the firmware's sender so the frames below verify.
  (session as unknown as { sessionReceiveCipher: SessionCipher }).sessionReceiveCipher =
    new SessionCipher(KEY, SessionCipher.DIRECTION_MODULE_TO_PHONE);
  const handle = (
    session as unknown as { handleDetachImminent(b: Uint8Array): void }
  ).handleDetachImminent.bind(session);
  return { session, store, handle };
}

describe('BleModuleSession detach-imminent signal', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    warn.mockRestore();
  });

  it('sends module_off immediately, without waiting out the debounce', () => {
    const { handle } = buildSession();
    const frame = moduleCipher().encrypt(new Uint8Array([OPCODE_DETACH_IMMINENT]));

    handle(frame);

    // The whole point: sent NOW, before any timer runs.
    expect(chatSocket.send).toHaveBeenCalledTimes(1);
  });

  it('does not send a second module_off when the debounce timer would have fired', () => {
    const { handle } = buildSession();
    handle(moduleCipher().encrypt(new Uint8Array([OPCODE_DETACH_IMMINENT])));

    // fail() schedules the 6s debounce; the immediate path must have cancelled
    // it, otherwise the server sees a duplicate module_off after the detach.
    jest.advanceTimersByTime(10_000);

    expect(chatSocket.send).toHaveBeenCalledTimes(1);
  });

  it('wipes room keys and locks the screen', () => {
    const { store, handle } = buildSession();
    store.getState().putSenderRoomKey('conv-1', 'alice', new Uint8Array(32).fill(3));

    handle(moduleCipher().encrypt(new Uint8Array([OPCODE_DETACH_IMMINENT])));

    expect(store.getState().getSenderRoomKey('conv-1', 'alice')).toBeNull();
    expect(store.getState().status).toBe('error');
  });

  it('ignores a forged frame that fails GCM verification', () => {
    const { store, handle } = buildSession();
    const frame = moduleCipher().encrypt(new Uint8Array([OPCODE_DETACH_IMMINENT]));
    frame[frame.length - 1] ^= 0xff; // corrupt the tag

    handle(frame);

    expect(chatSocket.send).not.toHaveBeenCalled();
    expect(store.getState().status).not.toBe('error');
  });

  it('ignores an authentic frame carrying some other opcode', () => {
    const { store, handle } = buildSession();

    handle(moduleCipher().encrypt(new Uint8Array([0x04]))); // ROOM_OPEN_OK

    expect(chatSocket.send).not.toHaveBeenCalled();
    expect(store.getState().status).not.toBe('error');
  });

  it('ignores the frame when no session cipher exists yet', () => {
    const { session, handle } = buildSession();
    (session as unknown as { sessionReceiveCipher: SessionCipher | null }).sessionReceiveCipher =
      null;

    handle(moduleCipher().encrypt(new Uint8Array([OPCODE_DETACH_IMMINENT])));

    expect(chatSocket.send).not.toHaveBeenCalled();
  });
});
