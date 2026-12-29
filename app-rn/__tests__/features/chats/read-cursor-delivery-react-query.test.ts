/**
 * 방 화면의 읽음 커서 전송 결과 — **실제 react-query(`usePostSignal`)** 로 확인한다 (2026-10-27).
 *
 * ⚠️ 회귀 방어: 전송 결과를 `mutate(vars, { onSuccess, onError })` 의 호출별 콜백으로 받았더니,
 * TanStack v5 는 그 콜백을 그 훅의 **가장 최근 전송에만**, 그것도 **마운트 중일 때만** 불렀다.
 *   1. 1:1 방에서 읽고 응답 전에 나가면 `delivered: false` 가 기록되지 않아, 상대가 접속해도 다시
 *      보내지 않았다.
 *   2. 첫 `req` 전송이 늦게 실패하는 사이 다음 전송이 나가면 그 실패가 사라져 재시도도, `req`
 *      도 없었다.
 * `mock` 으로 콜백을 직접 부르는 스위트(read-cursor-delivery)는 이 순서를 만들 수 없어 여기서는
 * `apiClient.request` 만 가로챈다.
 */

import { act, cleanup, renderHook } from '@testing-library/react-native';

import { apiClient } from '@/api/client';
import { chatSocket } from '@/api/ws/socket-client';
import {
  __resetReadReceiptPersistForTest,
  useReadReceiptStore,
} from '@/features/chats/read-receipt-store';
import {
  __resetReadCursorOpenRoomsForTest,
  READ_CURSOR_RETRY_DELAYS_MS,
} from '@/features/chats/read-cursor-signal';
import {
  __undeliveredReadCursorsForTest,
  clearUndeliveredReadCursors,
} from '@/features/chats/read-cursor-undelivered';
import {
  READ_CURSOR_COALESCE_MS,
  type ReadReceiptsInput,
  useReadReceipts,
} from '@/features/chats/use-read-receipts';

import { createQueryWrapper } from '../../api/hooks/test-query-client';

const PEER = 'bob';

interface PendingRequest {
  payload: Record<string, unknown>;
  resolve: (response: unknown) => void;
  reject: (err: unknown) => void;
}
let requests: PendingRequest[] = [];

function input(over: Partial<ReadReceiptsInput> = {}): ReadReceiptsInput {
  return {
    conversationId: PEER,
    currentUser: 'alice',
    latestSeenTs: 1_000,
    expectedReaders: 1,
    peerMessages: [],
    signalAxis: 'peer',
    ...over,
  };
}

async function renderRoom() {
  const view = await renderHook((props: ReadReceiptsInput) => useReadReceipts(props), {
    initialProps: input(),
    wrapper: createQueryWrapper(),
  });
  // mutation 은 몇 번의 microtask 뒤에 요청을 낸다.
  await flush();
  return view;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers();
  requests = [];
  jest.spyOn(apiClient, 'request').mockImplementation(
    ((_path: string, options?: unknown) =>
      new Promise((resolve, reject) => {
        const body = (options as { body: { payload: Record<string, unknown> } }).body;
        requests.push({ payload: body.payload, resolve, reject });
      })) as never,
  );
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

it('방을 떠난 뒤 도착한 delivered:false 도 기억한다', async () => {
  const view = await renderRoom();
  expect(requests).toHaveLength(1);

  await view.unmount();
  await act(async () => {
    requests[0]!.resolve({ status: 'ok', delivered: false });
  });
  await flush();

  expect(__undeliveredReadCursorsForTest()).toEqual([{ roomId: PEER, peer: PEER, upTo: 1_000 }]);
});

it('첫 req 가 진행 중일 때 다음 전송이 나가고, 그 뒤 첫 전송이 망 오류로 실패해도 req 를 다시 보낸다', async () => {
  const view = await renderRoom();
  await view.rerender(input({ latestSeenTs: 1_500 }));
  await advance(READ_CURSOR_COALESCE_MS);
  expect(requests).toHaveLength(2);
  expect(requests[1]!.payload.req).toBeUndefined();

  await act(async () => {
    requests[1]!.resolve({ status: 'ok', delivered: true });
  });
  await act(async () => {
    requests[0]!.reject(new TypeError('Network request failed'));
  });
  await flush();
  await advance(READ_CURSOR_RETRY_DELAYS_MS[0]!);

  expect(requests).toHaveLength(3);
  expect(requests[2]!.payload).toMatchObject({ up_to_ts: 1_500, req: 1 });
});
