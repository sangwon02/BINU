/**
 * 낡은 K_author 자동 회복 — **폭파 뒤 새 대화가 영영 안 열리던** 버그의 회귀 방어.
 *
 * ## 무슨 일이 있었나 (2026-08-06 실기기)
 *
 * Bob 이 Alice 와의 비밀 1:1 을 폭파한 뒤, Alice 가 다시 대화를 시작해 메시지를
 * 보내면 **Bob 화면에 그 방이 아예 안 생겼다.** 반대로 Alice 가 폭파하고 다시
 * 만들면 잘 갔다.
 *
 * 원인은 두 겹이었다:
 *
 *   1. `purgeSecretRoomLocal` 이 K_author 캐시를 **한 축만** 비웠다. 1:1 캐시 키는
 *      `(authorId, peerId)` 인데, 내가 쓴 것은 `(self, 상대)` 이고 상대가 쓴 것은
 *      `(상대, self)` 다. `flushConversation(상대)` 는 앞의 것만 잡는다 — 그래서 폭파해도
 *      **상대의 키가 내 RAM 에 남았다.**
 *   2. 남은 옛 키로 겉봉투를 열면 GCM 이 실패하는데, 그 경로가 NO-ACK 이라 서버가
 *      재전송하고 재전송마다 같은 옛 키로 또 실패했다 — **영원히 복구 불가.**
 *
 * Alice 가 폭파할 때 잘 됐던 건 폭파 4단계의 `author_offline` 이 Bob 쪽에서
 * `releaseKAuthor(alice, bob)` 을 태워 옛 키를 걷어냈기 때문이다. 반대 방향(Bob 이
 * 폭파)에는 그런 경로가 없었다.
 */

import { encodeCtDouble } from '@/crypto/normal/envelope/ct-double-codec';
import {
  __processDeliveryForTest,
  encodeWireForFixture,
  resetStaleKAuthorRetryState,
  type NormalMessageWsConfig,
  type WsMessageDeliveryEvent,
} from '@/features/chats/normal-message-ws';

const AUTHOR = 'alice';
const SELF = 'bobb';
/** 상대가 폭파 전에 쓰던 키 — 내 RAM 에 남아 있는 쪽. */
const STALE_KEY = new Uint8Array(32).fill(1);
/** 상대가 다시 대화를 시작하며 새로 발급한 키. */
const FRESH_KEY = new Uint8Array(32).fill(2);

function ctDoubleFrame(key: Uint8Array): string {
  const inner = new TextEncoder().encode('sealed-sender-wire');
  return encodeWireForFixture(encodeCtDouble(key, AUTHOR, inner).ctDouble);
}

function deliveryEvent(envelopeBase64: string): WsMessageDeliveryEvent {
  return {
    delivery_receipt_id: 'r1',
    envelope_base64: envelopeBase64,
    kind: 'secret',
  } as WsMessageDeliveryEvent;
}

interface Harness {
  config: NormalMessageWsConfig;
  enqueued: { authorId: string; receiptId: string | null }[];
  staleReleased: string[];
  reacquired: string[];
  errors: string[];
}

function harness(cachedKey: Uint8Array | null): Harness {
  const enqueued: Harness['enqueued'] = [];
  const staleReleased: string[] = [];
  const reacquired: string[] = [];
  const errors: string[] = [];

  const config = {
    currentUserId: SELF,
    // ct_double 분기는 Sealed Sender unwrap **이전**이라 아래 크립토 재료는
    // 이 테스트에서 도달하지 않는다. 도달하면 그 자체가 실패 신호다.
    identityProvider: {
      dh: () => {
        throw new Error('겉봉투를 못 연 프레임이 Sealed Sender 까지 갔다');
      },
    },
    sessionStore: {},
    prekeyStore: {},
    respondPrekeyMaterial: {},
    identityLookup: async () => null,
    now: () => 1_700_000_000_000,
    onDecodedMessage: () => {
      throw new Error('겉봉투를 못 연 프레임이 store 까지 갔다');
    },
    onError: (err: Error) => errors.push(err.message),
    getRemoteKAuthorBytes: () => cachedKey,
    ctDoublePendingStore: {
      enqueue: (entry: { authorId: string; receiptId: string | null }) => {
        enqueued.push({ authorId: entry.authorId, receiptId: entry.receiptId });
      },
    },
    onStaleKAuthor: (authorId: string) => staleReleased.push(authorId),
    onRemoteKAuthorMissing: (authorId: string) => reacquired.push(authorId),
  } as unknown as NormalMessageWsConfig;

  return { config, enqueued, staleReleased, reacquired, errors };
}

// 재시도 표식은 모듈 전역이라 케이스마다 비운다.
beforeEach(() => {
  resetStaleKAuthorRetryState();
});

describe('낡은 K_author 로 겉봉투가 안 열릴 때', () => {
  it('옛 키를 버리고 · pending 에 넣고 · 새 키를 다시 요청한다', async () => {
    const h = harness(STALE_KEY);

    // 상대는 새 키로 봉인해 보냈는데 내 캐시에는 옛 키가 있다.
    await __processDeliveryForTest(h.config, deliveryEvent(ctDoubleFrame(FRESH_KEY)));

    // 셋이 함께 일어나야 회복된다. 하나라도 빠지면 무한 재전송 루프다.
    expect(h.staleReleased).toEqual([AUTHOR]);
    expect(h.enqueued).toEqual([{ authorId: AUTHOR, receiptId: 'r1' }]);
    expect(h.reacquired).toEqual([AUTHOR]);
  });

  it('평문은 만들지 않는다 — 실패는 여전히 fail-closed 다', async () => {
    const h = harness(STALE_KEY);

    // onDecodedMessage / identityProvider.dh 가 throw 하도록 짜 두었다.
    // 아래가 통과한다는 것은 그 둘에 도달하지 않았다는 뜻이다.
    await expect(
      __processDeliveryForTest(h.config, deliveryEvent(ctDoubleFrame(FRESH_KEY))),
    ).resolves.toBeUndefined();
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toContain('GCM auth failed');
  });

  it('한 메시지에 재획득 기회는 **한 번뿐**이다 — 두 번째는 놓아준다', async () => {
    const h = harness(STALE_KEY);
    const event = deliveryEvent(ctDoubleFrame(FRESH_KEY));

    await __processDeliveryForTest(h.config, event); // 1회차 · 키 버리고 재획득
    await __processDeliveryForTest(h.config, event); // 2회차 · 새 키로도 실패

    // 두 번째에는 키를 **또 버리지 않는다**. 안 그러면 죽은 암호문 하나가 멀쩡한
    // 현재 키를 계속 날리고 모듈에 재획득을 때린다 (실기기에서 초당 3회 릴레이
    // 왕복 + AEAD counter 어긋나 AUTH_FAIL · 2026-08-06).
    expect(h.staleReleased).toEqual([AUTHOR]);
    expect(h.reacquired).toEqual([AUTHOR]);
    expect(h.enqueued).toHaveLength(1);
    expect(h.errors[1]).toContain('영구 복호 불가');
  });

  it('키가 아예 없을 때는 버릴 것도 없다 — 기존 pending 경로 그대로', async () => {
    const h = harness(null);

    await __processDeliveryForTest(h.config, deliveryEvent(ctDoubleFrame(FRESH_KEY)));

    expect(h.staleReleased).toEqual([]);
    expect(h.enqueued).toEqual([{ authorId: AUTHOR, receiptId: 'r1' }]);
    expect(h.reacquired).toEqual([AUTHOR]);
  });
});
