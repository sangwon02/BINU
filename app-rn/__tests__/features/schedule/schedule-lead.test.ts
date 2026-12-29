/**
 * 7단계 — 일정 기록(새 필드 · 옛 일정) · 약속 전 알림 · 휴대폰 캘린더 · 알림 탭.
 */
import { Platform } from 'react-native';

import { useLanguageStore } from '@/features/i18n/language-store';
import { addToPhoneCalendar } from '@/features/schedule/phone-calendar';
import { handleScheduleNotificationTap } from '@/features/schedule/schedule-notification-tap';
import {
  leadNotificationContent,
  scheduleLeadNotification,
  scheduleNotificationTap,
} from '@/features/schedule/schedule-notifications';
import { useScheduleStore } from '@/features/schedule/schedule-store';

const mockStorage = new Map<string, string>();
let mockHoldPersist: Promise<void> | null = null;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockStorage.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    // 저장을 잠시 붙잡아 로그아웃과 겹치게 하는 테스트용.
    if (mockHoldPersist) await mockHoldPersist;
    mockStorage.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockStorage.delete(k);
  },
}));

let mockNextId = 0;
const mockScheduled: {
  id: string;
  content: { title: string; body: string; data: unknown };
  date: number;
}[] = [];
const mockCancelled: string[] = [];
jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: async () => {},
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  scheduleNotificationAsync: async (req: {
    content: { title: string; body: string; data: unknown };
    trigger: { date: number };
  }) => {
    const id = `n${++mockNextId}`;
    mockScheduled.push({ id, content: req.content, date: req.trigger.date });
    return id;
  },
  cancelScheduledNotificationAsync: async (id: string) => {
    mockCancelled.push(id);
  },
}));

const mockCalendar = {
  granted: true,
  canAskAgain: true,
  calendars: [] as {
    id: string;
    title: string;
    allowsModifications: boolean;
    isPrimary?: boolean;
    accessLevel?: string;
  }[],
  created: [] as { calendarId: string; details: Record<string, unknown> }[],
  updated: [] as { id: string; details: Record<string, unknown> }[],
  deleted: [] as string[],
  newCalendars: 0,
};
jest.mock('expo-calendar/legacy', () => ({
  EntityTypes: { EVENT: 'event' },
  CalendarAccessLevel: { OWNER: 'owner' },
  SourceType: { LOCAL: 'local' },
  getCalendarPermissionsAsync: async () => ({
    granted: mockCalendar.granted,
    canAskAgain: mockCalendar.canAskAgain,
  }),
  requestCalendarPermissionsAsync: async () => ({ granted: mockCalendar.granted }),
  getDefaultCalendarAsync: async () => ({ id: 'ios-default' }),
  getCalendarsAsync: async () => mockCalendar.calendars,
  createCalendarAsync: async () => {
    mockCalendar.newCalendars += 1;
    return 'local-binu';
  },
  createEventAsync: async (calendarId: string, details: Record<string, unknown>) => {
    mockCalendar.created.push({ calendarId, details });
    return `os${mockCalendar.created.length}`;
  },
  updateEventAsync: async (id: string, details: Record<string, unknown>) => {
    mockCalendar.updated.push({ id, details });
  },
  deleteEventAsync: async (id: string) => {
    mockCalendar.deleted.push(id);
  },
}));

// 탭 셸 규칙(navigate / dismissTo)은 `open-calendar-tab.test.ts` 가 본다 — 여기서는 무엇을 여는지만.
const mockOpenCalendarTab = jest.fn();
jest.mock('@/features/schedule/open-calendar-tab', () => ({
  openCalendarTab: (...a: unknown[]) => mockOpenCalendarTab(...a),
}));

const mockOpenBus = jest.fn(async () => null);
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: { openBusFromReminder: (...a: unknown[]) => mockOpenBus(...(a as [])) },
}));

const STORAGE_KEY = 'binu.schedule.events';
const DEC5_18 = new Date(2026, 11, 5, 18, 0).getTime();
const HOUR = 3_600_000;

function setPlatform(os: 'ios' | 'android') {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(async () => {
  // 앞 테스트 일정의 알림 취소가 이번 기록에 섞이지 않게 먼저 비운다.
  await useScheduleStore.getState().clearAll();
  useScheduleStore.setState({ hydrated: false });
  mockStorage.clear();
  mockScheduled.length = 0;
  mockCancelled.length = 0;
  mockNextId = 0;
  Object.assign(mockCalendar, {
    granted: true,
    canAskAgain: true,
    calendars: [],
    created: [],
    updated: [],
    deleted: [],
    newCalendars: 0,
  });
  mockOpenCalendarTab.mockClear();
  mockOpenBus.mockClear();
  setPlatform('ios');
  useLanguageStore.setState({ language: 'ko' });
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 9, 0) });
});

afterEach(() => {
  jest.useRealTimers();
  useLanguageStore.setState({ language: 'en' });
});

describe('일정 기록', () => {
  it('옛 일정(새 필드 없음)을 그대로 읽고, 모양이 틀린 새 필드는 버린다', async () => {
    const old = {
      id: 'ev_old',
      title: '민지와의 약속',
      startAt: DEC5_18,
      endAt: DEC5_18 + HOUR,
      conversationId: 'minji',
      createdAt: 1,
      notificationId: 'n0',
    };
    const bad = { ...old, id: 'ev_bad', addedBy: 'robot' };
    const lime = { ...old, id: 'ev_lime', addedBy: 'lime', planKey: 'minji:p1', osEventId: 'os9' };
    mockStorage.set(STORAGE_KEY, JSON.stringify([old, bad, lime]));
    await useScheduleStore.getState().hydrate();
    expect(useScheduleStore.getState().events.map((e) => e.id)).toEqual(['ev_old', 'ev_lime']);
  });

  it('직접 넣기(옵션 없음)는 예전처럼 정시 알림만 — 약속 전 알림 · 휴대폰 캘린더 없음', async () => {
    const saved = await useScheduleStore.getState().add({
      title: '회의',
      startAt: DEC5_18,
      endAt: DEC5_18 + HOUR,
      conversationId: 'g_team',
      place: undefined,
    });
    expect(saved.notificationId).toBe('n1');
    expect(saved.leadNotificationId).toBeUndefined();
    expect(saved.osEventId).toBeUndefined();
    expect(Object.keys(saved)).not.toContain('place');
    expect(mockCalendar.created).toHaveLength(0);
  });

  it('라임이로 넣기 — 약속 전 알림 · 휴대폰 캘린더 · 출처 필드를 같이 저장한다', async () => {
    const saved = await useScheduleStore.getState().add(
      {
        title: '캡디고 동창 모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_capdigo',
        place: '을지로 3가',
        addedBy: 'lime',
        planKey: 'g_capdigo:p1',
        sourceMessageId: 'm42',
      },
      { lead: { minutes: 60, busPrompt: true }, phoneCalendar: true },
    );
    expect(saved).toMatchObject({
      addedBy: 'lime',
      planKey: 'g_capdigo:p1',
      sourceMessageId: 'm42',
      osEventId: 'os1',
    });
    const lead = mockScheduled.find((n) => n.id === saved.leadNotificationId);
    expect(lead?.date).toBe(DEC5_18 - HOUR);
    expect(lead?.content).toEqual({
      title: '오늘 오후 6:00 캡디고 동창 모임 · 을지로 3가',
      body: '자율주행 버스를 일정에 맞게 예약할까요?',
      data: { scheduleId: saved.id, kind: 'lead' },
    });
    expect(mockCalendar.created[0]).toMatchObject({
      calendarId: 'ios-default',
      details: { title: '캡디고 동창 모임', location: '을지로 3가' },
    });
    const persisted = JSON.parse(mockStorage.get(STORAGE_KEY) ?? '[]');
    expect(persisted[0].leadNotificationId).toBe(saved.leadNotificationId);
  });

  it('바꾸기 — 두 알림을 다시 잡고 휴대폰 일정도 고친다', async () => {
    const saved = await useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_c',
        place: '을지로 3가',
        addedBy: 'lime',
      },
      { lead: { minutes: 60, busPrompt: true }, phoneCalendar: true },
    );
    const moved = await useScheduleStore.getState().update(
      saved.id,
      { startAt: DEC5_18 + HOUR, endAt: DEC5_18 + 2 * HOUR },
      {
        lead: { minutes: 30, busPrompt: true },
      },
    );
    expect(mockCancelled).toEqual(
      expect.arrayContaining([saved.notificationId, saved.leadNotificationId]),
    );
    expect(moved?.startAt).toBe(DEC5_18 + HOUR);
    const lead = mockScheduled.find((n) => n.id === moved?.leadNotificationId);
    expect(lead?.date).toBe(DEC5_18 + HOUR - 30 * 60_000);
    expect(mockCalendar.updated[0].id).toBe('os1');
    expect(await useScheduleStore.getState().update('nope', { title: 'x' })).toBeNull();
  });

  it('지우기 — 정시 · 약속 전 알림을 취소하고 휴대폰 일정도 지운다', async () => {
    const saved = await useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_c',
        place: '역',
      },
      { lead: { minutes: 60, busPrompt: false }, phoneCalendar: true },
    );
    await useScheduleStore.getState().remove(saved.id);
    expect(mockCancelled.sort()).toEqual([saved.notificationId, saved.leadNotificationId].sort());
    expect(mockCalendar.deleted).toEqual(['os1']);
    expect(useScheduleStore.getState().events).toHaveLength(0);
  });

  it('로그아웃 — 약속 전 알림도 취소한다(휴대폰 캘린더는 남긴다)', async () => {
    const saved = await useScheduleStore
      .getState()
      .add(
        { title: '모임', startAt: DEC5_18, endAt: DEC5_18 + HOUR, conversationId: 'g_c' },
        { lead: { minutes: 60, busPrompt: false }, phoneCalendar: true },
      );
    await useScheduleStore.getState().clearAll();
    expect(mockCancelled).toEqual(
      expect.arrayContaining([saved.notificationId, saved.leadNotificationId]),
    );
    expect(mockCalendar.deleted).toHaveLength(0);
  });
});

describe('약속 전 알림 문구', () => {
  const event = { title: '캡디고 동창 모임', startAt: DEC5_18, place: '을지로 3가' };

  it('장소가 없거나 버스 제안을 껐으면 “N 뒤 약속이 있어요”', () => {
    expect(
      leadNotificationContent({ ...event, place: undefined }, { minutes: 60, busPrompt: true }),
    ).toEqual({ title: '오늘 오후 6:00 캡디고 동창 모임', body: '1시간 뒤 약속이 있어요' });
    expect(leadNotificationContent(event, { minutes: 30, busPrompt: false }).body).toBe(
      '30분 뒤 약속이 있어요',
    );
    expect(leadNotificationContent(event, { minutes: 90, busPrompt: false }).body).toBe(
      '1시간 30분 뒤 약속이 있어요',
    );
  });

  it('알림이 전날 뜨면 “내일”, 영어 문구', () => {
    const early = new Date(2026, 11, 6, 0, 30).getTime();
    expect(
      leadNotificationContent({ ...event, startAt: early }, { minutes: 60, busPrompt: true }).title,
    ).toBe('내일 오전 12:30 캡디고 동창 모임 · 을지로 3가');
    useLanguageStore.setState({ language: 'en' });
    expect(leadNotificationContent(event, { minutes: 90, busPrompt: false })).toEqual({
      title: 'Today 6:00 PM 캡디고 동창 모임 · 을지로 3가',
      body: 'You have a plan in 1 hour 30 minutes',
    });
  });

  it('알릴 시각이 지났으면 예약하지 않는다', async () => {
    const soon = Date.now() + 20 * 60_000;
    const id = await scheduleLeadNotification(
      { id: 'e', title: 't', startAt: soon, endAt: soon + HOUR, conversationId: 'c', createdAt: 0 },
      { minutes: 30, busPrompt: true },
    );
    expect(id).toBeNull();
    expect(mockScheduled).toHaveLength(0);
  });
});

describe('휴대폰 캘린더', () => {
  const input = { title: 't', startAt: DEC5_18, endAt: DEC5_18 + HOUR };

  it('권한을 거부하면 만들지 않고 null', async () => {
    mockCalendar.granted = false;
    expect(await addToPhoneCalendar(input)).toBeNull();
    expect(mockCalendar.created).toHaveLength(0);
  });

  it('안드로이드 — 쓸 수 있는 기본 계정 캘린더를 고른다', async () => {
    setPlatform('android');
    mockCalendar.calendars = [
      { id: 'ro', title: 'Holidays', allowsModifications: false, isPrimary: true },
      { id: 'mine', title: 'me@gmail.com', allowsModifications: true, isPrimary: true },
    ];
    expect(await addToPhoneCalendar(input)).toBe('os1');
    expect(mockCalendar.created[0].calendarId).toBe('mine');
  });

  it('안드로이드 — 쓸 캘린더가 없으면 기기 안 BINU 캘린더를 만든다', async () => {
    setPlatform('android');
    mockCalendar.calendars = [{ id: 'ro', title: 'Holidays', allowsModifications: false }];
    expect(await addToPhoneCalendar(input)).toBe('os1');
    expect(mockCalendar.newCalendars).toBe(1);
    expect(mockCalendar.created[0].calendarId).toBe('local-binu');
  });
});

describe('일정 알림 탭', () => {
  it('data 를 읽는다 — 정시 알림은 lead 가 아니다', () => {
    expect(scheduleNotificationTap({ scheduleId: 'ev1', kind: 'lead' })).toEqual({
      scheduleId: 'ev1',
      lead: true,
    });
    expect(scheduleNotificationTap({ scheduleId: 'ev1' })).toEqual({
      scheduleId: 'ev1',
      lead: false,
    });
    expect(scheduleNotificationTap({ conversationId: 'bob' })).toBeNull();
    expect(handleScheduleNotificationTap({ conversationId: 'bob' })).toBe(false);
  });

  it('약속 전 알림 → reminder 기록 + 캘린더 탭의 그 일정', async () => {
    const saved = await useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_c',
        place: '역',
      },
      { lead: { minutes: 60, busPrompt: true } },
    );
    expect(handleScheduleNotificationTap({ scheduleId: saved.id, kind: 'lead' })).toBe(true);
    await flush();
    expect(mockOpenBus).toHaveBeenCalledWith(expect.objectContaining({ id: saved.id }));
    expect(mockOpenCalendarTab).toHaveBeenCalledWith({ event: saved.id });
  });

  it('정시 알림 → 기록 없이 캘린더만', async () => {
    expect(handleScheduleNotificationTap({ scheduleId: 'ev_x' })).toBe(true);
    await flush();
    expect(mockOpenBus).not.toHaveBeenCalled();
    expect(mockOpenCalendarTab).toHaveBeenCalledTimes(1);
    expect(mockOpenCalendarTab).toHaveBeenCalledWith({ event: 'ev_x' });
  });
});

describe('codex 리뷰(2026-10-30, 7단계) — 경합', () => {
  it('넣는 사이 로그아웃하면 그 일정을 남기지 않고 만든 알림 · 휴대폰 일정도 거둔다', async () => {
    const adding = useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_c',
        place: '역',
      },
      { lead: { minutes: 60, busPrompt: true }, phoneCalendar: true },
    );
    await useScheduleStore.getState().clearAll();
    const ghost = await adding;
    expect(useScheduleStore.getState().events).toEqual([]);
    expect(mockStorage.has(STORAGE_KEY)).toBe(false);
    expect(mockCancelled).toEqual(
      expect.arrayContaining([ghost.notificationId, ghost.leadNotificationId]),
    );
    expect(mockCalendar.deleted).toEqual([ghost.osEventId]);
  });

  it('고치는 중에 지워도 새로 잡은 알림이 남지 않는다', async () => {
    const saved = await useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: DEC5_18,
        endAt: DEC5_18 + HOUR,
        conversationId: 'g_c',
        addedBy: 'lime',
      },
      { lead: { minutes: 60, busPrompt: false } },
    );
    await Promise.all([
      useScheduleStore
        .getState()
        .update(saved.id, { startAt: DEC5_18 + HOUR }, { lead: { minutes: 60, busPrompt: false } }),
      useScheduleStore.getState().remove(saved.id),
    ]);
    const live = mockScheduled.map((n) => n.id).filter((id) => !mockCancelled.includes(id));
    expect(live).toEqual([]);
    expect(useScheduleStore.getState().events).toEqual([]);
  });

  it('못 잡았던 약속 전 알림도 옮기면 다시 잡는다(라임이 일정)', async () => {
    const soon = Date.now() + 30 * 60_000;
    const saved = await useScheduleStore.getState().add(
      {
        title: '모임',
        startAt: soon,
        endAt: soon + HOUR,
        conversationId: 'g_c',
        addedBy: 'lime',
      },
      { lead: { minutes: 60, busPrompt: false } },
    );
    expect(saved.leadNotificationId).toBeUndefined();
    const moved = await useScheduleStore.getState().update(
      saved.id,
      { startAt: DEC5_18, endAt: DEC5_18 + HOUR },
      {
        lead: { minutes: 60, busPrompt: false },
      },
    );
    expect(moved?.leadNotificationId).toBeDefined();
  });
});

describe('codex 재검증(2026-10-30) — 로그아웃과 늦은 저장', () => {
  it('저장이 끝나기 전에 로그아웃하면 저장소는 결국 비어 있다', async () => {
    let release: () => void = () => undefined;
    mockHoldPersist = new Promise((r) => (release = r));
    const adding = useScheduleStore.getState().add({
      title: '모임',
      startAt: DEC5_18,
      endAt: DEC5_18 + HOUR,
      conversationId: 'g_c',
    });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const clearing = useScheduleStore.getState().clearAll();
    mockHoldPersist = null;
    release();
    await adding;
    await clearing;
    expect(mockStorage.has(STORAGE_KEY)).toBe(false);
    expect(useScheduleStore.getState().events).toEqual([]);
  });
});

it('로그아웃 정리 중에 새 계정이 넣은 일정은 저장소 지우기에 휩쓸리지 않는다', async () => {
  const clearing = useScheduleStore.getState().clearAll();
  const adding = useScheduleStore.getState().add({
    title: '새 계정 약속',
    startAt: DEC5_18,
    endAt: DEC5_18 + HOUR,
    conversationId: 'g_new',
  });
  await clearing;
  const saved = await adding;
  expect(useScheduleStore.getState().events.map((e) => e.id)).toEqual([saved.id]);
  expect(JSON.parse(mockStorage.get(STORAGE_KEY) ?? '[]')).toHaveLength(1);
});
