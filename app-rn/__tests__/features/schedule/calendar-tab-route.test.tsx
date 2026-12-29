/**
 * 캘린더 탭 라우트 — 일정 카드의 “○○ 대화방 ›” 이름이 대화 목록과 같아야 한다(2026-11-03 리뷰).
 *
 * 친구가 아닌 사람이 먼저 보낸 1:1 은 로컬 행 제목이 내부 아이디(`uxe99po2s1p6x`)다. 대화 목록은
 * `withPeerDisplayTitle` + `useUserDisplayName` 으로 닉네임을 찾는데, 캘린더만 아이디를 그대로 찍었다.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import CalendarTab from '@/app/(app)/(tabs)/calendar';

const mockOpenChatRoom = jest.fn();

jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}) }));
jest.mock('@/store/auth-store', () => ({
  useAuthStore: (select: (s: { username: string }) => unknown) => select({ username: 'me' }),
}));
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: [
      {
        conversation_id: 'uxe99po2s1p6x',
        type: 'normal',
        title: 'uxe99po2s1p6x',
        participant_user_ids: ['me', 'uxe99po2s1p6x'],
        unread_count: 0,
      },
      {
        conversation_id: 'g_team',
        type: 'group',
        title: '캡스톤 팀',
        participant_user_ids: ['me', 'a', 'b'],
        unread_count: 0,
      },
      {
        conversation_id: 'sd_x',
        type: 'secret',
        title: 'bob',
        participant_user_ids: ['me', 'bob'],
        unread_count: 0,
      },
    ],
  }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({
  useOpenChatRoom: () => mockOpenChatRoom,
}));
jest.mock('@/features/friends/use-display-name', () => ({
  useUserDisplayName: () => (username: string) =>
    username === 'uxe99po2s1p6x' ? '민지' : username,
}));
// 화면은 따로 본다(`calendar-screen.test.tsx`) — 여기서는 라우트가 넘기는 방 이름 · 방 열기만.
jest.mock('@/features/schedule/calendar-screen', () => ({
  CalendarScreen: (props: {
    roomTitle(conversationId: string): string | null;
    onOpenRoom(conversationId: string): void;
  }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react') as typeof import('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(
      Text,
      { testID: 'room-titles', onPress: () => props.onOpenRoom('g_team') },
      ['uxe99po2s1p6x', 'g_team', 'sd_x'].map((id) => props.roomTitle(id) ?? '-').join('|'),
    );
  },
}));

it('친구가 아닌 1:1 은 대화 목록과 같은 이름, 비밀방은 이름을 주지 않는다', async () => {
  const view = await render(<CalendarTab />);
  expect(view.getByTestId('room-titles').props.children).toBe('민지|캡스톤 팀|-');
  await view.unmount();
});

it('카드를 누르면 그 일반 방을 연다', async () => {
  mockOpenChatRoom.mockClear();
  const view = await render(<CalendarTab />);
  await fireEvent.press(view.getByTestId('room-titles'));
  expect(mockOpenChatRoom).toHaveBeenCalledWith({
    pathname: '/chat/[conversationId]',
    params: { conversationId: 'g_team' },
  });
  await view.unmount();
});
