/**
 * 7-2단계 — 캘린더 탭 화면. 점 색(라임이 / 직접), 날 고르기, 알림에서 열기, 길게 눌러 지우기.
 */
import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useLanguageStore } from '@/features/i18n/language-store';
import { CalendarScreen } from '@/features/schedule/calendar-screen';
import type { ScheduleEvent } from '@/features/schedule/schedule-model';
import { useScheduleStore } from '@/features/schedule/schedule-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock('expo-notifications', () => ({
  cancelScheduledNotificationAsync: async () => {},
}));
const mockRemovePhone = jest.fn(async () => {});
jest.mock('@/features/schedule/phone-calendar', () => ({
  addToPhoneCalendar: async () => null,
  updatePhoneEvent: async () => {},
  removeFromPhoneCalendar: (...a: unknown[]) => mockRemovePhone(...(a as [])),
}));

const at = (m: number, d: number, h: number) => new Date(2026, m - 1, d, h).getTime();

const LIME: ScheduleEvent = {
  id: 'ev_lime',
  title: '캡디고 동창 모임',
  startAt: at(12, 5, 18),
  endAt: at(12, 5, 19),
  place: '을지로 3가',
  conversationId: 'g_capdigo',
  createdAt: 0,
  addedBy: 'lime',
  leadNotificationId: 'n2',
  osEventId: 'os1',
};
const MINE: ScheduleEvent = {
  id: 'ev_mine',
  title: '캡스톤 회의',
  startAt: at(12, 3, 14),
  endAt: at(12, 3, 15),
  conversationId: 'g_team',
  createdAt: 0,
};

const onOpenRoom = jest.fn();

async function renderScreen(focusEventId?: string) {
  const view = await render(
    <CalendarScreen
      roomTitle={(id) => (id === 'g_capdigo' ? '캡디고 동창' : null)}
      onOpenRoom={onOpenRoom}
      focusEventId={focusEventId}
    />,
  );
  await act(async () => {});
  return view;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 20, 21) });
  useLanguageStore.setState({ language: 'ko' });
  useScheduleStore.setState({ events: [LIME, MINE], hydrated: true });
  onOpenRoom.mockClear();
  mockRemovePhone.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  useLanguageStore.setState({ language: 'en' });
});

it('오늘을 고른 채 열리고, 일정이 없으면 다가오는 일정을 보여 준다', async () => {
  const view = await renderScreen();
  expect(view.getByTestId('calendar-month-title').props.children).toBe('2026년 12월');
  expect(view.getByTestId('calendar-day-title').props.children).toBe('12월 1일 화요일 · 오늘');
  expect(view.getByTestId('calendar-day-empty')).toBeTruthy();
  expect(view.getByTestId('calendar-upcoming-ev_mine')).toBeTruthy();
  expect(view.getByTestId('calendar-upcoming-ev_lime')).toBeTruthy();
  await view.unmount();
});

it('점 색 — 라임이가 넣은 것은 라임, 직접 넣은 것은 회색', async () => {
  const view = await renderScreen();
  expect(view.getByTestId('calendar-dot-2026-12-05-lime')).toBeTruthy();
  expect(view.getByTestId('calendar-dot-2026-12-03-user')).toBeTruthy();
  await view.unmount();
});

it('날을 누르면 그날 일정 카드 — 누르면 그 방으로', async () => {
  const view = await renderScreen();
  await fireEvent.press(view.getByTestId('calendar-day-2026-12-05'));
  expect(view.getByTestId('calendar-day-title').props.children).toBe('12월 5일 토요일');
  expect(view.getByTestId('calendar-event-lime-ev_lime')).toBeTruthy();
  expect(view.getByText('캡디고 동창 대화방 ›')).toBeTruthy();
  await fireEvent.press(view.getByTestId('calendar-event-ev_lime'));
  expect(onOpenRoom).toHaveBeenCalledWith('g_capdigo');
  await view.unmount();
});

it('알림에서 열면 그 일정의 날을 고른다', async () => {
  const view = await renderScreen('ev_lime');
  expect(view.getByTestId('calendar-day-title').props.children).toBe('12월 5일 토요일');
  await view.unmount();
});

it('다음 달 · 이전 달', async () => {
  const view = await renderScreen();
  await fireEvent.press(view.getByTestId('calendar-next'));
  expect(view.getByTestId('calendar-month-title').props.children).toBe('2027년 1월');
  await fireEvent.press(view.getByTestId('calendar-prev'));
  await fireEvent.press(view.getByTestId('calendar-prev'));
  expect(view.getByTestId('calendar-month-title').props.children).toBe('2026년 11월');
  await view.unmount();
});

it('길게 눌러 지우면 휴대폰 일정도 지운다', async () => {
  const view = await renderScreen('ev_lime');
  await fireEvent(view.getByTestId('calendar-event-ev_lime'), 'longPress');
  expect(view.getByText('휴대폰 캘린더에 넣은 일정도 같이 지워져요.')).toBeTruthy();
  await fireEvent.press(view.getByTestId('calendar-remove-confirm'));
  await act(async () => {});
  expect(useScheduleStore.getState().events.map((e) => e.id)).toEqual(['ev_mine']);
  expect(mockRemovePhone).toHaveBeenCalledWith('os1');
  await view.unmount();
});

it('같은 일정으로 다시 와도(요청이 다르면) 다시 그날로 간다', async () => {
  const props = { roomTitle: () => null, onOpenRoom: () => {} };
  const view = await render(<CalendarScreen {...props} focusEventId="ev_lime" focusRequest="1" />);
  await act(async () => {});
  await fireEvent.press(view.getByTestId('calendar-day-2026-12-03'));
  expect(view.getByTestId('calendar-day-title').props.children).toBe('12월 3일 목요일');
  await view.rerender(<CalendarScreen {...props} focusEventId="ev_lime" focusRequest="2" />);
  expect(view.getByTestId('calendar-day-title').props.children).toBe('12월 5일 토요일');
  await view.unmount();
});

// 탭 바는 화면 위에 떠 있고(≈ 49 + 아래 여백 10) 그 아래 홈 바 인셋까지 깔린다 — 예전 80 은 옛 43 알약
// 기준이라 아이폰 · 안드로이드 3버튼에서 마지막 줄이 바 밑에 깔렸다.
it('내용 끝을 탭 바 + 아래 인셋만큼 비운다', async () => {
  const props = { roomTitle: () => null, onOpenRoom: () => {} };
  const paddingAt = async (bottom: number) => {
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom, left: 0 }}>
        <CalendarScreen {...props} />
      </SafeAreaInsetsContext.Provider>,
    );
    await act(async () => {});
    const style = view.getByTestId('calendar-scroll').props.contentContainerStyle;
    const padding = StyleSheet.flatten(style).paddingBottom as number;
    await view.unmount();
    return padding;
  };
  const flat = await paddingAt(0);
  expect(flat).toBeGreaterThanOrEqual(60);
  expect((await paddingAt(48)) - flat).toBe(48);
});
