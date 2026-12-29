/**
 * K_author 세션 스토어 · acquire/release/flushAll · Jest
 *
 * 정본: docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.3 § 3.6.
 *
 * 시나리오 커버:
 * - acquireMyKAuthor · cache miss → hit
 * - acquireRemoteKAuthor · sendToServer 콜백으로 서버 릴레이 시뮬 · Alice-Bob 왕복
 * - releaseKAuthor · 개별 · 32B zeroize · cache 제거
 * - flushAll · 전량 zeroize · cache 완전 비움 · 재획득 성공
 * - sendToServer 실패 · timeout 으로 wrap 되어 throw
 *
 * WHY · bindClient · 로 Bob mock 을 store 에 주입 · Alice mock 은 relay callback
 * 안에서 · SERVE 응답을 직접 생성. store 는 Bob 관점의 인스턴스.
 */

import {
  __resetKAuthorSessionStore,
  useKAuthorSessionStore,
  type KAuthorRelayResponse,
  type KAuthorRequestPayload,
} from '../k-author-session-store';
import { createMockSecretModuleClient } from '../mock-secret-module-client';
import { SecretModuleRequestError } from '../types';
import type { SecretModuleClient } from '../secret-module-client';
import type { AuthorId, ConversationId, RoomId } from '../types';

const ROOM_ID: RoomId = 'room-store-001';
const ALICE_ID: AuthorId = 'alice';
const BOB_ID: AuthorId = 'bob';
// mock 이 실제 Ed25519 로 SERVE 서명 → ACCEPT 검증을 하므로 placeholder(예전 0xaa
// 채움)로는 통과하지 못한다. makeFixture 가 Alice 의 진짜 identity pub 을 채운다.
let AUTHOR_IK_PUB = new Uint8Array(32);

interface FreshFixture {
  bob: SecretModuleClient;
  alice: SecretModuleClient;
  relay: (payload: KAuthorRequestPayload) => Promise<KAuthorRelayResponse>;
}

async function makeFixture(): Promise<FreshFixture> {
  const alice = createMockSecretModuleClient({
    deterministic: true,
    seed: `alice-${Math.random()}`,
    selfUserId: ALICE_ID,
    autoConnect: true,
  });
  const bob = createMockSecretModuleClient({
    deterministic: true,
    seed: `bob-${Math.random()}`,
    selfUserId: BOB_ID,
    autoConnect: true,
  });
  await alice.connect();
  await bob.connect();
  await alice.mintKAuthor(ROOM_ID);
  AUTHOR_IK_PUB = new Uint8Array(await alice.getModuleIdentityPub());

  const relay = async (payload: KAuthorRequestPayload): Promise<KAuthorRelayResponse> => {
    const serve = await alice.kauthorServe({
      conversationId: payload.conversationId,
      remoteEphemeralPub: payload.ephemeralPub,
      nonce: payload.nonce,
      timestamp: payload.timestamp,
    });
    return {
      ephemeralPub: serve.ephemeralPub,
      wrapped: serve.wrapped,
      signature: serve.signature,
    };
  };

  return { bob, alice, relay };
}

describe('useKAuthorSessionStore · acquire / release / flushAll', () => {
  beforeEach(() => {
    __resetKAuthorSessionStore();
  });

  afterEach(() => {
    __resetKAuthorSessionStore();
  });

  it('acquireMyKAuthor · cache miss → 모듈 조회 · cache 저장 · 재호출 시 hit', async () => {
    const alice = createMockSecretModuleClient({
      deterministic: true,
      seed: 'store-self-alice',
      selfUserId: ALICE_ID,
      autoConnect: true,
    });
    await alice.connect();
    await alice.mintKAuthor(ROOM_ID);

    useKAuthorSessionStore.getState().bindClient(alice);

    const first = await useKAuthorSessionStore.getState().acquireMyKAuthor(ROOM_ID, ALICE_ID);
    expect(first.bytes.length).toBe(32);
    expect(first.authorId).toBe(ALICE_ID);
    expect(first.conversationId).toBe(ROOM_ID);

    // peek 은 side-effect 없이 hit 반환
    const peeked = useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID);
    expect(peeked).not.toBeNull();
    expect(peeked?.bytes).toBe(first.bytes);

    // 재호출 · 동일 참조 (cache hit)
    const second = await useKAuthorSessionStore.getState().acquireMyKAuthor(ROOM_ID, ALICE_ID);
    expect(second.bytes).toBe(first.bytes);
  });

  it('acquireRemoteKAuthor · 3단계 왕복 · cache 저장 · re-acquire 시 hit', async () => {
    const { bob, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    const first = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    expect(first.bytes.length).toBe(32);
    expect(first.authorId).toBe(ALICE_ID);

    // 재호출 · cache hit · sendToServer 는 호출되지 않아야 함
    let relayCalls = 0;
    const trackedRelay = async (p: KAuthorRequestPayload) => {
      relayCalls += 1;
      return relay(p);
    };
    const second = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: trackedRelay,
    });
    expect(relayCalls).toBe(0);
    expect(second.bytes).toBe(first.bytes);
  });

  it('releaseKAuthor · 개별 · 32B zeroize · cache 제거 · 재획득 정상', async () => {
    const { bob, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    const acquired = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    const bytesRef = acquired.bytes;
    expect(Array.from(bytesRef).some((b) => b !== 0)).toBe(true);

    useKAuthorSessionStore.getState().releaseKAuthor(ALICE_ID, ROOM_ID);

    // zeroize 확인 · 원 참조가 fill(0) 되어야 함
    expect(Array.from(bytesRef).every((b) => b === 0)).toBe(true);
    expect(useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID)).toBeNull();

    // 재획득 · 정상 재순환
    const regained = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    expect(regained.bytes.length).toBe(32);
    expect(Array.from(regained.bytes).some((b) => b !== 0)).toBe(true);
  });

  it('flushAll · 전량 zeroize · cache 완전 비움 · 재획득 성공', async () => {
    const { bob, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });

    const cachedRef = useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID);
    expect(cachedRef).not.toBeNull();
    const bytesRef = cachedRef!.bytes;
    expect(Array.from(bytesRef).some((b) => b !== 0)).toBe(true);

    useKAuthorSessionStore.getState().flushAll();

    expect(Array.from(bytesRef).every((b) => b === 0)).toBe(true);
    expect(useKAuthorSessionStore.getState().cache.size).toBe(0);
    expect(useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID)).toBeNull();

    // 재획득 · cache 정상 재구성
    const reacquired = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    expect(reacquired.bytes.length).toBe(32);
    expect(Array.from(reacquired.bytes).some((b) => b !== 0)).toBe(true);
  });

  it('flushRoom · 특정 방 · 모든 작성자 · zeroize + Map 제거 · 다른 방 · 영향 없음', async () => {
    const { bob, alice, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    // Fixture · ROOM_ID · 만 · mint. 두 번째 · 방 · mint (Alice · Bob 각각).
    const ROOM_B: RoomId = 'room-flush-B';
    await alice.mintKAuthor(ROOM_B);
    await bob.mintKAuthor(ROOM_ID);
    await bob.mintKAuthor(ROOM_B);

    // 방 A (=ROOM_ID) · Alice remote · Bob self · 두 개 · 획득 (여러 작성자 · 같은 방)
    await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    await useKAuthorSessionStore.getState().acquireMyKAuthor(ROOM_ID, BOB_ID);

    // 방 B · Alice remote · 획득 (다른 방 · 영향 없음 검증)
    await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_B,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });

    const aliceRoomARef = useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID)!.bytes;
    const bobRoomARef = useKAuthorSessionStore.getState().peek(BOB_ID, ROOM_ID)!.bytes;
    const aliceRoomBRef = useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_B)!.bytes;

    useKAuthorSessionStore.getState().flushConversation(ROOM_ID);

    // 방 A · 두 작성자 · 32B · zeroize + peek null
    expect(Array.from(aliceRoomARef).every((b) => b === 0)).toBe(true);
    expect(Array.from(bobRoomARef).every((b) => b === 0)).toBe(true);
    expect(useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_ID)).toBeNull();
    expect(useKAuthorSessionStore.getState().peek(BOB_ID, ROOM_ID)).toBeNull();

    // 방 B · Alice · 그대로 유지
    expect(Array.from(aliceRoomBRef).some((b) => b !== 0)).toBe(true);
    expect(useKAuthorSessionStore.getState().peek(ALICE_ID, ROOM_B)).not.toBeNull();
  });

  it('sendToServer · SecretModuleRequestError · 그대로 전파', async () => {
    const { bob } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    const failingRelay = async (): Promise<KAuthorRelayResponse> => {
      throw new SecretModuleRequestError('author_offline');
    };

    await expect(
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: failingRelay,
      }),
    ).rejects.toMatchObject({
      name: 'SecretModuleRequestError',
      kind: 'author_offline',
    });
  });

  it('sendToServer · 일반 Error · timeout 으로 wrap', async () => {
    const { bob } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    const failingRelay = async (): Promise<KAuthorRelayResponse> => {
      throw new Error('network unreachable');
    };

    await expect(
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: failingRelay,
      }),
    ).rejects.toMatchObject({
      name: 'SecretModuleRequestError',
      kind: 'timeout',
    });
  });

  // ── 동시 호출 합류 (신호 폭주 방어) ──────────────────────────────────────
  //
  // 상대 모듈이 다시 붙는 순간 같은 (author, room) 재획득을 여러 경로가 동시에 건다
  // (restore_kauthor 스윕 · 방 진입 effect · 수신 파이프라인 회복). dispatcher 는 서버
  // 응답에 nonce 가 없어 (author, room) 로만 매칭하므로 pending 을 하나만 유지하고,
  // 두 번째 요청이 나가면 첫 번째를 supersede 로 reject 한다 — 즉 합류가 없으면
  // 신호가 몰릴수록 획득이 실패한다.
  it('acquireRemoteKAuthor · 동시 호출 · 릴레이 왕복 1회 · 결과 공유', async () => {
    const { bob, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    let relayCalls = 0;
    const trackedRelay = async (p: KAuthorRequestPayload) => {
      relayCalls += 1;
      return relay(p);
    };

    const [a, b, c] = await Promise.all([
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: trackedRelay,
      }),
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: trackedRelay,
      }),
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: trackedRelay,
      }),
    ]);

    expect(relayCalls).toBe(1);
    expect(a.bytes).toBe(b.bytes);
    expect(b.bytes).toBe(c.bytes);
  });

  it('acquireRemoteKAuthor · 합류한 요청이 실패해도 다음 호출은 새로 시도한다', async () => {
    const { bob, relay } = await makeFixture();
    useKAuthorSessionStore.getState().bindClient(bob);

    const failingRelay = async (): Promise<KAuthorRelayResponse> => {
      throw new SecretModuleRequestError('author_offline');
    };

    const results = await Promise.allSettled([
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: failingRelay,
      }),
      useKAuthorSessionStore.getState().acquireRemoteKAuthor({
        authorId: ALICE_ID,
        conversationId: ROOM_ID,
        authorIkPub: AUTHOR_IK_PUB,
        sendToServer: failingRelay,
      }),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);

    // 실패한 진행 항목이 남아 있으면 상대가 모듈을 다시 붙여도 영영 못 받는다.
    const recovered = await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
      authorId: ALICE_ID,
      conversationId: ROOM_ID,
      authorIkPub: AUTHOR_IK_PUB,
      sendToServer: relay,
    });
    expect(recovered.bytes.length).toBe(32);
  });

  it('acquireMyKAuthor · 동시 호출 · 모듈 왕복 1회', async () => {
    const alice = createMockSecretModuleClient({
      deterministic: true,
      seed: 'store-self-coalesce',
      selfUserId: ALICE_ID,
      autoConnect: true,
    });
    await alice.connect();
    await alice.mintKAuthor(ROOM_ID);

    let getCalls = 0;
    const counting: SecretModuleClient = {
      ...alice,
      getMyKAuthor: async (conversationId: ConversationId) => {
        getCalls += 1;
        return alice.getMyKAuthor(conversationId);
      },
    };
    useKAuthorSessionStore.getState().bindClient(counting);

    const [first, second] = await Promise.all([
      useKAuthorSessionStore.getState().acquireMyKAuthor(ROOM_ID, ALICE_ID),
      useKAuthorSessionStore.getState().acquireMyKAuthor(ROOM_ID, ALICE_ID),
    ]);

    expect(getCalls).toBe(1);
    expect(first.bytes).toBe(second.bytes);
  });
});
