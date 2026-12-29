import { toBase64 } from '@/crypto/encoding';
import { handleMessageActionSignal } from '@/features/chats/app-message-action-handler';
import {
  __resetDisappearDeadlines,
  disappearRemainingSec,
  rememberDisappearDeadline,
} from '@/features/chats/disappearing-messages';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { secretDirectRoomScope } from '@/features/chats/signal-axis';

import type { WsSignalEvent } from '@/api/ws/events';

/**
 * [보안] `edit` · `delete` 시그널의 **작성자 검증** 회귀 가드.
 *
 * 2026-08-05 이전에는 이 handler 가 시그널 발신자를 전혀 보지 않고 `local_message_id`
 * 만 믿고 로컬 본문을 덮어쓰거나 지웠다. 같은 방의 다른 참가자가 `POST /signals` 에
 * 남의 messageId 를 실어 보내면 그 사람의 메시지를 영구 파괴할 수 있었다 — 비밀방은
 * 서버에 원본이 없어(무저장 relay) 복구 경로도 없다.
 *
 * 여기서 검증하는 불변식:
 *   1. 발신자 == 작성자 일 때만 반영한다.
 *   2. 작성자를 확인할 수 없으면(발신자 필드 없음 · 로컬에 그 메시지 없음) 반영하지
 *      않는다 — 검증 못 한 파괴적 동작을 통과시키는 쪽이 훨씬 비싸다.
 *   3. 정상 경로(작성자 본인 · 닫힌 방 · 대소문자 차이)는 계속 먹어야 한다. 여기서
 *      과하게 막으면 "수정/삭제가 상대에게 안 간다" 는 반대편 회귀가 된다.
 */

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { onType: jest.fn(() => jest.fn()) },
}));

const mockUpdateMessageBody = jest.fn(async () => undefined);
const mockDeleteMessage = jest.fn(async () => undefined);
const mockLoadConversation = jest.fn(async (_room: string) => [] as unknown[]);
const mockSetRemoteReaction = jest.fn(async () => ({}));
const mockDeleteDisappeared = jest.fn();

// 방별 in-memory 행. 각 테스트가 이 Map 을 직접 채워 "화면에 떠 있는 방" 을 만든다.
const mockMemoryRows = new Map<string, { messageId: string; senderId: string }[]>();

jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: {
    getState: () => ({
      messagesByConversation: mockMemoryRows,
      loadConversation: mockLoadConversation,
      updateMessageBody: mockUpdateMessageBody,
      deleteMessage: mockDeleteMessage,
    }),
  },
}));

jest.mock('@/features/chats/message-reactions-store', () => ({
  useMessageReactionsStore: {
    getState: () => ({ setRemoteReaction: mockSetRemoteReaction }),
  },
}));

// 실제 모듈은 `usePostSignal`(React Query) 을 끌고 오므로 파싱 헬퍼만 살리고 부작용
// 함수만 스텁한다 — disappear 는 이번 게이트 대상이 아니라는 사실을 함께 검증한다.
jest.mock('@/features/chats/disappearing-messages', () => ({
  ...(jest.requireActual('@/features/chats/disappearing-messages') as object),
  deleteDisappearedMessage: (...args: unknown[]) => mockDeleteDisappeared(...args),
}));

const ROOM = 'room-secret-1';
const MSG = 'msg-1';
const CTXT = toBase64(new Uint8Array([1, 2, 3, 4]));
const NONCE = toBase64(new Uint8Array(12));

function editSignal(overrides: Partial<WsSignalEvent> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: 'edit',
    conversation_id: ROOM,
    local_message_id: MSG,
    sender: 'bob',
    ciphertext_kauthor_b64: CTXT,
    nonce_kauthor_b64: NONCE,
    ...overrides,
  } as unknown as WsSignalEvent;
}

function deleteSignal(overrides: Partial<WsSignalEvent> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: 'delete',
    conversation_id: ROOM,
    local_message_id: MSG,
    sender: 'bob',
    ...overrides,
  } as unknown as WsSignalEvent;
}

beforeEach(() => {
  jest.clearAllMocks();
  // 사라질 시각 장부는 모듈 전역이다 — 이 파일은 지우기(`deleteDisappearedMessage`)를 막아 둬서
  // 앞 테스트가 건 시각이 저절로 안 빠진다.
  __resetDisappearDeadlines();
  mockMemoryRows.clear();
  mockLoadConversation.mockImplementation(async () => []);
  // 기본 상황: 방이 열려 있고 그 방의 msg-1 은 bob 이 썼다.
  mockMemoryRows.set(ROOM, [{ messageId: MSG, senderId: 'bob' }]);
});

describe('edit — 작성자 본인만', () => {
  it('작성자가 보낸 edit 은 반영된다', async () => {
    await handleMessageActionSignal(editSignal());

    expect(mockUpdateMessageBody).toHaveBeenCalledTimes(1);
    const [room, messageId, ciphertext, nonce] = mockUpdateMessageBody.mock.calls[0] as unknown[];
    expect(room).toBe(ROOM);
    expect(messageId).toBe(MSG);
    expect(ciphertext).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(nonce).toEqual(new Uint8Array(12));
  });

  it('같은 방의 다른 참가자가 보낸 edit 은 본문을 건드리지 않는다', async () => {
    await handleMessageActionSignal(editSignal({ sender: 'mallory' }));

    expect(mockUpdateMessageBody).not.toHaveBeenCalled();
  });

  it('sender 가 아예 없는 edit 은 무시한다 (검증 불가 = 반영 불가)', async () => {
    await handleMessageActionSignal(editSignal({ sender: null }));

    expect(mockUpdateMessageBody).not.toHaveBeenCalled();
  });

  it('대소문자만 다른 자기 시그널은 정상 반영된다 (과잉 차단 회귀 방지)', async () => {
    await handleMessageActionSignal(editSignal({ sender: 'BOB' }));

    expect(mockUpdateMessageBody).toHaveBeenCalledTimes(1);
  });

  it('작성자가 맞아도 ciphertext/nonce 가 없으면 반영하지 않는다', async () => {
    await handleMessageActionSignal(editSignal({ ciphertext_kauthor_b64: null }));

    expect(mockUpdateMessageBody).not.toHaveBeenCalled();
  });
});

describe('delete(모두에게) — 작성자 본인만', () => {
  it('작성자가 보낸 delete 는 로컬에서 지운다', async () => {
    await handleMessageActionSignal(deleteSignal());

    expect(mockDeleteMessage).toHaveBeenCalledWith(ROOM, MSG);
  });

  it('남이 보낸 delete 로는 내 메시지가 지워지지 않는다', async () => {
    mockMemoryRows.set(ROOM, [{ messageId: MSG, senderId: 'alice' }]);

    await handleMessageActionSignal(deleteSignal({ sender: 'mallory' }));

    expect(mockDeleteMessage).not.toHaveBeenCalled();
  });
});

describe('작성자 조회 — 닫힌 방은 DB 에서 확인한다', () => {
  it('메모리에 없으면 loadConversation 으로 hydrate 한 뒤 작성자를 확인한다', async () => {
    mockMemoryRows.clear();
    mockLoadConversation.mockImplementation(async () => [{ messageId: MSG, senderId: 'bob' }]);

    await handleMessageActionSignal(deleteSignal());

    expect(mockLoadConversation).toHaveBeenCalledWith(ROOM);
    expect(mockDeleteMessage).toHaveBeenCalledWith(ROOM, MSG);
  });

  it('메모리에 있으면 DB 를 다시 읽지 않는다', async () => {
    await handleMessageActionSignal(deleteSignal());

    expect(mockLoadConversation).not.toHaveBeenCalled();
  });

  it('어디에도 없는 메시지에 대한 edit 은 무시한다', async () => {
    mockMemoryRows.clear();

    await handleMessageActionSignal(editSignal());

    expect(mockUpdateMessageBody).not.toHaveBeenCalled();
  });

  it('DB 조회 자체가 실패하면(미바인딩 등) 반영하지 않는다', async () => {
    mockMemoryRows.clear();
    mockLoadConversation.mockImplementation(() => Promise.reject(new Error('not bound')));

    await handleMessageActionSignal(deleteSignal());

    expect(mockDeleteMessage).not.toHaveBeenCalled();
  });
});

describe('게이트 범위 — 파괴적인 두 signal 에만 적용된다', () => {
  it('리액션은 작성자가 아니어도 반영된다 (남의 것을 덮어쓸 수 없는 동작)', async () => {
    await handleMessageActionSignal({
      type: 'signal',
      signal_type: 'reaction',
      conversation_id: ROOM,
      local_message_id: MSG,
      sender: 'mallory',
      emoji: 'heart',
    } as unknown as WsSignalEvent);

    expect(mockSetRemoteReaction).toHaveBeenCalledWith(ROOM, MSG, 'mallory', 'heart');
    expect(mockLoadConversation).not.toHaveBeenCalled();
  });

  it('disappear 는 기존 경로 그대로 타이머를 건다', async () => {
    jest.useFakeTimers();
    try {
      await handleMessageActionSignal({
        type: 'signal',
        signal_type: 'disappear',
        conversation_id: ROOM,
        local_message_id: MSG,
        sender: 'bob',
        seconds: 3,
        is_secret: true,
      } as unknown as WsSignalEvent);

      expect(mockDeleteDisappeared).not.toHaveBeenCalled();
      jest.advanceTimersByTime(3000);
      // 보낸 사람(= 작성자)을 함께 넘긴다 — 일반방이면 그 사람의 수정본 줄도 지운다 (2026-10-31).
      expect(mockDeleteDisappeared).toHaveBeenCalledWith(ROOM, MSG, true, undefined, 'bob');
    } finally {
      jest.useRealTimers();
    }
  });

  it('받은 disappear 는 사라질 시각을 장부에 적지 않는다 — 작성자를 확인하지 않는 신호라 (2026-10-31)', async () => {
    jest.useFakeTimers();
    try {
      await handleMessageActionSignal({
        type: 'signal',
        signal_type: 'disappear',
        conversation_id: ROOM,
        local_message_id: MSG,
        sender: 'mallory',
        seconds: 30,
        is_secret: false,
      } as unknown as WsSignalEvent);
      expect(disappearRemainingSec(MSG)).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('작성자의 delete 는 기억해 둔 사라질 시각도 뺀다 · 남의 delete 는 건드리지 않는다', async () => {
    rememberDisappearDeadline(MSG, Date.now() + 60_000);
    await handleMessageActionSignal(deleteSignal({ sender: 'mallory' }));
    expect(disappearRemainingSec(MSG)).toBeGreaterThan(0);
    await handleMessageActionSignal(deleteSignal());
    expect(disappearRemainingSec(MSG)).toBe(0);
  });

  it('관심 없는 signal_type 은 아무 저장소도 건드리지 않는다', async () => {
    await handleMessageActionSignal({
      type: 'signal',
      signal_type: 'module_off',
      sender: 'bob',
    } as unknown as WsSignalEvent);

    expect(mockDeleteMessage).not.toHaveBeenCalled();
    expect(mockUpdateMessageBody).not.toHaveBeenCalled();
  });
});

/**
 * 비밀 1:1 · 같은 상대와의 **두 방** (2026-10-20).
 *
 * 비밀 1:1 은 서버 방이 없어 peer 축으로 온다 — 예전 발신측은 방 id 를 싣지 않아서 받는
 * 쪽이 대화 id 를 상대 username 으로 풀었고, 메시지는 방 id(`sd_…`)에 저장돼 있으니
 * 작성자를 못 찾아 **모두에게 삭제 · 수정이 조용히 버려졌다.** 리액션은 상대 username
 * 키로 저장됐다. 이제 발신측이 payload 에 방 id 를 싣고(`secretDirectRoomScope`), 서버가
 * top-level 로 펴 준 그 값으로 방을 고른다.
 */
describe('비밀 1:1 · 두 방 H(bob,alice) · H(alice,bob)', () => {
  // 받는 사람은 alice, 보낸 사람은 bob. 두 방 모두 alice 와 bob 의 방이다.
  const BOB_ROOM = secretDirectRoomId('bob', 'alice');
  const ALICE_ROOM = secretDirectRoomId('alice', 'bob');
  const MSG_IN_BOB_ROOM = 'msg-bob-room';
  const MSG_IN_ALICE_ROOM = 'msg-alice-room';

  /** 서버 `_queue_signal_for_peer` 프레임 — payload 가 top-level 로 펴진다. */
  function peerAxis(
    signalType: string,
    messageId: string,
    payload: Record<string, unknown>,
  ): WsSignalEvent {
    return {
      type: 'signal',
      signal_type: signalType,
      local_message_id: messageId,
      peer_user_id: 'bob',
      sender: 'bob',
      ...payload,
    } as unknown as WsSignalEvent;
  }

  beforeEach(() => {
    mockMemoryRows.clear();
    mockMemoryRows.set(BOB_ROOM, [{ messageId: MSG_IN_BOB_ROOM, senderId: 'bob' }]);
    mockMemoryRows.set(ALICE_ROOM, [{ messageId: MSG_IN_ALICE_ROOM, senderId: 'bob' }]);
  });

  it('모두에게 삭제 — 방 id 가 실려 오면 그 방에서 지우고 다른 방은 건드리지 않는다', async () => {
    await handleMessageActionSignal(
      peerAxis('delete', MSG_IN_BOB_ROOM, secretDirectRoomScope(BOB_ROOM)),
    );

    expect(mockDeleteMessage).toHaveBeenCalledWith(BOB_ROOM, MSG_IN_BOB_ROOM);
    expect(mockDeleteMessage).not.toHaveBeenCalledWith(ALICE_ROOM, expect.anything());
  });

  it('수정 — 방 id 가 실려 오면 그 방 본문만 갈아끼운다', async () => {
    await handleMessageActionSignal(
      peerAxis('edit', MSG_IN_ALICE_ROOM, {
        ciphertext_kauthor_b64: CTXT,
        nonce_kauthor_b64: NONCE,
        ...secretDirectRoomScope(ALICE_ROOM),
      }),
    );

    expect(mockUpdateMessageBody).toHaveBeenCalledTimes(1);
    expect((mockUpdateMessageBody.mock.calls[0] as unknown[])[0]).toBe(ALICE_ROOM);
  });

  it('다른 방을 지목한 삭제는 이 방 메시지를 지우지 않는다 (작성자 확인 축이 방이다)', async () => {
    await handleMessageActionSignal(
      peerAxis('delete', MSG_IN_ALICE_ROOM, secretDirectRoomScope(BOB_ROOM)),
    );

    expect(mockDeleteMessage).not.toHaveBeenCalled();
  });

  it('리액션 — 방 id 로 저장한다 (상대 username 키가 아니다)', async () => {
    await handleMessageActionSignal(
      peerAxis('reaction', MSG_IN_BOB_ROOM, { emoji: 'heart', ...secretDirectRoomScope(BOB_ROOM) }),
    );

    expect(mockSetRemoteReaction).toHaveBeenCalledWith(BOB_ROOM, MSG_IN_BOB_ROOM, 'bob', 'heart');
  });

  it('방 id 가 없는 옛 프레임은 예전처럼 상대 username 축으로 해석한다', async () => {
    mockMemoryRows.set('bob', [{ messageId: 'legacy-msg', senderId: 'bob' }]);

    await handleMessageActionSignal(peerAxis('delete', 'legacy-msg', {}));
    await handleMessageActionSignal(peerAxis('reaction', 'legacy-msg', { emoji: 'heart' }));

    expect(mockDeleteMessage).toHaveBeenCalledWith('bob', 'legacy-msg');
    expect(mockSetRemoteReaction).toHaveBeenCalledWith('bob', 'legacy-msg', 'bob', 'heart');
  });
});
