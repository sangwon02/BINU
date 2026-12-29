/**
 * Sender key seed 배포 봉투의 **스토어 대칭성** — "비밀방이니 vault 로" 를 여기서 멈춘다.
 *
 * 그룹 sender key seed 는 그룹 봉투가 아니라 **1:1 Signal 봉투**로 배포된다.
 *   • 봉인: `normal-group-lifecycle-client.ts` 의 `sealSenderKeyDistributionFor`
 *           → `deps.sessionStore.loadSession(recipientId)`
 *   • 개봉: `normal-group-ws.ts` 의 `processSenderKeyDist`
 *           → `config.sessionStore.loadSession(senderId)`
 *           (그 config 는 `normal-group-subscription.ts` 가 정상 DB 인
 *            `useCryptoStore.sessionStore` 로 **고정**해서 넘긴다)
 *
 * 1:1 세션의 키는 vault 든 정상 DB 든 똑같이 **username** 이라 네임스페이스가 겹친다.
 * 그래서 "비밀 그룹이니까 봉인만 vault 스토어로 하자" 라고 고치면 타입체크도 통과하고
 * 컴파일도 되고 로그도 한 줄 안 남지만, 상대에게 seed 가 설치되지 않아 "보냈는데 상대
 * 화면에 안 뜬다" 가 된다. 게다가 봉인이 vault 에 그 상대의 1:1 세션을 새로 써버려서
 * 비밀 1:1 채팅까지 NO-ACK 로 영구히 막는다.
 *
 * 이 스위트는 그 규칙을 주석이 아니라 **실행**으로 고정한다. 아래 세 테스트는 완전히
 * 같은 조립 함수(`distributeSeed`)를 쓰고 **봉인 스토어 인자 하나만** 바꾼다.
 *   1. 정상 스토어로 봉인·개봉  → 수신자 store 에 발신자 sender chain 이 설치된다.
 *   2. 봉인만 vault(그 상대의 1:1 세션이 이미 있는 쪽)로  → continuation 봉투(ekPub 없음)
 *      가 나가고 수신자는 X3DH respond 를 못 해 설치 실패.
 *   3. 봉인만 vault(비어 있는 쪽)로  → 새 X3DH first 봉투가 나가고 수신자는 옛 세션으로
 *      풀려다 AEAD 실패로 설치 실패.
 *
 * ⚠️ 2·3 은 각각 테스트 안에서 **같은 봉투를 정상 스토어로 다시 봉인하면 성공한다** 는
 * 것까지 확인한다. 스토어를 구분하지 못하는 가짜 테스트(두 store 에 같은 인스턴스를
 * 넘겨도 통과하는 테스트)가 되지 않도록 하는 장치다.
 *
 * crypto/normal 은 mock 하지 않는다. 실제 X3DH · Double Ratchet · Sealed Sender ·
 * Sender Keys 를 인프로세스로 돌려야 "조용히 실패한다" 는 현상 자체가 재현되기 때문이다.
 * mock 은 네트워크(REST · WS)만.
 */

// WS ack · 성공 처리에서만 불린다. 실패 케이스가 ack 를 안 한다는 것도 계약이다.
const mockAck = jest.fn();
jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: () => undefined,
    ack: (receiptId: string) => mockAck(receiptId),
    onDelivery: () => () => undefined,
  },
}));

// 봉인측이 1:1 세션을 아직 안 가졌을 때 타는 X3DH init 경로의 서버 조회.
const mockFetchPrekeyBundle = jest.fn();
const mockFetchIdentityPub = jest.fn();
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchPrekeyBundle: (...args: unknown[]) => mockFetchPrekeyBundle(...args),
  fetchIdentityPub: (...args: unknown[]) => mockFetchIdentityPub(...args),
  sendMessage: async () => ({ messageId: '' }),
}));

// 이 스위트는 seal → open 한 쌍만 본다. 그룹 REST 는 타지 않지만 모듈 로드는 막아둔다.
jest.mock('@/features/chats/normal-group-api', () => ({
  postCreateGroup: jest.fn(),
  postInviteMember: jest.fn(),
  postLeaveGroup: jest.fn(),
  postSenderKeyDist: jest.fn(),
  fetchGroupMembers: jest.fn(),
  requestSenderKeyDist: jest.fn(async () => undefined),
}));

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  InMemoryPrekeyStore,
  generateOneTimePrekeyBatch,
  generateSignedPrekey,
  type OneTimePrekey,
  type SignedPrekey,
} from '@/crypto/normal/prekeys';
import { toBase64 } from '@/crypto/encoding';
import {
  GroupEnvelopeCodec,
  sealGroupEnvelopeForRecipientViaProvider,
} from '@/crypto/normal/envelope';
import { DecryptFail } from '@/crypto/normal/ratchet';
import {
  createGroup,
  inviteMember,
  receiveSeed,
  type SenderKeyDistribution,
} from '@/crypto/normal/sender-keys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { SessionStore } from '@/crypto/normal/session-store/session-store';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import {
  sealSenderKeyDistributionFor,
  type NormalGroupLifecycleCryptoDeps,
} from '@/features/chats/normal-group-lifecycle-client';
import { initiateOutboundSession } from '@/features/chats/normal-session-bootstrap';
import {
  __processGroupDeliveryForTest,
  __processSenderKeyDistForTest,
  resetStaleGroupKAuthorRetryState,
  type NormalGroupWsConfig,
} from '@/features/chats/normal-group-ws';
import { sealAndSendDirect } from '@/features/chats/direct-send';

const ALICE = 'alice';
const BOB = 'bob';
const NOW = 1_700_000_000_000;

interface Party {
  id: string;
  edPriv: Uint8Array;
  edPub: Uint8Array;
  provider: MockIdentityKeyProvider;
}

async function makeParty(id: string): Promise<Party> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  return { id, edPriv: new Uint8Array(kp.priv), edPub: new Uint8Array(kp.pub), provider };
}

interface World {
  alice: Party;
  bob: Party;
  /** Alice 의 정상 DB sessionStore (프로덕션의 `useCryptoStore.sessionStore` 자리). */
  aliceStore: InMemorySessionStore;
  /** Alice 의 vault sessionStore (비밀 모듈이 잠금 해제 시 여는 별도 DB). */
  aliceVaultStore: InMemorySessionStore;
  /** Bob 의 정상 DB sessionStore — 개봉측은 항상 이쪽이다 (subscription 이 고정). */
  bobStore: InMemorySessionStore;
  bobPrekeyStore: InMemoryPrekeyStore;
  alicePrekeyStore: InMemoryPrekeyStore;
  /** Bob 이 서버에 올려둔 (그룹/일반용) prekey bundle. */
  bobBundle: PreKeyBundle;
  bobSignedPrekey: SignedPrekey;
}

/**
 * Bob 의 signed prekey + one-time prekey 한 장을 만들고 · 서버가 돌려줄 bundle 로 묶는다.
 * one-time prekey 는 store 에도 넣어 두어야 개봉측이 X3DH respond 를 할 수 있다.
 */
function issueBobPrekeys(
  bob: Party,
  store: InMemoryPrekeyStore,
  signedPrekeyId: number,
  oneTimeStartId: number,
): Promise<{ signed: SignedPrekey; oneTime: OneTimePrekey; bundle: PreKeyBundle }> {
  const signed = generateSignedPrekey(signedPrekeyId, bob.edPriv, NOW);
  const [oneTime] = generateOneTimePrekeyBatch(oneTimeStartId, 1) as [OneTimePrekey];
  return store.saveOneTimePrekeys([oneTime]).then(() => ({
    signed,
    oneTime,
    bundle: {
      userId: bob.id,
      identityPub: new Uint8Array(bob.edPub),
      signedPrekeyPub: new Uint8Array(signed.publicKey),
      signedPrekeySignature: new Uint8Array(signed.signature),
      signedPrekeyTimestamp: NOW,
      oneTimePrekeyPub: new Uint8Array(oneTime.publicKey),
      oneTimePrekeyId: oneTime.id,
    },
  }));
}

async function makeWorld(): Promise<World> {
  const alice = await makeParty(ALICE);
  const bob = await makeParty(BOB);
  const bobPrekeyStore = new InMemoryPrekeyStore();
  const issued = await issueBobPrekeys(bob, bobPrekeyStore, 1, 1);

  mockFetchPrekeyBundle.mockImplementation(async (userId: string) =>
    userId === BOB ? issued.bundle : null,
  );
  mockFetchIdentityPub.mockImplementation(async (userId: string) =>
    userId === BOB ? new Uint8Array(bob.edPub) : new Uint8Array(alice.edPub),
  );

  return {
    alice,
    bob,
    aliceStore: new InMemorySessionStore(),
    aliceVaultStore: new InMemorySessionStore(),
    bobStore: new InMemorySessionStore(),
    bobPrekeyStore,
    alicePrekeyStore: new InMemoryPrekeyStore(),
    bobBundle: issued.bundle,
    bobSignedPrekey: issued.signed,
  };
}

/** 봉인측(Alice) deps — sessionStore 만 호출자가 갈아끼운다. */
function makeSealDeps(world: World, sessionStore: SessionStore): NormalGroupLifecycleCryptoDeps {
  return {
    currentUserId: ALICE,
    identityProvider: world.alice.provider,
    identityPub: new Uint8Array(world.alice.edPub),
    sessionStore,
    prekeyStore: world.alicePrekeyStore,
    identityLookup: async (userId: string) =>
      userId === BOB ? new Uint8Array(world.bob.edPub) : null,
    now: () => NOW,
  };
}

/** 개봉측(Bob) config — sessionStore 만 호출자가 갈아끼운다. */
function makeOpenConfig(
  world: World,
  sessionStore: SessionStore,
  onError: (err: Error) => void,
): NormalGroupWsConfig {
  return {
    currentUserId: BOB,
    identityProvider: world.bob.provider,
    sessionStore,
    prekeyStore: world.bobPrekeyStore,
    respondPrekeyMaterial: {
      // 호출측이 bobSignedPrekeyPriv 를 fill(0) 하므로 매번 사본을 준다.
      loadRespondMaterial: async () => ({
        bobIdentityPub: new Uint8Array(world.bob.edPub),
        bobSignedPrekeyPriv: new Uint8Array(world.bobSignedPrekey.privateKey),
        bobSignedPrekeyPub: new Uint8Array(world.bobSignedPrekey.publicKey),
      }),
    },
    identityLookup: async (userId: string) =>
      userId === ALICE ? new Uint8Array(world.alice.edPub) : null,
    now: () => NOW,
    onDecodedGroupMessage: jest.fn(),
    onError,
  };
}

interface DistributeResult {
  errors: Error[];
  /** 개봉 후 Bob store 에 설치된 Alice sender chain 의 chainKey (미설치면 null). */
  installedChainKey: Uint8Array | null;
  acked: boolean;
}

/**
 * **이 스위트의 유일한 조립 코드.** 모든 테스트가 이 함수를 쓰고 · `sealStore` /
 * `openStore` 인자만 바꾼다. 그래야 "스토어를 바꾼 것 말고는 아무 차이가 없다" 가
 * 테스트 자체로 증명된다.
 */
async function distributeSeed(
  world: World,
  args: {
    sealStore: SessionStore;
    openStore: SessionStore;
    distribution: SenderKeyDistribution;
    receiptId: string;
  },
): Promise<DistributeResult> {
  const envelope = await sealSenderKeyDistributionFor(
    BOB,
    args.distribution,
    makeSealDeps(world, args.sealStore),
  );
  expect(envelope.recipientId).toBe(BOB);

  const errors: Error[] = [];
  await __processSenderKeyDistForTest(
    makeOpenConfig(world, args.openStore, (err) => errors.push(err)),
    {
      type: 'group_sender_key_dist',
      delivery_receipt_id: args.receiptId,
      envelope: envelope.envelope,
    },
  );

  const state = await args.openStore.loadSenderChain(args.distribution.groupId);
  const chain = state?.otherChains.get(ALICE) ?? null;
  return {
    errors,
    installedChainKey: chain === null ? null : new Uint8Array(chain.chainKey),
    acked: mockAck.mock.calls.some((call) => call[0] === args.receiptId),
  };
}

/** 그룹 owner Alice 의 seed 하나 (createGroup 이 만드는 진짜 chain). */
function mintSeed(groupId: string): { distribution: SenderKeyDistribution; chainKey: Uint8Array } {
  const { ownerDistribution } = createGroup({ ownerId: ALICE, memberIds: [BOB], groupId });
  return { distribution: ownerDistribution, chainKey: new Uint8Array(ownerDistribution.chainKey) };
}

beforeEach(() => {
  mockAck.mockReset();
  mockFetchPrekeyBundle.mockReset();
  mockFetchIdentityPub.mockReset();
});

describe('sender key seed 배포 · 봉인/개봉 스토어 대칭성', () => {
  it('대조군 · 같은(정상) 스토어로 봉인·개봉하면 수신자 store 에 발신자 chain 이 설치된다', async () => {
    const world = await makeWorld();
    const seed = mintSeed('g-normal');

    const result = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: seed.distribution,
      receiptId: 'rcp-ok',
    });

    expect(result.errors).toEqual([]);
    // 설치의 관측 가능한 계약: Bob 의 sender chain otherChains['alice'] 가
    // Alice 가 배포한 chainKey 바이트와 정확히 같아야 한다.
    expect(result.installedChainKey).not.toBeNull();
    expect(Array.from(result.installedChainKey as Uint8Array)).toEqual(Array.from(seed.chainKey));
    expect(result.acked).toBe(true);
    // 1:1 세션도 양쪽에 남아 다음 배포(continuation)를 탈 수 있어야 한다.
    expect(await world.aliceStore.loadSession(BOB)).not.toBeNull();
    expect(await world.bobStore.loadSession(ALICE)).not.toBeNull();
  });

  it('(a) 봉인만 vault 로 · vault 에 그 상대 1:1 세션이 이미 있으면 · continuation 봉투가 나가 설치 실패', async () => {
    const world = await makeWorld();

    // 비밀 1:1 채팅이 이미 vault 안에 alice→bob 세션을 만들어 둔 상황을 재현한다.
    // (정상 DB 와 키가 같은 'bob' 이라 네임스페이스가 겹친다 — 이게 사고의 뿌리다.)
    const secretPrekeys = await issueBobPrekeys(world.bob, world.bobPrekeyStore, 2, 2);
    const vaultBoot = await initiateOutboundSession({
      bundle: secretPrekeys.bundle,
      identityProvider: world.alice.provider,
      identityPub: new Uint8Array(world.alice.edPub),
    });
    await world.aliceVaultStore.saveSession(BOB, vaultBoot.session);

    const seed = mintSeed('g-secret-a');

    const broken = await distributeSeed(world, {
      sealStore: world.aliceVaultStore, // ← 여기만 vault
      openStore: world.bobStore,
      distribution: seed.distribution,
      receiptId: 'rcp-vault-a',
    });

    // 봉인측에 세션이 있으니 ekPub 없는 continuation 봉투가 나가고 · 개봉측은
    // 세션이 없어 X3DH respond 를 할 수 없다.
    expect(broken.errors).toHaveLength(1);
    expect((broken.errors[0] as Error).message).toContain(
      'sender_key_dist first receive · missing one_to_one.ekPub',
    );
    expect(broken.installedChainKey).toBeNull();
    expect(broken.acked).toBe(false);

    // 같은 seed · 같은 조립 코드 · 봉인 스토어만 정상 DB 로 되돌리면 설치된다.
    // (스토어를 구분 못 하는 테스트라면 이 줄도 실패하거나 위가 통과해 버린다.)
    const fixed = await distributeSeed(world, {
      sealStore: world.aliceStore, // ← 여기만 정상 DB
      openStore: world.bobStore,
      distribution: seed.distribution,
      receiptId: 'rcp-normal-a',
    });
    expect(fixed.errors).toEqual([]);
    expect(Array.from(fixed.installedChainKey as Uint8Array)).toEqual(Array.from(seed.chainKey));
    expect(fixed.acked).toBe(true);
  });

  /**
   * ⚠️ 이 케이스의 **관측 지점이 바뀌었다** (2026-08-16).
   *
   * 예전 계약: "Bob 은 이미 세션이 있어 respond 를 하지 않고 옛 세션으로 풀다
   * AEAD 실패" → 그래서 스토어 비대칭이 수신 실패로 드러났다.
   *
   * 그런데 그 "respond 를 하지 않는다" 자체가 결함이었다. 1:1 경로는 봉투에
   * `ekPub` 이 실려 있으면 기존 세션이 있어도 재-init 하는데
   * (`normal-message-ws.ts:478-492`) 그룹 제어 경로에만 그게 없었다. 그래서 두
   * 기기의 Ratchet 이 한 번 어긋나면 **영원히** 못 맞췄다 — 실기기에서 새로 만든
   * 그룹의 마스터키·SKDM 이 전부 `DecryptFail: AEAD tag verify failed` 로 죽고
   * 서버 재전송에 맞춰 무한 반복했다(실측). 이제 Bob 도 함께 재수립한다.
   *
   * 따라서 수신측은 복구되지만 **이 스위트가 막으려는 진짜 피해는 그대로다**:
   * 봉인이 vault 에 그 상대의 1:1 세션을 새로 써버려 비밀 1:1 채팅을 망가뜨린다
   * (파일 상단 주석). 그 피해는 바로 아래 전용 테스트가 지킨다 — 여기서는 수신측이
   * 더 이상 조용히 막히지 않는다는 것만 못박는다.
   */
  it('(b) 봉인만 vault(비어 있음) 로 · 새 X3DH 봉투가 나가면 수신자가 재수립해 설치한다', async () => {
    const world = await makeWorld();

    // 1차 배포는 정상 DB 로 · 여기서 양쪽에 1:1 세션이 생긴다.
    const first = mintSeed('g-secret-b');
    const bootstrap = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: first.distribution,
      receiptId: 'rcp-boot-b',
    });
    expect(bootstrap.errors).toEqual([]);
    expect(bootstrap.installedChainKey).not.toBeNull();

    // 2차 배포(rekey) 를 vault 로 봉인. vault 가 비어 있으니 새 X3DH first 봉투가
    // 나간다 — Bob 은 이미 세션이 있지만 ekPub 을 보고 함께 재수립해야 한다.
    const rekey = mintSeed('g-secret-b');
    const broken = await distributeSeed(world, {
      sealStore: world.aliceVaultStore, // ← 여기만 vault
      openStore: world.bobStore,
      distribution: rekey.distribution,
      receiptId: 'rcp-vault-b',
    });

    // 수신측은 이제 재-init 으로 복구된다 — 조용한 불통이 아니라 정상 설치다.
    expect(broken.errors).toEqual([]);
    expect(broken.acked).toBe(true);
    expect(Array.from(broken.installedChainKey as Uint8Array)).toEqual(Array.from(rekey.chainKey));

    // ⚠️ 그리고 **여기부터가 이 스위트의 경고다.** vault 봉인이 Bob 의 세션을
    // 갈아치웠으므로, Alice 의 정상 스토어에 남아 있는 옛 세션은 이제 Bob 과 맞지
    // 않는다. 같은 seed 를 정상 스토어로 다시 봉인하면 continuation(ekPub 없음)이
    // 나가고 Bob 은 그걸 못 연다 — 스토어를 한 번 잘못 쓴 대가가 그 상대와의
    // **정상 경로까지** 망가뜨린다(파일 상단 주석의 "비밀 1:1 동반 파손"과 같은 뿌리).
    //
    // 예전에는 이 줄이 성공을 기대했는데, 그건 Bob 이 vault 봉투를 아예 못 열어
    // 옛 세션이 살아 있었기 때문이다. 수신측 재수립이 생긴 지금은 마지막에 봉인한
    // 쪽이 이긴다.
    const stale = await distributeSeed(world, {
      sealStore: world.aliceStore, // ← 정상 DB (하지만 세션은 이미 낡았다)
      openStore: world.bobStore,
      distribution: rekey.distribution,
      receiptId: 'rcp-normal-b',
    });
    expect(stale.errors).toHaveLength(1);
    expect(stale.errors[0]).toBeInstanceOf(DecryptFail);
    expect(stale.acked).toBe(false);

    // 복구하려면 낡은 쪽 세션을 버려야 한다 — 그러면 X3DH init 이 다시 나가고
    // (`ekPub` 포함) Bob 이 재수립해 정상화된다. 스토어 구분이 살아 있음을 이
    // 성공으로 못박는다(같은 store 인스턴스를 넘기는 가짜 테스트라면 여기가 깨진다).
    await world.aliceStore.deleteSession(BOB);
    const recovered = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: rekey.distribution,
      receiptId: 'rcp-recovered-b',
    });
    expect(recovered.errors).toEqual([]);
    expect(Array.from(recovered.installedChainKey as Uint8Array)).toEqual(
      Array.from(rekey.chainKey),
    );
    expect(recovered.acked).toBe(true);
  });

  it('봉인이 vault 를 건드리면 그 상대의 1:1 세션이 vault 에 새로 써진다 (비밀 1:1 채팅 동반 파손)', async () => {
    const world = await makeWorld();
    const seed = mintSeed('g-secret-c');

    // vault 는 비어 있는 상태에서 시작.
    expect(await world.aliceVaultStore.loadSession(BOB)).toBeNull();

    await distributeSeed(world, {
      sealStore: world.aliceVaultStore,
      openStore: world.bobStore,
      distribution: seed.distribution,
      receiptId: 'rcp-vault-c',
    });

    // 봉인이 실패로 끝났는데도 vault 의 'bob' 슬롯에는 새 세션이 남는다.
    // 비밀 1:1 채팅이 쓰던 세션이 여기 있었다면 통째로 덮여 NO-ACK 로 죽는다.
    // 정상 DB 로만 봉인하는 한 vault 는 절대 건드려지지 않아야 한다.
    expect(await world.aliceVaultStore.loadSession(BOB)).not.toBeNull();
    expect(await world.aliceStore.loadSession(BOB)).toBeNull();
  });
});

describe('다른 설치본이 쓰인 뒤 · 세션 표시 (실제 암호)', () => {
  it('표시된 세션의 SKDM 은 새 X3DH 로 나가 상대가 설치하고, 표시는 지워진다', async () => {
    const world = await makeWorld();
    const first = mintSeed('g-takeover-a');
    await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: first.distribution,
      receiptId: 'rcp-takeover-boot',
    });
    const old = await world.aliceStore.loadSession(BOB);
    await world.aliceStore.saveSession(BOB, { ...old!, reinitOnNextSend: true });
    mockFetchPrekeyBundle.mockClear();

    const rekey = mintSeed('g-takeover-a');
    const result = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: rekey.distribution,
      receiptId: 'rcp-takeover-rekey',
    });

    expect(mockFetchPrekeyBundle).toHaveBeenCalledTimes(1);
    expect(result.errors).toEqual([]);
    expect(Array.from(result.installedChainKey as Uint8Array)).toEqual(Array.from(rekey.chainKey));
    const next = await world.aliceStore.loadSession(BOB);
    expect(next?.reinitOnNextSend).toBeUndefined();
    expect(Array.from(next!.rootKey)).not.toEqual(Array.from(old!.rootKey));
  });

  it('표시된 세션으로도 밀린 프레임을 열고, 연 뒤에도 표시는 남는다', async () => {
    const world = await makeWorld();
    const first = mintSeed('g-takeover-b');
    await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: first.distribution,
      receiptId: 'rcp-queued-boot',
    });
    const held = await world.bobStore.loadSession(ALICE);
    await world.bobStore.saveSession(ALICE, { ...held!, reinitOnNextSend: true });
    mockFetchPrekeyBundle.mockClear();

    const queued = mintSeed('g-takeover-b');
    const result = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: queued.distribution,
      receiptId: 'rcp-queued-frame',
    });

    expect(mockFetchPrekeyBundle).not.toHaveBeenCalled();
    expect(result.errors).toEqual([]);
    expect(result.acked).toBe(true);
    expect((await world.bobStore.loadSession(ALICE))?.reinitOnNextSend).toBe(true);
  });

  it('1:1 발신도 표시가 있으면 새 X3DH 로 나간다', async () => {
    const world = await makeWorld();
    const first = mintSeed('g-takeover-c');
    await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution: first.distribution,
      receiptId: 'rcp-direct-boot',
    });
    const old = await world.aliceStore.loadSession(BOB);
    await world.aliceStore.saveSession(BOB, { ...old!, reinitOnNextSend: true });
    mockFetchPrekeyBundle.mockClear();

    await sealAndSendDirect(
      {
        currentUserId: ALICE,
        identityProvider: world.alice.provider,
        identityPub: new Uint8Array(world.alice.edPub),
        sessionStore: world.aliceStore,
        identityLookup: async () => new Uint8Array(world.bob.edPub),
      },
      BOB,
      new TextEncoder().encode('다시 왔어'),
      { sendTs: NOW },
    );

    expect(mockFetchPrekeyBundle).toHaveBeenCalledTimes(1);
    const next = await world.aliceStore.loadSession(BOB);
    expect(next?.reinitOnNextSend).toBeUndefined();
    expect(Array.from(next!.rootKey)).not.toEqual(Array.from(old!.rootKey));
  });
});

describe('서명 불일치 복구 · 옛 앱 발신자 경로 (실제 키)', () => {
  const G = 'g_realheal01';

  async function sealGroupFrame(
    world: World,
    state: ReturnType<typeof createGroup>['ownerState'],
    text: string,
  ) {
    const codec = new GroupEnvelopeCodec({
      identityProvider: world.alice.provider,
      senderId: ALICE,
      recipientLookup: async () => new Uint8Array(world.bob.edPub),
      now: () => NOW,
    });
    const { wire, stateNext } = await codec.encodeGroup(G, new TextEncoder().encode(text), state);
    const sealed = await sealGroupEnvelopeForRecipientViaProvider({
      innerEnvelopeBytes: wire,
      recipientId: BOB,
      recipientIdentityPub: new Uint8Array(world.bob.edPub),
      timestamp: NOW,
      messageId: new Uint8Array(16).fill(text.length),
      senderId: ALICE,
      senderIdentityPub: new Uint8Array(world.alice.edPub),
      senderSign: world.alice.provider.sign.bind(world.alice.provider),
    });
    return { envelope: toBase64(sealed), stateNext };
  }

  it('원본은 Replay 로 놓아주고, 다시 보낸 프레임이 내용을 복구한다', async () => {
    resetStaleGroupKAuthorRetryState();
    const world = await makeWorld();
    const aliceChain = createGroup({ ownerId: ALICE, memberIds: [BOB], groupId: G });
    const otherInstall = createGroup({ ownerId: ALICE, memberIds: [BOB], groupId: G });
    const bobBase = createGroup({ ownerId: BOB, memberIds: [ALICE], groupId: G }).ownerState;
    await world.bobStore.saveSenderChain(
      G,
      receiveSeed({ state: bobBase, distribution: otherInstall.ownerDistribution }),
    );

    const errors: Error[] = [];
    const config = makeOpenConfig(world, world.bobStore, (err) => errors.push(err));
    const original = await sealGroupFrame(world, aliceChain.ownerState, '원본');
    const deliver = (receiptId: string, envelope: string) =>
      __processGroupDeliveryForTest(config, {
        type: 'group_message_delivery',
        delivery_receipt_id: receiptId,
        envelope,
        group_id: G,
      });

    await deliver('rcp-real-original', original.envelope);
    expect(errors.map((err) => err.name)).toEqual(['SignatureInvalid']);
    expect(mockAck).not.toHaveBeenCalledWith('rcp-real-original');

    // 발신자는 이미 다음 번호로 넘어간 현재 상태를 준다.
    const { distribution } = inviteMember({
      state: original.stateNext,
      callerId: ALICE,
      newMemberId: BOB,
      groupId: G,
    });
    const installed = await distributeSeed(world, {
      sealStore: world.aliceStore,
      openStore: world.bobStore,
      distribution,
      receiptId: 'rcp-real-skdm',
    });
    expect(installed.acked).toBe(true);
    expect(mockAck).toHaveBeenCalledWith('rcp-real-original');
    expect(config.onDecodedGroupMessage).not.toHaveBeenCalled();

    const resent = await sealGroupFrame(world, original.stateNext, '다시 보낸 본문');
    await deliver('rcp-real-resent', resent.envelope);

    expect(config.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
    expect(mockAck).toHaveBeenCalledWith('rcp-real-resent');
  });
});
