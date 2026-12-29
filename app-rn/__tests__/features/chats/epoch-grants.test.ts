import { deriveEpochKey, type EpochContext } from '@/crypto/secret-epoch';
import {
  EpochGrantAuthor,
  EpochGrantReader,
  GRANT_TTL_MS,
  type EpochControlTransport,
} from '@/features/chats/epoch/epoch-grants';

const context: EpochContext = {
  roomId: 'room',
  authorId: 'bob',
  recipientId: 'alice',
  secretVersion: 1,
  membershipEpoch: 0n,
  epochId: 1n,
};
const readerSession = '11'.repeat(16);
const authorSession = '22'.repeat(16);
const roomKey = new Uint8Array(32).fill(9);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  let now = 0;
  let ready = true;
  let permitted = true;
  const withRoomKey = jest.fn();
  const allowed = jest.fn(async () => permitted);
  const author = new EpochGrantAuthor({
    userId: 'bob',
    now: () => now,
    session: () => (ready ? authorSession : null),
    allowed,
    withRoomKey: <T>(_context: EpochContext, consume: (key: Uint8Array) => T): T => {
      withRoomKey();
      return consume(roomKey);
    },
  });
  const request = jest.fn(async (_peer: string, payload: unknown) => ({
    senderId: 'bob',
    payload: await author.handle('alice', payload),
  }));
  const onLock = jest.fn();
  const reader = new EpochGrantReader({
    userId: 'alice',
    now: () => now,
    isReady: () => ready,
    onLock,
    transport: { request },
  });
  const get = (c = context) => reader.withKey(c, readerSession, authorSession, (key) => key);
  return {
    author,
    reader,
    request,
    onLock,
    withRoomKey,
    allowed,
    get,
    setNow: (value: number) => {
      now = value;
    },
    setReady: (value: boolean) => {
      ready = value;
    },
    setPermitted: (value: boolean) => {
      permitted = value;
    },
  };
}

describe('epoch grants and monotonic leases', () => {
  it('coalesces concurrent identical requests and reuses one authorized epoch key', async () => {
    const f = fixture();
    await Promise.all([
      f.reader.acquire(context, readerSession, authorSession),
      f.reader.acquire(context, readerSession, authorSession),
    ]);
    await f.reader.acquire(context, readerSession, authorSession);
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.withRoomKey).toHaveBeenCalledTimes(1);
    expect(f.get()).toEqual(deriveEpochKey(roomKey, context));
    f.reader.clear();
  });

  it('anchors expiry to request send time, and clears the underlying key bytes', async () => {
    const f = fixture();
    const transport = f.request.getMockImplementation()!;
    f.request.mockImplementationOnce(async (peer, payload) => {
      const response = await transport(peer, payload);
      f.setNow(4000);
      return response;
    });
    await f.reader.acquire(context, readerSession, authorSession);
    const borrowed = f.get();
    f.setNow(GRANT_TTL_MS);
    expect(() => f.get()).toThrow('epoch_grant_required');
    expect(borrowed).toEqual(new Uint8Array(32));
    expect(f.onLock).toHaveBeenCalledWith('bob', 'room');
  });

  it('rejects grants that exceed the response deadline', async () => {
    const f = fixture();
    const transport = f.request.getMockImplementation()!;
    f.request.mockImplementationOnce(async (peer, payload) => {
      const response = await transport(peer, payload);
      f.setNow(5001);
      return response;
    });
    await expect(f.reader.acquire(context, readerSession, authorSession)).rejects.toThrow(
      'epoch_grant_expired',
    );
    expect(() => f.get()).toThrow();
  });

  it('rejects an authenticated response bound to a different sender or recipient context', async () => {
    const f = fixture();
    const transport = f.request.getMockImplementation()!;
    f.request.mockImplementationOnce(async (peer, payload) => ({
      ...(await transport(peer, payload)),
      senderId: 'carol',
    }));
    await expect(f.reader.acquire(context, readerSession, authorSession)).rejects.toThrow(
      'epoch_grant_binding',
    );
    await expect(
      f.reader.acquire({ ...context, recipientId: 'carol' }, readerSession, authorSession),
    ).rejects.toThrow('epoch_reader_locked');
    expect(() => f.get()).toThrow();
  });

  it('does not resurrect a pending grant after author revoke or local clear', async () => {
    for (const reset of ['revoke', 'clear'] as const) {
      const f = fixture();
      const response = deferred<Awaited<ReturnType<EpochControlTransport['request']>>>();
      const transport = f.request.getMockImplementation()!;
      const ready = deferred<void>();
      let validResponse!: Awaited<ReturnType<EpochControlTransport['request']>>;
      f.request.mockImplementationOnce(async (peer, payload) => {
        validResponse = await transport(peer, payload);
        ready.resolve();
        return response.promise;
      });
      const acquiring = f.reader.acquire(context, readerSession, authorSession);
      await ready.promise;
      if (reset === 'revoke') f.reader.revoke('bob', 'room');
      else f.reader.clear();
      response.resolve(validResponse);
      await expect(acquiring).rejects.toThrow('epoch_grant_expired');
      expect(() => f.get()).toThrow();
    }
  });

  it('renews multiple grants in one request without recalculating or retransmitting keys', async () => {
    const f = fixture();
    const second = { ...context, epochId: 2n };
    await f.reader.acquire(context, readerSession, authorSession);
    await f.reader.acquire(second, readerSession, authorSession);
    const firstKey = f.get();
    f.setNow(5000);
    await f.reader.tick();
    expect(f.request).toHaveBeenCalledTimes(3);
    expect(f.request.mock.calls[2][1]).toMatchObject({
      kind: 'renew',
      grantIds: expect.any(Array),
    });
    const response = await f.request.mock.results[2].value;
    expect(response.payload).toMatchObject({
      kind: 'renewed',
      grantIds: expect.arrayContaining([expect.any(String)]),
      ttlMs: GRANT_TTL_MS,
    });
    expect(response.payload).not.toHaveProperty('key');
    expect(f.withRoomKey).toHaveBeenCalledTimes(2);
    f.setNow(16000);
    expect(f.get()).toBe(firstKey);
    f.reader.clear();
  });

  it('immediately drops keys explicitly denied by an authenticated renewal response', async () => {
    const f = fixture();
    await f.reader.acquire(context, readerSession, authorSession);
    const bytes = f.get();
    f.setPermitted(false);
    f.setNow(5000);
    await f.reader.tick();
    expect(() => f.get()).toThrow('epoch_grant_required');
    expect(bytes).toEqual(new Uint8Array(32));
  });

  it('does not revive an expired grant when its in-flight renewal returns late', async () => {
    const f = fixture();
    await f.reader.acquire(context, readerSession, authorSession);
    const response = deferred<Awaited<ReturnType<EpochControlTransport['request']>>>();
    const transport = f.request.getMockImplementation()!;
    const ready = deferred<void>();
    let validResponse!: Awaited<ReturnType<EpochControlTransport['request']>>;
    f.request.mockImplementationOnce(async (peer, payload) => {
      validResponse = await transport(peer, payload);
      ready.resolve();
      return response.promise;
    });
    f.setNow(5000);
    const renewal = f.reader.tick();
    await ready.promise;
    f.setNow(16000);
    expect(() => f.get()).toThrow();
    response.resolve(validResponse);
    await renewal;
    expect(() => f.get()).toThrow();
  });

  it('clears all keys when the local module is no longer ready', async () => {
    const f = fixture();
    await f.reader.acquire(context, readerSession, authorSession);
    const borrowed = f.get();
    f.setReady(false);
    await f.reader.tick();
    expect(borrowed).toEqual(new Uint8Array(32));
    expect(() => f.get()).toThrow();
  });

  it('does not derive keys without original recipient permission or after lock during permission lookup', async () => {
    const f = fixture();
    f.setPermitted(false);
    await expect(f.reader.acquire(context, readerSession, authorSession)).rejects.toThrow(
      'epoch_not_authorized',
    );
    expect(f.withRoomKey).not.toHaveBeenCalled();
    const permission = deferred<boolean>();
    f.allowed.mockImplementationOnce(() => permission.promise);
    const pending = f.reader.acquire(context, readerSession, authorSession);
    f.author.clear();
    permission.resolve(true);
    await expect(pending).rejects.toThrow('epoch_not_authorized');
    expect(f.withRoomKey).not.toHaveBeenCalled();
  });
});

it('does not publish a replacement grant if its disposal callback locks the reader', async () => {
  const f = fixture();
  const delayed = deferred<void>();
  const transport = f.request.getMockImplementation()!;
  f.request.mockImplementationOnce(transport);
  f.request.mockImplementationOnce(async (peer, payload) => {
    const response = await transport(peer, payload);
    await delayed.promise;
    return response;
  });
  const first = f.reader.acquire(context, readerSession, authorSession);
  const second = f.reader.acquire(context, '33'.repeat(16), authorSession);
  const rejection = expect(second).rejects.toThrow('epoch_grant_expired');
  await first;
  f.onLock.mockImplementationOnce(() => f.reader.clear());
  delayed.resolve();
  await rejection;
  expect(() => f.get()).toThrow();
});

it('times out an unanswered request and permits a later fresh attempt', async () => {
  jest.useFakeTimers();
  try {
    const f = fixture();
    f.request.mockImplementationOnce(() => new Promise(() => undefined));
    const operation = f.reader.acquire(context, readerSession, authorSession);
    const rejection = expect(operation).rejects.toThrow('epoch_response_timeout');
    await jest.advanceTimersByTimeAsync(5000);
    await rejection;
    await f.reader.acquire(context, readerSession, authorSession);
    expect(f.get()).toHaveLength(32);
    f.reader.clear();
  } finally {
    jest.useRealTimers();
  }
});
