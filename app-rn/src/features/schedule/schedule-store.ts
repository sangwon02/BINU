import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { addToPhoneCalendar, removeFromPhoneCalendar, updatePhoneEvent } from './phone-calendar';
import {
  cancelScheduleNotification,
  scheduleEventNotification,
  scheduleLeadNotification,
  type LeadOptions,
} from './schedule-notifications';
import type { ScheduleEvent } from './schedule-model';

/**
 * 내 일정 스토어 — 로컬 전용. 서버에 올리지 않는다.
 *
 * `notification-mute-store.ts` 와 같은 SecureStore JSON 단건 persist 패턴이다: 일정 수가 적고
 * 쓰기가 드물다. 제목 · 시각에 사람 이름이 들어가므로 평문 저장소가 아니라 SecureStore 에 둔다.
 *
 * 라임이 카드로 넣을 때는 `options` 로 약속 전 알림(`lead`)과 휴대폰 캘린더(`phoneCalendar`)를 같이
 * 만든다. 직접 넣는 시트는 `options` 없이 불러 예전과 같다(정시 알림만).
 */

const STORAGE_KEY = 'binu.schedule.events';

export type ScheduleInput = Pick<
  ScheduleEvent,
  | 'title'
  | 'startAt'
  | 'endAt'
  | 'conversationId'
  | 'place'
  | 'addedBy'
  | 'planKey'
  | 'sourceMessageId'
>;

export interface ScheduleAddOptions {
  /** 약속 전 알림 — 라임이가 넣은 일정만. */
  lead?: LeadOptions;
  /** 휴대폰 캘린더에도 만든다. */
  phoneCalendar?: boolean;
}

interface ScheduleState {
  events: ScheduleEvent[];
  hydrated: boolean;
  hydrate(): Promise<void>;
  /** 등록 + 그 시각 로컬 알림 예약. 만든 일정을 돌려준다. */
  add(input: ScheduleInput, options?: ScheduleAddOptions): Promise<ScheduleEvent>;
  /**
   * 약속이 바뀌었다(라임이의 ‘변경’ 카드) — 시각 · 장소 · 제목을 고치고 알림을 다시 잡는다.
   * 약속 전 알림은 라임이가 넣은 일정이고 `options.lead` 를 주면 다시 잡는다. 없는 id 면 null.
   */
  update(
    id: string,
    patch: Partial<Pick<ScheduleEvent, 'title' | 'startAt' | 'endAt' | 'place'>>,
    options?: Pick<ScheduleAddOptions, 'lead'>,
  ): Promise<ScheduleEvent | null>;
  remove(id: string): Promise<void>;
  /**
   * 알림 전체 끄기(2026-11-09) — 잡아 둔 정시 · 약속 전 알림을 모두 거둔다(일정 자체는 남는다).
   */
  suspendReminders(): Promise<void>;
  /**
   * 알림을 다시 켰다 — 아직 오지 않은 일정의 알림을 다시 잡는다. 약속 전 알림은 라임이가 넣은 일정만,
   * 지금 설정(`lead`)으로. 이미 잡힌 일정은 건드리지 않는다.
   */
  resumeReminders(lead?: LeadOptions): Promise<void>;
  /** 로그아웃 · 계정 전환 — 알림도 함께 취소한다(휴대폰 캘린더 일정은 사용자 것이라 남긴다). */
  clearAll(): Promise<void>;
}

/** `clearAll` 이전에 시작한 hydrate 가 늦게 끝나 이전 계정 일정을 되살리지 않게 (mute 스토어와 같다). */
let storageGeneration = 0;

async function persist(events: ScheduleEvent[]): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(events));
  } catch {
    // best-effort — 이번 세션의 일정은 메모리에 남는다.
  }
}

const OPTIONAL_STRINGS = [
  'place',
  'notificationId',
  'leadNotificationId',
  'planKey',
  'sourceMessageId',
  'osEventId',
] as const;

/** 옛 일정(새 필드 없음)도 그대로 받는다. 새 필드가 있으면 모양만 본다. */
function isEvent(value: unknown): value is ScheduleEvent {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.startAt === 'number' &&
    typeof v.endAt === 'number' &&
    // 개인 일정(캘린더 탭에서 직접 추가)은 방이 없다. 옛 일정은 늘 있다.
    (v.conversationId === undefined || typeof v.conversationId === 'string') &&
    typeof v.createdAt === 'number' &&
    OPTIONAL_STRINGS.every((k) => v[k] === undefined || typeof v[k] === 'string') &&
    (v.addedBy === undefined || v.addedBy === 'lime' || v.addedBy === 'user')
  );
}

function newId(): string {
  return `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 덮어쓰고 undefined 키는 뺀다 — 저장 JSON 에 빈 키를 남기지 않는다. */
function withDefined<T extends object>(base: T, extra: Record<string, unknown> = {}): T {
  const merged: Record<string, unknown> = { ...base, ...extra };
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as T;
}

/**
 * 일정 바꾸기(넣기 · 고치기 · 지우기)는 한 줄로 — 고치는 사이 지우면 새로 잡은 알림이 남는 일이 없게. 로그아웃
 * (`clearAll`)은 줄을 기다리지 않고 세대를 올린다 — 돌던 작업은 끝에서 세대를 보고 자기가 만든 것을 거둔다.
 */
let mutations: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = mutations.then(work);
  mutations = run.catch(() => undefined);
  return run;
}

async function cancelIds(ids: (string | undefined)[]): Promise<void> {
  await Promise.all(
    ids.filter((n): n is string => n !== undefined).map(cancelScheduleNotification),
  );
}

/** 일정이 만든 것(정시 · 약속 전 알림, 휴대폰 일정)을 거둔다. */
async function discard(e: ScheduleEvent): Promise<void> {
  await Promise.all([
    cancelIds([e.notificationId, e.leadNotificationId]),
    e.osEventId ? removeFromPhoneCalendar(e.osEventId) : null,
  ]);
}

export const useScheduleStore = create<ScheduleState>((set, get) => ({
  events: [],
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      if (generation !== storageGeneration) return;
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      const events = Array.isArray(parsed) ? parsed.filter(isEvent) : [];
      set({ events, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  // 세대는 부른 때 받는다 — 로그아웃 전에 부른 일이 줄을 기다리다 로그아웃 뒤에 돌아도 남지 않게.
  add: (input, options) => {
    const generation = storageGeneration;
    return serial(async () => {
      const event = withDefined<ScheduleEvent>({ ...input, id: newId(), createdAt: Date.now() });
      const [notificationId, leadNotificationId, osEventId] = await Promise.all([
        scheduleEventNotification(event),
        options?.lead ? scheduleLeadNotification(event, options.lead) : Promise.resolve(null),
        options?.phoneCalendar ? addToPhoneCalendar(event) : Promise.resolve(null),
      ]);
      const saved = withDefined(event, {
        notificationId: notificationId ?? undefined,
        leadNotificationId: leadNotificationId ?? undefined,
        osEventId: osEventId ?? undefined,
      });
      // 기다리는 사이 로그아웃했다 — 이 일정은 남기지 않고 만든 알림 · 휴대폰 일정도 거둔다.
      if (generation !== storageGeneration) {
        await discard(saved);
        return saved;
      }
      const next = [...get().events, saved];
      set({ events: next });
      await persist(next);
      return saved;
    });
  },
  update: (id, patch, options) => {
    const generation = storageGeneration;
    return serial(async () => {
      const current = get().events.find((e) => e.id === id);
      if (!current) return null;
      const moved = withDefined(current, patch);
      await Promise.all([
        current.notificationId ? cancelScheduleNotification(current.notificationId) : null,
        current.leadNotificationId ? cancelScheduleNotification(current.leadNotificationId) : null,
      ]);
      // 약속 전 알림은 라임이가 넣은 일정이면 다시 잡는다 — 전에 알릴 시각이 지나 못 잡았어도.
      const [notificationId, leadNotificationId] = await Promise.all([
        scheduleEventNotification(moved),
        current.addedBy === 'lime' && options?.lead
          ? scheduleLeadNotification(moved, options.lead)
          : Promise.resolve(null),
        moved.osEventId ? updatePhoneEvent(moved.osEventId, moved) : null,
      ]);
      const saved = withDefined(moved, {
        notificationId: notificationId ?? undefined,
        leadNotificationId: leadNotificationId ?? undefined,
      });
      if (generation !== storageGeneration) {
        await cancelIds([saved.notificationId, saved.leadNotificationId]);
        return null;
      }
      const next = get().events.map((e) => (e.id === id ? saved : e));
      set({ events: next });
      await persist(next);
      return saved;
    });
  },
  remove: (id) =>
    serial(async () => {
      const target = get().events.find((e) => e.id === id);
      if (target) await discard(target);
      const next = get().events.filter((e) => e.id !== id);
      set({ events: next });
      await persist(next);
    }),
  suspendReminders: () => {
    const generation = storageGeneration;
    return serial(async () => {
      const current = get().events;
      await cancelIds(current.flatMap((e) => [e.notificationId, e.leadNotificationId]));
      if (generation !== storageGeneration) return;
      const next = current.map((e) =>
        e.notificationId || e.leadNotificationId
          ? withDefined(e, { notificationId: undefined, leadNotificationId: undefined })
          : e,
      );
      set({ events: next });
      await persist(next);
    });
  },
  resumeReminders: (lead) => {
    const generation = storageGeneration;
    return serial(async () => {
      const now = Date.now();
      const next = await Promise.all(
        get().events.map(async (e) => {
          if (e.startAt <= now) return e;
          const [notificationId, leadNotificationId] = await Promise.all([
            e.notificationId ? Promise.resolve(e.notificationId) : scheduleEventNotification(e),
            e.leadNotificationId
              ? Promise.resolve(e.leadNotificationId)
              : e.addedBy === 'lime' && lead
                ? scheduleLeadNotification(e, lead, now)
                : Promise.resolve(null),
          ]);
          return withDefined(e, {
            notificationId: notificationId ?? undefined,
            leadNotificationId: leadNotificationId ?? undefined,
          });
        }),
      );
      if (generation !== storageGeneration) {
        await cancelIds(next.flatMap((e) => [e.notificationId, e.leadNotificationId]));
        return;
      }
      set({ events: next });
      await persist(next);
    });
  },
  clearAll: async () => {
    storageGeneration += 1;
    const pending = get().events;
    set({ events: [], hydrated: true });
    // 지우기는 돌던 변경 뒤에, 그러나 지금 바로 줄을 선다 — 먼저 시작한 저장이 지운 뒤에 옛 계정 일정을 다시 쓰지
    // 않게, 그리고 알림을 취소하는 사이 새 계정이 넣은 일정이 이 지우기 뒤에 저장되게.
    const deleting = serial(() => SecureStore.deleteItemAsync(STORAGE_KEY));
    await cancelIds(pending.flatMap((e) => [e.notificationId, e.leadNotificationId]));
    await deleting;
  },
}));
