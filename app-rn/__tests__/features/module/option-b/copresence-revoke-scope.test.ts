/**
 * revoke_kauthor 의 폐기 범위 — 자석 뗌은 그 사람의 전 peer, 동시 접속은 그 peer 만.
 *
 * ⚠️ 회귀 방어: 동시 접속(co-presence)은 peer 단위 설정이다. 상대가 대화를 잠깐 벗어난
 * 것뿐인데 `flushAuthor` 로 전 peer 를 밀어버리면, 사용자가 그 설정을 켜지도 않은 다른
 * 관계의 대화까지 🔒 로 잠긴다. 반대로 자석 뗌은 기기 단위 사건이라 전 peer 가 맞다.
 * 둘을 가르는 근거는 프레임의 `reason` 필드 하나뿐이라 여기서 고정한다.
 *
 * P2-CD Step 6 · 원 · `room_ids` · 필드 · → · `peer_ids` (wire · 이름 정리).
 */

import type {
  KAuthorFrameHandler,
  KAuthorInboundFrame,
  KAuthorOutboundFrame,
} from '@/api/ws/kauthor-relay-socket';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import {
  KAuthorRelayDispatcher,
  type KAuthorRelaySocketLike,
} from '@/features/module/option-b/kauthor-relay-dispatcher';

const AUTHOR = 'alice';
const PEER_A = 'peer_aaaaaaaaaaaaaaaa';
const PEER_B = 'peer_bbbbbbbbbbbbbbbb';

/** 프레임을 밀어 넣을 수 있는 최소 소켓 대역. */
class FakeSocket implements KAuthorRelaySocketLike {
  private handler: KAuthorFrameHandler | null = null;
  /** 보낸 프레임 — 발신 범위를 확인할 때 쓴다. */
  readonly sent: KAuthorOutboundFrame[] = [];

  connect(): boolean {
    return true;
  }

  send(frame: KAuthorOutboundFrame): boolean {
    this.sent.push(frame);
    return true;
  }

  onFrame(handler: KAuthorFrameHandler): () => void {
    this.handler = handler;
    return () => {
      this.handler = null;
    };
  }

  deliver(frame: KAuthorInboundFrame): void {
    this.handler?.(frame);
  }
}

/** 캐시에 K_author 를 직접 심는다 (모듈/릴레이 왕복 없이 폐기 범위만 본다). */
function seed(authorId: string, conversationId: string): void {
  useKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    const inner = new Map(outer.get(authorId) ?? []);
    // Step 5 (2026-08-03) · KAuthor · roomId → conversationId · 이름 정리.
    inner.set(conversationId, { bytes: new Uint8Array(32).fill(9), authorId, conversationId });
    outer.set(authorId, inner);
    return { cache: outer };
  });
}

function cached(authorId: string, conversationId: string): boolean {
  return useKAuthorSessionStore.getState().peek(authorId, conversationId) !== null;
}

let socket: FakeSocket;
let dispatcher: KAuthorRelayDispatcher;

beforeEach(() => {
  useKAuthorSessionStore.getState().flushAll();
  socket = new FakeSocket();
  dispatcher = new KAuthorRelayDispatcher({ socket });
  dispatcher.mount();
});

afterEach(() => {
  dispatcher.unmount();
});

describe('revoke_kauthor · 폐기 범위', () => {
  it('reason=copresence 는 peer_ids 에 담긴 관계만 폐기한다', () => {
    seed(AUTHOR, PEER_A);
    seed(AUTHOR, PEER_B);

    socket.deliver({
      kind: 'revoke_kauthor',
      author_id: AUTHOR,
      peer_ids: [PEER_A],
      reason: 'copresence',
    });

    expect(cached(AUTHOR, PEER_A)).toBe(false);
    // 설정을 켜지 않은 다른 관계는 그대로 읽혀야 한다.
    expect(cached(AUTHOR, PEER_B)).toBe(true);
  });

  it('reason 없음(자석 뗌)은 그 작성자의 전 peer 를 폐기한다', () => {
    seed(AUTHOR, PEER_A);
    seed(AUTHOR, PEER_B);

    socket.deliver({
      kind: 'revoke_kauthor',
      author_id: AUTHOR,
      peer_ids: [PEER_A],
    });

    // peer_ids 에 한 관계만 실려 와도 기기 단위 사건이므로 전부 잠긴다.
    expect(cached(AUTHOR, PEER_A)).toBe(false);
    expect(cached(AUTHOR, PEER_B)).toBe(false);
  });

  it('다른 작성자의 캐시는 건드리지 않는다', () => {
    seed(AUTHOR, PEER_A);
    seed('bob', PEER_A);

    socket.deliver({
      kind: 'revoke_kauthor',
      author_id: AUTHOR,
      peer_ids: [PEER_A],
      reason: 'copresence',
    });

    expect(cached(AUTHOR, PEER_A)).toBe(false);
    expect(cached('bob', PEER_A)).toBe(true);
  });
});

describe('revoke_kauthor · 화면 다시 읽기 대상 (축 회귀)', () => {
  /**
   * ⚠️ 2026-08-06 실기기 회귀.
   *
   * Alice 가 모듈을 떼면 Bob 은 `{author_id:'alice', peer_ids:['bobb']}` 를 받는다.
   * `peer_ids` 는 서버가 계산한 **작성자의 상대 목록**이라 받는 쪽 관점에서는
   * **자기 자신**이다. 1:1 대화 id 는 상대 이름이므로 Bob 에게 그 대화는 'alice' 다.
   *
   * 예전엔 `peer_ids` 를 돌며 `loadConversation('bobb')` 를 불러 **없는 대화를 새로
   * 읽고 정작 alice 대화는 다시 읽지 않았다.** 키는 지워졌는데 화면에 이미 그려진
   * 평문이 그대로 남아, 자석을 떼도 상대 화면이 잠기지 않았다.
   */
  it('폐기 후 다시 읽는 대화는 author_id 다 (peer_ids 가 아니다)', () => {
    const loaded: string[] = [];
    const store = useSecretSignalMessageStore.getState();
    const spy = jest
      .spyOn(store, 'loadConversation')
      .mockImplementation(async (conversationId: string) => {
        loaded.push(conversationId);
        return [];
      });
    // getState() 가 매번 같은 객체를 주지 않을 수 있어 store 자체에 심는다.
    useSecretSignalMessageStore.setState({ loadConversation: spy as never });

    const SELF = 'bobb';
    seed(AUTHOR, SELF);

    socket.deliver({
      kind: 'revoke_kauthor',
      author_id: AUTHOR,
      peer_ids: [SELF],
    });

    expect(loaded).toContain(AUTHOR);
    expect(loaded).not.toContain(SELF);
  });
});

/**
 * 비밀 1:1 · 같은 상대와의 **두 방** (2026-10-20).
 *
 * alice 와 bob 사이에 H(alice,bob) · H(bob,alice) 두 방이 있으면 bob 폰에는 alice 의
 * K_author 가 방마다 하나씩 있다. alice 가 한 방을 폭파하거나 나가면 예전에는 범위 없는
 * author_offline 을 보내 bob 이 alice 키를 통째로 버렸고(`flushAuthor`), 남은 방까지
 * alice 의 다음 author_online 전까지 잠겼다. 이제 그 상대 · 그 방으로 좁혀 보낸다 —
 * 방 재실 게이트가 이미 쓰는 프레임(`reason: 'copresence'` + `conversation_ids`)이다.
 */
describe('author_offline · 비밀 1:1 방 하나만', () => {
  const SELF = 'bob';
  const LEFT_ROOM = secretDirectRoomId(AUTHOR, SELF);
  const OTHER_ROOM = secretDirectRoomId(SELF, AUTHOR);

  it('발신 — 범위를 주면 상대 · 방 · copresence 사유를 싣는다', () => {
    dispatcher.sendAuthorOffline(AUTHOR, [SELF], [LEFT_ROOM]);

    expect(socket.sent).toEqual([
      {
        kind: 'author_offline',
        author_id: AUTHOR,
        peer_ids: [SELF],
        conversation_ids: [LEFT_ROOM],
        reason: 'copresence',
      },
    ]);
  });

  it('발신 — 범위가 없으면 예전 그대로 기기 단위 프레임이다', () => {
    dispatcher.sendAuthorOffline(AUTHOR);

    expect(socket.sent).toEqual([{ kind: 'author_offline', author_id: AUTHOR }]);
  });

  it('수신 — 서버가 되실어 준 방만 놓고, 같은 작성자의 다른 방은 그대로 읽힌다', () => {
    seed(AUTHOR, LEFT_ROOM);
    seed(AUTHOR, OTHER_ROOM);

    // 서버 `_handle_author_offline` 이 만드는 revoke — peer_ids 는 받는 쪽 자신이다.
    socket.deliver({
      kind: 'revoke_kauthor',
      author_id: AUTHOR,
      peer_ids: [SELF],
      conversation_ids: [LEFT_ROOM],
      reason: 'copresence',
    });

    expect(cached(AUTHOR, LEFT_ROOM)).toBe(false);
    expect(cached(AUTHOR, OTHER_ROOM)).toBe(true);
  });

  it('수신 — 범위 없는 옛 프레임은 예전처럼 그 작성자의 두 방을 모두 잠근다', () => {
    seed(AUTHOR, LEFT_ROOM);
    seed(AUTHOR, OTHER_ROOM);

    socket.deliver({ kind: 'revoke_kauthor', author_id: AUTHOR, peer_ids: [SELF] });

    expect(cached(AUTHOR, LEFT_ROOM)).toBe(false);
    expect(cached(AUTHOR, OTHER_ROOM)).toBe(false);
  });
});
