import { assistantService } from '@/features/assistant/assistant-service';

import { openCalendarTab } from './open-calendar-tab';
import { scheduleNotificationTap } from './schedule-notifications';
import { useScheduleStore } from './schedule-store';

/**
 * 일정 알림을 눌렀다 — 캘린더 탭의 그 일정 날을 연다. 약속 전 알림이면 설계 v1.8 `reminder` 출력을 버스
 * 열기(`bus-action`)에 넘긴다 — 1차는 기기 안 기록만 남는다.
 *
 * 앱이 이 알림으로 켜졌으면 일정 기록을 아직 안 읽었을 수 있어 먼저 읽는다. 일반 알림이 아니면 false.
 * 방을 보다가 눌러도 탭 셸이 두 겹 쌓이지 않게 `openCalendarTab` 으로 간다.
 */
export function handleScheduleNotificationTap(data: unknown): boolean {
  const tap = scheduleNotificationTap(data);
  if (!tap) return false;
  void (async () => {
    const store = useScheduleStore.getState();
    await store.hydrate();
    const event = useScheduleStore.getState().events.find((e) => e.id === tap.scheduleId);
    if (tap.lead && event) {
      await assistantService.openBusFromReminder(event).catch(() => null);
    }
    openCalendarTab({ event: tap.scheduleId });
  })();
  return true;
}
