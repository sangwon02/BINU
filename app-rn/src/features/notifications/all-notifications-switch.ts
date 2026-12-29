import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useScheduleStore } from '@/features/schedule/schedule-store';

import { useNotificationMuteStore } from './notification-mute-store';

/**
 * 설정 › 알림 › "알림 받기" 스위치 (2026-11-09 · 알림을 아예 끄는 길).
 *
 * 한 스위치가 알림이 나오는 곳을 모두 막는다:
 *   - 채팅 인앱 배너 · OS 알림 · 받을 때 소리 · 위젯 편지 — `isConversationMuted` 가 모든 방을 꺼진 것으로 본다
 *   - 앱이 앞에 있을 때 들어온 알림 — `configureNotificationHandler` 가 띄우지 않는다
 *   - 앱이 꺼져 있을 때 오는 서버 푸시 · 다이내믹 아일랜드 — 토큰을 내린다(`usePushTokenRegistration`)
 *   - 일정 · 약속 전 알림 — 잡아 둔 것을 거두고 새로 잡지 않는다. 다시 켜면 다가올 일정을 다시 잡는다.
 *
 * 방별로 꺼 둔 목록은 그대로 둔다 — 다시 켜면 예전 상태로 돌아온다.
 */
export async function setAllNotificationsOff(off: boolean): Promise<void> {
  // 스위치를 먼저 바꾼다 — 일정 알림 예약(`scheduleEventNotification`)이 이 값을 보고 거른다.
  useNotificationMuteStore.getState().setAllOff(off);
  // 아직 디스크에서 안 읽었으면 읽고 나서 — 안 그러면 거둘 알림을 못 찾는다.
  await useScheduleStore.getState().hydrate();
  const schedule = useScheduleStore.getState();
  if (off) {
    await schedule.suspendReminders();
    return;
  }
  await useAssistantSettingsStore.getState().hydrate();
  const settings = useAssistantSettingsStore.getState();
  await schedule.resumeReminders({
    minutes: settings.leadMinutes,
    busPrompt: settings.busSuggestions,
  });
}
