import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 라임이 설정 — 기기 안에만(SecureStore JSON 단건, `schedule-store` 와 같은 패턴). 서버에 올리지 않는다.
 *
 * - `aiRooms`: AI 를 켠 방(채팅 목록 행 키 `rowKey`). 기본은 꺼짐 — 헤더의 AI 버튼으로 방마다 켠다.
 * - `aiRoomsSeen`: 한 번이라도 AI 를 켰던 방 — 끈 뒤에도 메시지를 지우면 남은 기억에서 지운다.
 * - `visibility`: AI 를 켠 방 안에서 라임이를 항상 보일지(기본) · 알릴 것이 있을 때만 보일지.
 * - `calendarSuggestions` · `busSuggestions`: 제안 자체를 끄는 스위치(라임이를 숨기는 것과 별개).
 * - `phoneCalendar`: 넣기 때 휴대폰 캘린더에도 만든다.
 * - `leadMinutes`: 약속 전 알림 시점(30 · 60 · 90분).
 * - `introSeen`: AI 를 처음 켤 때 안내 시트를 봤다.
 * - `modelOfferAnswered`: 라임이의 새 모델 제안에 답한 표(`modelOfferKey` — 매니페스트면 `id@seq`, 아니면 모델 id) —
 *   다음에 모델이 바뀌거나 새 seq 로 다시 내보내면 다시 한 번 묻는다.
 */

export type CompanionVisibility = 'always' | 'alerts';
export const LEAD_MINUTE_CHOICES = [30, 60, 90] as const;
export type LeadMinutes = (typeof LEAD_MINUTE_CHOICES)[number];

export interface AssistantSettings {
  aiRooms: Record<string, true>;
  aiRoomsSeen: Record<string, true>;
  visibility: CompanionVisibility;
  calendarSuggestions: boolean;
  busSuggestions: boolean;
  phoneCalendar: boolean;
  leadMinutes: LeadMinutes;
  introSeen: boolean;
  modelOfferAnswered: string | null;
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  aiRooms: {},
  aiRoomsSeen: {},
  visibility: 'always',
  calendarSuggestions: true,
  busSuggestions: true,
  phoneCalendar: true,
  leadMinutes: 60,
  introSeen: false,
  modelOfferAnswered: null,
};

const STORAGE_KEY = 'binu.assistant.settings';

interface SettingsState extends AssistantSettings {
  hydrated: boolean;
  hydrate(): Promise<void>;
  setRoomAi(rowKey: string, on: boolean): Promise<void>;
  update(patch: Partial<Omit<AssistantSettings, 'aiRooms' | 'aiRoomsSeen'>>): Promise<void>;
  /** 방 나가기 · 삭제 — 켬 · 켰던 방 표시를 함께 뺀다(같은 id 로 다시 만든 방이 물려받지 않게). */
  /** 지운 키가 있었으면 true — 그 방은 라임이가 기억을 쌓았을 수 있다. */
  forgetRoomAi(rowKeys: readonly string[]): Promise<boolean>;
  /** 전체 삭제 · 계정 전환(라임이 DB 와 같이). */
  clearAll(): Promise<void>;
}

/** `clearAll` 이전에 시작한 hydrate 가 늦게 끝나 이전 계정 설정을 되살리지 않게. */
let storageGeneration = 0;
/** 도는 중인 hydrate — 겹쳐 부르면 같은 것을 기다린다(늦게 끝난 읽기가 그 사이 바꾼 값을 덮지 않게). */
let hydrating: Promise<void> | null = null;

function pick(state: AssistantSettings): AssistantSettings {
  const {
    aiRooms,
    aiRoomsSeen,
    visibility,
    calendarSuggestions,
    busSuggestions,
    phoneCalendar,
    leadMinutes,
    introSeen,
    modelOfferAnswered,
  } = state;
  return {
    aiRooms,
    aiRoomsSeen,
    visibility,
    calendarSuggestions,
    busSuggestions,
    phoneCalendar,
    leadMinutes,
    introSeen,
    modelOfferAnswered,
  };
}

/** 저장된 값을 믿지 않는다 — 모양이 다르면 기본값으로. */
export function sanitizeSettings(value: unknown): AssistantSettings {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Partial<
    Record<keyof AssistantSettings, unknown>
  >;
  const d = DEFAULT_ASSISTANT_SETTINGS;
  const roomSet = (x: unknown): Record<string, true> =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>)
            .filter(([, on]) => on === true)
            .map(([k]) => [k, true as const]),
        )
      : {};
  const rooms = roomSet(v.aiRooms);
  const bool = (x: unknown, fallback: boolean) => (typeof x === 'boolean' ? x : fallback);
  return {
    aiRooms: rooms,
    // 예전 저장값(이 칸이 없던 때)은 켜져 있는 방을 본 방으로 친다.
    aiRoomsSeen: { ...roomSet(v.aiRoomsSeen), ...rooms },
    visibility: v.visibility === 'alerts' ? 'alerts' : d.visibility,
    calendarSuggestions: bool(v.calendarSuggestions, d.calendarSuggestions),
    busSuggestions: bool(v.busSuggestions, d.busSuggestions),
    phoneCalendar: bool(v.phoneCalendar, d.phoneCalendar),
    leadMinutes: (LEAD_MINUTE_CHOICES as readonly unknown[]).includes(v.leadMinutes)
      ? (v.leadMinutes as LeadMinutes)
      : d.leadMinutes,
    introSeen: bool(v.introSeen, d.introSeen),
    modelOfferAnswered:
      typeof v.modelOfferAnswered === 'string' ? v.modelOfferAnswered : d.modelOfferAnswered,
  };
}

async function persist(settings: AssistantSettings): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // best-effort — 이번 세션 값은 메모리에 남는다.
  }
}

export const useAssistantSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_ASSISTANT_SETTINGS,
  hydrated: false,

  hydrate: () => {
    if (get().hydrated) return Promise.resolve();
    hydrating ??= (async () => {
      const generation = storageGeneration;
      try {
        const raw = await SecureStore.getItemAsync(STORAGE_KEY);
        if (generation !== storageGeneration) return;
        set({ ...sanitizeSettings(raw ? JSON.parse(raw) : null), hydrated: true });
      } catch {
        if (generation !== storageGeneration) return;
        set({ hydrated: true });
      }
    })().finally(() => {
      hydrating = null;
    });
    return hydrating;
  },

  setRoomAi: async (rowKey, on) => {
    const aiRooms = { ...get().aiRooms };
    if (on) aiRooms[rowKey] = true;
    else delete aiRooms[rowKey];
    const aiRoomsSeen = on ? { ...get().aiRoomsSeen, [rowKey]: true as const } : get().aiRoomsSeen;
    set({ aiRooms, aiRoomsSeen });
    await persist(pick(get()));
  },

  update: async (patch) => {
    set(patch);
    await persist(pick(get()));
  },

  forgetRoomAi: async (rowKeys) => {
    // 읽기 전에 쓰면 기본값이 저장된 설정을 덮는다(목록에서 바로 나가면 아직 안 읽었다).
    await get().hydrate();
    const aiRooms = { ...get().aiRooms };
    const aiRoomsSeen = { ...get().aiRoomsSeen };
    if (!rowKeys.some((k) => aiRooms[k] === true || aiRoomsSeen[k] === true)) return false;
    for (const k of rowKeys) {
      delete aiRooms[k];
      delete aiRoomsSeen[k];
    }
    set({ aiRooms, aiRoomsSeen });
    await persist(pick(get()));
    return true;
  },

  clearAll: async () => {
    storageGeneration += 1;
    set({ ...DEFAULT_ASSISTANT_SETTINGS, hydrated: true });
    try {
      await SecureStore.deleteItemAsync(STORAGE_KEY);
    } catch {
      // 없으면 지울 것도 없다.
    }
  },
}));

/** 이 방에서 AI 가 켜져 있나. */
export function isRoomAiOn(state: Pick<AssistantSettings, 'aiRooms'>, rowKey: string): boolean {
  return state.aiRooms[rowKey] === true;
}
