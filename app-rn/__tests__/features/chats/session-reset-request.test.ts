/**
 * 1:1 세션 재수립 요청 — 영구 단방향 불통을 끊는 자가치유.
 *
 * ⚠️ 회귀 방어 (2026-08-16 실측):
 * 상대(수신자)가 자기 Signal 세션을 잃으면(재설치 · 로그아웃 · vault 삭제) 내 봉투는
 * 전부 버려진다. 내 세션은 멀쩡하니 나는 ek_pub 없는 continuation 봉투를 계속 보내고,
 * 상대는 세션이 없어 X3DH respond 를 못 한다
 * (`one_to_one.ek_pub required for X3DH respond`). 상대 화면에는 아무것도 안 뜨고
 * 나는 그 사실을 알 방법이 없었다 — 그룹에는 있던 자가치유(sender_key_dist_request)가
 * 1:1 에만 없었다.
 *
 * 이제 상대가 서버에 요청하면 서버가 나에게 signal 을 push 하고, 이 handler 가 내
 * 세션을 버린다. 다음 발송이 X3DH init 을 타 ek_pub 이 실리면 복구된다.
 */

import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import type { SessionStore } from '@/crypto/normal/session-store';
import {
  SessionResetRequestHandler,
  __resetSessionResetDedup,
} from '@/features/chats/session-reset-request-handler';
import * as keyRequestHandler from '@/features/chats/sender-key-dist-request-handler';
import {
  __resetSkdmDeliveryTracking,
  createSkdmDelivered,
  getSkdmDelivered,
} from '@/features/chats/skdm-delivery-tracker';

type FrameHandler = (frame: Record<string, unknown>) => void;

function makeStore(): { store: SessionStore; deleted: string[] } {
  const deleted: string[] = [];
  const store = {
    deleteSession: jest.fn(async (id: string) => {
      deleted.push(id);
    }),
  } as unknown as SessionStore;
  return { store, deleted };
}

/** 소켓 구독을 가로채 프레임을 직접 밀어 넣는다. */
function mountWithCapture(deps: {
  sessionStore: SessionStore | null;
  secretSessionStore: SessionStore | null;
  knownGroupIds?: () => Iterable<string>;
  resendRecentDirect?: (requesterId: string) => Promise<unknown>;
}): { emit: FrameHandler; unmount: () => void } {
  let captured: FrameHandler = () => {};
  const spy = jest.spyOn(kauthorRelaySocket, 'onFrame').mockImplementation((h) => {
    captured = h as unknown as FrameHandler;
    return () => {};
  });
  const handler = new SessionResetRequestHandler(() => deps);
  handler.mount();
  spy.mockRestore();
  return {
    emit: (frame) => captured(frame),
    unmount: () => handler.unmount(),
  };
}

beforeEach(() => {
  __resetSessionResetDedup();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('SessionResetRequestHandler · 그룹 키 기록', () => {
  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 다른 계정에 다녀와 키를 잃은 멤버에게 다음 단톡 메시지가 키
   * 없이 가서 영구 누락됐다. 세션 재수립 요청을 받으면 그 사람을 "내 그룹 키를 받은 사람" 에서 뺀다.
   */
  it('요청한 사람을 모든 그룹의 SKDM 기록에서 뺀다 — 다음 발신이 키를 먼저 보낸다', async () => {
    __resetSkdmDeliveryTracking();
    createSkdmDelivered('g_a').add('bob');
    getSkdmDelivered('g_a')?.add('carol');
    createSkdmDelivered('sg_b').add('bob');
    const { emit } = mountWithCapture({
      sessionStore: makeStore().store,
      secretSessionStore: null,
      knownGroupIds: () => ['g_a', 'sg_b'],
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    await new Promise((r) => setTimeout(r, 0));

    expect([...(getSkdmDelivered('g_a') ?? [])]).toEqual(['carol']);
    expect([...(getSkdmDelivered('sg_b') ?? [])]).toEqual([]);
  });
});

describe('SessionResetRequestHandler · 1:1 다시 보내기', () => {
  /** 회귀 (2026-10-21 · 운영): 새로 깐 상대가 옛 세션으로 받은 첫 1:1 메시지를 영영 못 열었다. */
  it('세션을 버린 **뒤에** 그 사람에게 최근 1:1 메시지를 다시 보낸다', async () => {
    const normal = makeStore();
    const order: string[] = [];
    (normal.store.deleteSession as jest.Mock).mockImplementation(async () => {
      order.push('delete');
    });
    const resend = jest.fn(async () => {
      order.push('resend');
    });
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: null,
      resendRecentDirect: resend,
    });
    emit({ kind: 'session_reset_request', requester_id: 'carol' });
    await new Promise((r) => setTimeout(r, 0));
    expect(resend).toHaveBeenCalledWith('carol');
    expect(order).toEqual(['delete', 'resend']);
  });
});

describe('SessionResetRequestHandler · 단톡 키 요청 준비', () => {
  /**
   * 2026-11-11: 세션을 새로 맺은 상대는 곧 내 단톡 키를 다시 요청한다(새 앱). 방금 옛 세션으로 키를
   * 보낸 기록이 10초 중복 억제에 걸려 그 요청을 막지 않게 지운다. 키를 여기서 먼저 밀어 보내지는
   * 않는다 — 옛 앱이 최신 키를 받으면 아직 못 연 앞 메시지를 버린다.
   */
  it('세션을 버린 뒤 그 사람의 키 요청 중복 억제를 지우고, 키를 먼저 보내지는 않는다', async () => {
    const forget = jest.spyOn(keyRequestHandler, 'forgetKeyRequestDedupFor');
    const resendKey = jest.spyOn(keyRequestHandler.senderKeyDistRequestHandler, 'mount');
    const { emit } = mountWithCapture({
      sessionStore: makeStore().store,
      secretSessionStore: null,
      knownGroupIds: () => ['g_a', 'sg_b'],
    });

    emit({ kind: 'session_reset_request', requester_id: 'dave' });
    await new Promise((r) => setTimeout(r, 0));

    expect(forget).toHaveBeenCalledWith('dave');
    expect(resendKey).not.toHaveBeenCalled();
  });
});

describe('SessionResetRequestHandler', () => {
  it('요청을 받으면 그 상대 축의 세션을 버린다', async () => {
    const normal = makeStore();
    const secret = makeStore();
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: secret.store,
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    await new Promise((r) => setTimeout(r, 0));

    // 어느 축에 세션이 있는지 모르므로 둘 다 지운다.
    expect(normal.deleted).toEqual(['bob']);
    expect(secret.deleted).toEqual(['bob']);
  });

  it('vault 가 안 열렸으면 정상 축만 지운다 — 던지지 않는다', async () => {
    const normal = makeStore();
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: null,
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    await new Promise((r) => setTimeout(r, 0));

    expect(normal.deleted).toEqual(['bob']);
  });

  it('다른 프레임은 무시한다', async () => {
    const normal = makeStore();
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: null,
    });

    emit({ kind: 'restore_kauthor', author_id: 'bob', peer_ids: [] });
    emit({ kind: 'session_reset_request' }); // requester_id 없음
    emit({ kind: 'session_reset_request', requester_id: '' });
    await new Promise((r) => setTimeout(r, 0));

    expect(normal.deleted).toEqual([]);
  });

  it('짧은 창 안의 반복 요청은 한 번만 처리한다 — 방금 맺은 세션을 다시 버리지 않게', async () => {
    const normal = makeStore();
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: null,
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    await new Promise((r) => setTimeout(r, 0));

    expect(normal.deleted).toEqual(['bob']);
  });

  it('상대가 다르면 각각 처리한다', async () => {
    const normal = makeStore();
    const { emit } = mountWithCapture({
      sessionStore: normal.store,
      secretSessionStore: null,
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    emit({ kind: 'session_reset_request', requester_id: 'carol' });
    await new Promise((r) => setTimeout(r, 0));

    expect(normal.deleted).toEqual(['bob', 'carol']);
  });

  it('한 축이 던져도 나머지 축은 지운다', async () => {
    const secret = makeStore();
    const throwing = {
      deleteSession: jest.fn(async () => {
        throw new Error('db closed');
      }),
    } as unknown as SessionStore;
    const { emit } = mountWithCapture({
      sessionStore: throwing,
      secretSessionStore: secret.store,
    });

    emit({ kind: 'session_reset_request', requester_id: 'bob' });
    await new Promise((r) => setTimeout(r, 0));

    expect(secret.deleted).toEqual(['bob']);
  });
});
