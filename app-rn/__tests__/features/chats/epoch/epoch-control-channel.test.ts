import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  createEpochControlChannel,
  type EpochControlChannel,
  type EpochControlWire,
} from '@/features/chats/epoch/epoch-control-channel';

interface Frame {
  sender: string;
  recipient: string;
  payload: Record<string, unknown>;
}
async function setup(now: () => number = Date.now) {
  const identities = {
    alice: await MockIdentityKeyProvider.generate(),
    bob: await MockIdentityKeyProvider.generate(),
  };
  const listeners = new Map<string, (peer: string, payload: unknown) => void>();
  const frames: Frame[] = [];
  let deliver = true;
  let identityGate: Promise<void> | undefined;
  let mutate: ((frame: Frame) => void) | undefined;
  const ready = { alice: true, bob: true };
  const handlers = {
    alice: jest.fn(
      async (_peer: string, payload: unknown): Promise<unknown> => ({ echo: payload }),
    ),
    bob: jest.fn(async (_peer: string, payload: unknown): Promise<unknown> => ({ echo: payload })),
  };
  const wire = (sender: string): EpochControlWire => ({
    subscribe: (handler) => {
      listeners.set(sender, handler);
      return () => {
        listeners.delete(sender);
      };
    },
    send: async (recipient, value) => {
      const payload = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
      const frame = { sender, recipient, payload };
      mutate?.(frame);
      frames.push(frame);
      if (deliver) queueMicrotask(() => listeners.get(recipient)?.(sender, payload));
    },
  });
  const channels = {} as Record<'alice' | 'bob', EpochControlChannel>;
  let wrongIdentity = false;
  for (const who of ['alice', 'bob'] as const)
    channels[who] = createEpochControlChannel({
      userId: who,
      identityProvider: identities[who],
      identityLookup: async (peer) => {
        await identityGate;
        return wrongIdentity
          ? ed25519GenerateKeyPair().pub
          : peer === 'alice' || peer === 'bob'
            ? identities[peer].identityPub()
            : null;
      },
      wire: wire(who),
      isReady: () => ready[who],
      now,
      handleRequest: handlers[who],
    });
  return {
    ...channels,
    gateIdentities: (gate: Promise<void>) => {
      identityGate = gate;
    },
    mutateWire: (fn: (frame: Frame) => void) => {
      mutate = fn;
    },
    handlers,
    frames,
    ready,
    deliver: (value: boolean) => {
      deliver = value;
    },
    wrongIdentity: () => {
      wrongIdentity = true;
    },
    replay: (frame: Frame) => listeners.get(frame.recipient)?.(frame.sender, frame.payload),
    close: () => {
      channels.alice.close();
      channels.bob.close();
    },
  };
}
async function flush() {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

describe('epoch live Signal control channel', () => {
  let pair: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    jest.useRealTimers();
    pair = await setup();
  });
  afterEach(() => {
    pair.close();
    jest.useRealTimers();
  });
  it('exchanges encrypted request/response and reuses dedicated ratchet without more prekeys', async () => {
    const first = { kind: 'describe', roomId: 'room' };
    expect(await pair.alice.request('bob', first)).toEqual({
      senderId: 'bob',
      payload: { echo: first },
    });
    const second = { kind: 'epoch_key_request', roomId: 'room', epochId: '1' };
    expect(await pair.alice.transport.request('bob', second)).toEqual({
      senderId: 'bob',
      payload: { echo: second },
    });
    expect(pair.frames.filter((f) => f.payload.kind === 'hello')).toHaveLength(1);
    expect(pair.frames.filter((f) => f.payload.kind === 'bundle')).toHaveLength(1);
    expect(JSON.stringify(pair.frames)).not.toContain('epoch_key_request');
    expect(pair.handlers.bob).toHaveBeenCalledTimes(2);
  });
  it('uses integer wall-clock timestamps even when timeout clock is fractional monotonic time', async () => {
    pair.close();
    pair = await setup(() => 123.5);
    expect((await pair.alice.request('bob', 'ping')).payload).toEqual({ echo: 'ping' });
  });
  it('supports simultaneous and concurrent requests without replacing either ratchet', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        n % 2 ? pair.alice.request('bob', n) : pair.bob.request('alice', n),
      ),
    );
    expect(results.map((r) => r.payload)).toEqual(
      Array.from({ length: 8 }, (_, n) => ({ echo: n })),
    );
    expect(pair.frames.filter((f) => f.payload.kind === 'hello')).toHaveLength(2);
  });
  it('ignores replayed authenticated ciphertext and keeps the current channel usable', async () => {
    await pair.alice.request('bob', 'one');
    const frame = pair.frames.find((f) => f.sender === 'alice' && f.payload.kind === 'data')!;
    pair.replay(frame);
    await flush();
    expect(pair.handlers.bob).toHaveBeenCalledTimes(1);
    expect((await pair.alice.request('bob', 'two')).payload).toEqual({ echo: 'two' });
  });
  it('clears pending responses and rejects delayed old ciphertext after reentry', async () => {
    let finish!: (value: unknown) => void;
    pair.handlers.bob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const result = pair.alice.request('bob', 'late');
    const rejected = expect(result).rejects.toThrow('cleared');
    await flush();
    pair.alice.clear();
    pair.bob.clear();
    finish('secret epoch key');
    await rejected;
    await flush();
    expect((await pair.alice.request('bob', 'fresh')).payload).toEqual({ echo: 'fresh' });
    expect(pair.frames.filter((f) => f.payload.kind === 'hello')).toHaveLength(2);
  });
  it('times out when the peer is offline, including the handshake', async () => {
    jest.useFakeTimers();
    pair.deliver(false);
    const result = pair.alice.request('bob', 'offline');
    const rejected = expect(result).rejects.toThrow('timeout');
    await flush();
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;
  });
  it('rejects a different trusted identity rather than accepting a supplied public key', async () => {
    jest.useFakeTimers();
    pair.wrongIdentity();
    const result = pair.alice.request('bob', 'secret');
    const rejected = expect(result).rejects.toThrow('timeout');
    await flush();
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(pair.handlers.bob).not.toHaveBeenCalled();
  });
  it('rejects requests while the module is unavailable', async () => {
    pair.ready.alice = false;
    await expect(pair.alice.request('bob', 'secret')).rejects.toThrow('locked');
    expect(pair.frames).toHaveLength(0);
  });
  it('does not establish an old channel by replaying its hello/bundle/data after clear', async () => {
    await pair.alice.request('bob', 'old');
    const old = pair.frames.slice();
    pair.alice.clear();
    pair.bob.clear();
    for (const frame of old) pair.replay(frame);
    await flush();
    expect(pair.handlers.bob).toHaveBeenCalledTimes(1);
  });
  it('rejects authenticated handler failures without returning internal error details', async () => {
    pair.handlers.bob.mockRejectedValueOnce(new Error('private account data'));
    await expect(pair.alice.request('bob', 'request')).rejects.toThrow('remote_rejected');
    expect(JSON.stringify(pair.frames)).not.toContain('private account data');
    expect((await pair.alice.request('bob', 'retry')).payload).toEqual({ echo: 'retry' });
  });
  it('protects grant key bytes inside Signal rather than exposing them in relay payloads', async () => {
    const secret = 'this-is-a-key-that-must-never-appear-in-a-relay-frame';
    pair.handlers.bob.mockResolvedValueOnce({ key: secret });
    expect((await pair.alice.request('bob', { kind: 'epoch_key_request' })).payload).toEqual({
      key: secret,
    });
    expect(JSON.stringify(pair.frames)).not.toContain(secret);
  });
  it('binds the responder challenge to its identity signature', async () => {
    jest.useFakeTimers();
    pair.mutateWire((frame) => {
      if (frame.payload.kind === 'bundle') frame.payload.challenge = 'AAAAAAAAAAAAAAAAAAAAAA==';
    });
    const result = pair.alice.request('bob', 'secret');
    const rejected = expect(result).rejects.toThrow('timeout');
    await flush();
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(pair.handlers.bob).not.toHaveBeenCalled();
  });
  it('times out even while trusted identity lookup is hung and emits no late hello', async () => {
    jest.useFakeTimers();
    let resume!: () => void;
    pair.gateIdentities(
      new Promise<void>((resolve) => {
        resume = resolve;
      }),
    );
    const result = pair.alice.request('bob', 'secret');
    const rejected = expect(result).rejects.toThrow('timeout');
    await flush();
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;
    resume();
    await flush();
    expect(pair.frames).toHaveLength(0);
  });
  it('clears immediately before a channel exists and ignores late identity lookups', async () => {
    let resume!: () => void;
    pair.gateIdentities(
      new Promise<void>((resolve) => {
        resume = resolve;
      }),
    );
    const result = pair.alice.request('bob', 'secret');
    const rejected = expect(result).rejects.toThrow('cleared');
    pair.alice.clear();
    await rejected;
    resume();
    await flush();
    expect(pair.frames).toHaveLength(0);
  });
  it('does not send a grant response if the module becomes unavailable during the handler', async () => {
    let resume!: (value: unknown) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    pair.handlers.bob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = resolve;
          entered();
        }),
    );
    const result = pair.alice.request('bob', 'secret').catch((error: unknown) => error);
    await started;
    pair.ready.bob = false;
    resume({ key: 'must-be-discarded' });
    await flush();
    pair.alice.clear();
    expect(await result).toEqual(new Error('epoch_control_cleared'));
    expect(
      pair.frames.filter((frame) => frame.sender === 'bob' && frame.payload.kind === 'data'),
    ).toHaveLength(0);
  });
});
