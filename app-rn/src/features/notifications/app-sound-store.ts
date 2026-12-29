import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { DEFAULT_APP_SOUND, isAppSoundId, type AppSoundId, type AppSoundSlot } from './app-sounds';

/**
 * 고른 앱 소리 — 알림음 · 보낼 때 · 받을 때 각각 (2026-10-30 · 소리 목록은 `app-sounds.ts`).
 * 기기 로컬 zustand 스토어다(상대와 나누지 않는다). 기본은 모두 1번.
 *
 * 알림음만 서버도 알아야 한다(원격 알림 소리 · 안드로이드 채널을 서버가 고른다) — 바뀌면 푸시 토큰을
 * 다시 등록하고(`usePushTokenRegistration`) 안드로이드 채널을 새로 만든다(`useChatNotifications`).
 * 저장은 `veil-pattern-store` 와 같다: SecureStore 에 문자열 하나(JSON), import 시점에 복원.
 */

const STORAGE_KEY = 'binu.notifications.app-sounds';

type AppSounds = Record<AppSoundSlot, AppSoundId>;

const DEFAULT_SOUNDS: AppSounds = {
  notify: DEFAULT_APP_SOUND,
  send: DEFAULT_APP_SOUND,
  receive: DEFAULT_APP_SOUND,
};

interface AppSoundState extends AppSounds {
  /** 보낼 때 소리를 낼까 (2026-11-09 · 설정 › 알림 및 소리). 기본 켜짐. 끄면 고른 번호는 그대로 남는다. */
  sendOn: boolean;
  setSendOn(on: boolean): void;
  /**
   * 고른 알림음의 안드로이드 채널이 예전 설정(꺼짐 · 무음)으로 되살아났다 — 그 알림음 번호, 아니면 null
   * (2026-10-31). 안드로이드는 지운 채널 id 를 다시 만들면 사용자가 전에 바꿔 둔 설정을 그대로 되살린다.
   * 알림음 시트가 안내와 '설정 열기' 를 띄운다. 저장하지 않는다(채널을 맞출 때마다 다시 정한다).
   */
  notifyChannelQuieted: AppSoundId | null;
  setSound(slot: AppSoundSlot, id: AppSoundId): void;
  setNotifyChannelQuieted(id: AppSoundId | null): void;
}

// 복원이 끝나기 전에 사용자가 고른 자리는 복원이 덮지 않는다.
const chosenBeforeRestore = new Set<AppSoundSlot | 'sendOn'>();

function persist(state: AppSounds & { sendOn: boolean }): void {
  const { notify, send, receive, sendOn } = state;
  void SecureStore.setItemAsync(
    STORAGE_KEY,
    JSON.stringify({ notify, send, receive, sendOn }),
  ).catch(() => undefined);
}

export const useAppSoundStore = create<AppSoundState>((set, get) => ({
  ...DEFAULT_SOUNDS,
  sendOn: true,
  notifyChannelQuieted: null,
  setSound: (slot, id) => {
    chosenBeforeRestore.add(slot);
    set({ [slot]: id } as Pick<AppSounds, typeof slot>);
    persist(get());
  },
  setSendOn: (on) => {
    chosenBeforeRestore.add('sendOn');
    set({ sendOn: on });
    persist(get());
  },
  setNotifyChannelQuieted: (id) => set({ notifyChannelQuieted: id }),
}));

/** 저장된 JSON 에서 알아보는 자리만 꺼낸다 — 깨졌거나 모르는 값은 기본값(1번)으로 둔다. */
export function parseStoredAppSounds(raw: string | null): Partial<AppSounds & { sendOn: boolean }> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<AppSounds & { sendOn: boolean }> = {};
    for (const slot of ['notify', 'send', 'receive'] as const) {
      if (isAppSoundId(parsed[slot])) out[slot] = parsed[slot];
    }
    // 예전 저장본에는 없다 — 그때는 켜짐(기본)으로 둔다.
    if (typeof parsed.sendOn === 'boolean') out.sendOn = parsed.sendOn;
    return out;
  } catch {
    return {};
  }
}

/**
 * 저장된 값을 다 읽었을 때 풀린다(없거나 실패해도 풀린다). 서버에 알림음을 알리거나 안드로이드 채널을
 * 만들기 전에 기다린다 — 복원 전에 기본값으로 하면 고른 알림음의 채널을 지우고 서버에 1번을 알린다.
 */
export const appSoundReady: Promise<void> = Promise.resolve()
  .then(() => SecureStore.getItemAsync(STORAGE_KEY))
  .then((raw) => {
    const stored = parseStoredAppSounds(raw);
    for (const slot of chosenBeforeRestore) delete stored[slot];
    if (Object.keys(stored).length > 0) useAppSoundStore.setState(stored);
  })
  .catch(() => undefined);
