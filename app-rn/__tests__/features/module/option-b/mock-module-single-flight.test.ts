/**
 * Mock SecretModuleClient · SecureStore 복원의 single-flight 회귀 방어.
 *
 * ⚠️ 왜 이 파일이 있나 (2026-08-09 · 적대 검증 결함 2·3)
 *
 * mock 은 K_author 와 모듈 신원키(Ed25519)를 SecureStore 에 보존한다. 그 복원 경로에
 * TOCTOU 가 두 개 있었다.
 *
 * 1. `ensureKAuthorsLoadedAsync` 가 `kAuthorsLoaded = true` 를 **await 앞에서** 세웠다.
 *    복원이 아직 진행 중일 때 들어온 두 번째 호출은 "이미 로드됨" 으로 보고 **빈 맵**을
 *    읽는다. `getMyKAuthor` 는 `unknown_room` 을 던져 상위 `k-author-session-store` 의
 *    MINT fallback 이 조용히 새 랜덤 K_author 를 끼우고, `mintKAuthor` 는 idempotent
 *    검사를 통과해 보존분을 덮어쓴다 → 옛 `ct_local`/`ct_double` 이 **영구 복호 불가**.
 *    이 mock 이 애초에 막으려던 사고를 동시성 경로로 그대로 재현한 셈이다.
 *
 * 2. 같은 패턴이 `identity_priv` 에도 있었다. 저장분이 없는 첫 부팅에
 *    `getModuleIdentityPub` 과 `signWithIdentity`/`kauthorServe` 가 겹치면 둘이 **각자**
 *    `randomBytes(32)` 로 다른 키를 만들어 각자 반환한다. 서버에 등록된 pub 과 실제
 *    서명 키가 갈려 상대 쪽에서 `kauthorAccept: signature verify failed` 가 난다.
 *
 * 고정하는 계약: (a) 동시 호출에도 SecureStore 읽기는 **한 번**, (b) 그 사이 새 랜덤
 * 키가 발행되지 않음, (c) 읽기가 실패하면 캐시가 비워져 **다음 호출이 재시도**함.
 */

interface MockSecureStoreControls {
  map: Map<string, string>;
  getCalls: string[];
  setCalls: { key: string; value: string }[];
  /** 다음 N 번의 `getItemAsync` 를 실패시킨다 (일시적 접근 실패 시뮬). */
  failGetCount: number;
  /** 읽기를 한 매크로태스크 뒤로 미뤄 동시 호출이 실제로 겹치게 한다. */
  slowGet: boolean;
}

const mockSecureStore: MockSecureStoreControls = {
  map: new Map<string, string>(),
  getCalls: [],
  setCalls: [],
  failGetCount: 0,
  slowGet: true,
};

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  getItemAsync: async (key: string): Promise<string | null> => {
    mockSecureStore.getCalls.push(key);
    if (mockSecureStore.slowGet) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (mockSecureStore.failGetCount > 0) {
      mockSecureStore.failGetCount -= 1;
      throw new Error('SecureStore unavailable');
    }
    return mockSecureStore.map.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string): Promise<void> => {
    mockSecureStore.setCalls.push({ key, value });
    mockSecureStore.map.set(key, value);
  },
  deleteItemAsync: async (key: string): Promise<void> => {
    mockSecureStore.map.delete(key);
  },
}));

import { ed25519 } from '@noble/curves/ed25519.js';

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';

const SELF = 'alice';
const PEER = 'bob';
const KAUTHORS_KEY = `binu.optionb.mock.kauthors.${SELF}`;
const IDENTITY_KEY = `binu.optionb.mock.ik.${SELF}`;

/** 보존된 K_author (0xaa 채움) · 재시작 후 이 값이 그대로 나와야 한다. */
const PERSISTED_KAUTHOR_HEX = 'aa'.repeat(32);
/** 보존된 모듈 신원키 (0xbb 채움) — Ed25519 seed 는 임의 32B 면 된다. */
const PERSISTED_IDENTITY_HEX = 'bb'.repeat(32);

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function callsFor(key: string): number {
  return mockSecureStore.getCalls.filter((k) => k === key).length;
}

async function freshClient(): Promise<SecretModuleClient> {
  // deterministic 을 켜면 SecureStore 경로 자체를 타지 않으므로 반드시 꺼 둔다.
  const client = createMockSecretModuleClient({ autoConnect: true, selfUserId: SELF });
  await client.connect();
  return client;
}

beforeEach(() => {
  mockSecureStore.map.clear();
  mockSecureStore.getCalls.length = 0;
  mockSecureStore.setCalls.length = 0;
  mockSecureStore.failGetCount = 0;
  mockSecureStore.slowGet = true;
});

describe('mock client · K_author 복원 single-flight', () => {
  it('동시 getMyKAuthor + mintKAuthor · 읽기는 한 번이고 보존분을 덮어쓰지 않는다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();

    // 복원이 진행 중인 동안 두 번째 요청이 들어오는 상황. 예전 코드는 여기서
    // 두 번째 호출이 빈 맵을 보고 새 랜덤 K_author 를 MINT 했다.
    const [mine] = await Promise.all([
      client.getMyKAuthor(PEER),
      client.mintKAuthor(PEER),
      client.getMyKAuthor(PEER),
    ]);

    // (a) SecureStore 읽기는 정확히 한 번 (뒤따르는 호출은 같은 Promise 에 합류).
    expect(callsFor(KAUTHORS_KEY)).toBe(1);
    // (b) 보존분이 그대로 나온다 — 새 랜덤 키가 발행되지 않았다.
    expect(hexOf(mine.bytes)).toBe(PERSISTED_KAUTHOR_HEX);
    // 저장소에 남은 값도 그대로여야 한다 (idempotent MINT 가 덮어쓰지 않음).
    expect(JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}')).toEqual({
      [PEER]: PERSISTED_KAUTHOR_HEX,
    });
  });

  it('동시 호출 전부가 같은 보존 K_author 를 본다 (unknown_room 이 새지 않는다)', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();

    const results = await Promise.all([
      client.getMyKAuthor(PEER),
      client.getMyKAuthor(PEER),
      client.getMyKAuthor(PEER),
      client.getMyKAuthor(PEER),
    ]);

    expect(callsFor(KAUTHORS_KEY)).toBe(1);
    for (const r of results) {
      expect(hexOf(r.bytes)).toBe(PERSISTED_KAUTHOR_HEX);
    }
  });

  it('(c) 읽기 실패 후 재시도된다 · 실패를 "로드됨" 으로 굳히지 않는다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();

    // 첫 접근은 실패. ⚠️ 이때 `unknown_room` 을 던지면 안 된다 — 상위
    // `k-author-session-store.fetchMyKAuthor` 가 그 종류만 골라 자동 MINT fallback 을
    // 돌리므로, 저장소를 못 읽었을 뿐인데 새 랜덤 K_author 가 발행된다.
    mockSecureStore.failGetCount = 1;
    await expect(client.getMyKAuthor(PEER)).rejects.toMatchObject({ kind: 'not_connected' });
    expect(callsFor(KAUTHORS_KEY)).toBe(1);

    // 다음 호출은 다시 읽어야 한다. 실패한 시도가 "로드 완료" 로 굳으면 보존분은
    // 영영 복원되지 않고 상위 MINT fallback 이 새 랜덤 키를 끼운다.
    const mine = await client.getMyKAuthor(PEER);
    expect(callsFor(KAUTHORS_KEY)).toBe(2);
    expect(hexOf(mine.bytes)).toBe(PERSISTED_KAUTHOR_HEX);

    // 복원에 성공한 뒤로는 다시 읽지 않는다.
    await client.getMyKAuthor(PEER);
    expect(callsFor(KAUTHORS_KEY)).toBe(2);
  });

  it('실패 중 동시에 들어온 호출들도 읽기를 한 번만 하고 전부 실패한다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();
    mockSecureStore.failGetCount = 1;

    const settled = await Promise.allSettled([
      client.getMyKAuthor(PEER),
      client.getMyKAuthor(PEER),
    ]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    expect(callsFor(KAUTHORS_KEY)).toBe(1);

    // in-flight 캐시가 비워졌으므로 이후 호출은 정상 복원된다.
    const mine = await client.getMyKAuthor(PEER);
    expect(hexOf(mine.bytes)).toBe(PERSISTED_KAUTHOR_HEX);
  });

  it('보존분 없는 첫 MINT · 동시 조회가 unknown_room 으로 새지 않는다', async () => {
    const client = await freshClient();

    // 예전 코드는 두 조회가 "이미 로드됨" + 빈 맵을 보고 unknown_room 을 던졌고,
    // 상위 `k-author-session-store` 의 MINT fallback 이 각자 새 랜덤 K_author 를 끼웠다.
    const [, mineA, mineB] = await Promise.all([
      client.mintKAuthor(PEER),
      client.getMyKAuthor(PEER),
      client.getMyKAuthor(PEER),
    ]);

    expect(callsFor(KAUTHORS_KEY)).toBe(1);
    const persisted = JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}') as Record<
      string,
      string
    >;
    expect(Object.keys(persisted)).toEqual([PEER]);
    // 조회 결과는 MINT 된 그 키여야 한다 (서로 다른 랜덤 키가 나오면 안 된다).
    expect(hexOf(mineA.bytes)).toBe(persisted[PEER]);
    expect(hexOf(mineB.bytes)).toBe(persisted[PEER]);
  });
});

/**
 * 복원 실패(에러 복구) 경로 · 2026-08-09 재검증에서 새로 나온 결함들.
 *
 * 저장은 항상 `myKAuthors` **전체 스냅샷 덮어쓰기**다. 그래서 "복원에 실패한 상태"
 * 에서 무엇이든 저장하면 아직 못 본 다른 peer 의 보존분이 통째로 날아간다. single-flight
 * 가 동시성 창은 막았지만 이 창은 그대로 열려 있었다.
 */
describe('mock client · 복원 실패 중의 보존 안전성', () => {
  const OTHERS = { bob: 'aa'.repeat(32), carol: 'cc'.repeat(32) };

  it('읽기 실패 뒤 MINT 가 다른 peer 의 보존분을 지우지 않는다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify(OTHERS));
    const client = await freshClient();

    mockSecureStore.failGetCount = 1;
    await client.mintKAuthor('dave'); // 복원 실패 상태에서의 MINT

    // 이 시점에 스냅샷을 쓰면 bob·carol 이 사라진다 → 저장을 미뤄야 한다.
    expect(JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}')).toEqual(OTHERS);

    // 다음 성공적인 복원에서 병합되어 저장된다.
    const mine = await client.getMyKAuthor('dave');
    const merged = JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}') as Record<
      string,
      string
    >;
    expect(Object.keys(merged).sort()).toEqual(['bob', 'carol', 'dave']);
    expect(hexOf(mine.bytes)).toBe(merged.dave);
    // bob·carol 은 원본 그대로.
    expect(merged.bob).toBe(OTHERS.bob);
    expect(merged.carol).toBe(OTHERS.carol);
  });

  it('복원 실패 중 발행된 세션 키보다 보존분이 우선한다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();

    // 복원이 실패한 사이 상위 fallback 이 같은 peer 를 MINT 해 버린 상황.
    mockSecureStore.failGetCount = 1;
    await client.mintKAuthor(PEER);

    // 복원이 성공하면 보존분이 세션 값을 밀어내야 한다. 반대로 세션 값이 이기면
    // 병합 저장에서 보존분을 덮어써 과거 메시지가 전부 복호 불가가 된다.
    const mine = await client.getMyKAuthor(PEER);
    expect(hexOf(mine.bytes)).toBe(PERSISTED_KAUTHOR_HEX);
    expect(JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}')).toEqual({
      [PEER]: PERSISTED_KAUTHOR_HEX,
    });
  });

  it('읽기 실패 중 getMyKAuthor 는 unknown_room 을 던지지 않는다 (MINT fallback 금지)', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();
    mockSecureStore.failGetCount = 1;

    await expect(client.getMyKAuthor(PEER)).rejects.toMatchObject({ kind: 'not_connected' });
  });

  it('읽기 실패 중 destroyKAuthor 는 조용히 성공한 척하지 않는다', async () => {
    mockSecureStore.map.set(KAUTHORS_KEY, JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }));
    const client = await freshClient();
    mockSecureStore.failGetCount = 1;

    // 예전엔 빈 맵이라 `record` 가 안 잡혀 no-op 으로 끝났고, 보존분은 다음 복원에
    // 되살아났다 — 사용자가 지웠다고 믿는 K_author 가 부활하는 fail-open.
    await expect(client.destroyKAuthor(PEER)).rejects.toMatchObject({ kind: 'not_connected' });
    expect(mockSecureStore.map.get(KAUTHORS_KEY)).toBe(
      JSON.stringify({ [PEER]: PERSISTED_KAUTHOR_HEX }),
    );

    // 복원이 되면 정상적으로 폭파된다.
    await client.destroyKAuthor(PEER);
    expect(JSON.parse(mockSecureStore.map.get(KAUTHORS_KEY) ?? '{}')).toEqual({});
  });
});

describe('mock client · 모듈 신원키 복원 single-flight', () => {
  it('동시 getModuleIdentityPub + signWithIdentity · 같은 키를 쓴다', async () => {
    const client = await freshClient();
    const msg = new TextEncoder().encode('kauthor-serve-sig');

    // 예전 코드는 여기서 둘이 각자 randomBytes(32) 를 만들어, 서명이 pub 으로
    // 검증되지 않았다 (= 실기기 쪽 `signature verify failed`).
    const [pub, signed] = await Promise.all([
      client.getModuleIdentityPub(),
      client.signWithIdentity({ message: msg }),
    ]);

    expect(callsFor(IDENTITY_KEY)).toBe(1);
    expect(ed25519.verify(signed.signature, msg, pub)).toBe(true);
    // 저장도 한 번만 — 두 키가 서로를 덮어쓰지 않았다.
    expect(mockSecureStore.setCalls.filter((c) => c.key === IDENTITY_KEY)).toHaveLength(1);
  });

  it('보존된 신원키가 있으면 동시 호출에도 그 키가 그대로 쓰인다', async () => {
    mockSecureStore.map.set(IDENTITY_KEY, PERSISTED_IDENTITY_HEX);
    const client = await freshClient();
    const expectedPub = ed25519.getPublicKey(fromHex(PERSISTED_IDENTITY_HEX));

    const [pubA, pubB] = await Promise.all([
      client.getModuleIdentityPub(),
      client.getModuleIdentityPub(),
    ]);

    expect(callsFor(IDENTITY_KEY)).toBe(1);
    expect(hexOf(pubA)).toBe(hexOf(expectedPub));
    expect(hexOf(pubB)).toBe(hexOf(expectedPub));
    // 저장분이 있으므로 새로 쓰지 않는다.
    expect(mockSecureStore.setCalls.filter((c) => c.key === IDENTITY_KEY)).toHaveLength(0);
  });

  it('(c) 읽기 실패는 새 키를 굳히지 않고 재시도에서 보존 신원키를 복원한다', async () => {
    mockSecureStore.map.set(IDENTITY_KEY, PERSISTED_IDENTITY_HEX);
    const client = await freshClient();
    const expectedPub = ed25519.getPublicKey(fromHex(PERSISTED_IDENTITY_HEX));

    mockSecureStore.failGetCount = 1;
    await expect(client.getModuleIdentityPub()).rejects.toThrow(/SecureStore unavailable/);
    expect(callsFor(IDENTITY_KEY)).toBe(1);
    // 실패가 새 랜덤 키 생성으로 이어지면 안 된다 — 저장소는 손대지 않은 채여야 한다.
    expect(mockSecureStore.map.get(IDENTITY_KEY)).toBe(PERSISTED_IDENTITY_HEX);

    const pub = await client.getModuleIdentityPub();
    expect(callsFor(IDENTITY_KEY)).toBe(2);
    expect(hexOf(pub)).toBe(hexOf(expectedPub));

    // 복원 이후에는 재읽기 없음.
    await client.getModuleIdentityPub();
    expect(callsFor(IDENTITY_KEY)).toBe(2);
  });

  it('실패 중 동시 호출은 읽기 한 번 · 전부 실패 후 다음 호출이 복구된다', async () => {
    mockSecureStore.map.set(IDENTITY_KEY, PERSISTED_IDENTITY_HEX);
    const client = await freshClient();
    mockSecureStore.failGetCount = 1;

    const settled = await Promise.allSettled([
      client.getModuleIdentityPub(),
      client.signWithIdentity({ message: new TextEncoder().encode('x') }),
    ]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    expect(callsFor(IDENTITY_KEY)).toBe(1);

    const pub = await client.getModuleIdentityPub();
    expect(hexOf(pub)).toBe(hexOf(ed25519.getPublicKey(fromHex(PERSISTED_IDENTITY_HEX))));
  });
});
