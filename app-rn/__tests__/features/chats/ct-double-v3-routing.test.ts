/**
 * 수신 라우팅 — **ct_double v3 헤더의 방 id** 로 대화를 정한다 (방장별 방 분리 · 6단계).
 *
 * ## 왜 봉투 헤더인가
 *
 * 서버는 비밀 1:1 을 peer 축으로만 릴레이한다 (`kind='secret'` · 방 리소스 없음).
 * 그래서 수신 측이 "어느 방 것인가" 를 알 수 있는 곳은 봉투 안쪽뿐이다. 상대
 * username 만으로는 방이 둘(내가 방장 / 상대가 방장)이라 구분이 안 된다 — 예전처럼
 * `senderId` 로 떨어뜨리면 **두 방의 메시지가 한 방에 섞인다.**
 *
 * 이 헤더는 AAD 로 인증되므로 중간에서 방만 바꿔치기하면 GCM 태그에서 걸린다.
 *
 * ## 하위 호환
 *
 * v2 봉투(구버전 상대)는 방 정보가 없다. 그때는 예전 그대로 **발신자 축**으로
 * 떨어지고, K_author 축도 옛 비대칭 규율(상대가 작성자면 내 이름)을 그대로 쓴다.
 * 이 한 줄이 하위 호환의 전부다.
 */

import { encodeCtDouble } from '@/crypto/normal/envelope/ct-double-codec';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  __processDeliveryForTest,
  encodeWireForFixture,
  resetStaleKAuthorRetryState,
  type NormalMessageWsConfig,
  type WsMessageDeliveryEvent,
} from '@/features/chats/normal-message-ws';

const AUTHOR = 'alice';
const SELF = 'bobb';
const KEY = new Uint8Array(32).fill(3);
/** 상대가 방장인 방 — 상대가 보내는 v3 봉투가 이 값을 싣는다. */
const PEER_ROOM = secretDirectRoomId(AUTHOR, SELF);

interface Captured {
  config: NormalMessageWsConfig;
  lookups: { authorId: string; conversationId: string }[];
  missing: { authorId: string; conversationId: string }[];
}

/**
 * K_author 를 **일부러 없다고** 답하는 하네스. 그러면 처리는 캐시 조회 직후 멈추므로
 * (pending 큐 + NO-ACK) Signal 재료 없이 축만 볼 수 있다.
 */
function harness(): Captured {
  const lookups: Captured['lookups'] = [];
  const missing: Captured['missing'] = [];
  const config = {
    currentUserId: SELF,
    identityProvider: {
      dh: () => {
        throw new Error('K_author 없이 Sealed Sender 까지 갔다');
      },
    },
    sessionStore: {},
    prekeyStore: {},
    respondPrekeyMaterial: {},
    identityLookup: async () => null,
    now: () => 1_700_000_000_000,
    onDecodedMessage: () => {
      throw new Error('K_author 없이 store 까지 갔다');
    },
    onError: () => undefined,
    getRemoteKAuthorBytes: (authorId: string, conversationId: string) => {
      lookups.push({ authorId, conversationId });
      return null;
    },
    ctDoublePendingStore: { enqueue: () => undefined },
    onRemoteKAuthorMissing: (authorId: string, conversationId: string) => {
      missing.push({ authorId, conversationId });
    },
  } as unknown as NormalMessageWsConfig;
  return { config, lookups, missing };
}

function deliveryOf(roomId: string | null): WsMessageDeliveryEvent {
  const inner = new TextEncoder().encode('sealed-sender-wire');
  return {
    delivery_receipt_id: 'r1',
    envelope_base64: encodeWireForFixture(encodeCtDouble(KEY, AUTHOR, inner, roomId).ctDouble),
    kind: 'secret',
  } as WsMessageDeliveryEvent;
}

beforeEach(() => {
  resetStaleKAuthorRetryState();
});

describe('ct_double v3 · 방 축 수신 라우팅', () => {
  it('v3 봉투는 헤더의 방 id 를 K_author 축으로 쓴다', async () => {
    const h = harness();
    await __processDeliveryForTest(h.config, deliveryOf(PEER_ROOM));

    // 상대가 mint 한 축과 같아야 모듈 NVS 슬롯이 맞는다.
    expect(h.lookups).toEqual([{ authorId: AUTHOR, conversationId: PEER_ROOM }]);
    // 재획득 요청도 같은 축으로 나간다 — 여기가 어긋나면 릴레이가 영영 실패한다.
    expect(h.missing).toEqual([{ authorId: AUTHOR, conversationId: PEER_ROOM }]);
  });

  it('v2 봉투는 예전 축(내 이름) 그대로 떨어진다 — 하위 호환', async () => {
    const h = harness();
    await __processDeliveryForTest(h.config, deliveryOf(null));

    expect(h.lookups).toEqual([{ authorId: AUTHOR, conversationId: SELF }]);
    expect(h.missing).toEqual([{ authorId: AUTHOR, conversationId: SELF }]);
  });

  it('같은 상대의 두 방은 서로 다른 K_author 축을 쓴다 (메시지가 섞이지 않는 근거)', async () => {
    const myRoom = secretDirectRoomId(SELF, AUTHOR);
    const h = harness();
    await __processDeliveryForTest(h.config, deliveryOf(PEER_ROOM));
    await __processDeliveryForTest(h.config, deliveryOf(myRoom));

    expect(h.lookups.map((l) => l.conversationId)).toEqual([PEER_ROOM, myRoom]);
    expect(PEER_ROOM).not.toBe(myRoom);
  });
});
