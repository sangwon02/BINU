/**
 * 읽음 커서 — **서버가 실제로 보내는 프레임 모양** 그대로 흘려서 숫자가 내려가는지.
 *
 * ⚠️ 회귀 방어: 순수 계산(read-receipts.test.ts)이 맞아도, 서버 프레임의 필드 이름이
 * 하나만 어긋나면 화면에서는 아무 일도 일어나지 않는다. 서버는
 * `services/messaging._queue_signal_for_room` 에서 payload 를 **top-level 로 splat**
 * 하므로(`up_to_ts` 가 payload 안이 아니라 프레임 바로 아래에 붙는다), 그 계약을
 * 여기서 고정한다.
 */

import { act, cleanup, renderHook } from '@testing-library/react-native';

import { chatSocket } from '@/api/ws/socket-client';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { READ_CURSOR_SIGNAL, useReadReceipts } from '@/features/chats/use-read-receipts';

// 방 화면이 내보낸 커서 — 몇 번 나갔는지만 센다. 응답은 오지 않는다.
const mockSent: unknown[] = [];
// 단톡 멤버 명부(서버) — 기본은 아직 못 받은 상태.
let mockRoster: { username: string; joined_at: string | null }[] | undefined;
jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: mockRoster }) }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({
    mutate: jest.fn(),
    mutateAsync: (vars: unknown) => {
      mockSent.push(vars);
      return new Promise(() => {});
    },
  }),
}));

const ROOM = 'r_aaaaaaaaaaaaaaaa';
const ME = 'alice';
const PEER = 'bob';

/** 서버 `_evt('signal', ...)` 이 만드는 프레임 (payload 는 top-level splat). */
function serverReadCursorFrame(upToTs: number) {
  return {
    type: 'signal',
    ts: new Date(upToTs).toISOString(),
    signal_type: READ_CURSOR_SIGNAL,
    local_message_id: ROOM,
    room_id: ROOM,
    conversation_id: ROOM,
    sender: PEER,
    up_to_ts: upToTs,
  };
}

beforeEach(() => {
  mockSent.length = 0;
  mockRoster = undefined;
  useReadReceiptStore.setState({ cursors: {} });
});

describe('읽음 커서 · 서버 프레임 계약', () => {
  it('상대 커서가 도착하면 내 메시지의 안읽음 수가 내려간다', async () => {
    let handler: ((e: unknown) => void) | null = null;
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      if (type === 'signal') handler = cb;
      return () => {};
    }) as never);

    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: ROOM,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
      }),
    );

    const myMessage = { timestamp: 1_000, senderId: ME };
    expect(result.current(myMessage)).toBe(1);

    await act(async () => {
      handler?.(serverReadCursorFrame(1_000));
    });

    expect(result.current(myMessage)).toBe(0);
  });

  it('다른 방으로 온 커서는 무시한다', async () => {
    let handler: ((e: unknown) => void) | null = null;
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      if (type === 'signal') handler = cb;
      return () => {};
    }) as never);

    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: ROOM,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
      }),
    );

    await act(async () => {
      handler?.({
        ...serverReadCursorFrame(9_999),
        conversation_id: 'r_other',
        room_id: 'r_other',
      });
    });

    expect(result.current({ timestamp: 1_000, senderId: ME })).toBe(1);
  });

  it('상대가 아직 못 본 최신 메시지는 그대로 1 이다', async () => {
    let handler: ((e: unknown) => void) | null = null;
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      if (type === 'signal') handler = cb;
      return () => {};
    }) as never);

    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: ROOM,
        currentUser: ME,
        latestSeenTs: 2_000,
        expectedReaders: 1,
        peerMessages: [],
      }),
    );

    await act(async () => {
      handler?.(serverReadCursorFrame(1_000));
    });

    expect(result.current({ timestamp: 1_000, senderId: ME })).toBe(0);
    expect(result.current({ timestamp: 2_000, senderId: ME })).toBe(1);
  });
});

describe('읽음 커서 · 단톡', () => {
  const G = 'g_room';
  const at = (ms: number) => new Date(ms).toISOString().replace('Z', '123+00:00');
  const member = (username: string, ms = 0) => ({ username, joined_at: at(ms) });
  const render = (over: { viewing?: boolean; latestSeenTs?: number } = {}) =>
    renderHook(
      (props: { viewing?: boolean; latestSeenTs?: number }) =>
        useReadReceipts({
          conversationId: G,
          currentUser: ME,
          latestSeenTs: 2_000,
          expectedReaders: 2,
          peerMessages: [],
          ...props,
        }),
      { initialProps: over },
    );

  beforeEach(() => {
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation((() => () => {}) as never);
  });

  it('내보낸 사람이 읽었던 것은 남은 사람 몫을 지우지 않는다', async () => {
    mockRoster = [member(ME), member('bob'), member('Carol')];
    useReadReceiptStore.setState({ cursors: { [G]: { kicked: 9_000, bob: 1_000 } } });
    const { result } = await render();
    expect(result.current({ timestamp: 1_000, senderId: ME })).toBe(1); // carol
  });

  it('새로 초대된 사람은 들어오기 전 글에 세지 않는다', async () => {
    mockRoster = [member(ME), member('bob'), member('newbie', 1_500)];
    useReadReceiptStore.setState({ cursors: { [G]: { bob: 1_000 } } });
    const { result } = await render();
    expect(result.current({ timestamp: 1_000, senderId: ME })).toBe(0);
    expect(result.current({ timestamp: 1_800, senderId: ME })).toBe(2);
  });

  it('⚠️ 앱이 뒤에 있는 동안 온 글은 읽었다고 알리지 않고, 돌아오면 알린다', async () => {
    mockRoster = [member(ME), member('bob')];
    const view = await render({ viewing: true, latestSeenTs: 1_000 });
    expect(mockSent).toHaveLength(1);
    await view.rerender({ viewing: false, latestSeenTs: 2_000 });
    expect(useReadReceiptStore.getState().cursors[G]).toEqual({ [ME]: 1_000 });
    expect(view.result.current({ timestamp: 2_000, senderId: 'bob' })).toBe(1);
    await view.rerender({ viewing: true, latestSeenTs: 2_000 });
    expect(useReadReceiptStore.getState().cursors[G]).toEqual({ [ME]: 2_000 });
    expect(view.result.current({ timestamp: 2_000, senderId: 'bob' })).toBe(0);
  });
});

/**
 * 폴백 — 상대가 답장하면 그 앞은 읽은 것으로 본다.
 *
 * ⚠️ 읽음 커서가 어떤 이유로든(전송 실패 · 정책 꺼짐 · 구버전 상대) 안 오는 상황에서도
 * 숫자는 현실을 따라가야 한다. 카톡과 같은 상식이다 — 답장을 했다면 그 앞의 말은 봤다.
 */
describe('읽음 커서 · 답장 기반 폴백', () => {
  it('상대 메시지가 있으면 그 시점까지 읽은 것으로 센다', async () => {
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation((() => () => {}) as never);

    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: ROOM,
        currentUser: ME,
        latestSeenTs: 2_000,
        expectedReaders: 1,
        // 상대가 2_000 에 답장했다 → 그 이전 내 메시지는 읽힌 것.
        peerMessages: [{ senderId: PEER, timestamp: 2_000 }],
      }),
    );

    expect(result.current({ timestamp: 1_000, senderId: ME })).toBe(0);
    // 답장 이후에 내가 보낸 건 아직 안 읽었다.
    expect(result.current({ timestamp: 3_000, senderId: ME })).toBe(1);
  });
});

/**
 * 비밀 1:1 · 같은 상대와의 **두 방** (2026-10-20).
 *
 * 방장별 방 분리로 alice · bob 사이에 H(alice,bob) · H(bob,alice) 두 방이 있을 수 있다.
 * 커서 신호는 peer 축이라 라우팅 값(상대 username)만으로는 어느 방 것인지 모른다 —
 * 예전에는 상대만 맞으면 지금 열린 방에 반영해서, 다른 방에서 읽은 커서가 이 방의
 * 안읽음 숫자를 내렸다.
 */
describe('읽음 커서 · 비밀 1:1 두 방', () => {
  /** alice 가 방장인 방. */
  const MINE = secretDirectRoomId(ME, PEER);
  /** bob 이 방장인 방 — 같은 두 사람의 다른 방. */
  const THEIRS = secretDirectRoomId(PEER, ME);

  /** 서버 `_queue_signal_for_peer` 가 만드는 프레임 — payload 가 top-level 로 펴진다. */
  function peerFrame(over: Record<string, unknown>) {
    return {
      type: 'signal',
      signal_type: READ_CURSOR_SIGNAL,
      peer_user_id: PEER,
      sender: PEER,
      up_to_ts: 1_000,
      ...over,
    };
  }

  function captureSignal(): (event: unknown) => void {
    let handler: ((e: unknown) => void) | null = null;
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((
      type: string,
      cb: (e: unknown) => void,
    ) => {
      if (type === 'signal') handler = cb;
      return () => {};
    }) as never);
    return (event) => handler?.(event);
  }

  function renderSecretRoom(roomId: string) {
    return renderHook(() =>
      useReadReceipts({
        conversationId: roomId,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
        signalTargetId: PEER,
      }),
    );
  }

  const myMessage = { timestamp: 1_000, senderId: ME };

  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it('다른 방의 커서(방 id 실림)는 이 방 숫자를 내리지 않는다', async () => {
    const emit = captureSignal();
    const { result } = await renderSecretRoom(MINE);

    await act(async () => {
      emit(peerFrame({ local_message_id: THEIRS, room_id: THEIRS }));
    });

    expect(result.current(myMessage)).toBe(1);
    expect(useReadReceiptStore.getState().cursors[MINE]?.[PEER]).toBeUndefined();
  });

  it('이 방을 지목한 커서는 반영된다', async () => {
    const emit = captureSignal();
    const { result } = await renderSecretRoom(MINE);

    await act(async () => {
      emit(peerFrame({ local_message_id: MINE, room_id: MINE }));
    });

    expect(result.current(myMessage)).toBe(0);
  });

  it('방 필드를 안 싣는 옛 빌드 프레임도 local_message_id(방 id) 로 가린다', async () => {
    const emit = captureSignal();
    const { result } = await renderSecretRoom(MINE);

    // 옛 발신측도 local_message_id 에는 자기 대화 id(= 방 id)를 채워 왔다.
    await act(async () => {
      emit(peerFrame({ local_message_id: THEIRS }));
    });
    expect(result.current(myMessage)).toBe(1);

    await act(async () => {
      emit(peerFrame({ local_message_id: MINE }));
    });
    expect(result.current(myMessage)).toBe(0);
  });

  it('방을 전혀 지목하지 않은 옛 프레임은 예전처럼 상대만 보고 반영한다', async () => {
    const emit = captureSignal();
    const { result } = await renderSecretRoom(MINE);

    await act(async () => {
      emit(peerFrame({ local_message_id: ME }));
    });

    expect(result.current(myMessage)).toBe(0);
  });

  it('방 id 가 맞아도 이 방 상대가 아닌 사람의 커서는 받지 않는다', async () => {
    const emit = captureSignal();
    const { result } = await renderSecretRoom(MINE);

    await act(async () => {
      emit(
        peerFrame({
          peer_user_id: 'mallory',
          sender: 'mallory',
          local_message_id: MINE,
          room_id: MINE,
        }),
      );
    });

    expect(result.current(myMessage)).toBe(1);
  });

  it('일반 1:1 은 그대로다 — 방 필드 없이 상대만 맞으면 반영', async () => {
    const emit = captureSignal();
    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: PEER,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
      }),
    );

    // 보낸 쪽(bob)의 대화 id 는 'alice' 라 local_message_id 도 'alice' 다.
    await act(async () => {
      emit(peerFrame({ local_message_id: ME }));
    });

    expect(result.current(myMessage)).toBe(0);
  });

  /**
   * 일반 1:1 방 화면은 같은 상대의 **비밀 1:1 방을 지목한** 커서를 받지 않는다 (2026-10-27).
   *
   * 상대가 비밀 방을 읽는 순간 내가 일반 방을 열어 두었으면, 그 시각이 일반 방의 안 읽은 "1" 을
   * 지웠다(라이브 프레임). 서버 재생은 아래 "재생 표시" 에서 따로 본다.
   */
  function renderDirectRoom() {
    return renderHook(() =>
      useReadReceipts({
        conversationId: PEER,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
      }),
    );
  }

  /** 늦게 온 라이브 프레임 — 재생 표시가 없다. */
  function lateFrame(over: Record<string, unknown>) {
    return peerFrame({ ts: '2026-10-20T03:00:00+00:00', up_to_ts: 9_000, ...over });
  }

  /** 서버 `peer_read_cursor_frame` 이 다시 주는 프레임 — 라이브와 같은 키 · `req` 없음 · 재생 표시. */
  function replayFrame(over: Record<string, unknown>) {
    return lateFrame({ ...over, replay: true });
  }

  it.each([
    ['새 앱 — 방 필드', { local_message_id: MINE, room_id: MINE }],
    ['새 앱 — 상대가 방장인 방', { local_message_id: THEIRS, room_id: THEIRS }],
    ['옛 빌드 — local_message_id 만', { local_message_id: THEIRS }],
  ])('일반 1:1 방은 비밀 1:1 방 커서를 받지 않는다 (%s)', async (_label, over) => {
    const emit = captureSignal();
    const { result } = await renderDirectRoom();

    await act(async () => {
      emit(lateFrame(over));
    });

    expect(result.current(myMessage)).toBe(1);
    expect(useReadReceiptStore.getState().cursors[PEER]?.[PEER]).toBeUndefined();
  });

  it('일반 1:1 방은 늦게 온 일반 1:1 커서를 받는다 — 같은 프레임이 다시 와도 결과가 같다', async () => {
    const emit = captureSignal();
    const { result } = await renderDirectRoom();

    await act(async () => {
      emit(lateFrame({ local_message_id: MINE, room_id: MINE }));
      emit(lateFrame({ local_message_id: ME, up_to_ts: 1_000 }));
      emit(lateFrame({ local_message_id: ME, up_to_ts: 1_000 }));
    });

    expect(result.current(myMessage)).toBe(0);
    expect(result.current({ timestamp: 2_000, senderId: ME })).toBe(1);
    expect(useReadReceiptStore.getState().cursors[PEER]?.[PEER]).toBe(1_000);
  });

  /**
   * 방 화면은 서버가 다시 준 커서(재생 표시 `replay: true`)를 받지 않는다 (2026-10-27).
   *
   * 열린 비밀 1:1 방은 방을 지목하지 않은 커서도 받는데(옛 발신 빌드 호환), 일반 1:1 커서의 재생도
   * 방을 지목하지 않아 비밀 방을 연 채 재접속할 때마다 비밀 메시지의 "1" 이 지워졌다. 재생은 앱
   * 전역 처리가 엄격하게 기록한다(`app-read-cursor-replay.test.ts`).
   */
  it.each([
    ['비밀 방 · 방을 지목하지 않은 재생', MINE, { local_message_id: ME }],
    ['비밀 방 · 그 방을 지목한 재생', MINE, { local_message_id: MINE, room_id: MINE }],
    ['비밀 방 · 옛 빌드 모양(local_message_id 만)', MINE, { local_message_id: MINE }],
    ['일반 방 · 방을 지목하지 않은 재생', PEER, { local_message_id: ME }],
  ])('재생 표시가 있으면 방 화면은 받지 않는다 (%s)', async (_label, roomId, over) => {
    const emit = captureSignal();
    const { result } = await renderHook(() =>
      useReadReceipts({
        conversationId: roomId,
        currentUser: ME,
        latestSeenTs: 1_000,
        expectedReaders: 1,
        peerMessages: [],
        signalAxis: 'peer',
        signalTargetId: PEER,
      }),
    );
    const sentOnEnter = mockSent.length;

    await act(async () => {
      emit(replayFrame({ ...over, up_to_ts: 1_000, req: 1 }));
    });

    expect(result.current(myMessage)).toBe(1);
    expect(useReadReceiptStore.getState().cursors[roomId]?.[PEER]).toBeUndefined();
    // 재생에 req 가 달려 와도 답하지 않는다.
    expect(mockSent).toHaveLength(sentOnEnter);

    // 같은 모양의 라이브 프레임은 예전처럼 받고 req 에 답한다.
    await act(async () => {
      emit(lateFrame({ ...over, up_to_ts: 1_000, req: 1 }));
    });
    expect(result.current(myMessage)).toBe(0);
    expect(mockSent).toHaveLength(sentOnEnter + 1);
  });
});
