/** PC 비누와 내 일정 나누기(2026-12-16) — 휴대폰이 기준이다: PC 는 부탁하고, 휴대폰은 바뀔 때마다 전체를 보낸다. */

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import type {
  DeviceEvent,
  DeviceScheduleBody,
} from '@/features/linked-devices/device-message-protocol';

import { phoneCalendarAllowed } from './phone-calendar';
import { upcomingEvents } from './schedule-model';
import { useScheduleStore } from './schedule-store';

// shortcut: 가까운 일정 100개까지만 PC 로(봉투 하나에 싣는다), 더 많이 쓰면 나눠 보낸다.
const MAX_EVENTS = 100;

export async function scheduleForPc(now = Date.now()): Promise<DeviceEvent[]> {
  await useScheduleStore.getState().hydrate();
  return upcomingEvents(useScheduleStore.getState().events, now)
    .slice(0, MAX_EVENTS)
    .map(({ title, startAt, endAt, place, conversationId }) => ({
      title,
      startAt,
      endAt,
      ...(place && { place }),
      ...(conversationId !== undefined && { room: conversationId }),
    }));
}

export async function applyPcSchedule(body: DeviceScheduleBody): Promise<void> {
  const { room, was, event } = body;
  const store = useScheduleStore.getState();
  await Promise.all([store.hydrate(), useAssistantSettingsStore.getState().hydrate()]);
  const at = (startAt: number) =>
    useScheduleStore
      .getState()
      .events.filter((e) => e.conversationId === room && e.startAt === startAt);
  // 같은 시각에 둘이면 제목까지 같은 것만 — 모르면 건드리지 않는다.
  const same = was === undefined ? [] : at(was);
  const old = same.find((e) => e.title === body.title) ?? (same.length === 1 ? same[0] : undefined);
  if (event === undefined) {
    if (old) await store.remove(old.id);
    return;
  }
  const { title, startAt, endAt, place } = event;
  const { leadMinutes, busSuggestions, phoneCalendar } = useAssistantSettingsStore.getState();
  const lead = { minutes: leadMinutes, busPrompt: busSuggestions };
  if (old) {
    await store.update(old.id, { title, startAt, endAt, place }, { lead });
    return;
  }
  // 이미 있다 — 휴대폰 라임이로도 넣었거나 같은 봉투가 다시 왔다.
  if (at(startAt).length > 0) return;
  await store.add(
    { title, startAt, endAt, conversationId: room, addedBy: 'lime', ...(place && { place }) },
    // 권한을 아직 안 준 휴대폰에서 난데없이 묻지 않는다.
    { lead, phoneCalendar: phoneCalendar && (await phoneCalendarAllowed()) },
  );
}
