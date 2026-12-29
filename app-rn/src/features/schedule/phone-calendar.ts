import { Platform } from 'react-native';
// SDK 56 부터 옛 함수(권한 · 캘린더 · 일정)는 'expo-calendar' 에서 부르면 던진다 — 옛 API 는 /legacy 에 있다.
import * as Calendar from 'expo-calendar/legacy';

/**
 * 휴대폰 캘린더 — 라임이 카드의 ‘넣기’ 때 iOS 캘린더 · 안드로이드 기본 캘린더에도 같은 일정을 만든다.
 *
 * - 권한은 처음 넣을 때 묻는다. 거부하면 BINU 일정에만 저장한다(이 함수는 null).
 * - 1차는 쓰기만 한다 — 휴대폰 캘린더의 다른 일정은 읽지 않는다(충돌 확인은 BINU 기록만, 설계 v1.8 1절).
 * - 휴대폰에서 고치거나 지운 것은 따라가지 않는다. BINU 에서 지우면 휴대폰 일정도 지운다(실패는 무시).
 */

export interface PhoneEventInput {
  title: string;
  startAt: number;
  endAt: number;
  place?: string;
}

const LOCAL_CALENDAR_TITLE = 'BINU';

async function hasPermission(): Promise<boolean> {
  try {
    const current = await Calendar.getCalendarPermissionsAsync();
    if (current.granted) return true;
    if (!current.canAskAgain) return false;
    return (await Calendar.requestCalendarPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** 묻지 않고 지금 쓸 수 있나 — PC 에서 온 일정은 권한을 물을 자리가 아니다. */
export async function phoneCalendarAllowed(): Promise<boolean> {
  try {
    return (await Calendar.getCalendarPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** 쓸 캘린더 — iOS 기본, 안드로이드는 쓸 수 있는 기본 계정 캘린더, 없으면 기기 안 ‘BINU’ 캘린더를 만든다. */
async function writableCalendarId(): Promise<string | null> {
  if (Platform.OS === 'ios') return (await Calendar.getDefaultCalendarAsync()).id;
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const writable = calendars.filter((c) => c.allowsModifications);
  const pick =
    writable.find((c) => c.isPrimary) ??
    writable.find((c) => c.accessLevel === Calendar.CalendarAccessLevel.OWNER) ??
    writable.find((c) => c.title === LOCAL_CALENDAR_TITLE);
  if (pick) return pick.id;
  return Calendar.createCalendarAsync({
    title: LOCAL_CALENDAR_TITLE,
    name: LOCAL_CALENDAR_TITLE,
    color: '#D8F859',
    entityType: Calendar.EntityTypes.EVENT,
    source: { isLocalAccount: true, name: LOCAL_CALENDAR_TITLE, type: Calendar.SourceType.LOCAL },
    ownerAccount: 'BINU',
    accessLevel: Calendar.CalendarAccessLevel.OWNER,
  });
}

/** 만든 휴대폰 일정 id. 권한이 없거나 실패하면 null — BINU 일정 저장은 막지 않는다. */
export async function addToPhoneCalendar(event: PhoneEventInput): Promise<string | null> {
  if (!(await hasPermission())) return null;
  try {
    const calendarId = await writableCalendarId();
    if (!calendarId) return null;
    return await Calendar.createEventAsync(calendarId, {
      title: event.title,
      startDate: new Date(event.startAt),
      endDate: new Date(event.endAt),
      ...(event.place ? { location: event.place } : {}),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  } catch (err) {
    console.warn('[schedule] phone calendar add failed', err);
    return null;
  }
}

export async function updatePhoneEvent(osEventId: string, event: PhoneEventInput): Promise<void> {
  try {
    await Calendar.updateEventAsync(osEventId, {
      title: event.title,
      startDate: new Date(event.startAt),
      endDate: new Date(event.endAt),
      location: event.place ?? '',
    });
  } catch {
    // 휴대폰에서 지웠거나 권한을 거뒀다 — BINU 일정은 그대로 둔다.
  }
}

export async function removeFromPhoneCalendar(osEventId: string): Promise<void> {
  try {
    await Calendar.deleteEventAsync(osEventId);
  } catch {
    // 이미 없다.
  }
}
