/**
 * 재접속마다 다시 오는 나감 · 초대 · 정본 변경 신호 — 같은 실행에서는 한 번만 반영한다
 * (2026-10-24 · QA 10/23).
 *
 * 서버는 방 축 신호를 큐에 30일 두고 `/ws` 에 붙을 때마다 전부 다시 보낸다. 앱을 다시 켰을 때
 * 알림 줄을 되살리는 길이라 서버에서는 지우지 않는다. 대신 같은 행(같은 `ts`)이 같은 실행에서
 * 또 오면 아무것도 하지 않는다 — 실측: 재접속할 때마다 이틀 전 신호 22건이 정본 · 목록을 매번
 * 20번 넘게 다시 받게 했다.
 */

const mockRemove = jest.fn();
const mockAdd = jest.fn();
jest.mock('@/features/chats/group-membership-reconcile', () => ({
  removeMemberFromGroupState: (...args: unknown[]) => mockRemove(...args),
  addMemberToGroupState: (...args: unknown[]) => mockAdd(...args),
}));

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import { renderHook } from '@testing-library/react-native';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import {
  __resetHandledSignalReplays,
  useLeaveNoticeHandler,
} from '@/features/chats/app-leave-notice-handler';
import { ROOM_INVITE_SIGNAL } from '@/features/chats/invite-notice-signal';
import { ROOM_LEAVE_SIGNAL } from '@/features/chats/leave-notice-signal';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { queryClient } from '@/lib/query-client';

const ME = 'ume0000000001';
const ROOM = `g_${'f'.repeat(64)}`;
/** 이틀 전 사건 — 큐에서 재생된 행의 `ts` (= `created_at`). */
const OLD = '2026-10-21T14:39:30.782000+00:00';

function leave(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: ROOM_LEAVE_SIGNAL,
    sender: 'uowner0000002',
    room_id: ROOM,
    conversation_id: ROOM,
    target_username: 'uleft00000003',
    display_name: '레프트',
    kicked: true,
    event_id: 'mvhomzia-cpo0gd5m',
    ts: OLD,
    ...over,
  } as unknown as WsSignalEvent;
}

function invite(over: Record<string, unknown> = {}): WsSignalEvent {
  return leave({
    signal_type: ROOM_INVITE_SIGNAL,
    event_id: undefined,
    kicked: undefined,
    ts: '2026-10-21T14:42:41.350000+00:00',
    ...over,
  });
}

function stateChanged(over: Record<string, unknown> = {}): WsSignalEvent {
  return leave({
    signal_type: 'group_state_changed',
    target_username: undefined,
    display_name: undefined,
    event_id: undefined,
    kicked: undefined,
    ts: '2026-10-21T14:39:31.120000+00:00',
    ...over,
  });
}

const flush = () => new Promise((r) => setImmediate(r));

let deliver: (event: WsSignalEvent) => void;
let invalidate: jest.SpyInstance;

beforeEach(async () => {
  jest.clearAllMocks();
  __resetHandledSignalReplays();
  useSystemNoticeStore.setState({ byRoom: {} });
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockRemove.mockResolvedValue({ updated: false, reason: 'not-owner' });
  mockAdd.mockResolvedValue({ updated: false, reason: 'not-owner' });
  mockRequest.mockResolvedValue([]);
  invalidate = jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  jest.spyOn(chatSocket, 'onType').mockImplementation(((
    type: string,
    cb: (e: WsSignalEvent) => void,
  ) => {
    if (type === 'signal') deliver = cb;
    return () => undefined;
  }) as never);
  await renderHook(() => useLeaveNoticeHandler(ME));
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** 한 번의 재접속 재생 — 10/23 로그처럼 나감 · 초대 · 정본 변경이 이어서 온다. */
function replayBurst(): void {
  deliver(leave());
  deliver(stateChanged());
  deliver(invite());
}

it('같은 행이 재접속마다 다시 와도 두 번째부터는 아무것도 하지 않는다', async () => {
  replayBurst();
  await flush();
  const firstRound = invalidate.mock.calls.length;
  expect(firstRound).toBeGreaterThan(0);
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(mockAdd).toHaveBeenCalledTimes(1);
  expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(2);

  // 다음 재접속 · 그다음 재접속 — 같은 행들이 그대로 다시 온다.
  replayBurst();
  replayBurst();
  await flush();

  expect(invalidate).toHaveBeenCalledTimes(firstRound);
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(mockAdd).toHaveBeenCalledTimes(1);
  expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(2);
});

it('새 사건(다른 행 · 다른 ts)은 그대로 처리한다', async () => {
  deliver(stateChanged());
  await flush();
  const before = invalidate.mock.calls.length;

  deliver(stateChanged({ ts: '2026-10-24T01:00:00.000000+00:00' }));
  await flush();

  expect(invalidate.mock.calls.length).toBeGreaterThan(before);
});

it('서버 시각이 없는 신호(옛 서버)는 예전처럼 매번 처리한다', async () => {
  deliver(stateChanged({ ts: undefined }));
  deliver(stateChanged({ ts: undefined }));
  await flush();

  const listRefetches = invalidate.mock.calls.filter(
    ([arg]) => JSON.stringify(arg) === JSON.stringify({ queryKey: ['conversations'] }),
  );
  expect(listRefetches).toHaveLength(2);
});

it('방장 기기의 정본 보정이 실패한 신호는 다음 재생에서 다시 시도한다', async () => {
  mockRemove.mockResolvedValue({ updated: false, reason: 'failed' });

  deliver(leave());
  await flush();
  deliver(leave());
  await flush();

  expect(mockRemove).toHaveBeenCalledTimes(2);
  // 줄은 한 번만 — 알림 저장소가 사건 id 로 거른다.
  expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(1);
});

it('초대 쪽 보정이 실패해도 다음 재생에서 다시 시도한다', async () => {
  mockAdd.mockResolvedValue({ updated: false, reason: 'failed' });

  deliver(invite());
  await flush();
  deliver(invite());
  await flush();

  expect(mockAdd).toHaveBeenCalledTimes(2);
});
