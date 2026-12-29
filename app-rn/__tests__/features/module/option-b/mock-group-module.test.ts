/**
 * mock 모듈의 비밀 그룹 연산 — **에뮬끼리** 맞물리는지.
 *
 * ⚠️ 왜 만들었나 (2026-08-16 실측):
 * 비밀 그룹은 에뮬레이터에서 통째로 쓸 수 없었다. `group-secret-module-provider` 의
 * NOT_IMPLEMENTED_STUB 이 모든 그룹 연산에 `not_connected` 를 던지고, 부트스트랩은
 * 실기기일 때만 그룹 클라이언트를 바인딩했다. 그래서 비밀 그룹 메시지를 보내면 내
 * 그룹 K_author 를 만들지 못해 `SecretGroupInsertError(kauthor_missing_self)` 로
 * 전송이 실패했다.
 *
 * 이 스위트가 지키는 것: 두 mock 이 **서로의 wrap 을 실제로 풀 수 있는가**.
 * 형식(길이)은 실기기 계약과 같게 맞춰 뒀다 — 상위 계층의 길이 검증과 서버 스키마가
 * 그대로 통과해야 하기 때문이다.
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import * as SecureStore from 'expo-secure-store';

import { createMockGroupSecretModuleClient } from '@/features/module/option-b/mock-group-secret-module-client';
import { SecretModuleRequestError } from '@/features/module/option-b/types';

const GROUP = `sg_${'a'.repeat(64)}`;

/** SecureStore 를 메모리로 대체 — 두 사용자의 키가 섞이지 않는지도 함께 본다. */
function useMemoryStore(): Map<string, string> {
  const mem = new Map<string, string>();
  jest
    .spyOn(SecureStore, 'getItemAsync')
    .mockImplementation(async (k: string) => mem.get(k) ?? null);
  jest
    .spyOn(SecureStore, 'setItemAsync')
    .mockImplementation(async (k: string, v: string) => void mem.set(k, v));
  jest
    .spyOn(SecureStore, 'deleteItemAsync')
    .mockImplementation(async (k: string) => void mem.delete(k));
  return mem;
}

/** 고정 시드로 mock 그룹 클라이언트 하나를 만든다. */
function makeMember(userId: string, seedByte: number) {
  const seed = new Uint8Array(32).fill(seedByte);
  const client = createMockGroupSecretModuleClient({
    selfUserId: userId,
    identitySeed: async () => seed,
  });
  // 초대하는 쪽은 상대의 **모듈 Ed25519 pub** 을 X25519 로 변환해 봉인한다.
  const x25519Pub = ed25519.utils.toMontgomery(ed25519.getPublicKey(seed));
  return { client, x25519Pub };
}

let mem: Map<string, string>;
beforeEach(() => {
  mem = useMemoryStore();
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('mock 그룹 모듈 · 기본 계약', () => {
  it('그룹 K_author 는 멱등이고 재시작해도 같은 값이다', async () => {
    const { client } = makeMember('alice', 1);
    await client.mintGroupKAuthor(GROUP);
    const a = await client.getMyGroupKAuthor(GROUP);
    await client.mintGroupKAuthor(GROUP); // 두 번째 mint 가 덮어쓰면 안 된다
    const b = await client.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(b.bytes).toString('hex')).toBe(Buffer.from(a.bytes).toString('hex'));

    // 같은 저장소로 새 인스턴스 = 앱 재시작.
    const again = createMockGroupSecretModuleClient({
      selfUserId: 'alice',
      identitySeed: async () => new Uint8Array(32).fill(1),
    });
    const c = await again.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(c.bytes).toString('hex')).toBe(Buffer.from(a.bytes).toString('hex'));
  });

  it('GKEK 가 없으면 unknown_room 을 던진다 — 상위가 재초대를 유도한다', async () => {
    const { client } = makeMember('alice', 1);
    await expect(client.sealGroupKAuthorUnderGkek(GROUP)).rejects.toBeInstanceOf(
      SecretModuleRequestError,
    );
  });

  it('wrap 길이가 실기기 계약과 같다 (GKEK 92B · K_author 60B)', async () => {
    const alice = makeMember('alice', 1);
    const dave = makeMember('dave', 2);
    await alice.client.mintGkek(GROUP);
    await alice.client.mintGroupKAuthor(GROUP);

    expect(await alice.client.wrapGkekForPeer(GROUP, dave.x25519Pub)).toHaveLength(92);
    expect(await alice.client.sealGroupKAuthorUnderGkek(GROUP)).toHaveLength(60);
  });
});

describe('mock 그룹 모듈 · 두 기기가 실제로 맞물린다', () => {
  it('초대 → GKEK 설치 → 상대 K_author 를 푼다', async () => {
    const alice = makeMember('alice', 1);
    const dave = makeMember('dave', 2);

    // 방장(alice): GKEK + 자기 K_author 생성.
    await alice.client.mintGkek(GROUP);
    await alice.client.mintGroupKAuthor(GROUP);

    // 초대: alice 가 dave 의 X25519 pub 앞으로 GKEK 를 봉인 → dave 가 설치.
    const gkekWrap = await alice.client.wrapGkekForPeer(GROUP, dave.x25519Pub);
    await dave.client.installGkek(GROUP, gkekWrap);

    // alice 가 자기 K_author 를 GKEK 로 봉인해 서버에 올리고, dave 가 푼다.
    const authorWrap = await alice.client.sealGroupKAuthorUnderGkek(GROUP);
    const unwrapped = await dave.client.unwrapGroupKAuthorUnderGkek(GROUP, authorWrap);

    const mine = await alice.client.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(unwrapped.bytes).toString('hex')).toBe(
      Buffer.from(mine.bytes).toString('hex'),
    );
    // authorId 는 상위 스토어가 채운다(실기기와 같은 계약).
    expect(unwrapped.authorId).toBe('');
  });

  it('dave 도 자기 K_author 를 만들어 alice 에게 보낼 수 있다 — 양방향', async () => {
    const alice = makeMember('alice', 1);
    const dave = makeMember('dave', 2);
    await alice.client.mintGkek(GROUP);
    await dave.client.installGkek(GROUP, await alice.client.wrapGkekForPeer(GROUP, dave.x25519Pub));

    await dave.client.mintGroupKAuthor(GROUP);
    const daveWrap = await dave.client.sealGroupKAuthorUnderGkek(GROUP);
    const atAlice = await alice.client.unwrapGroupKAuthorUnderGkek(GROUP, daveWrap);

    const daveMine = await dave.client.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(atAlice.bytes).toString('hex')).toBe(
      Buffer.from(daveMine.bytes).toString('hex'),
    );
  });

  it('초대받지 않은 사람은 못 푼다 — GKEK 가 다르면 auth_fail', async () => {
    const alice = makeMember('alice', 1);
    const dave = makeMember('dave', 2);
    const eve = makeMember('eve', 3);

    await alice.client.mintGkek(GROUP);
    await alice.client.mintGroupKAuthor(GROUP);
    await dave.client.installGkek(GROUP, await alice.client.wrapGkekForPeer(GROUP, dave.x25519Pub));
    // eve 는 자기만의 GKEK 를 만들어 둔다(초대받지 않음).
    await eve.client.mintGkek(GROUP);

    const wrap = await alice.client.sealGroupKAuthorUnderGkek(GROUP);
    await expect(eve.client.unwrapGroupKAuthorUnderGkek(GROUP, wrap)).rejects.toBeInstanceOf(
      SecretModuleRequestError,
    );
  });

  it('남의 앞으로 봉인된 GKEK 는 설치할 수 없다', async () => {
    const alice = makeMember('alice', 1);
    const dave = makeMember('dave', 2);
    const eve = makeMember('eve', 3);

    await alice.client.mintGkek(GROUP);
    const forDave = await alice.client.wrapGkekForPeer(GROUP, dave.x25519Pub);

    await expect(eve.client.installGkek(GROUP, forDave)).rejects.toBeInstanceOf(
      SecretModuleRequestError,
    );
  });

  it('매번 다른 nonce 로 봉인한다 — GKEK 는 장기 키라 재사용이 치명적이다', async () => {
    const { client } = makeMember('alice', 1);
    await client.mintGkek(GROUP);
    await client.mintGroupKAuthor(GROUP);
    const a = await client.sealGroupKAuthorUnderGkek(GROUP);
    const b = await client.sealGroupKAuthorUnderGkek(GROUP);
    expect(Buffer.from(a).toString('hex')).not.toBe(Buffer.from(b).toString('hex'));
  });
});

describe('mock 그룹 모듈 · 폐기', () => {
  it('GKEK 를 버려도 K_author 는 남는다 (실기기와 같은 규율)', async () => {
    const { client } = makeMember('alice', 1);
    await client.mintGkek(GROUP);
    await client.mintGroupKAuthor(GROUP);
    const before = await client.getMyGroupKAuthor(GROUP);

    await client.destroyGkek(GROUP);

    const after = await client.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(after.bytes).toString('hex')).toBe(
      Buffer.from(before.bytes).toString('hex'),
    );
    await expect(client.sealGroupKAuthorUnderGkek(GROUP)).rejects.toBeInstanceOf(
      SecretModuleRequestError,
    );
  });

  it('없는 것을 버려도 안전하다 — 멱등', async () => {
    const { client } = makeMember('alice', 1);
    await expect(client.destroyGkek(GROUP)).resolves.toBeUndefined();
    await expect(client.destroyGroupKAuthor(GROUP)).resolves.toBeUndefined();
  });

  it('사용자별로 키가 분리된다 — 같은 기기에서 계정을 바꿔도 안 섞인다', async () => {
    const a = makeMember('alice', 1);
    const b = makeMember('bob', 1); // 시드가 같아도 저장 네임스페이스가 달라야 한다
    await a.client.mintGroupKAuthor(GROUP);
    await b.client.mintGroupKAuthor(GROUP);

    const ka = await a.client.getMyGroupKAuthor(GROUP);
    const kb = await b.client.getMyGroupKAuthor(GROUP);
    expect(Buffer.from(ka.bytes).toString('hex')).not.toBe(Buffer.from(kb.bytes).toString('hex'));
    expect([...mem.keys()].some((k) => k.includes('.alice.'))).toBe(true);
    expect([...mem.keys()].some((k) => k.includes('.bob.'))).toBe(true);
  });
});
