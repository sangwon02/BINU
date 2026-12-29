/**
 * K_author 3단계 왕복 · Mock 시뮬 · Jest
 *
 * 정본: docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.3.
 *
 * 시나리오 커버:
 * - Alice 가 개설 · MINT_KAUTHOR · Bob 이 KAUTHOR_INIT · Alice SERVE · Bob ACCEPT
 *   3단계 왕복으로 Alice 의 K_author 획득
 * - Alice 가 모듈 뗌 · simulateAuthorOffline · Bob 재요청 시 author_offline throw
 * - unknown_room · Alice 가 MINT 하기 전 Bob 이 요청 시 실패 (부수 케이스 · 원 이름 유지
 *   · Step 7 · firmware · 이름 정리)
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 · `roomId` · 파라미터 · → · `conversationId`. 비밀 1:1 · 서버 방 · 폐기.
 */

import { createMockSecretModuleClient } from '../mock-secret-module-client';
import { SecretModuleRequestError } from '../types';
import type { SecretModuleClient } from '../secret-module-client';
import type { AuthorId, ConversationId } from '../types';

interface TestHelpers {
  simulateAuthorOffline(conversationId: ConversationId): void;
  simulateAuthorOnline(conversationId: ConversationId): void;
  peekKAuthorCount(): number;
}

function unsafeHelpers(client: SecretModuleClient): TestHelpers {
  // Mock 전용 · production 코드에서는 참조 금지.
  return (client as unknown as { __unsafeTestHelpers: TestHelpers }).__unsafeTestHelpers;
}

/**
 * A 측 · B 측 두 mock 인스턴스 사이의 KAUTHOR 왕복 시뮬.
 * 서버 릴레이는 함수 호출로 대체.
 */
async function performKAuthorRoundTrip(params: {
  bobClient: SecretModuleClient;
  aliceClient: SecretModuleClient;
  authorId: AuthorId;
  conversationId: ConversationId;
  authorIkPub: Uint8Array;
}): Promise<Uint8Array> {
  const { bobClient, aliceClient, authorId, conversationId, authorIkPub } = params;

  // Step 1 · Bob 모듈 · KAUTHOR_INIT · E_R_pub · nonce · ts 생성
  const init = await bobClient.kauthorInit(authorId, conversationId);

  // Step 2-3 · 서버 릴레이 시뮬 · Alice 모듈 · KAUTHOR_SERVE
  const serve = await aliceClient.kauthorServe({
    conversationId,
    remoteEphemeralPub: init.ephemeralPub,
    nonce: init.nonce,
    timestamp: init.timestamp,
  });

  // Step 4-5 · 서버 릴레이 역방향 · Bob 모듈 · KAUTHOR_ACCEPT
  const kAuthor = await bobClient.kauthorAccept({
    authorId,
    conversationId,
    remoteEphemeralPub: serve.ephemeralPub,
    wrapped: serve.wrapped,
    signature: serve.signature,
    authorIkPub,
  });

  return kAuthor.bytes;
}

describe('K_author · 3단계 왕복 · Alice → Bob', () => {
  const PEER_ID: ConversationId = 'peer-alice-bob-001';
  const ALICE_ID: AuthorId = 'alice';
  const BOB_ID: AuthorId = 'bob';
  // mock 이 실제 Ed25519 로 SERVE 서명을 하고 ACCEPT 에서 검증하므로, placeholder
  // (예전 0xaa 채움) 로는 통과할 수 없다. Alice 모듈의 진짜 identity pub 을 쓴다.
  let AUTHOR_IK_PUB: Uint8Array;

  let aliceModule: SecretModuleClient;
  let bobModule: SecretModuleClient;

  beforeEach(async () => {
    aliceModule = createMockSecretModuleClient({
      deterministic: true,
      seed: 'test-alice',
      selfUserId: ALICE_ID,
      autoConnect: true,
    });
    bobModule = createMockSecretModuleClient({
      deterministic: true,
      seed: 'test-bob',
      selfUserId: BOB_ID,
      autoConnect: true,
    });
    await aliceModule.connect();
    await bobModule.connect();
    AUTHOR_IK_PUB = await aliceModule.getModuleIdentityPub();
  });

  it('MINT_KAUTHOR → INIT → SERVE → ACCEPT · Bob 이 획득한 K_author 는 Alice 자기 K_author 와 일치', async () => {
    // peer 등록 · Alice 자기 모듈에서 K_author 민팅
    await aliceModule.mintKAuthor(PEER_ID);

    const bobsCopy = await performKAuthorRoundTrip({
      bobClient: bobModule,
      aliceClient: aliceModule,
      authorId: ALICE_ID,
      conversationId: PEER_ID,
      authorIkPub: AUTHOR_IK_PUB,
    });

    // Alice 자기 모듈 · GET_KAUTHOR · 로컬 조회
    const aliceOwn = await aliceModule.getMyKAuthor(PEER_ID);

    // 결정성 mock · Bob 이 받은 K_author 는 Alice 원본과 바이트 일치
    expect(bobsCopy.length).toBe(32);
    expect(aliceOwn.bytes.length).toBe(32);
    expect(Array.from(bobsCopy)).toEqual(Array.from(aliceOwn.bytes));
    expect(aliceOwn.authorId).toBe(ALICE_ID);
    expect(aliceOwn.conversationId).toBe(PEER_ID);
  });

  it('KAUTHOR_INIT 이 있어야 KAUTHOR_ACCEPT 성공 · pending session 없으면 malformed throw', async () => {
    await aliceModule.mintKAuthor(PEER_ID);
    // INIT skip · 곧바로 SERVE + ACCEPT
    const serve = await aliceModule.kauthorServe({
      conversationId: PEER_ID,
      remoteEphemeralPub: new Uint8Array(32).fill(0x11),
      nonce: new Uint8Array(16).fill(0x22),
      timestamp: Date.now(),
    });

    await expect(
      bobModule.kauthorAccept({
        authorId: ALICE_ID,
        conversationId: PEER_ID,
        remoteEphemeralPub: serve.ephemeralPub,
        wrapped: serve.wrapped,
        signature: serve.signature,
        authorIkPub: AUTHOR_IK_PUB,
      }),
    ).rejects.toBeInstanceOf(SecretModuleRequestError);
  });

  it('unknown_room · Alice 가 MINT 하지 않은 peer · Bob INIT 후 SERVE 시 unknown_room throw', async () => {
    // MINT skip
    await bobModule.kauthorInit(ALICE_ID, PEER_ID);

    await expect(
      aliceModule.kauthorServe({
        conversationId: PEER_ID,
        remoteEphemeralPub: new Uint8Array(32).fill(0x11),
        nonce: new Uint8Array(16).fill(0x22),
        timestamp: Date.now(),
      }),
    ).rejects.toMatchObject({
      name: 'SecretModuleRequestError',
      kind: 'unknown_room',
    });
  });
});

describe('K_author · 자동 잠금 시나리오 · 작성자 오프라인', () => {
  const PEER_ID: ConversationId = 'peer-lock-scenario';
  const ALICE_ID: AuthorId = 'alice';
  const BOB_ID: AuthorId = 'bob';
  // 위 describe 와 같은 이유 — 실제 Ed25519 검증이라 placeholder 불가.
  let AUTHOR_IK_PUB: Uint8Array;

  let aliceModule: SecretModuleClient;
  let bobModule: SecretModuleClient;

  beforeEach(async () => {
    aliceModule = createMockSecretModuleClient({
      deterministic: true,
      seed: 'test-alice-lock',
      selfUserId: ALICE_ID,
      autoConnect: true,
    });
    bobModule = createMockSecretModuleClient({
      deterministic: true,
      seed: 'test-bob-lock',
      selfUserId: BOB_ID,
      autoConnect: true,
    });
    await aliceModule.connect();
    await bobModule.connect();
    await aliceModule.mintKAuthor(PEER_ID);
    AUTHOR_IK_PUB = await aliceModule.getModuleIdentityPub();
  });

  it('Bob 이 정상 획득 → simulateAuthorOffline 이후 재요청 → author_offline throw', async () => {
    // 첫 왕복 · 정상 획득
    const first = await performKAuthorRoundTrip({
      bobClient: bobModule,
      aliceClient: aliceModule,
      authorId: ALICE_ID,
      conversationId: PEER_ID,
      authorIkPub: AUTHOR_IK_PUB,
    });
    expect(first.length).toBe(32);

    // Alice 가 모듈 뗌 · § 3.6 시나리오 시뮬 · 다음 KAUTHOR_SERVE 실패
    unsafeHelpers(aliceModule).simulateAuthorOffline(PEER_ID);

    // Bob 재요청 · INIT 는 자기 모듈이라 성공 · SERVE 는 Alice 모듈이라 실패
    const init = await bobModule.kauthorInit(ALICE_ID, PEER_ID);
    await expect(
      aliceModule.kauthorServe({
        conversationId: PEER_ID,
        remoteEphemeralPub: init.ephemeralPub,
        nonce: init.nonce,
        timestamp: init.timestamp,
      }),
    ).rejects.toMatchObject({
      name: 'SecretModuleRequestError',
      kind: 'author_offline',
    });
  });

  it('online 회복 · simulateAuthorOnline 이후 · 재획득 성공', async () => {
    unsafeHelpers(aliceModule).simulateAuthorOffline(PEER_ID);

    // offline 상태 · SERVE 실패 확인
    const initA = await bobModule.kauthorInit(ALICE_ID, PEER_ID);
    await expect(
      aliceModule.kauthorServe({
        conversationId: PEER_ID,
        remoteEphemeralPub: initA.ephemeralPub,
        nonce: initA.nonce,
        timestamp: initA.timestamp,
      }),
    ).rejects.toMatchObject({ kind: 'author_offline' });

    // online 복구 · 새 INIT/SERVE/ACCEPT 성공
    unsafeHelpers(aliceModule).simulateAuthorOnline(PEER_ID);
    const restored = await performKAuthorRoundTrip({
      bobClient: bobModule,
      aliceClient: aliceModule,
      authorId: ALICE_ID,
      conversationId: PEER_ID,
      authorIkPub: AUTHOR_IK_PUB,
    });
    expect(restored.length).toBe(32);
  });

  it('Alice disconnect · 이후 SERVE 요청 시 not_connected throw', async () => {
    aliceModule.disconnect();
    const init = await bobModule.kauthorInit(ALICE_ID, PEER_ID);
    await expect(
      aliceModule.kauthorServe({
        conversationId: PEER_ID,
        remoteEphemeralPub: init.ephemeralPub,
        nonce: init.nonce,
        timestamp: init.timestamp,
      }),
    ).rejects.toMatchObject({ kind: 'not_connected' });
  });
});
