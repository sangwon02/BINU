import * as Notifications from 'expo-notifications';

import { translate, useLanguageStore, type AppLanguage } from '@/features/i18n/language-store';
import { areAllNotificationsOff } from '@/features/notifications/notification-mute-store';

import { wallClockOf, type WallClock } from './appointment-parser';
import type { ScheduleEvent } from './schedule-model';

/**
 * 일정 시각에 뜨는 로컬 알림. 위젯은 홈 화면을 볼 때만 보이므로 정시 알림은 이것이 맡는다.
 *
 * 채팅 알림과 다른 채널을 쓴다 — 사용자가 "일정 알림" 만 따로 끌 수 있게.
 * 본문은 사용자가 정한 일정 제목뿐이다(메시지 원문이 아니다).
 */

export const SCHEDULE_CHANNEL_ID = 'binu_schedule';

let channelReady: Promise<void> | null = null;
/** 채널 이름을 어느 말로 등록했나 — 언어가 바뀌었으면 다음 예약 때 이름을 다시 쓴다. */
let channelLanguage: AppLanguage | null = null;

function ensureChannel(): Promise<void> {
  const language = useLanguageStore.getState().language;
  if (channelReady && channelLanguage === language) return channelReady;
  channelLanguage = language;
  channelReady = Notifications.setNotificationChannelAsync(SCHEDULE_CHANNEL_ID, {
    name: translate('My Schedule', '내 일정'),
    importance: Notifications.AndroidImportance.HIGH,
    description: translate(
      'Reminders for plans added from chats',
      '대화에서 등록한 약속 시간 알림',
    ),
  })
    .then(() => undefined)
    .catch(() => {
      channelReady = null;
      channelLanguage = null;
    });
  return channelReady;
}

/** 예약한 알림 id. 이미 지난 시각이거나 예약에 실패하면 null(일정 등록 자체는 막지 않는다). */
export async function scheduleEventNotification(event: ScheduleEvent): Promise<string | null> {
  if (event.startAt <= Date.now()) return null;
  // 알림 전체 끄기(2026-11-09) — 잡지 않는다. 다시 켜면 `resumeReminders` 가 다가올 일정을 다시 잡는다.
  if (areAllNotificationsOff()) return null;
  try {
    await ensureChannel();
    return await Notifications.scheduleNotificationAsync({
      content: {
        // 예약하는 순간의 말로 적는다 — 알림은 OS 가 나중에 띄우므로 그때 다시 고를 수 없다.
        title: translate('Masticon', '마스티콘'),
        body: translate(`It's time for ${event.title}!`, `지금 ${event.title} 시간이야!`),
        data: { scheduleId: event.id },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: event.startAt,
        channelId: SCHEDULE_CHANNEL_ID,
      },
    });
  } catch (err) {
    console.warn('[schedule] notification schedule failed', err);
    return null;
  }
}

export async function cancelScheduleNotification(id: string): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(id);
  } catch {
    // 이미 떴거나 없다 — 지울 것이 없다.
  }
}

/**
 * 약속 전 알림 — 라임이가 넣은 일정만(AI 를 켠 적 없는 사용자에게는 새 알림이 생기지 않는다).
 *
 * 제목 "오늘 오후 6:00 캡디고 동창 모임 · 을지로 3가". 본문은 장소가 있고 버스 제안이 켜져 있으면
 * 버스 예약 제안(설계 v1.8 `trigger: reminder`, 모델을 돌리지 않는다), 아니면 "1시간 뒤 약속이 있어요".
 * 누르면 `data.kind === 'lead'` 로 캘린더의 그 일정을 연다.
 */
export const LEAD_NOTIFICATION_KIND = 'lead';

export interface LeadOptions {
  /** 몇 분 전에 알릴까(30 · 60 · 90). */
  minutes: number;
  /** 장소가 있으면 버스 예약을 제안한다. */
  busPrompt: boolean;
}

/** "1시간" · "30분" · "1시간 30분" / "1 hour" · "30 minutes" · "1 hour 30 minutes". */
function leadSpan(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const ko = [h > 0 ? `${h}시간` : '', m > 0 ? `${m}분` : ''].filter(Boolean).join(' ');
  const en = [h > 0 ? `${h} hour${h > 1 ? 's' : ''}` : '', m > 0 ? `${m} minutes` : '']
    .filter(Boolean)
    .join(' ');
  return translate(en, ko);
}

function sameDay(a: WallClock, b: WallClock): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/** 알림이 뜨는 날 기준 "오늘" · "내일" · "12월 5일". */
function leadDay(startAt: number, firesAt: number): string {
  const s = wallClockOf(new Date(startAt));
  const f = wallClockOf(new Date(firesAt));
  if (sameDay(s, f)) return translate('Today', '오늘');
  if (sameDay(s, wallClockOf(new Date(f.year, f.month - 1, f.day + 1)))) {
    return translate('Tomorrow', '내일');
  }
  return translate(`${s.month}/${s.day}`, `${s.month}월 ${s.day}일`);
}

export function leadNotificationContent(
  event: Pick<ScheduleEvent, 'title' | 'startAt' | 'place'>,
  options: LeadOptions,
): { title: string; body: string } {
  const firesAt = event.startAt - options.minutes * 60_000;
  const c = wallClockOf(new Date(event.startAt));
  const h12 = c.hour % 12 === 0 ? 12 : c.hour % 12;
  const mm = String(c.minute).padStart(2, '0');
  const time = translate(
    `${h12}:${mm} ${c.hour < 12 ? 'AM' : 'PM'}`,
    `${c.hour < 12 ? '오전' : '오후'} ${h12}:${mm}`,
  );
  const place = event.place?.trim();
  const title = `${leadDay(event.startAt, firesAt)} ${time} ${event.title}${place ? ` · ${place}` : ''}`;
  const body =
    place && options.busPrompt
      ? translate(
          'Book a self-driving bus to make it on time?',
          '자율주행 버스를 일정에 맞게 예약할까요?',
        )
      : translate(
          `You have a plan in ${leadSpan(options.minutes)}`,
          `${leadSpan(options.minutes)} 뒤 약속이 있어요`,
        );
  return { title, body };
}

/** 약속 전 알림 id. 알릴 시각이 이미 지났거나 예약에 실패하면 null(정시 알림은 따로 있다). */
export async function scheduleLeadNotification(
  event: ScheduleEvent,
  options: LeadOptions,
  now: number = Date.now(),
): Promise<string | null> {
  const firesAt = event.startAt - options.minutes * 60_000;
  if (firesAt <= now) return null;
  if (areAllNotificationsOff()) return null;
  try {
    await ensureChannel();
    return await Notifications.scheduleNotificationAsync({
      content: {
        ...leadNotificationContent(event, options),
        data: { scheduleId: event.id, kind: LEAD_NOTIFICATION_KIND },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: firesAt,
        channelId: SCHEDULE_CHANNEL_ID,
      },
    });
  } catch (err) {
    console.warn('[schedule] lead notification schedule failed', err);
    return null;
  }
}

/** 일정 알림을 눌렀나 — 정시 알림은 `kind` 가 없다. */
export function scheduleNotificationTap(
  data: unknown,
): { scheduleId: string; lead: boolean } | null {
  if (typeof data !== 'object' || data === null) return null;
  const { scheduleId, kind } = data as { scheduleId?: unknown; kind?: unknown };
  if (typeof scheduleId !== 'string' || scheduleId.length === 0) return null;
  return { scheduleId, lead: kind === LEAD_NOTIFICATION_KIND };
}
