/**
 * 내 일정 — 대화에서 찾은 약속을 사용자가 "캘린더에 등록" 한 것.
 *
 * ## 무엇을 담나
 *
 * 사용자가 확인한 **제목**과 **시각**, 그리고 어느 방에서 왔는지(그 방으로 돌아가기 위해)뿐이다.
 * 메시지 원문은 담지 않는다 — 일정 제목은 위젯 · 알림에 나가므로, 사용자가 직접 본 글만
 * 나가게 한다(기본값은 "민지랑 약속" 처럼 보낸 사람 이름으로 만든다).
 *
 * 비밀채팅에서는 등록할 수 없다(칩을 일반 스레드에만 단다).
 */

import { translate } from '@/features/i18n/language-store';

export interface ScheduleEvent {
  id: string;
  title: string;
  /** epoch ms (기기 시간대 기준으로 만든 값). */
  startAt: number;
  /** 끝 시각. 대화에는 보통 시작만 나오므로 기본 한 시간 뒤다([DEFAULT_DURATION_MS]). */
  endAt: number;
  /** 장소 — 대화에서 읽었거나 사용자가 적었으면. */
  place?: string;
  /**
   * 등록한 대화 — 일반 1:1 은 상대 username, 단톡은 `g_…`. 캘린더 탭에서 직접 넣은 개인 일정은
   * 없다(2026-11-10) — 방 이동 · 방 이름 · 같은 약속 판정은 방이 있을 때만 한다.
   */
  conversationId?: string;
  createdAt: number;
  /** 이 일정으로 예약한 로컬 알림 id — 지울 때 같이 취소한다. */
  notificationId?: string;
  /** 약속 전 알림(30 · 60 · 90분 전) id — 버스 예약 제안을 싣는다. */
  leadNotificationId?: string;
  /** 누가 넣었나 — 캘린더 탭의 점 색(라임 = 라임이). 예전 일정은 없다. */
  addedBy?: 'lime' | 'user';
  /** 라임이가 넣은 일정의 약속 키(`${방}:${약속 번호}`) — 같은 약속을 다시 제안하지 않고, 변경을 알아본다. */
  planKey?: string;
  /** 약속이 정해진 메시지(앱 메시지 id). */
  sourceMessageId?: string;
  /** 휴대폰 캘린더에 만든 일정 id — 지울 때 같이 지운다. */
  osEventId?: string;
}

/** 대화에서 시작 시각만 읽혔을 때 잡는 길이. */
export const DEFAULT_DURATION_MS = 60 * 60 * 1000;

/** 지난 일정을 목록 · 위젯에서 얼마나 더 보여 주나 — 약속 시간이 막 지났을 때 "지금이야" 를 위해. */
export const SCHEDULE_GRACE_MS = 30 * 60 * 1000;

/** 위젯에 넘기는 다가올 일정 수. */
export const WIDGET_EVENT_LIMIT = 5;

/** 위젯에 넘기는 범위 — 일주일 안. */
export const WIDGET_EVENT_HORIZON_MS = 7 * 24 * 60 * 60 * 1000;

/** 아직 안 끝난 일정, 가까운 순. */
export function upcomingEvents(events: ScheduleEvent[], now: number): ScheduleEvent[] {
  return events
    .filter((e) => Math.max(e.endAt, e.startAt + SCHEDULE_GRACE_MS) > now)
    .sort((a, b) => a.startAt - b.startAt);
}

/** 같은 방 · 같은 시각이면 같은 약속이다 — 칩이 "등록됨" 으로 바뀐다. */
export function isRegistered(
  events: ScheduleEvent[],
  conversationId: string,
  startAt: number,
): boolean {
  return events.some((e) => e.conversationId === conversationId && e.startAt === startAt);
}

/**
 * 기본 제목 — 목업 "김민지와의 약속" / 받침 있으면 "지훈과의 약속". 영어로 쓰는 중이면
 * "Appointment with Tom". 제목은 만든 순간의 말로 저장된다(사용자가 고칠 수 있는 입력값이다).
 */
export function defaultEventTitle(peerName: string): string {
  const name = peerName.trim();
  if (!name) return translate('Appointment', '약속');
  return translate(`Appointment with ${name}`, `${name}${hasBatchim(name) ? '과' : '와'}의 약속`);
}

/**
 * 마지막 글자에 받침이 있나 — 조사(과/와 · 이/가 · 이랑/랑) 고르기. 한글이 아니면(영문 · 숫자) 받침 없음으로
 * 본다. `ㄹ` 받침 여부도 따로 준다(‘으로/로’ 는 ㄹ 받침 뒤에 ‘로’).
 */
export function hasBatchim(word: string): boolean {
  const last = word.trim().charCodeAt(word.trim().length - 1);
  return last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 !== 0;
}

export function endsWithRieul(word: string): boolean {
  const last = word.trim().charCodeAt(word.trim().length - 1);
  return last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 === 8;
}

/** [startAt, endAt) 가 겹치는 이미 등록한 일정 — 보내기 전 경고("Your schedules overlap!"). */
export function overlappingEvent(
  events: ScheduleEvent[],
  startAt: number,
  endAt: number = startAt + DEFAULT_DURATION_MS,
): ScheduleEvent | null {
  const hit = events
    .filter((e) => e.startAt < endAt && startAt < e.endAt)
    .sort((a, b) => a.startAt - b.startAt);
  return hit[0] ?? null;
}

/** 위젯 `sync` 의 `events` — 일주일 안 · 최대 5개 · 제목 · 시각 · 장소만. */
export function widgetEvents(
  events: ScheduleEvent[],
  now: number,
  /** 일정을 등록한 대화의 이름(1:1 상대 · 단톡 이름) — 위젯의 "함께하는 사람" 줄. 모르면 undefined. */
  nameOf: (conversationId: string) => string | undefined = () => undefined,
): { id: string; title: string; startAt: number; endAt: number; place?: string; with?: string }[] {
  return upcomingEvents(events, now)
    .filter((e) => e.startAt - now < WIDGET_EVENT_HORIZON_MS)
    .slice(0, WIDGET_EVENT_LIMIT)
    .map(({ id, title, startAt, endAt, place, conversationId }) => {
      // 개인 일정(방 없음)은 "함께하는 사람" 줄을 비운다.
      const withName = conversationId === undefined ? undefined : nameOf(conversationId);
      return {
        id,
        title,
        startAt,
        endAt,
        ...(place !== undefined && { place }),
        ...(withName !== undefined && withName !== '' && { with: withName }),
      };
    });
}
