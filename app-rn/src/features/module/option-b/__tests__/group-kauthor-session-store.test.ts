/**
 * 비밀 · 그룹 · K_author · 세션 · 스토어 · Jest.
 *
 * 정본: docs/PHASE2E_GROUP_KAUTHOR.md § 4.3 (PUT) · § 4.4 (acquire) · § 4.7 (revoke).
 *
 * 시나리오 커버:
 * - acquireMyGroupKAuthor · cache miss → hit · unknown_room → 자동 · MINT · retry.
 * - acquireRemoteGroupKAuthor · 서명 · verify OK → 모듈 · unwrap → 캐시.
 * - acquireRemoteGroupKAuthor · 서명 · verify FAIL → SecretModuleRequestError('auth_fail').
 * - acquireRemoteGroupKAuthor · 모듈 · unwrap · 실패 · 전파.
 * - releaseGroupKAuthor · 32B · zeroize · + · cache · 제거.
 * - flushGroup · 방 · 안 · 모든 · 작성자 · zeroize · + · outer · Map · 제거.
 * - flushAuthor · 그 · 작성자 · 모든 · 그룹 · zeroize · + · 다른 · 작성자 · 유지.
 * - flushAll · 전량 · zeroize · + · Map · 완전 · 비움.
 * - peek · miss null · hit · 캐시 · 반환.
 * - inFlight · 동시 · 호출 · 모듈 · unwrap · 1회로 · 합류.
 *
 * WHY · bindClient · 로 · jest.fn() · mock · 을 · 스토어 · 에 · 주입. 1:1 · 스토어와
 * · 달리 · 그룹 · 은 · 서버 · 왕복이 · 없으므로 · GroupSecretModuleClient · 만 · stub
 * · 하면 · 되고 · Alice/Bob · fixture · relay · 콜백은 · 필요 · 없다. Ed25519 · 서명
 * · 은 · 실 · @noble/curves · 키쌍으로 · 생성 · 해서 · 스토어의 · 검증 · 로직을 · 실
 * · 경로로 · 밟는다.
 */

import { ed25519 } from '@noble/curves/ed25519.js';

import {
  __resetGroupKAuthorSessionStore,
  useGroupKAuthorSessionStore,
  type AcquireRemoteGroupKAuthorParams,
  type GroupId,
  type GroupKAuthor,
  type GroupSecretModuleClient,
} from '../group-kauthor-session-store';
import { SecretModuleRequestError } from '../types';
import type { AuthorId } from '../types';

const GROUP_ID: GroupId = 'sg_g1';
const GROUP_ID_B: GroupId = 'sg_g2';
const ALICE_ID: AuthorId = 'alice';
const BOB_ID: AuthorId = 'bob';
const SELF_ID: AuthorId = 'me';

/**
 * `Uint8Array.fill(0xNN)` · 로 · 결정적 · 32B · 재료 · 만드는 · 헬퍼. 각 · 테스트마다
 * · 서로 · 다른 · 사본 · 을 · 만들어야 · zeroize · 를 · 검증할 · 때 · 참조 · 공유
 * · 로 · 인한 · 오탐이 · 없다.
 */
function fakeKey32(fill: number): Uint8Array {
  const out = new Uint8Array(32);
  out.fill(fill);
  return out;
}

/**
 * 서버 · services/group_author_keys.py · 와 · 동일한 · 서명 · 메시지 · 조립.
 * 스토어 · 내부 · `buildGroupKAuthorSignatureMsg` · 와 · 반드시 · 일치.
 */
function buildSigMsg(gid: string, authorId: string, wrap: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode(`P2E_KAUTHOR|${gid}|${authorId}|`);
  const out = new Uint8Array(prefix.length + wrap.length);
  out.set(prefix, 0);
  out.set(wrap, prefix.length);
  return out;
}

interface AuthorFixture {
  authorId: AuthorId;
  identityPriv: Uint8Array;
  identityPub: Uint8Array;
  wrap: Uint8Array;
  signature: Uint8Array;
  /** unwrap · 이 · 이 · groupId 로 · 호출 · 되면 · 반환할 · 32B · 평문. */
  plaintext: Uint8Array;
}

function makeAuthorFixture(
  gid: GroupId,
  authorId: AuthorId,
  fill: number,
  wrapFill = 0x11,
): AuthorFixture {
  const identityPriv = fakeKey32(fill ^ 0x55);
  const identityPub = ed25519.getPublicKey(identityPriv);
  // wrap 은 실제 봉인이 아닌 임의 60B (서버가 · GKEK · 로 · 봉인한 · 결과를 · 그대로
  // 릴레이한다는 · 스토어 · 계약을 · 모사). 서명 · 검증은 · 이 · 정확한 · wrap ·
  // 바이트 · 위에서 · 이뤄진다.
  const wrap = new Uint8Array(60);
  wrap.fill(wrapFill);
  const sigMsg = buildSigMsg(gid, authorId, wrap);
  const signature = ed25519.sign(sigMsg, identityPriv);
  return {
    authorId,
    identityPriv,
    identityPub,
    wrap,
    signature,
    plaintext: fakeKey32(fill),
  };
}

/**
 * 스토어가 · 호출할 · 인터페이스 · 만큼만 · mock. 각 · 시나리오는 · 필요한 · 메서드에
 * · 대한 · `mockImplementation` · 을 · 즉석에서 · 지정 · 하고 · 나머지는 · 미호출.
 */
function makeMockClient(): jest.Mocked<GroupSecretModuleClient> {
  return {
    mintGroupKAuthor: jest.fn(),
    getMyGroupKAuthor: jest.fn(),
    sealGroupKAuthorUnderGkek: jest.fn(),
    unwrapGroupKAuthorUnderGkek: jest.fn(),
    destroyGroupKAuthor: jest.fn(),
    mintGkek: jest.fn(),
    wrapGkekForPeer: jest.fn(),
    installGkek: jest.fn(),
    destroyGkek: jest.fn(),
  } as jest.Mocked<GroupSecretModuleClient>;
}

describe('useGroupKAuthorSessionStore · acquire / release / flush', () => {
  beforeEach(() => {
    __resetGroupKAuthorSessionStore();
  });

  afterEach(() => {
    __resetGroupKAuthorSessionStore();
  });

  it('acquireMyGroupKAuthor · cache miss → 모듈 · 조회 · 저장 · 재호출 · hit', async () => {
    const client = makeMockClient();
    const plaintext = fakeKey32(0x22);
    client.getMyGroupKAuthor.mockResolvedValue({
      groupId: GROUP_ID,
      authorId: SELF_ID,
      bytes: plaintext,
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    const first = await useGroupKAuthorSessionStore
      .getState()
      .acquireMyGroupKAuthor(GROUP_ID, SELF_ID);
    expect(first.bytes.length).toBe(32);
    expect(first.groupId).toBe(GROUP_ID);
    expect(first.authorId).toBe(SELF_ID);
    expect(client.getMyGroupKAuthor).toHaveBeenCalledTimes(1);
    expect(client.mintGroupKAuthor).not.toHaveBeenCalled();

    // 재호출 · cache · hit · 모듈 · 재조회 · 금지.
    const second = await useGroupKAuthorSessionStore
      .getState()
      .acquireMyGroupKAuthor(GROUP_ID, SELF_ID);
    expect(second.bytes).toBe(first.bytes);
    expect(client.getMyGroupKAuthor).toHaveBeenCalledTimes(1);
  });

  it('acquireMyGroupKAuthor · unknown_room → 자동 · MINT · 후 · 재시도', async () => {
    const client = makeMockClient();
    const plaintext = fakeKey32(0x33);
    // 첫 · get · 실패 · MINT · 후 · 두 번째 · get · 성공.
    client.getMyGroupKAuthor
      .mockRejectedValueOnce(new SecretModuleRequestError('unknown_room'))
      .mockResolvedValueOnce({
        groupId: GROUP_ID,
        authorId: SELF_ID,
        bytes: plaintext,
      });
    client.mintGroupKAuthor.mockResolvedValue(undefined);
    useGroupKAuthorSessionStore.getState().bindClient(client);

    const acquired = await useGroupKAuthorSessionStore
      .getState()
      .acquireMyGroupKAuthor(GROUP_ID, SELF_ID);
    expect(acquired.bytes.length).toBe(32);
    expect(acquired.authorId).toBe(SELF_ID);
    expect(client.mintGroupKAuthor).toHaveBeenCalledTimes(1);
    expect(client.mintGroupKAuthor).toHaveBeenCalledWith(GROUP_ID);
    expect(client.getMyGroupKAuthor).toHaveBeenCalledTimes(2);

    // 캐시 · 반영 · 확인.
    const peeked = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, SELF_ID);
    expect(peeked).not.toBeNull();
    expect(peeked?.bytes).toBe(acquired.bytes);
  });

  it('acquireRemoteGroupKAuthor · 서명 · verify OK → 모듈 · unwrap → 캐시', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0x44);
    client.unwrapGroupKAuthorUnderGkek.mockResolvedValue({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      bytes: alice.plaintext,
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    const params: AcquireRemoteGroupKAuthorParams = {
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    };
    const acquired = await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor(params);
    expect(acquired.bytes.length).toBe(32);
    expect(acquired.groupId).toBe(GROUP_ID);
    expect(acquired.authorId).toBe(ALICE_ID);
    expect(client.unwrapGroupKAuthorUnderGkek).toHaveBeenCalledTimes(1);
    expect(client.unwrapGroupKAuthorUnderGkek).toHaveBeenCalledWith(GROUP_ID, alice.wrap);

    // 재호출 · cache · hit · 모듈 · 재호출 · 금지.
    const second = await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor(params);
    expect(second.bytes).toBe(acquired.bytes);
    expect(client.unwrapGroupKAuthorUnderGkek).toHaveBeenCalledTimes(1);
  });

  it('acquireRemoteGroupKAuthor · 서명 · verify · FAIL → auth_fail · throw · unwrap · 미호출', async () => {
    const client = makeMockClient();
    // 잘못된 · 메시지 · 로 · 서명 · (다른 · groupId · 로 · 서명해서 · verify · fail 유도).
    const alice = makeAuthorFixture(GROUP_ID_B, ALICE_ID, 0x55);
    // wrap · 은 · GROUP_ID · 용 · 이지만 · signature · 는 · GROUP_ID_B · msg · 를 · 덮음.
    const wrongMsgWrap = new Uint8Array(60);
    wrongMsgWrap.fill(0x11);
    useGroupKAuthorSessionStore.getState().bindClient(client);

    await expect(
      useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
        groupId: GROUP_ID,
        authorId: ALICE_ID,
        wrap: wrongMsgWrap,
        signature: alice.signature,
        authorIkPub: alice.identityPub,
      }),
    ).rejects.toMatchObject({
      name: 'SecretModuleRequestError',
      kind: 'auth_fail',
    });
    expect(client.unwrapGroupKAuthorUnderGkek).not.toHaveBeenCalled();
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
  });

  it('acquireRemoteGroupKAuthor · 모듈 · unwrap · 실패 · 그대로 · 전파', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0x66);
    const failure = new SecretModuleRequestError('malformed', 'GKEK unwrap tag mismatch');
    client.unwrapGroupKAuthorUnderGkek.mockRejectedValue(failure);
    useGroupKAuthorSessionStore.getState().bindClient(client);

    await expect(
      useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
        groupId: GROUP_ID,
        authorId: ALICE_ID,
        wrap: alice.wrap,
        signature: alice.signature,
        authorIkPub: alice.identityPub,
      }),
    ).rejects.toBe(failure);
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
  });

  it('releaseGroupKAuthor · 개별 · 32B · zeroize · cache · 제거 · 재획득 · 가능', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0x77);
    client.unwrapGroupKAuthorUnderGkek.mockResolvedValue({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      bytes: alice.plaintext,
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    const acquired = await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });
    const bytesRef = acquired.bytes;
    expect(Array.from(bytesRef).some((b) => b !== 0)).toBe(true);

    useGroupKAuthorSessionStore.getState().releaseGroupKAuthor(GROUP_ID, ALICE_ID);

    expect(Array.from(bytesRef).every((b) => b === 0)).toBe(true);
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
  });

  it('flushGroup · 그 · 그룹 · 모든 · 작성자 · zeroize · + · outer · Map · 항목 · 제거', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0x88);
    const bob = makeAuthorFixture(GROUP_ID, BOB_ID, 0x99);
    // 두 · 작성자 · 같은 · 그룹 · 각각 · unwrap · 스텁.
    client.unwrapGroupKAuthorUnderGkek.mockImplementation(async (_gid, wrap) => {
      if (wrap === alice.wrap)
        return { groupId: GROUP_ID, authorId: ALICE_ID, bytes: alice.plaintext };
      if (wrap === bob.wrap) return { groupId: GROUP_ID, authorId: BOB_ID, bytes: bob.plaintext };
      throw new Error('unexpected wrap');
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });
    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: BOB_ID,
      wrap: bob.wrap,
      signature: bob.signature,
      authorIkPub: bob.identityPub,
    });

    const aliceRef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)!.bytes;
    const bobRef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, BOB_ID)!.bytes;
    expect(Array.from(aliceRef).some((b) => b !== 0)).toBe(true);
    expect(Array.from(bobRef).some((b) => b !== 0)).toBe(true);

    useGroupKAuthorSessionStore.getState().flushGroup(GROUP_ID);

    expect(Array.from(aliceRef).every((b) => b === 0)).toBe(true);
    expect(Array.from(bobRef).every((b) => b === 0)).toBe(true);
    expect(useGroupKAuthorSessionStore.getState().cache.get(GROUP_ID)).toBeUndefined();
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, BOB_ID)).toBeNull();
  });

  it('flushAuthor · 그 · 작성자 · 모든 · 그룹 · zeroize · + · 다른 · 작성자 · 유지', async () => {
    const client = makeMockClient();
    // 같은 · 작성자 · (ALICE) · 를 · 두 · 그룹에서 · 각각 · 획득 · + · 다른 · 작성자 · (BOB) · 는 · 유지.
    const aliceA = makeAuthorFixture(GROUP_ID, ALICE_ID, 0xa1);
    const aliceB = makeAuthorFixture(GROUP_ID_B, ALICE_ID, 0xa2, 0x22);
    const bobA = makeAuthorFixture(GROUP_ID, BOB_ID, 0xb1, 0x33);
    client.unwrapGroupKAuthorUnderGkek.mockImplementation(async (gid, wrap) => {
      if (gid === GROUP_ID && wrap === aliceA.wrap)
        return { groupId: GROUP_ID, authorId: ALICE_ID, bytes: aliceA.plaintext };
      if (gid === GROUP_ID_B && wrap === aliceB.wrap)
        return { groupId: GROUP_ID_B, authorId: ALICE_ID, bytes: aliceB.plaintext };
      if (gid === GROUP_ID && wrap === bobA.wrap)
        return { groupId: GROUP_ID, authorId: BOB_ID, bytes: bobA.plaintext };
      throw new Error('unexpected wrap');
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: aliceA.wrap,
      signature: aliceA.signature,
      authorIkPub: aliceA.identityPub,
    });
    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID_B,
      authorId: ALICE_ID,
      wrap: aliceB.wrap,
      signature: aliceB.signature,
      authorIkPub: aliceB.identityPub,
    });
    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: BOB_ID,
      wrap: bobA.wrap,
      signature: bobA.signature,
      authorIkPub: bobA.identityPub,
    });

    const aliceARef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)!.bytes;
    const aliceBRef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID_B, ALICE_ID)!.bytes;
    const bobARef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, BOB_ID)!.bytes;

    useGroupKAuthorSessionStore.getState().flushAuthor(ALICE_ID);

    // ALICE · 두 · 그룹 · 모두 · zeroize · + · peek · null.
    expect(Array.from(aliceARef).every((b) => b === 0)).toBe(true);
    expect(Array.from(aliceBRef).every((b) => b === 0)).toBe(true);
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID_B, ALICE_ID)).toBeNull();
    // BOB · 는 · 그대로.
    expect(Array.from(bobARef).some((b) => b !== 0)).toBe(true);
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, BOB_ID)).not.toBeNull();
  });

  it('flushAll · 전량 · zeroize · + · Map · 완전 · 비움', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0xc1);
    const bob = makeAuthorFixture(GROUP_ID_B, BOB_ID, 0xc2, 0x44);
    client.unwrapGroupKAuthorUnderGkek.mockImplementation(async (gid, wrap) => {
      if (gid === GROUP_ID && wrap === alice.wrap)
        return { groupId: GROUP_ID, authorId: ALICE_ID, bytes: alice.plaintext };
      if (gid === GROUP_ID_B && wrap === bob.wrap)
        return { groupId: GROUP_ID_B, authorId: BOB_ID, bytes: bob.plaintext };
      throw new Error('unexpected wrap');
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });
    await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID_B,
      authorId: BOB_ID,
      wrap: bob.wrap,
      signature: bob.signature,
      authorIkPub: bob.identityPub,
    });

    const aliceRef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)!.bytes;
    const bobRef = useGroupKAuthorSessionStore.getState().peek(GROUP_ID_B, BOB_ID)!.bytes;

    useGroupKAuthorSessionStore.getState().flushAll();

    expect(Array.from(aliceRef).every((b) => b === 0)).toBe(true);
    expect(Array.from(bobRef).every((b) => b === 0)).toBe(true);
    expect(useGroupKAuthorSessionStore.getState().cache.size).toBe(0);
  });

  it('peek · miss · null · hit · 캐시 · 반환 · side · effect · 없음', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0xd1);
    client.unwrapGroupKAuthorUnderGkek.mockResolvedValue({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      bytes: alice.plaintext,
    });
    useGroupKAuthorSessionStore.getState().bindClient(client);

    // miss.
    expect(useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID)).toBeNull();
    expect(client.unwrapGroupKAuthorUnderGkek).not.toHaveBeenCalled();

    const acquired = await useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });
    const peeked = useGroupKAuthorSessionStore.getState().peek(GROUP_ID, ALICE_ID);
    expect(peeked).not.toBeNull();
    expect(peeked?.bytes).toBe(acquired.bytes);
  });

  // ── 동시 · 호출 · 합류 ────────────────────────────────────────────────
  //
  // BLE · GKEK · unwrap · 왕복은 · 값비싸다. 상대가 · 다시 · 붙는 · 순간 · 여러 ·
  // 경로 · (그룹 · 진입 · effect · restore · 스윕 · 수신 · 파이프라인 · 회복) · 가
  // · 같은 · (gid, author) · 재획득을 · 동시에 · 걸 · 수 · 있으므로 · 합류가 · 필수.
  it('acquireRemoteGroupKAuthor · 동시 · 호출 · 모듈 · unwrap · 1회로 · 합류', async () => {
    const client = makeMockClient();
    const alice = makeAuthorFixture(GROUP_ID, ALICE_ID, 0xe1);
    let resolveUnwrap: ((k: GroupKAuthor) => void) | null = null;
    client.unwrapGroupKAuthorUnderGkek.mockImplementation(
      () =>
        new Promise<GroupKAuthor>((resolve) => {
          resolveUnwrap = resolve;
        }),
    );
    useGroupKAuthorSessionStore.getState().bindClient(client);

    const p1 = useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });
    const p2 = useGroupKAuthorSessionStore.getState().acquireRemoteGroupKAuthor({
      groupId: GROUP_ID,
      authorId: ALICE_ID,
      wrap: alice.wrap,
      signature: alice.signature,
      authorIkPub: alice.identityPub,
    });

    // pending · 상태에서 · 두 · 호출 · 모두 · 같은 · Promise · 를 · 관찰해야 · 한다.
    expect(client.unwrapGroupKAuthorUnderGkek).toHaveBeenCalledTimes(1);

    // pending · 이 · 정착되게 · 해준다.
    expect(resolveUnwrap).not.toBeNull();
    resolveUnwrap!({ groupId: GROUP_ID, authorId: ALICE_ID, bytes: alice.plaintext });

    const [a, b] = await Promise.all([p1, p2]);
    expect(a.bytes).toBe(b.bytes);
    expect(client.unwrapGroupKAuthorUnderGkek).toHaveBeenCalledTimes(1);
  });
});
