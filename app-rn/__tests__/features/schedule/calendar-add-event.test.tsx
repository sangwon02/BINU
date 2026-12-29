/**
 * 캘린더 탭에서 내 일정 직접 넣기 (2026-11-10) — 방 없는 개인 일정의 추가 · 수정 · 지우기와, 방 없는 일정이
 * 저장 · 위젯 · 라임이 겹침 확인에서 깨지지 않는지.
 */
import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { checkConflict } from '@/features/assistant/executor/conflict';
import { useLanguageStore } from '@/features/i18n/language-store';
import { CalendarScreen } from '@/features/schedule/calendar-screen';
import { widgetEvents, type ScheduleEvent } from '@/features/schedule/schedule-model';
import { useScheduleStore } from '@/features/schedule/schedule-store';

let mockStored: string | null = null;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => mockStored,
  setItemAsync: async (_k: string, v: string) => {
    mockStored = v;
  },
  deleteItemAsync: async () => {},
}));
jest.mock('@/features/schedule/schedule-notifications', () => ({
  scheduleEventNotification: async () => 'n_new',
  scheduleLeadNotification: async () => null,
  cancelScheduleNotification: async () => {},
}));
jest.mock('@/features/schedule/phone-calendar', () => ({
  addToPhoneCalendar: async () => null,
  updatePhoneEvent: async () => {},
  removeFromPhoneCalendar: async () => {},
}));
// 시트 움직임은 관심 밖 — 바로 제자리에 있게 한다.
jest.mock('@/components/use-sheet-entrance', () => ({
  useSheetMotion: () => ({
    scrimStyle: {},
    sheetStyle: {},
    onSheetLayout: () => {},
    animateOut: (done?: () => void) => done?.(),
  }),
}));

const at = (m: number, d: number, h: number) => new Date(2026, m - 1, d, h).getTime();

const ROOM: ScheduleEvent = {
  id: 'ev_room',
  title: '캡스톤 회의',
  startAt: at(12, 3, 14),
  endAt: at(12, 3, 15),
  conversationId: 'g_team',
  createdAt: 0,
};
const PERSONAL: ScheduleEvent = {
  id: 'ev_personal',
  title: '헬스',
  startAt: at(12, 3, 19),
  endAt: at(12, 3, 21),
  createdAt: 0,
  addedBy: 'user',
  notificationId: 'n_old',
};

const onOpenRoom = jest.fn();

async function renderScreen() {
  const view = await render(<CalendarScreen roomTitle={() => '팀'} onOpenRoom={onOpenRoom} />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 20, 21) });
  useLanguageStore.setState({ language: 'ko' });
  mockStored = null;
  useScheduleStore.setState({ events: [ROOM, PERSONAL], hydrated: true });
  onOpenRoom.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  useLanguageStore.setState({ language: 'en' });
});

it('"일정 추가" — 고른 날에 방 없는 내 일정을 넣는다(오늘 저녁 6시가 지났으면 다음 정시)', async () => {
  const view = await renderScreen();
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-add'));
  });
  // 버튼과 시트 제목 둘 다 "일정 추가" 다.
  expect(view.getAllByText('일정 추가')).toHaveLength(2);
  // 제목이 빈칸이면 추가할 수 없다.
  expect(view.getByTestId('schedule-sheet-add').props.accessibilityState?.disabled).toBe(true);

  await act(async () => {
    fireEvent.changeText(view.getByTestId('schedule-sheet-title-input'), '  병원  ');
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('schedule-sheet-add'));
  });

  const added = useScheduleStore.getState().events.find((e) => e.title === '병원');
  expect(added).toBeDefined();
  expect(added?.conversationId).toBeUndefined();
  expect(added?.addedBy).toBe('user');
  expect(added?.startAt).toBe(new Date(2026, 11, 1, 21, 0).getTime());
  expect(added?.endAt).toBe(new Date(2026, 11, 1, 22, 0).getTime());
  expect(added?.notificationId).toBe('n_new');
  // 기기에 저장 — 다시 읽어도 방 없는 일정이 살아 있다.
  expect(JSON.parse(mockStored ?? '[]').some((e: ScheduleEvent) => e.title === '병원')).toBe(true);
  expect(view.getByTestId(`calendar-event-mine-${added?.id}`)).toBeTruthy();
});

it('다른 날을 고르고 추가하면 그날 저녁 6시가 기본이다', async () => {
  const view = await renderScreen();
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-day-2026-12-10'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-add'));
  });
  await act(async () => {
    fireEvent.changeText(view.getByTestId('schedule-sheet-title-input'), '여행');
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('schedule-sheet-add'));
  });
  const added = useScheduleStore.getState().events.find((e) => e.title === '여행');
  expect(added?.startAt).toBe(at(12, 10, 18));
});

it('내 일정 카드를 누르면 고치는 시트 — 제목을 바꿔도 id · 길이는 그대로', async () => {
  const view = await renderScreen();
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-day-2026-12-03'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-event-ev_personal'));
  });
  expect(onOpenRoom).not.toHaveBeenCalled();
  expect(view.getByText('일정 수정')).toBeTruthy();

  await act(async () => {
    fireEvent.press(view.getByTestId('schedule-sheet-title'));
  });
  await act(async () => {
    fireEvent.changeText(view.getByTestId('schedule-sheet-title-input'), '헬스 PT');
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('schedule-sheet-add'));
  });

  const edited = useScheduleStore.getState().events.find((e) => e.id === 'ev_personal');
  expect(edited?.title).toBe('헬스 PT');
  expect(edited?.endAt! - edited?.startAt!).toBe(2 * 60 * 60 * 1000);
  expect(edited?.conversationId).toBeUndefined();
});

it('고치는 시트의 "일정 지우기" 는 확인 뒤 지운다', async () => {
  const view = await renderScreen();
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-day-2026-12-03'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-event-ev_personal'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('schedule-sheet-delete'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-remove-confirm'));
  });
  expect(useScheduleStore.getState().events.some((e) => e.id === 'ev_personal')).toBe(false);
});

it('방에서 잡은 일정 카드는 예전처럼 그 방을 연다', async () => {
  const view = await renderScreen();
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-day-2026-12-03'));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('calendar-event-ev_room'));
  });
  expect(onOpenRoom).toHaveBeenCalledWith('g_team');
});

it('저장된 일정에 방 없는 것과 예전 것이 섞여 있어도 둘 다 읽는다', async () => {
  mockStored = JSON.stringify([ROOM, PERSONAL]);
  useScheduleStore.setState({ events: [], hydrated: false });
  await act(async () => {
    await useScheduleStore.getState().hydrate();
  });
  expect(useScheduleStore.getState().events.map((e) => e.id)).toEqual(['ev_room', 'ev_personal']);
});

it('위젯 — 방 없는 일정은 "함께하는 사람" 줄을 비운다', () => {
  const nameOf = jest.fn(() => '팀');
  const rows = widgetEvents([ROOM, PERSONAL], at(12, 1, 12), nameOf);
  expect(rows.find((r) => r.id === 'ev_personal')).not.toHaveProperty('with');
  expect(rows.find((r) => r.id === 'ev_room')?.with).toBe('팀');
  expect(nameOf).toHaveBeenCalledTimes(1);
});

it('라임이 겹침 확인 — 방 없는 일정은 같은 약속이 아니라 겹침으로만 본다', () => {
  const result = checkConflict(
    [{ id: 'p', title: '헬스', startAt: at(12, 3, 19), endAt: at(12, 3, 20) }],
    {
      startAt: at(12, 3, 19),
      endAt: at(12, 3, 20),
      conversationId: 'minjae',
      place: null,
      planKey: null,
    },
  );
  expect(result.sameEvent).toBeNull();
  expect(result.conflicts.map((e) => e.id)).toEqual(['p']);
});
