import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

import type { ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER, filterChatRows, rowUnreadCount } from '@/features/chats/chats-selectors';

/**
 * 홈 화면 위젯(마스티콘) 브리지 — `modules/binu-widget`.
 *
 * ## 무엇을 넘기나
 *
 * **누가 · 언제** 편지를 보냈는지와 일반채팅 안읽음 수뿐이다. 본문은 절대 넘기지 않는다 —
 * 위젯 저장소는 SQLCipher 밖의 평문이고 홈 화면은 잠금을 풀면 누구나 본다. 내용은 앱에
 * 들어가서 본다.
 *
 * **비밀채팅(1:1 · 단톡)은 아예 넘기지 않는다.** 앱 아이콘 숫자(`app-icon-badge.ts`)와 같은
 * 규칙이다 — 위젯은 모듈 게이트 밖에서 보인다.
 *
 * ## 누가 정본인가
 *
 * 앱이 돌고 있으면 앱이다(`sync` 가 숫자 · 읽은 방을 정확히 덮는다). 앱이 꺼져 있을 때는
 * 위젯이 FCM 을 직접 받아 +1 · "누가 보냈다" 만 임시로 올린다(안드로이드 `LetterPushReceiver.kt` ·
 * iOS 알림 서비스 extension `targets/notification-service` · iOS 17.2+ 편지 Live Activity
 * `targets/widget/LetterActivityLetters.swift`).
 *
 * 안드로이드(`modules/binu-widget/android`)와 iOS(`modules/binu-widget/ios` + 위젯 extension
 * `targets/widget`)가 같은 JSON 계약을 받는다(`modules/binu-widget/README.md`). iOS 는 여기에 더해
 * 다음 일정을 Live Activity(다이내믹 아일랜드 · 잠금화면)로 카운트다운한다(`syncLiveActivity`).
 */

export interface HomeWidgetNativeModule {
  sync(json: string): void;
  noteLetter(json: string): void;
  clear(): void;
  requestPin(): boolean;
  isPinned(): boolean;
  /** iOS 만 — `{ event: HomeWidgetEvent | null }`. 안드로이드 모듈에는 없다. */
  syncLiveActivity?(json: string): void;
  /** iOS 만 — 지금까지 받은 편지 Live Activity 토큰. */
  liveActivityTokens?(): LiveActivityTokens;
  /** iOS 만 — 떠 있는 편지 Live Activity 를 모두 내린다. */
  endLetterActivities?(): Promise<void>;
  /** iOS 만 — 서버가 이 방 메시지를 편지 Live Activity 로 이미 알렸나(알렸으면 한 건을 쓰고 true). */
  takeLetterBannerCredit?(roomKey: string): boolean;
  /** iOS 만 — 새 토큰(`onLiveActivityToken`). */
  addListener?(
    event: 'onLiveActivityToken',
    listener: (token: LiveActivityToken) => void,
  ): { remove(): void };
}

/** 편지 Live Activity 토큰 — `activityId` 가 null 이면 push-to-start(iOS 17.2+). */
export interface LiveActivityToken {
  activityId: string | null;
  token: string;
}

export interface LiveActivityTokens {
  start: string | null;
  letters: { activityId: string; token: string }[];
}

/** `sync` 인자. 형식은 iOS 브리지와 같은 계약이다. */
export interface HomeWidgetSyncPayload {
  signedIn: boolean;
  /** 일반채팅 안읽음 합 — 채팅 목록 General 탭 숫자와 같다. */
  letters: number;
  /** 안읽음이 남은 일반 방 id. 말풍선의 편지가 여기 없는 방 것이면 위젯이 내린다. */
  unreadKeys: string[];
  /** 알림을 끈 방 id — 그 방 편지는 말풍선에 올리지 않는다. */
  mutedKeys: string[];
  /**
   * 내 일정 — 일주일 안 · 최대 5개(`widgetEvents`). 위젯이 시간에 맞춰 마스티콘 대사로 알린다.
   * 사용자가 등록한 제목 · 시각 · 장소뿐이다(메시지 원문이 아니다).
   */
  events: HomeWidgetEvent[];
  /**
   * 설정에서 고른 마스티콘 id(가림 무늬 9종) — iOS 위젯 · 다이내믹 아일랜드가 이 캐릭터를 그 색으로
   * 그린다(2026-10-31 시안). 안드로이드는 아직 읽지 않는다.
   */
  masticon?: string;
}

export interface HomeWidgetEvent {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  place?: string;
  /** 함께하는 사람 — 일정을 등록한 대화의 이름(1:1 상대 · 단톡 이름). */
  with?: string;
}

/** `noteLetter` 인자. 본문 필드는 일부러 없다. */
export interface HomeWidgetLetter {
  /** 보낸 사람 화면 이름(닉네임). */
  name: string;
  /** 방 id — 일반 1:1 은 상대 username, 단톡은 `g_…`. */
  key: string;
  /** "열기" 가 여는 앱 경로. */
  openPath: string;
  /** 도착 시각(epoch ms). */
  at: number;
}

const native =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? requireOptionalNativeModule<HomeWidgetNativeModule>('BinuWidget')
    : null;

/** Live Activity 카운트다운을 시작하는 창 — 시작 한 시간 전부터. */
export const LIVE_ACTIVITY_LEAD_MS = 60 * 60 * 1000;
/** 시작한 뒤에도 이만큼은 "지금 약속 시간이야!" 로 띄워 둔다(위젯 대사 `eventNow` 와 같다). */
export const LIVE_ACTIVITY_TAIL_MS = 30 * 60 * 1000;

/** 이 빌드에 위젯이 들어 있나(안드로이드 · iOS dev build 이상). */
export function isHomeWidgetAvailable(): boolean {
  return native !== null;
}

function isSecretConversationId(conversationId: string): boolean {
  return /^s[deg]_/.test(conversationId);
}

/** 채팅 목록 행 → `sync` 인자. 일반 방만 본다(비밀방은 위젯에 나오지 않는다). */
export function homeWidgetSyncPayload(
  rows: ChatRow[],
  localCounts: Record<string, number>,
  mutedConversationIds: string[],
  events: HomeWidgetEvent[] = [],
): HomeWidgetSyncPayload {
  const normal = filterChatRows(rows, CHATS_FILTER.normal);
  let letters = 0;
  const unreadKeys: string[] = [];
  for (const row of normal) {
    const count = rowUnreadCount(row, localCounts);
    if (count <= 0) continue;
    letters += count;
    unreadKeys.push(row.id);
  }
  return {
    signedIn: true,
    letters,
    unreadKeys: unreadKeys.sort(),
    mutedKeys: mutedConversationIds.filter((id) => !isSecretConversationId(id)).sort(),
    events,
  };
}

/**
 * 받은 일반 메시지 → 위젯 편지. 비밀방이면 null — 호출부가 걸러도 여기서 한 번 더 막는다
 * (방 id 접두가 정본: `[conversationId].tsx` 와 같은 규칙).
 */
export function homeWidgetLetter(
  conversationId: string,
  senderName: string,
  at: number,
): HomeWidgetLetter | null {
  if (!conversationId || isSecretConversationId(conversationId)) return null;
  return {
    name: senderName,
    key: conversationId,
    openPath: `/chat/${encodeURIComponent(conversationId)}`,
    at,
  };
}

function call(fn: (module: HomeWidgetNativeModule) => void): void {
  if (!native) return;
  try {
    fn(native);
  } catch (err) {
    // 위젯은 부가 기능이다 — 실패가 메시지 수신 · 로그아웃을 깨뜨리면 안 된다.
    console.warn('[home-widget] native call failed', err);
  }
}

/**
 * `homeWidgetSyncPayload` 를 직렬화한 문자열을 받는다 — 훅이 이 문자열로 "바뀌었나" 를 비교해
 * 같은 값을 다시 보내지 않는다.
 */
export function syncHomeWidget(payloadJson: string): void {
  call((m) => m.sync(payloadJson));
}

export function noteHomeWidgetLetter(letter: HomeWidgetLetter | null): void {
  if (!letter) return;
  call((m) => m.noteLetter(JSON.stringify(letter)));
}

/**
 * Live Activity 로 띄울 일정 — 지금 한 시간 안에 시작하거나 시작한 지 30분이 안 된 것 중 가장
 * 이른 것. 없으면 null(떠 있던 Live Activity 를 내린다).
 *
 * 창에 들어오고 나가는 순간에만 결과가 바뀌므로, 분 단위 `now` 로 불러도 같은 값이면 다시 보내지
 * 않는다(훅이 JSON 으로 비교).
 */
export function liveActivityEvent(events: HomeWidgetEvent[], now: number): HomeWidgetEvent | null {
  const inWindow = events
    .filter(
      (e) => e.startAt - now <= LIVE_ACTIVITY_LEAD_MS && now < e.startAt + LIVE_ACTIVITY_TAIL_MS,
    )
    .sort((a, b) => a.startAt - b.startAt);
  return inWindow[0] ?? null;
}

/** iOS Live Activity — `liveActivityEvent` 결과를 직렬화한 `{ event }` 문자열. */
export function syncLiveActivity(payloadJson: string): void {
  call((m) => m.syncLiveActivity?.(payloadJson));
}

/** 지금까지 받은 편지 Live Activity 토큰 — 모듈이 없으면(안드로이드 · Expo Go) 빈 목록. */
export function currentLiveActivityTokens(): LiveActivityToken[] {
  if (!native?.liveActivityTokens) return [];
  try {
    const { start, letters } = native.liveActivityTokens();
    return [
      ...(start ? [{ activityId: null, token: start }] : []),
      ...letters.map((l) => ({ activityId: l.activityId, token: l.token })),
    ];
  } catch {
    return [];
  }
}

export function onLiveActivityToken(listener: (token: LiveActivityToken) => void): () => void {
  if (!native?.addListener) return () => {};
  try {
    const sub = native.addListener('onLiveActivityToken', listener);
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

/**
 * 이 방 메시지를 서버가 편지 Live Activity(다이내믹 아일랜드)로 이미 알렸나 — 알렸으면 그 한 건을 쓰고
 * true (iOS 만 · 2026-10-27). 앱이 백그라운드에서 배너를 띄우기 직전에 묻는다. 방 id 는 서버의
 * Live Activity 방 키와 같다(1:1 = 상대 username, 단톡 = `g_…`).
 *
 * 모듈이 없거나(안드로이드 · 이전 빌드) 실패하면 false — 배너를 띄운다. 알림이 빠지는 것보다 겹치는 게 낫다.
 */
export function takeLetterBannerCredit(roomKey: string): boolean {
  if (!native?.takeLetterBannerCredit) return false;
  try {
    return native.takeLetterBannerCredit(roomKey);
  } catch {
    return false;
  }
}

/** 떠 있는 편지 Live Activity 를 모두 내린다 — 앱을 열면 편지는 앱이 보여 준다. */
export async function endLetterActivities(): Promise<void> {
  if (!native?.endLetterActivities) return;
  try {
    await native.endLetterActivities();
  } catch (err) {
    console.warn('[home-widget] endLetterActivities failed', err);
  }
}

/** 로그아웃 · 계정 전환 — 이전 계정의 이름 · 숫자가 홈 화면에 남지 않게. */
export function clearHomeWidget(): void {
  call((m) => m.clear());
}

/** 런처에 "홈 화면에 위젯 추가" 를 부탁한다. 지원하지 않으면 false. */
export function requestPinHomeWidget(): boolean {
  if (!native) return false;
  try {
    return native.requestPin();
  } catch {
    return false;
  }
}
