/**
 * 초대 알림 → 방장 기기가 봉인 GroupState 에 넣는 배선 (2026-10-21).
 *
 * 방장이 아닌 사람이 초대하면 봉인 state 는 방장 기기만 고칠 수 있다. 그 기기가 알림을
 * 받는 순간 `addMemberToGroupState` 를 부르고, 실제로 고쳤을 때만 남들에게 통보한다.
 */

const mockAdd = jest.fn();
jest.mock('@/features/chats/group-membership-reconcile', () => ({
  addMemberToGroupState: (...args: unknown[]) => mockAdd(...args),
  removeMemberFromGroupState: jest.fn(async () => ({ updated: false, reason: 'not-owner' })),
}));

const mockSendChanged = jest.fn();
jest.mock('@/features/chats/group-state-changed-signal', () => ({
  GROUP_STATE_CHANGED_SIGNAL: 'group_state_changed',
  sendGroupStateChanged: (...args: unknown[]) => mockSendChanged(...args),
}));

import type { WsSignalEvent } from '@/api/ws/events';
import { handleInviteNoticeSignal } from '@/features/chats/app-leave-notice-handler';
import { ROOM_INVITE_SIGNAL } from '@/features/chats/invite-notice-signal';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';

const ROOM = `g_${'d'.repeat(64)}`;
const OWNER = 'uowner0000001';

function invite(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: ROOM_INVITE_SIGNAL,
    sender: 'umember000002',
    room_id: ROOM,
    display_name: '데이브',
    target_username: 'udave00000003',
    ...over,
  } as unknown as WsSignalEvent;
}

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useSystemNoticeStore.setState({ byRoom: {} });
});

it('초대 알림을 받으면 초대된 사람 · 초대한 사람으로 방장 쪽 보정을 부른다', async () => {
  mockAdd.mockResolvedValue({ updated: true, reason: 'updated' });

  expect(handleInviteNoticeSignal(invite(), { currentUserId: OWNER })).toBe(true);
  await flush();

  expect(mockAdd).toHaveBeenCalledWith(ROOM, 'udave00000003', 'umember000002');
  expect(mockSendChanged).toHaveBeenCalledWith(ROOM);
});

it('고친 게 없으면(방장 아님 · 이미 있음) 통보하지 않는다', async () => {
  mockAdd.mockResolvedValue({ updated: false, reason: 'not-owner' });

  handleInviteNoticeSignal(invite(), { currentUserId: OWNER });
  await flush();

  expect(mockAdd).toHaveBeenCalledTimes(1);
  expect(mockSendChanged).not.toHaveBeenCalled();
});

it('초대된 사람이 비어 있으면 부르지 않는다', async () => {
  handleInviteNoticeSignal(invite({ target_username: '' }), { currentUserId: OWNER });
  await flush();
  expect(mockAdd).not.toHaveBeenCalled();
});
