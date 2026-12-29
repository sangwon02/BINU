/**
 * 알림 받기 스위치 (2026-11-09) — 설정 › 알림에서 끄면 알림이 아예 오지 않는다.
 *
 * 고정하는 계약:
 *   - 끄면 모든 방이 꺼진 것으로 친다(`isConversationMuted`) — 배너 · OS 알림 · 받을 때 소리가 이 한 줄을 본다
 *   - 방별로 꺼 둔 목록은 그대로 — 다시 켜면 예전 상태
 *   - 껐다는 사실이 앱을 다시 켜도 남는다(hydrate)
 *   - 잡아 둔 일정 알림을 거두고, 끈 동안 새로 잡지 않고, 다시 켜면 다가올 일정을 다시 잡는다
 *   - 로그아웃(clearAll)하면 다음 계정은 알림을 받는다
 */
const mockStorage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockStorage.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockStorage.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockStorage.delete(k);
  },
}));

let mockNextId = 0;
const mockScheduled: string[] = [];
const mockCancelled: string[] = [];
jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: async () => {},
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  scheduleNotificationAsync: async () => {
    const id = `n${++mockNextId}`;
    mockScheduled.push(id);
    return id;
  },
  cancelScheduledNotificationAsync: async (id: string) => {
    mockCancelled.push(id);
  },
}));

import { setAllNotificationsOff } from '@/features/notifications/all-notifications-switch';
import {
  areAllNotificationsOff,
  isConversationMuted,
  useNotificationMuteStore,
} from '@/features/notifications/notification-mute-store';
import { useScheduleStore } from '@/features/schedule/schedule-store';

const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  mockStorage.clear();
  mockScheduled.length = 0;
  mockCancelled.length = 0;
  useNotificationMuteStore.setState({ muted: {}, allOff: false, hydrated: false });
  await useScheduleStore.getState().clearAll();
  mockCancelled.length = 0;
});

describe('알림 받기 스위치', () => {
  it('끄면 모든 방이 꺼진 것으로 보이고, 켜면 방별 설정이 그대로 돌아온다', async () => {
    useNotificationMuteStore.getState().setMuted('r_1', true);
    await setAllNotificationsOff(true);
    expect(areAllNotificationsOff()).toBe(true);
    expect(isConversationMuted('r_1')).toBe(true);
    expect(isConversationMuted('r_2')).toBe(true);

    await setAllNotificationsOff(false);
    expect(isConversationMuted('r_1')).toBe(true);
    expect(isConversationMuted('r_2')).toBe(false);
  });

  it('껐다는 사실이 앱을 다시 켜도 남는다', async () => {
    await setAllNotificationsOff(true);
    useNotificationMuteStore.setState({ muted: {}, allOff: false, hydrated: false });
    await useNotificationMuteStore.getState().hydrate();
    expect(areAllNotificationsOff()).toBe(true);
  });

  it('로그아웃하면 다음 계정은 알림을 받는다', async () => {
    await setAllNotificationsOff(true);
    await useNotificationMuteStore.getState().clearAll();
    expect(areAllNotificationsOff()).toBe(false);
    useNotificationMuteStore.setState({ hydrated: false });
    await useNotificationMuteStore.getState().hydrate();
    expect(areAllNotificationsOff()).toBe(false);
  });

  it('일정 알림 — 끄면 거두고, 끈 동안은 잡지 않고, 켜면 다가올 일정을 다시 잡는다', async () => {
    const now = Date.now();
    const base = { endAt: now + 4 * HOUR, conversationId: 'r_1' };
    const lime = await useScheduleStore
      .getState()
      .add(
        { ...base, title: '모임', startAt: now + 3 * HOUR, addedBy: 'lime' },
        { lead: { minutes: 60, busPrompt: false } },
      );
    expect(lime.notificationId).toBeDefined();
    expect(lime.leadNotificationId).toBeDefined();

    await setAllNotificationsOff(true);
    expect(mockCancelled).toEqual(
      expect.arrayContaining([lime.notificationId, lime.leadNotificationId]),
    );
    expect(useScheduleStore.getState().events[0]?.notificationId).toBeUndefined();

    // 꺼진 동안 넣은 일정은 알림 없이 들어간다.
    const scheduledBefore = mockScheduled.length;
    const quiet = await useScheduleStore
      .getState()
      .add({ ...base, title: '점심', startAt: now + 2 * HOUR });
    expect(quiet.notificationId).toBeUndefined();
    expect(mockScheduled.length).toBe(scheduledBefore);

    await setAllNotificationsOff(false);
    const events = useScheduleStore.getState().events;
    const resumedLime = events.find((e) => e.id === lime.id);
    const resumedQuiet = events.find((e) => e.id === quiet.id);
    expect(resumedLime?.notificationId).toBeDefined();
    // 약속 전 알림은 라임이가 넣은 일정만 다시 잡는다.
    expect(resumedLime?.leadNotificationId).toBeDefined();
    expect(resumedQuiet?.notificationId).toBeDefined();
    expect(resumedQuiet?.leadNotificationId).toBeUndefined();
  });
});
