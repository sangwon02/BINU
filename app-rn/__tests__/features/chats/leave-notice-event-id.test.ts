/**
 * 나감 신호가 나갈 때마다 새 사건 id(`event_id`)를 싣는가.
 *
 * 받는 쪽은 이 id 로 "같은 신호의 재생" 과 "그 사람이 정말 또 나간 것" 을 가른다
 * (`system-notice-store`). 없으면 같은 사람의 나감이 한 번만 기록된다 — 상대가 늘 같은
 * 사람인 비밀 1:1 에서 두 번째 나감부터 사라졌던 이유다 (2026-10-14).
 */

import { ROOM_LEAVE_SIGNAL, sendLeaveNotice } from '@/features/chats/leave-notice-signal';

const mockRequest = jest.fn(async (..._args: unknown[]) => ({}));

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

const SECRET_ROOM = `sd_${'a'.repeat(64)}`;
const GROUP_ROOM = `sg_${'b'.repeat(64)}`;

interface SentBody {
  type: string;
  peer_user_id?: string;
  room_id?: string;
  payload?: Record<string, unknown>;
}

function sentBodies(): SentBody[] {
  return mockRequest.mock.calls.map((call) => (call[1] as { body: SentBody }).body);
}

beforeEach(() => {
  mockRequest.mockClear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('비밀 1:1 나감은 peer 축으로 가고, 나갈 때마다 새 사건 id 를 싣는다', () => {
  sendLeaveNotice({ roomId: SECRET_ROOM, displayName: '캐롤', peerUserId: 'bob' });
  sendLeaveNotice({ roomId: SECRET_ROOM, displayName: '캐롤', peerUserId: 'bob' });

  const [first, second] = sentBodies();
  expect(first).toMatchObject({
    type: ROOM_LEAVE_SIGNAL,
    peer_user_id: 'bob',
    payload: { room_id: SECRET_ROOM, display_name: '캐롤', kicked: false },
  });
  const firstId = first?.payload?.event_id;
  const secondId = second?.payload?.event_id;
  expect(typeof firstId).toBe('string');
  expect(firstId).not.toBe('');
  expect(secondId).not.toBe(firstId);
});

it('그룹 나감에도 사건 id 를 싣는다', () => {
  sendLeaveNotice({ roomId: GROUP_ROOM, displayName: '캐롤' });

  const [body] = sentBodies();
  expect(body).toMatchObject({ type: ROOM_LEAVE_SIGNAL, room_id: GROUP_ROOM });
  expect(typeof body?.payload?.event_id).toBe('string');
});
