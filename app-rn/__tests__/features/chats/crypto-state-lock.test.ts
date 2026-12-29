/**
 * crypto-state-lock · 암호 상태를 한 번에 하나씩 고치게 하는 줄 (2026-10-20).
 */
import {
  __resetCryptoStateLocksForTest,
  inInboundLane,
  withPeerSession,
  withSenderChain,
} from '@/features/chats/crypto-state-lock';

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  __resetCryptoStateLocksForTest();
});

describe('crypto-state-lock', () => {
  it('같은 상대의 세션 구간은 하나씩 · 부른 순서대로 돈다 — 읽고-고치고-쓰기가 겹치지 않는다', async () => {
    const store = {};
    let counter = 0;
    const bump = () =>
      withPeerSession(store, 'bob', async () => {
        const read = counter;
        await tick(); // 네트워크 왕복 자리
        counter = read + 1;
        return read;
      });
    const seen = await Promise.all([bump(), bump(), bump()]);
    expect(seen).toEqual([0, 1, 2]);
    expect(counter).toBe(3);
  });

  it('앞 작업이 실패해도 다음 작업은 돈다', async () => {
    const store = {};
    const first = withPeerSession(store, 'bob', async () => {
      throw new Error('boom');
    });
    const second = withPeerSession(store, 'bob', async () => 'ok');
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBe('ok');
  });

  it('다른 상대 · 다른 저장소 · 다른 그룹은 서로 기다리지 않는다', async () => {
    const normal = {};
    const vault = {};
    const events: string[] = [];
    let release: () => void = () => {};
    const held = withPeerSession(normal, 'bob', async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      events.push('normal:bob');
    });
    await withPeerSession(normal, 'carol', async () => {
      events.push('normal:carol');
    });
    await withPeerSession(vault, 'bob', async () => {
      events.push('vault:bob');
    });
    await withSenderChain(normal, 'g_1', async () => {
      events.push('chain:g_1');
    });
    expect(events).toEqual(['normal:carol', 'vault:bob', 'chain:g_1']);
    release();
    await held;
    expect(events).toEqual(['normal:carol', 'vault:bob', 'chain:g_1', 'normal:bob']);
  });

  it('줄과 상태 구간은 서로 다른 열쇠다 — 줄 안에서 상태 구간을 잡아도 멈추지 않는다', async () => {
    const store = {};
    const result = await inInboundLane('1to1:normal', () =>
      withPeerSession(store, 'bob', async () => 'opened'),
    );
    expect(result).toBe('opened');
  });
});
