import { ed25519 as nobleEd25519 } from '@noble/curves/ed25519.js';

import { toBase64 } from '@/crypto/encoding';
import {
  ATTEST_SILENCE_TIMEOUT_MS,
  acceptAuthorAlive,
  clearAuthorAliveRecords,
  expireSilentAuthors,
  isStrictlyNewer,
  trackedAuthorCount,
} from '@/features/module/option-b/author-alive-tracker';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';

/**
 * 작성자 생존 추적 — **신호가 끊기면 잠근다** (fail-closed).
 *
 * 자석 뗌 revoke 는 "신호가 오면 잠근다" 라, 서버가 죽었거나 적대적이거나 수신자가
 * 비행기 모드로 신호를 피하면 아무 일도 안 일어난다. 이 추적기가 그 구멍을 막는다.
 *
 * 여기서 고정하는 것:
 *   1. 모듈 서명이 맞아야 받아들인다 (적대적 서버가 지어내지 못한다)
 *   2. (boot_counter, uptime) 이 커져야 받아들인다 (재생 불가)
 *   3. 침묵이 길어지면 K_author 를 실제로 폐기한다
 */

const AUTHOR = 'alice';
const DOMAIN = 'binu/module-alive/v1';

let priv: Uint8Array;
/** jest.mock 팩토리는 스코프 밖 변수를 못 읽는다 — mock 접두만 허용된다. */
let mockPub: Uint8Array;

jest.mock('@/features/module/option-b/module-identity-api', () => ({
  fetchModuleIdentityPub: jest.fn(async () => mockPub),
}));

/** 펌웨어가 만드는 것과 같은 72B 프레임. */
function makeAttest(bootCounter: number, uptimeMs: number, signWith = priv): string {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, bootCounter, true);
  new DataView(head.buffer).setUint32(4, uptimeMs, true);

  const domain = new TextEncoder().encode(DOMAIN);
  const msg = new Uint8Array(domain.length + 8);
  msg.set(domain, 0);
  msg.set(head, domain.length);

  const sig = nobleEd25519.sign(msg, signWith);
  const frame = new Uint8Array(72);
  frame.set(head, 0);
  frame.set(sig, 8);
  return toBase64(frame);
}

function seedKAuthor(authorId: string, conversationId: string): void {
  useKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    const inner = new Map(outer.get(authorId) ?? []);
    inner.set(conversationId, { bytes: new Uint8Array(32).fill(7), authorId, conversationId });
    outer.set(authorId, inner);
    return { cache: outer };
  });
}

beforeEach(() => {
  priv = nobleEd25519.utils.randomSecretKey();
  mockPub = nobleEd25519.getPublicKey(priv);
  clearAuthorAliveRecords();
  useKAuthorSessionStore.getState().flushAll();
});

describe('생존 증명 수용', () => {
  it('모듈 서명이 맞으면 받아들인다', async () => {
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(1, 1000))).toBe(true);
    expect(trackedAuthorCount()).toBe(1);
  });

  it('다른 키로 서명한 증명은 거부한다 — 적대적 서버가 지어낼 수 없다', async () => {
    const attacker = nobleEd25519.utils.randomSecretKey();
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(1, 1000, attacker))).toBe(false);
    expect(trackedAuthorCount()).toBe(0);
  });

  it('길이가 다른 프레임은 거부한다', async () => {
    expect(await acceptAuthorAlive(AUTHOR, toBase64(new Uint8Array(10)))).toBe(false);
  });
});

describe('재생 방어', () => {
  it('같은 (boot_counter, uptime) 재생은 거부한다', async () => {
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 5000))).toBe(true);
    // 적대적 서버가 최신 프레임을 그대로 반복해도 시간이 안 흐른다.
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 5000))).toBe(false);
  });

  it('더 오래된 uptime 재생은 거부한다', async () => {
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 5000))).toBe(true);
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 4000))).toBe(false);
  });

  it('부팅 카운터가 늘면 uptime 이 작아도 받아들인다 (재부팅)', async () => {
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 90_000))).toBe(true);
    // 재부팅하면 uptime 은 0 부터 다시 시작한다 — boot_counter 가 이를 구분한다.
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(4, 100))).toBe(true);
  });

  it('이전 부팅 세션 프레임 재생은 거부한다', async () => {
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(4, 100))).toBe(true);
    expect(await acceptAuthorAlive(AUTHOR, makeAttest(3, 90_000))).toBe(false);
  });

  it('isStrictlyNewer 는 (boot_counter, uptime) 사전식 비교다', () => {
    expect(isStrictlyNewer({ bootCounter: 1, uptimeMs: 9 }, { bootCounter: 2, uptimeMs: 0 })).toBe(
      true,
    );
    expect(isStrictlyNewer({ bootCounter: 2, uptimeMs: 5 }, { bootCounter: 1, uptimeMs: 9 })).toBe(
      false,
    );
    expect(isStrictlyNewer({ bootCounter: 2, uptimeMs: 5 }, { bootCounter: 2, uptimeMs: 5 })).toBe(
      false,
    );
  });
});

describe('침묵 만료', () => {
  it('90초 침묵하면 그 작성자의 K_author 를 실제로 폐기한다', async () => {
    seedKAuthor(AUTHOR, 'bobb');
    await acceptAuthorAlive(AUTHOR, makeAttest(1, 1000), 0);
    expect(useKAuthorSessionStore.getState().peek(AUTHOR, 'bobb')).not.toBeNull();

    // 아직 창 안 — 유지.
    expect(expireSilentAuthors(ATTEST_SILENCE_TIMEOUT_MS - 1)).toEqual([]);
    expect(useKAuthorSessionStore.getState().peek(AUTHOR, 'bobb')).not.toBeNull();

    // 창을 넘김 — 폐기.
    expect(expireSilentAuthors(ATTEST_SILENCE_TIMEOUT_MS)).toEqual([AUTHOR]);
    expect(useKAuthorSessionStore.getState().peek(AUTHOR, 'bobb')).toBeNull();
  });

  it('증명을 한 번도 못 본 작성자는 건드리지 않는다', () => {
    seedKAuthor('carol', 'bobb');
    // 상대 모듈이 이 기능 없는 펌웨어일 수 있다 — 그때 잠그면 멀쩡한 대화가 죽는다.
    expect(expireSilentAuthors(ATTEST_SILENCE_TIMEOUT_MS * 10)).toEqual([]);
    expect(useKAuthorSessionStore.getState().peek('carol', 'bobb')).not.toBeNull();
  });

  it('증명이 계속 오면 만료되지 않는다', async () => {
    seedKAuthor(AUTHOR, 'bobb');
    await acceptAuthorAlive(AUTHOR, makeAttest(1, 1000), 0);
    await acceptAuthorAlive(AUTHOR, makeAttest(1, 31_000), 30_000);
    await acceptAuthorAlive(AUTHOR, makeAttest(1, 61_000), 60_000);
    expect(expireSilentAuthors(89_000)).toEqual([]);
    expect(useKAuthorSessionStore.getState().peek(AUTHOR, 'bobb')).not.toBeNull();
  });

  it('그룹 축 K_author 도 함께 폐기한다 — 한 축만 잠그면 다른 축은 뚫린다', async () => {
    // 이 만료는 "신호가 못 오는 경우" 를 덮는 마지막 층이다. 상대가 비행기 모드로
    // 회수 신호를 피하거나 배터리를 뽑아 BLE 끊김조차 안 오면 여기 말고 잠글
    // 계기가 없다. 예전엔 1:1 캐시만 비워서, 비밀 그룹 메시지는 계속 읽혔다
    // (2026-08-07 · 비밀 1:1 은 잠기는데 비밀 그룹만 안 잠김).
    await acceptAuthorAlive(AUTHOR, makeAttest(1, 1000));

    useGroupKAuthorSessionStore.setState((state) => {
      const outer = new Map(state.cache);
      outer.set(
        'sg_abcdef12',
        new Map([
          [AUTHOR, { bytes: new Uint8Array(32).fill(3), groupId: 'sg_abcdef12', authorId: AUTHOR }],
        ]),
      );
      return { cache: outer } as never;
    });
    expect(useGroupKAuthorSessionStore.getState().cache.get('sg_abcdef12')?.has(AUTHOR)).toBe(true);

    expireSilentAuthors(Date.now() + ATTEST_SILENCE_TIMEOUT_MS + 1);

    // 마지막 항목이 빠지면 그룹 엔트리 자체가 사라진다 (구현 규율).
    expect(
      useGroupKAuthorSessionStore.getState().cache.get('sg_abcdef12')?.has(AUTHOR) ?? false,
    ).toBe(false);
  });
});
