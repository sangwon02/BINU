import { Alert, Platform } from 'react-native';
import { create } from 'zustand';

import {
  isTranslationReady,
  prepareTranslation,
  translateTexts,
  type TranslateLang,
} from '../../../modules/binu-translate';

import { translate, useLanguageStore } from '@/features/i18n/language-store';

/**
 * 채팅 번역 상태(한국어 · 영어 · 일본어 · 중국어 · 아랍어).
 *
 * ⚠️ **메모리에만 둔다.** 번역문은 평문이라 디스크에 남기지 않는다(앱 규칙: 평문 디스크 저장 금지). 앱을 껐다
 * 켜면 원문으로 돌아오고, 다시 켜면 기기 안에서 바로 다시 옮긴다(글 하나에 수십 ms).
 *
 * ⚠️ **비밀 채팅 번역문은 그 방 칸에만 둔다.** 일반 방은 같은 글의 번역을 방끼리 나눠 쓰지만, 비밀 방은
 * {@link cacheBucket} 으로 방마다 따로 담고 방을 나가면 {@link clearRoomTranslations} 로 버린다 — 비밀 방
 * 평문 미디어 캐시(`secret-plaintext-cache`)가 방 수명만 사는 것과 같은 규율. 비밀 방 글이 다른 방 화면이나
 * 방을 나간 뒤의 메모리에 남지 않게 한다.
 */
interface TranslateState {
  /** 방 키 → 보여 줄 언어. 없으면 원문(번역 꺼짐). */
  targets: Record<string, TranslateLang>;
  /** 방 키 → 시트에서 마지막으로 고른 언어. 번역을 껐다 켜면 이 언어로 돌아온다. 없으면 앱 화면 언어. */
  langs: Record<string, TranslateLang>;
  /** 언어팩을 받는 중인 방. */
  preparing: Record<string, true>;
  /** {@link cacheKey} → 번역문. '' = 옮기지 못함(원문을 보여 준다). */
  cache: Record<string, string>;
  setTarget(roomKey: string, target: TranslateLang | null): void;
  setPreparing(roomKey: string, on: boolean): void;
}

export const useTranslateStore = create<TranslateState>((set) => ({
  targets: {},
  langs: {},
  preparing: {},
  cache: {},
  setTarget: (roomKey, target) =>
    set((state) => {
      const targets = { ...state.targets };
      if (target === null) delete targets[roomKey];
      else targets[roomKey] = target;
      const langs = target === null ? state.langs : { ...state.langs, [roomKey]: target };
      // 실패한 자리는 다시 켤 때 다시 해 본다(언어팩을 막 받았거나 잠깐 실패했을 수 있다).
      const cache = Object.fromEntries(Object.entries(state.cache).filter(([, v]) => v !== ''));
      return { targets, langs, cache };
    }),
  setPreparing: (roomKey, on) =>
    set((state) => {
      const preparing = { ...state.preparing };
      if (on) preparing[roomKey] = true;
      else delete preparing[roomKey];
      return { preparing };
    }),
}));

// ── 방 키 ───────────────────────────────────────────────────────────────────

export const TRANSLATE_ROOM_KIND = {
  normal: 'normal',
  group: 'group',
  secret: 'secret',
  secretGroup: 'secret-group',
} as const;
export type TranslateRoomKind = (typeof TRANSLATE_ROOM_KIND)[keyof typeof TRANSLATE_ROOM_KIND];

export function translateRoomKey(kind: TranslateRoomKind, conversationId: string): string {
  return `${kind}:${conversationId}`;
}

/** 비밀 방(1:1 · 그룹)은 번역문을 방 칸에 따로 담는다. 일반 방은 '' — 방끼리 나눠 쓴다. */
export function cacheBucket(roomKey: string): string {
  return roomKey.startsWith(`${TRANSLATE_ROOM_KIND.secret}`) ? roomKey : '';
}

export function cacheKey(target: TranslateLang, text: string, bucket = ''): string {
  return bucket === '' ? `${target}\u0000${text}` : `${bucket}\u0001${target}\u0000${text}`;
}

/** 번역을 켤 때 쓸 언어 — 그 방에서 마지막으로 고른 것, 없으면 앱 화면 언어. */
export function roomLang(roomKey: string): TranslateLang {
  return useTranslateStore.getState().langs[roomKey] ?? useLanguageStore.getState().language;
}

/**
 * 비밀 방을 나갈 때 — 그 방 번역문을 메모리에서 버린다(보기 언어는 남긴다: 언어 코드는 평문이 아니다).
 * 옮기는 중이던 글은 결과가 와도 버리도록 세대를 올린다.
 */
export function clearRoomTranslations(roomKey: string): void {
  const bucket = cacheBucket(roomKey);
  if (bucket === '') return;
  bucketEpoch.set(bucket, (bucketEpoch.get(bucket) ?? 0) + 1);
  const prefix = `${bucket}\u0001`;
  for (const key of [...queued.keys()]) if (key.startsWith(prefix)) queued.delete(key);
  useTranslateStore.setState((state) => ({
    cache: Object.fromEntries(Object.entries(state.cache).filter(([k]) => !k.startsWith(prefix))),
  }));
}

// ── 묶어서 옮기기 ─────────────────────────────────────────────────────────────
// 말풍선마다 따로 부르면 네이티브 왕복이 말풍선 수만큼 생긴다. 한 프레임 동안 모아서 한 번에 보낸다.
// 화면에 그려진 말풍선만 부르므로(FlatList 가 보이는 것만 그린다) 방 전체를 한꺼번에 옮기지 않는다.

const FLUSH_DELAY_MS = 30;
const BATCH_MAX = 40;
/** 메모리 상한. 넘으면 비우고 지금 보이는 것부터 다시 채운다. */
const CACHE_MAX = 2000;

interface Job {
  text: string;
  source: TranslateLang;
  target: TranslateLang;
  bucket: string;
  /** 요청할 때의 칸 세대 — 결과가 왔을 때 다르면 그새 방을 나간 것이라 버린다. */
  epoch: number;
}

const queued = new Map<string, Job>();
const inFlight = new Set<string>();
const bucketEpoch = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

export function requestTranslation(
  text: string,
  source: TranslateLang,
  target: TranslateLang,
  bucket = '',
): void {
  const key = cacheKey(target, text, bucket);
  if (queued.has(key) || inFlight.has(key)) return;
  if (useTranslateStore.getState().cache[key] !== undefined) return;
  queued.set(key, { text, source, target, bucket, epoch: bucketEpoch.get(bucket) ?? 0 });
  timer ??= setTimeout(() => void flush(), FLUSH_DELAY_MS);
}

async function flush(): Promise<void> {
  timer = null;
  const groups = new Map<string, [string, Job][]>();
  for (const [key, job] of queued) {
    inFlight.add(key);
    const pair = `${job.source}>${job.target}`;
    const group = groups.get(pair) ?? [];
    group.push([key, job]);
    groups.set(pair, group);
  }
  queued.clear();
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += BATCH_MAX) {
      await runBatch(group.slice(i, i + BATCH_MAX));
    }
  }
}

async function runBatch(batch: [string, Job][]): Promise<void> {
  const first = batch[0];
  if (first === undefined) return;
  const { source, target } = first[1];
  let results: (string | null)[];
  try {
    results = await translateTexts(
      batch.map(([, job]) => job.text),
      source,
      target,
    );
  } catch {
    results = batch.map(() => null);
  }
  const fresh: Record<string, string> = {};
  batch.forEach(([key, job], i) => {
    inFlight.delete(key);
    if ((bucketEpoch.get(job.bucket) ?? 0) !== job.epoch) return;
    fresh[key] = results[i] ?? '';
  });
  useTranslateStore.setState((state) => {
    const merged = { ...state.cache, ...fresh };
    return { cache: Object.keys(merged).length > CACHE_MAX ? fresh : merged };
  });
}

// ── 방에서 언어 고르기 ────────────────────────────────────────────────────────

/**
 * 방의 보기 언어를 바꾼다. null = 원문.
 *
 * 고른 언어의 언어팩이 없으면 먼저 받는다 — 안드로이드는 앱이 받으므로(언어당 약 30MB) 먼저 묻는다. 대화에
 * 나오는 다른 언어(보낸 쪽)의 팩은 번역할 때 필요하면 네이티브가 받는다. iOS 는 처음 쓰는 언어 쌍마다 시스템이
 * 직접 시트를 띄워 묻는다.
 */
export async function applyRoomTarget(
  roomKey: string,
  target: TranslateLang | null,
): Promise<void> {
  const store = useTranslateStore.getState();
  if (target === null) {
    store.setTarget(roomKey, null);
    return;
  }
  const ready = await isTranslationReady([target]).catch(() => false);
  if (ready) {
    store.setTarget(roomKey, target);
    return;
  }
  if (Platform.OS === 'android' && !(await confirmDownload())) return;
  store.setPreparing(roomKey, true);
  try {
    await prepareTranslation([target]);
    useTranslateStore.getState().setTarget(roomKey, target);
  } catch {
    Alert.alert(
      translate("Couldn't download the language pack.", '언어팩을 받지 못했어요.'),
      translate(
        'Check your internet connection and try again.',
        '인터넷 연결을 확인하고 다시 시도해 주세요.',
      ),
    );
  } finally {
    useTranslateStore.getState().setPreparing(roomKey, false);
  }
}

function confirmDownload(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      translate('Download the language pack?', '번역 언어팩을 받을까요?'),
      translate(
        'Language packs (about 30 MB each) are downloaded once — the one you picked now, and others when a chat uses them. After that, chats are translated on this phone, even offline. Messages never leave your phone.',
        '언어팩(언어당 약 30MB)을 한 번 받아요. 고른 언어는 지금, 대화에 나오는 다른 언어는 필요할 때 받아요. 그다음부터는 인터넷 없이도 이 휴대폰 안에서 번역해요. 메시지는 휴대폰 밖으로 나가지 않아요.',
      ),
      [
        { text: translate('Cancel', '취소'), style: 'cancel', onPress: () => resolve(false) },
        { text: translate('Download', '받기'), onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** 테스트 전용 — 모듈 전역 큐를 비운다. */
export function resetTranslateQueueForTest(): void {
  queued.clear();
  inFlight.clear();
  bucketEpoch.clear();
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
