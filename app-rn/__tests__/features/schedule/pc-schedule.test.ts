import { applyPcSchedule, scheduleForPc } from '@/features/schedule/pc-schedule';
import { useScheduleStore } from '@/features/schedule/schedule-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('@/features/schedule/schedule-notifications', () => ({
  scheduleEventNotification: jest.fn(async () => 'n1'),
  scheduleLeadNotification: jest.fn(async () => 'n2'),
  cancelScheduleNotification: jest.fn(async () => undefined),
}));
const mockAdd = jest.fn(async () => 'os1');
jest.mock('@/features/schedule/phone-calendar', () => ({
  phoneCalendarAllowed: jest.fn(async () => false),
  addToPhoneCalendar: () => mockAdd(),
  updatePhoneEvent: jest.fn(async () => undefined),
  removeFromPhoneCalendar: jest.fn(async () => undefined),
}));

const HOUR = 3_600_000;
const soon = Date.now() + 5 * HOUR;
const head = { v: 1 as const, type: 'schedule' as const, id: 'a'.repeat(32), ts: 1, room: 'bobby' };
const event = { title: '민재와의 약속', startAt: soon, endAt: soon + HOUR, room: 'bobby' };

it('adds once, moves and removes what my PC asked for', async () => {
  await applyPcSchedule({ ...head, event: { ...event, place: '강남역' } });
  await applyPcSchedule({ ...head, event }); // 같은 봉투가 다시 왔다
  expect(useScheduleStore.getState().events).toMatchObject([
    { title: '민재와의 약속', place: '강남역', conversationId: 'bobby', addedBy: 'lime' },
  ]);
  expect(mockAdd).not.toHaveBeenCalled(); // 캘린더 권한이 없으면 묻지도 넣지도 않는다

  const later = { ...event, startAt: soon + HOUR, endAt: soon + 2 * HOUR };
  await applyPcSchedule({ ...head, was: soon, event: later });
  expect(await scheduleForPc()).toEqual([later]);

  await applyPcSchedule({ ...head, room: 'carol', was: soon + HOUR }); // 다른 방의 같은 시각
  expect(useScheduleStore.getState().events).toHaveLength(1);
  await applyPcSchedule({ ...head, was: soon + HOUR });
  expect(await scheduleForPc()).toEqual([]);
});

it('removes the one my PC named when two start at the same time', async () => {
  const at = { startAt: soon, endAt: soon + HOUR };
  await useScheduleStore.getState().add({ title: '병원 예약', ...at });
  await useScheduleStore.getState().add({ title: '택배 받기', ...at });
  const titles = () => useScheduleStore.getState().events.map((e) => e.title);
  await applyPcSchedule({ ...head, room: undefined, was: soon }); // 어느 것인지 모른다
  expect(titles()).toHaveLength(2);
  await applyPcSchedule({ ...head, room: undefined, was: soon, title: '택배 받기' });
  expect(titles()).toEqual(['병원 예약']);
  // 하나뿐이면 그사이 제목이 바뀌었어도 그 일정이다
  await applyPcSchedule({ ...head, room: undefined, was: soon, title: '병원' });
  expect(titles()).toEqual([]);
});

it('gives my PC only what is still ahead', async () => {
  const past = Date.now() - 5 * HOUR;
  await useScheduleStore.getState().add({ title: '지난 일', startAt: past, endAt: past + HOUR });
  await useScheduleStore.getState().add({ title: '치과', startAt: soon, endAt: soon + HOUR });
  expect(await scheduleForPc()).toEqual([{ title: '치과', startAt: soon, endAt: soon + HOUR }]);
});
