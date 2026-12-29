/**
 * 방 화면의 읽음 커서 **발신** — 모아 보내기 · 재시도 · 전달 못 함 기록 · 열린 방 표시 (2026-10-27).
 *
 * ⚠️ 회귀 방어:
 *   1. 쌓인 메시지를 풀 때 한 통마다 `POST /signals` 가 나갔다 — 전진은 150ms 모아서 한 번.
 *      단 방에 들어와 처음 보내는 `req` 는 바로 나가야 한다(상대의 답이 거기 달려 있다).
 *   2. 전송이 한 번 실패하면 다음 메시지를 읽을 때까지 커서가 다시 안 나가 상대 화면의 "1" 이
 *      남았다 — 망 오류 · 5xx 만 1 · 3 · 10초 뒤 다시. 401 · 403 은 다시 보내지 않는다.
 *   3. `delivered: false`(상대 앱 꺼짐)는 실패가 아니다 — 재시도하지 않고 기억만 한다.
 */

/**
 * 전송마다 따로 끝낼 수 있는 promise 를 돌려준다 — 실제 `mutateAsync` 처럼 각 전송이 자기 결과를
 * 받는다. (예전 mock 은 `mutate` 의 호출별 콜백을 잡아 두고 아무 때나 불렀는데, react-query 는
 * 가장 최근 전송 · 마운트 중일 때만 그 콜백을 부른다 — 그 차이가 버그를 가렸다.)
 */
interface MockSend {
  vars: Record<string, unknown>;
  resolve: (response: unknown) => void;
  reject: (err: unknown) => void;
}
const mockSends: MockSend[] = [];
jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: undefined }) }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({
    mutateAsync: (vars: Record<string, unknown>) =>
      new Promise((resolve, reject) => {
        mockSends.push({ vars, resolve, reject });
      }),
  }),
}));

import { act, cleanup, renderHook } from '@testing-library/react-native';

import { ApiRequestError } from '@/api/client';
import { chatSocket } from '@/api/ws/socket-client';
import {
  __resetReadReceiptPersistForTest,
  useReadReceiptStore,
} from '@/features/chats/read-receipt-store';
import {
  __resetReadCursorOpenRoomsForTest,
  isReadCursorRoomOpen,
  READ_CURSOR_RETRY_DELAYS_MS,
} from '@/features/chats/read-cursor-signal';
import {
  __undeliveredReadCursorsForTest,
  clearUndeliveredReadCursors,
} from '@/features/chats/read-cursor-undelivered';
import {
  READ_CURSOR_COALESCE_MAX_MS,
  READ_CURSOR_COALESCE_MS,
  type ReadReceiptsInput,
  useReadReceipts,
} from '@/features/chats/use-read-receipts';

const ROOM = 'g_' + 'a'.repeat(64);
const ME = 'alice';
const PEER = 'bob';

function sentCount(): number {
  return mockSends.length;
}

function payloadOf(index: number): Record<string, unknown> {
  return mockSends[index]!.vars.payload as Record<string, unknown>;
}

function lastIndex(): number {
  return mockSends.length - 1;
}

/** `index` 번째 전송을 실패로 끝낸다. */
async function fail(index: number, err: unknown) {
  await act(async () => {
    mockSends[index]!.reject(err);
  });
}

/** `index` 번째 전송을 이 응답으로 끝낸다. */
async function succeed(index: number, response: unknown) {
  await act(async () => {
    mockSends[index]!.resolve(response);
  });
}

function baseInput(over: Partial<ReadReceiptsInput> = {}): ReadReceiptsInput {
  return {
    conversationId: ROOM,
    currentUser: ME,
    latestSeenTs: 1_000,
    expectedReaders: 1,
    peerMessages: [],
    ...over,
  };
}

async function renderRoom(over: Partial<ReadReceiptsInput> = {}) {
  return renderHook((props: ReadReceiptsInput) => useReadReceipts(props), {
    initialProps: baseInput(over),
  });
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockSends.length = 0;
  jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
  jest.spyOn(chatSocket, 'onType').mockImplementation((() => () => {}) as never);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  __resetReadCursorOpenRoomsForTest();
  __resetReadReceiptPersistForTest();
  clearUndeliveredReadCursors();
  useReadReceiptStore.setState({ cursors: {}, hydrated: true });
});

afterEach(async () => {
  await cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('읽음 커서 · 모아 보내기', () => {
  it('방에 들어와 처음 보내는 req 는 바로, 이후 잇단 전진은 150ms 모아 가장 큰 값 하나만', async () => {
    const view = await renderRoom();
    expect(sentCount()).toBe(1);
    expect(payloadOf(0)).toMatchObject({ up_to_ts: 1_000, req: 1 });

    // 쌓인 메시지를 푼다 — 한 통마다 커서가 오른다.
    for (const ts of [1_100, 1_200, 1_300, 1_400]) {
      await view.rerender(baseInput({ latestSeenTs: ts }));
      await advance(20);
    }
    expect(sentCount()).toBe(1);

    await advance(READ_CURSOR_COALESCE_MS);
    expect(sentCount()).toBe(2);
    expect(payloadOf(1).up_to_ts).toBe(1_400);
    expect(payloadOf(1).req).toBeUndefined();
  });

  it('전진이 끊이지 않아도 최대 대기 시간 안에는 보낸다', async () => {
    const view = await renderRoom();
    let ts = 1_000;
    for (let elapsed = 0; elapsed < READ_CURSOR_COALESCE_MAX_MS; elapsed += 100) {
      ts += 10;
      await view.rerender(baseInput({ latestSeenTs: ts }));
      await advance(100);
    }
    expect(sentCount()).toBeGreaterThanOrEqual(2);
  });

  it('방을 떠나면 모으던 커서를 바로 보낸다 — 읽고 바로 나가도 상대에게 간다', async () => {
    const view = await renderRoom();
    await view.rerender(baseInput({ latestSeenTs: 2_000 }));
    expect(sentCount()).toBe(1);

    await view.unmount();

    expect(sentCount()).toBe(2);
    expect(payloadOf(1).up_to_ts).toBe(2_000);
  });
});

describe('읽음 커서 · 재시도', () => {
  it('망 오류 · 5xx 면 1 · 3 · 10초 뒤 같은 값을 다시 보낸다 (최대 3번)', async () => {
    await renderRoom();
    expect(sentCount()).toBe(1);

    const errors = [
      new TypeError('Network request failed'),
      new ApiRequestError(503, 'unavailable'),
      new ApiRequestError(0, 'request timed out'),
    ];
    for (let i = 0; i < READ_CURSOR_RETRY_DELAYS_MS.length; i += 1) {
      await fail(lastIndex(), errors[i]);
      await advance(READ_CURSOR_RETRY_DELAYS_MS[i]! - 1);
      expect(sentCount()).toBe(i + 1);
      await advance(1);
      expect(sentCount()).toBe(i + 2);
      // 같은 값 · 같은 요청 플래그.
      expect(payloadOf(lastIndex())).toMatchObject({ up_to_ts: 1_000, req: 1 });
    }

    // 다 썼다 — 더는 다시 보내지 않는다.
    await fail(lastIndex(), new ApiRequestError(500, 'x'));
    await advance(60_000);
    expect(sentCount()).toBe(4);
  });

  it.each([401, 403, 400])('%i 은 다시 보내지 않는다', async (status) => {
    await renderRoom();
    await fail(0, new ApiRequestError(status, 'nope'));
    await advance(60_000);
    expect(sentCount()).toBe(1);
  });

  it('재시도를 기다리는 사이 커서가 전진하면 옛 값은 다시 보내지 않는다 · 못 보낸 req 는 새 값에 싣는다', async () => {
    const view = await renderRoom();
    await fail(0, new TypeError('Network request failed'));

    await view.rerender(baseInput({ latestSeenTs: 1_500 }));
    await advance(READ_CURSOR_RETRY_DELAYS_MS[0]!);

    const sent = mockSends.map((_, i) => payloadOf(i).up_to_ts);
    expect(sent).toEqual([1_000, 1_500]);
    expect(payloadOf(1).req).toBe(1);
  });

  it('방을 떠나면 재시도를 멈춘다', async () => {
    const view = await renderRoom();
    await fail(0, new TypeError('Network request failed'));

    await view.unmount();
    await advance(60_000);

    expect(sentCount()).toBe(1);
  });

  it('떠난 뒤에 도착한 실패는 재시도를 예약하지 않는다', async () => {
    const view = await renderRoom();
    await view.unmount();

    await fail(0, new TypeError('Network request failed'));
    await advance(60_000);

    expect(sentCount()).toBe(1);
  });

  it('⚠️ 첫 req 가 진행 중일 때 다음 전송이 나가고, 그 뒤 첫 전송이 망 오류로 실패해도 다시 보낸다 — req 는 최신 값에', async () => {
    // react-query 의 mutate 콜백은 가장 최근 전송에만 불려, 앞 전송의 실패가 통째로 사라졌다.
    const view = await renderRoom();
    await view.rerender(baseInput({ latestSeenTs: 1_500 }));
    await advance(READ_CURSOR_COALESCE_MS);
    expect(sentCount()).toBe(2);
    expect(payloadOf(1)).toMatchObject({ up_to_ts: 1_500 });
    expect(payloadOf(1).req).toBeUndefined();

    await succeed(1, { status: 'ok' });
    await fail(0, new TypeError('Network request failed'));
    await advance(READ_CURSOR_RETRY_DELAYS_MS[0]!);

    expect(sentCount()).toBe(3);
    expect(payloadOf(2)).toMatchObject({ up_to_ts: 1_500, req: 1 });

    // req 가 닿았다 — 더 보내지 않는다.
    await succeed(2, { status: 'ok' });
    await advance(60_000);
    expect(sentCount()).toBe(3);
  });

  it('모으는 중에 첫 req 가 실패하면 따로 재시도하지 않고 모아 보내는 전송에 req 를 싣는다', async () => {
    const view = await renderRoom();
    await view.rerender(baseInput({ latestSeenTs: 1_500 }));
    await fail(0, new TypeError('Network request failed'));

    await advance(READ_CURSOR_COALESCE_MS);
    expect(sentCount()).toBe(2);
    expect(payloadOf(1)).toMatchObject({ up_to_ts: 1_500, req: 1 });

    await advance(60_000);
    expect(sentCount()).toBe(2);
  });

  it('더 새 커서가 나간 뒤 실패한 옛 전송(req 없음)은 다시 보내지 않는다', async () => {
    const view = await renderRoom();
    await succeed(0, { status: 'ok' });
    await view.rerender(baseInput({ latestSeenTs: 1_500 }));
    await advance(READ_CURSOR_COALESCE_MS);
    await view.rerender(baseInput({ latestSeenTs: 1_600 }));
    await advance(READ_CURSOR_COALESCE_MS);
    expect(sentCount()).toBe(3);

    await fail(1, new TypeError('Network request failed'));
    await advance(60_000);

    expect(sentCount()).toBe(3);
  });
});

describe('읽음 커서 · delivered:false', () => {
  it('실패가 아니다 — 다시 보내지 않고, 1:1 이면 상대 접속 때 보낼 것으로 기억한다', async () => {
    await renderRoom({ conversationId: PEER, signalAxis: 'peer' });

    await succeed(0, { status: 'ok', delivered: false });
    await advance(60_000);

    expect(sentCount()).toBe(1);
    expect(__undeliveredReadCursorsForTest()).toEqual([{ roomId: PEER, peer: PEER, upTo: 1_000 }]);
  });

  it('비밀 1:1 은 방 id 와 라우팅 상대를 함께 기억한다', async () => {
    const SD = 'sd_' + 'b'.repeat(64);
    await renderRoom({ conversationId: SD, signalAxis: 'peer', signalTargetId: PEER });

    await succeed(0, { delivered: false });

    expect(__undeliveredReadCursorsForTest()).toEqual([{ roomId: SD, peer: PEER, upTo: 1_000 }]);
  });

  it('⚠️ 방을 떠난 뒤 도착한 delivered:false 도 기억한다 — 읽고 바로 나가도 상대가 접속하면 다시 간다', async () => {
    // react-query 의 mutate 콜백은 언마운트 뒤에는 불리지 않아, 이 기록이 늘 빠졌다.
    const view = await renderRoom({ conversationId: PEER, signalAxis: 'peer' });
    await view.rerender(
      baseInput({ conversationId: PEER, signalAxis: 'peer', latestSeenTs: 2_000 }),
    );
    await view.unmount();
    // 떠날 때 모으던 커서가 바로 나갔다.
    expect(sentCount()).toBe(2);

    await succeed(1, { delivered: false });
    await succeed(0, { delivered: false });

    expect(__undeliveredReadCursorsForTest()).toEqual([{ roomId: PEER, peer: PEER, upTo: 2_000 }]);
  });

  it('뒤에 전달된 더 큰 커서는 앞의 기억을 지운다', async () => {
    const view = await renderRoom({ conversationId: PEER, signalAxis: 'peer' });
    await succeed(0, { delivered: false });
    expect(__undeliveredReadCursorsForTest()).toHaveLength(1);

    await view.rerender(
      baseInput({ conversationId: PEER, signalAxis: 'peer', latestSeenTs: 2_000 }),
    );
    await advance(READ_CURSOR_COALESCE_MS);
    await succeed(1, { delivered: true });

    expect(__undeliveredReadCursorsForTest()).toEqual([]);
  });

  it('칸이 없는 옛 서버 응답은 기억하지 않는다 · 그룹은 대상이 아니다', async () => {
    await renderRoom({ conversationId: PEER, signalAxis: 'peer' });
    await succeed(0, { status: 'ok' });
    await cleanup();

    await renderRoom();
    await succeed(lastIndex(), { delivered: false });

    expect(__undeliveredReadCursorsForTest()).toEqual([]);
  });
});

describe('읽음 커서 · 열린 방 표시', () => {
  it('방 화면이 떠 있는 동안만 열린 방으로 센다 (두 번 마운트돼도 하나씩 닫힌다)', async () => {
    const a = await renderRoom();
    const b = await renderRoom();
    expect(isReadCursorRoomOpen(ROOM)).toBe(true);

    await a.unmount();
    expect(isReadCursorRoomOpen(ROOM)).toBe(true);
    await b.unmount();
    expect(isReadCursorRoomOpen(ROOM)).toBe(false);
  });

  it('대소문자만 다른 1:1 방 id 도 같은 방으로 본다', async () => {
    await renderRoom({ conversationId: 'Bob', signalAxis: 'peer' });
    expect(isReadCursorRoomOpen('bob')).toBe(true);
  });
});
