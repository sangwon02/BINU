import { gcm } from '@noble/ciphers/aes.js';
import { fromByteArray, toByteArray } from 'base64-js';
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
import { SessionAead } from '@/features/module/option-b/session-aead';
import {
  encodeRoomAuthorRequest,
  isRoomAuthorOp,
} from '@/features/module/option-b/room-author-wire-format';
import { OPTION_B_MODULE_STATUS } from '@/features/module/option-b/types';

jest.mock('react-native-ble-plx', () => ({
  BleManager: jest.fn(),
  ScanMode: { LowLatency: 2 },
}));

const key = new Uint8Array(32).fill(8);
interface HarnessState {
  status_: string;
  device: { mtu: number };
  negotiatedMtu: number | null;
  chars: Record<string, unknown>;
  sessionAead: SessionAead;
  aeadWriteChain: Promise<unknown>;
  subscribePersistentNotifications(): void;
}

function harness(payload: Uint8Array, status = 0) {
  const client = new RealSecretModuleClient('alice');
  let notify: ((error: null, value: { value: string }) => void) | undefined;
  const received: Uint8Array[] = [];
  const write = jest.fn(async (base64: string) => {
    const wire = toByteArray(base64);
    const nonce = new Uint8Array(12);
    nonce[1] = received.length;
    received.push(
      gcm(key, nonce, isRoomAuthorOp(wire[1]) ? wire.subarray(0, 4) : undefined).decrypt(
        wire.subarray(4),
      ),
    );
    nonce[0] = 1;
    const header = Uint8Array.of(1, wire[1], status, payload.length + 16);
    const encrypted = gcm(key, nonce, isRoomAuthorOp(wire[1]) ? header : undefined).encrypt(
      payload,
    );
    notify?.(null, { value: fromByteArray(Uint8Array.from([...header, ...encrypted])) });
  });
  const state = client as unknown as HarnessState;
  state.status_ = OPTION_B_MODULE_STATUS.ready;
  state.device = { mtu: 247 };
  state.negotiatedMtu = 247;
  state.sessionAead = new SessionAead(key);
  state.chars = {
    auth: null,
    kSeal: null,
    sign: null,
    x3dh: null,
    ownership: null,
    kAuthor: {
      uuid: 'a1b2c3d4-0003-7890-1234-567890abcdef',
      monitor: (handler: typeof notify) => {
        notify = handler;
        return { remove: jest.fn() };
      },
      writeWithoutResponse: write,
    },
  };
  state.subscribePersistentNotifications();
  return { client, state, write, received };
}

it('uses the new Char 3 commands and serialized counters for GET/MINT', async () => {
  const expected = new Uint8Array(32).fill(17);
  const { client, write, received } = harness(expected);
  const keys = await Promise.all([
    client.getRoomAuthor('room', 'alice'),
    client.mintRoomAuthor('room', 'alice'),
  ]);
  expect(keys).toEqual([expected, expected]);
  expect(write.mock.calls.map(([wire]) => toByteArray(wire)[1])).toEqual([0x43, 0x44]);
  expect(received).toEqual([
    encodeRoomAuthorRequest('room', 'alice'),
    encodeRoomAuthorRequest('room', 'alice'),
  ]);
});

it('awaits the authenticated empty DELETE ACK', async () => {
  const { client, write } = harness(new Uint8Array());
  await expect(client.destroyRoomAuthor('room', 'alice')).resolves.toBeUndefined();
  expect(toByteArray(write.mock.calls[0][0])[1]).toBe(0x45);
});

it('propagates unknown-room errors without trying MINT or a legacy opcode', async () => {
  const { client, write } = harness(new Uint8Array(), 3);
  await expect(client.getRoomAuthor('room', 'alice')).rejects.toMatchObject({
    kind: 'unknown_room',
  });
  expect(write).toHaveBeenCalledTimes(1);
});

it('rejects unexpected key/ACK payload lengths', async () => {
  await expect(
    harness(new Uint8Array(31)).client.getRoomAuthor('room', 'alice'),
  ).rejects.toMatchObject({ kind: 'malformed' });
  await expect(
    harness(new Uint8Array(32)).client.destroyRoomAuthor('room', 'alice'),
  ).rejects.toMatchObject({ kind: 'malformed' });
});

it('does not write or consume a nonce for malformed IDs or insufficient negotiated MTU', async () => {
  const { client, state, write } = harness(new Uint8Array(32));
  await expect(client.getRoomAuthor('', 'alice')).rejects.toMatchObject({ kind: 'malformed' });
  state.negotiatedMtu = 23;
  await expect(client.getRoomAuthor('room', 'alice')).rejects.toMatchObject({ kind: 'malformed' });
  expect(write).not.toHaveBeenCalled();
  expect(state.sessionAead.counters.send).toBe(0n);
});

it('uses the negotiated MTU rather than the stale connected Device snapshot', async () => {
  const { client, state, write } = harness(new Uint8Array(32));
  state.device.mtu = 23;
  await expect(client.getRoomAuthor('room', 'alice')).resolves.toHaveLength(32);
  expect(write).toHaveBeenCalledTimes(1);
});

it('asks for the MTU once per connection when it is not known yet', async () => {
  const { client, state } = harness(new Uint8Array(32));
  const requestMTU = jest.fn(async () => ({ mtu: 247 }));
  Object.assign(state.device, { mtu: 23, requestMTU });
  state.negotiatedMtu = null;
  await client.getRoomAuthor('room', 'alice');
  await client.getRoomAuthor('room', 'alice');
  expect(requestMTU).toHaveBeenCalledTimes(1);
});

it('ignores a late write rejection after an authenticated response and the next request', async () => {
  const { client, state, write } = harness(new Uint8Array(32));
  const original = write.getMockImplementation()!;
  let failWrite!: (error: Error) => void;
  let signalReady!: () => void;
  const lateReady = new Promise<void>((resolve) => {
    signalReady = resolve;
  });
  write.mockImplementationOnce(async (wire) => {
    await original(wire);
    await new Promise<void>((_resolve, reject) => {
      failWrite = reject;
      signalReady();
    });
  });
  await client.getRoomAuthor('room', 'alice');
  await lateReady;
  await client.getRoomAuthor('room', 'alice');
  const captured = state.sessionAead;
  const rollback = jest.spyOn(captured, 'rollbackSend');
  failWrite(new Error('late native failure'));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(state.sessionAead).toBe(captured);
  expect(rollback).not.toHaveBeenCalled();
  expect(captured.counters.send).toBe(2n);
  await client.getRoomAuthor('room', 'alice');
  expect(captured.counters.send).toBe(3n);
});

it('preserves the legacy no-header-AAD GET path on the same serialized connection', async () => {
  const expected = new Uint8Array(32).fill(22);
  const { client, state, write } = harness(expected);
  expect((await client.getMyKAuthor('peer')).bytes).toEqual(expected);
  expect(await client.getRoomAuthor('room', 'alice')).toEqual(expected);
  expect(write.mock.calls.map(([wire]) => toByteArray(wire)[1])).toEqual([0x30, 0x43]);
  expect(state.sessionAead.counters).toEqual({ send: 2n, recv: 2n });
});
