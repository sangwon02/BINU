/**
 * 방 재실 알림 — **소켓이 다시 열리면 다시 알린다.**
 *
 * 서버의 재실 기록은 메모리라 서버 재시작이나 소켓 끊김이면 비는데, 방에 앉아
 * 있는 사용자는 다시 알릴 계기가 없었다. 그러면 "내 메시지 잠금" 을 켠 방에서
 * 상대가 K_author 를 요청할 때마다 서버가 `author_not_present` 로 막고, 방을
 * 나갔다 들어오기 전까지 대화가 통째로 막힌다 (2026-08-07 실기기 · 로그에 그
 * 거절이 수십 번 연속으로 찍혔다).
 */

const mockSent: { type: string; room_id?: string }[] = [];
const mockOpenHandlers: (() => void)[] = [];

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: () => {},
    send: (frame: { type: string; room_id?: string }) => {
      mockSent.push(frame);
    },
    onType: (type: string, handler: () => void) => {
      if (type === 'ws_open') mockOpenHandlers.push(handler);
      return () => {
        const at = mockOpenHandlers.indexOf(handler);
        if (at >= 0) mockOpenHandlers.splice(at, 1);
      };
    },
  },
}));

import { renderHook } from '@testing-library/react-native';

import { useRoomPresence } from '@/features/chats/use-room-presence';

beforeEach(() => {
  mockSent.length = 0;
  mockOpenHandlers.length = 0;
});

describe('방 재실 알림', () => {
  it('진입 시 room_active 를 보낸다', async () => {
    await renderHook(() => useRoomPresence('bobb'));
    expect(mockSent).toEqual([expect.objectContaining({ type: 'room_active', room_id: 'bobb' })]);
  });

  it('소켓이 다시 열리면 room_active 를 다시 보낸다', async () => {
    await renderHook(() => useRoomPresence('bobb'));
    mockSent.length = 0;

    expect(mockOpenHandlers).toHaveLength(1);
    mockOpenHandlers[0]?.();

    expect(mockSent).toEqual([expect.objectContaining({ type: 'room_active', room_id: 'bobb' })]);
  });

  it('방을 나가면 room_inactive 를 보내고 재연결 구독을 푼다', async () => {
    const { unmount } = await renderHook(() => useRoomPresence('bobb'));
    mockSent.length = 0;

    await unmount();

    expect(mockSent).toEqual([expect.objectContaining({ type: 'room_inactive', room_id: 'bobb' })]);
    // 구독이 남으면 나간 방을 계속 "들어와 있다" 로 알린다.
    expect(mockOpenHandlers).toHaveLength(0);
  });
});
