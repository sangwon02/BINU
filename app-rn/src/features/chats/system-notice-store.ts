import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { translate, type Translate } from '@/features/i18n/language-store';

/**
 * 방 안 시스템 알림 — "OOO님이 나갔습니다" 같은 줄.
 *
 * ## 왜 각 기기가 만드는가
 *
 * 서버도 같은 문장을 만들고 있다(REST 경로의 ChatLog). 그걸 그대로 그리면 **서버가 쓴
 * 평문 줄이 비밀방 대화 흐름에 섞이고**, 서버가 "누가 언제 나갔다" 를 방에 밀어 넣는
 * 권한을 갖는다. 그래서 서버에서는 **구조화된 사실만**(누가 · 나갔나 강퇴됐나) 받고
 * 문장은 각 기기가 만든다.
 *
 * ## 왜 (거의) 저장하지 않는가
 *
 * 메모리에만 둔다. 디스크에 남기면 **방 id 와 참여자 이름이 암호화 안 된 곳에 남는
 * 첫 사례**가 된다 — 이 앱에서 그 방향의 변경은 보안 리뷰를 거쳐야 한다. 남이 한 일은
 * 서버가 다시 접속할 때 재생해 주므로(신호 TTL) 앱을 다시 켜도 돌아온다.
 *
 * **예외 — 내가 한 강퇴 · 초대 줄** (2026-10-21 · 사용자 요청). 서버는 보낸 사람에게
 * 그 신호를 돌려주지 않아, 방장이 앱을 다시 켜면 자기가 한 일만 방에서 사라졌다. 그 줄만
 * **보안 저장소(SecureStore · 암호화)** 에 방별로 조금(`OWN_PER_ROOM`) 남기고 방을 그릴 때
 * 되살린다(`addOwn` · `restoreOwn`). 같은 저장소에 이미 단톡별 멤버 id 를 두고 있다
 * (`skdm-delivery-tracker`). 방을 지우거나 다른 계정으로 로그인하면 함께 지운다.
 *
 * ## 왜 메시지 목록에 안 섞는가
 *
 * 스레드의 `displayData` 타입을 바꾸면 `keyExtractor` · 방 안 검색 · 아바타 판정이
 * 전부 영향을 받는다(그 셋은 방금 바뀐 코드다). 알림은 **말풍선 위에 얹어** 그린다 —
 * 목록 타입은 그대로 둔다.
 */

/** 한 방에 쌓아 두는 최대 줄 수. 넘으면 오래된 것부터 버린다. */
const MAX_PER_ROOM = 20;

export interface SystemNotice {
  /** 화면에 그릴 문장. */
  text: string;
  /** 중복 판정·정렬용 시각(ms). **자리 판정에는 쓰지 않는다** — 아래 참고. */
  ts: number;
  /**
   * 이 알림의 **정렬값** — 메시지와 같은 축에서 자리를 정한다.
   *
   * 값은 "알림이 생긴 순간 그 방의 **마지막 메시지 timestamp**" 다. 방에 메시지가
   * 없었으면 수신 시각(`ts`)을 쓴다.
   *
   * ⚠️ 왜 `ts`(수신 시각)를 그대로 쓰지 않는가 (2026-08-16):
   * `ts` 는 **받는 기기의 `Date.now()`** 이고 메시지 시각은 **보낸 기기가 찍은 값**이라
   * 출처가 다르다. 두 축을 섞으면 근소한 차이·동률만으로 알림이 마지막 말풍선 위로
   * 올라갔다. 마지막 메시지의 timestamp 를 그대로 물려받으면 **모든 정렬값이 같은
   * 출처**가 되어 시계 차와 무관해진다.
   *
   * ⚠️ 왜 앵커 메시지 id 가 아닌가 (2026-09-27):
   * 예전에는 `afterMessageId` 로 "그 말풍선 바로 아래" 를 못박았다. 그런데 그 메시지가
   * 목록에 없으면(페이지네이션 · 삭제 · 재진입) 줄이 **미아**가 되어 맨 아래로 떨어졌고,
   * 자리를 다시 잡아 주는 로직이 재진입 때 오작동해 멀쩡한 줄까지 끌어내렸다.
   * 숫자 하나로 두면 찾지 못할 대상이 없다.
   */
  sortTs: number;
  /**
   * 이 알림이 **누구에 대한** 것인지. 같은 사람의 같은 사건을 한 번만 남기는
   * 중복 판정에 쓴다.
   *
   * ⚠️ 예전에는 "그 사람이 다시 말을 걸면 줄을 거둔다" 규칙이 함께 걸려 있었다.
   * 나갔다 돌아온 사람이 한마디 하면 "OOO님이 나갔습니다" 가 사라져, 나간 사실이
   * 기록에서 통째로 없어졌다. 2026-09-27 에 그 규칙을 뗐다 — 나감도 대화의 사건이라
   * 남는 편이 맞다.
   */
  byUserId: string | null;
  /**
   * 이 알림을 만든 **사건 하나**의 id — 나감 신호가 싣고 온 `event_id`.
   *
   * 있으면 중복 판정을 이것만으로 한다: 같은 신호가 다시 오면(재접속 재생 · 두 경로
   * 수신) 서버가 저장해 둔 payload 그대로라 id 가 같아 한 줄로 남고, 같은 사람이 정말로
   * 또 나가면 새 id 라 그 시점에 줄이 하나 더 생긴다. 옛 프레임처럼 없으면 위
   * `byUserId` 기준 판정으로 떨어진다.
   */
  eventId?: string;
  /**
   * 서버가 찍은 **사건 시각**(ms) — 사건 id 가 없는 초대 줄의 중복 판정용 (2026-10-21).
   *
   * 초대 신호에는 사건 id 가 없고 `byUserId` 도 비워 두므로, 예전엔 받은 시각(`ts`) ±3초로만
   * 갈랐다. 그런데 재접속할 때마다 서버가 같은 신호를 다시 재생하고 그때 `ts` 는 새 값이라,
   * **접속할 때마다 같은 초대 줄이 하나씩 더 쌓였다**(에뮬 실측: 2줄 · 3줄). 사건 시각은 처음
   * 받을 때(WS 이벤트 시각)와 재생 때(저장 시각)가 수 밀리초밖에 차이 나지 않는다.
   */
  eventAt?: number;
}

/** 같은 문장 · 사건 시각이 이만큼 안이면 같은 사건이다 (실시간 vs 재생은 수 밀리초 차). */
const SAME_EVENT_WINDOW_MS = 10_000;

interface SystemNoticeState {
  byRoom: Record<string, SystemNotice[]>;
  add: (roomId: string, notice: SystemNotice) => void;
  /** **내가 한** 강퇴 · 초대 줄 — 남기고 보안 저장소에도 쓴다(머리말 "예외"). */
  addOwn: (roomId: string, notice: SystemNotice) => void;
  /** 그 방의 내 줄을 되살린다 — 앱 실행마다 방당 한 번만 읽는다. */
  restoreOwn: (roomId: string) => Promise<void>;
  clearRoom: (roomId: string) => void;
}

/** 방마다 남겨 두는 내 줄 수. */
const OWN_PER_ROOM = 10;
/** 내 줄을 남긴 방 목록 — 다른 계정 로그인 때 한꺼번에 지우려고. */
const OWN_INDEX_KEY = 'own_notices.index';
const ownKey = (roomId: string) => `own_notices.${roomId}`;
const restoredRooms = new Set<string>();

async function readJsonArray(key: string): Promise<unknown[]> {
  try {
    const raw = await SecureStore.getItemAsync(key);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isNotice(x: unknown): x is SystemNotice {
  if (x === null || typeof x !== 'object') return false;
  const n = x as Record<string, unknown>;
  return typeof n.text === 'string' && typeof n.ts === 'number' && typeof n.sortTs === 'number';
}

async function persistOwn(roomId: string, notice: SystemNotice): Promise<void> {
  const kept = (await readJsonArray(ownKey(roomId))).filter(isNotice);
  const next = [...kept, notice].slice(-OWN_PER_ROOM);
  await SecureStore.setItemAsync(ownKey(roomId), JSON.stringify(next));
  const index = (await readJsonArray(OWN_INDEX_KEY)).filter(
    (x): x is string => typeof x === 'string',
  );
  if (!index.includes(roomId)) {
    await SecureStore.setItemAsync(OWN_INDEX_KEY, JSON.stringify([...index, roomId]));
  }
}

/** 다른 계정 로그인 · 계정 없음 — 남겨 둔 내 줄을 전부 지운다. */
export async function clearAllOwnNotices(): Promise<void> {
  const index = (await readJsonArray(OWN_INDEX_KEY)).filter(
    (x): x is string => typeof x === 'string',
  );
  for (const roomId of index)
    await SecureStore.deleteItemAsync(ownKey(roomId)).catch(() => undefined);
  await SecureStore.deleteItemAsync(OWN_INDEX_KEY).catch(() => undefined);
  restoredRooms.clear();
}

/** 테스트 격리용. */
export function __resetOwnNoticeRestore(): void {
  restoredRooms.clear();
}

export const useSystemNoticeStore = create<SystemNoticeState>((set, get) => ({
  byRoom: {},
  add: (roomId, notice) => {
    const prev = get().byRoom[roomId] ?? [];
    // 같은 사건이 두 경로로 들어오는 경우가 있다(목록 동기화 + 방 안 구독).
    //
    // ⚠️ 시각 창(±3초)만으로는 부족하다 (2026-08-16 감사). `room_leave` 는 서버
    // 기본 TTL 30일짜리 signal 이고, WS push 는 `delivered_at` 을 찍지 않는다.
    // 그룹 스레드는 배달 확정 경로(`GET /conversations/{id}/pending`)를 쓰지 않아
    // **재접속할 때마다 같은 신호가 다시 재생된다.** 그때 `ts` 는 수신 기기의
    // `Date.now()` 라 매번 새 값이고, 시각 창은 늘 빗나가 줄이 계속 쌓였다.
    //
    // 같은 사람의 같은 사건은 한 번만 남긴다 — 사람(byUserId) + 문장이 같으면
    // 시각과 무관하게 중복이다.
    //
    // ⚠️ 그런데 이 규칙만으로는 **같은 사람이 정말로 또 나간 것**도 버린다 (2026-10-14).
    // 예전에는 그 사람이 돌아와 말을 하면 `clearForUser` 가 옛 줄을 거둬 자리를 비웠는데,
    // 2026-09-27 에 그 규칙을 떼면서 두 번째 나감부터는 영영 기록되지 않았다. 상대가 늘
    // 같은 사람인 비밀 1:1 에서 특히 드러났다(첫 나감만 남는다). 그래서 신호가 사건 id
    // (`eventId`)를 싣고 오면 그것만으로 판정한다 — 재생은 id 가 같고, 새로 나가면 새 id 다.
    const isDuplicate = prev.some((n) => {
      if (n.text !== notice.text) return false;
      if (notice.eventId !== undefined) return n.eventId === notice.eventId;
      if (notice.eventAt !== undefined && n.eventAt !== undefined) {
        return Math.abs(n.eventAt - notice.eventAt) < SAME_EVENT_WINDOW_MS;
      }
      return notice.byUserId !== null
        ? n.byUserId === notice.byUserId
        : Math.abs(n.ts - notice.ts) < 3000;
    });
    if (isDuplicate) return;
    const next = [...prev, notice].slice(-MAX_PER_ROOM);
    set({ byRoom: { ...get().byRoom, [roomId]: next } });
  },
  addOwn: (roomId, notice) => {
    get().add(roomId, notice);
    void persistOwn(roomId, notice).catch(() => {
      // 저장 실패 — 이번 실행 동안은 화면에 있다.
    });
  },
  restoreOwn: async (roomId) => {
    if (roomId === '' || restoredRooms.has(roomId)) return;
    restoredRooms.add(roomId);
    for (const n of (await readJsonArray(ownKey(roomId))).filter(isNotice)) get().add(roomId, n);
  },
  clearRoom: (roomId) => {
    const next = { ...get().byRoom };
    delete next[roomId];
    set({ byRoom: next });
    void SecureStore.deleteItemAsync(ownKey(roomId)).catch(() => undefined);
  },
}));

/**
 * 사건 → 문장. 순수 함수로 빼 둔 이유는 문구가 유일한 산출물이라 테스트가 그것만
 * 보면 되기 때문이다.
 */
export function leaveNoticeText(input: { displayName: string; kicked: boolean }): string {
  return input.kicked
    ? `${input.displayName}님이 내보내졌습니다.`
    : `${input.displayName}님이 나갔습니다.`;
}

/**
 * 초대 줄. 나감 줄과 **같은 틀**이다 — 같은 자리, 같은 스타일, 같은 앵커 규칙으로
 * 그려져야 대화 흐름에서 둘이 따로 놀지 않는다.
 */
export function inviteNoticeText(input: { displayName: string }): string {
  return `${input.displayName}님이 초대되었습니다.`;
}

/** 이름을 모를 때 줄에 들어가는 자리표시 — `app-leave-notice-handler` 가 문장에 넣는다. */
export const UNKNOWN_NOTICE_USER = '알 수 없는 사용자';

const NOTICE_TEXT_EN: readonly { ko: RegExp; en: (name: string) => string }[] = [
  { ko: /^([\s\S]+)님이 내보내졌습니다\.$/, en: (name) => `${name} was removed.` },
  { ko: /^([\s\S]+)님이 나갔습니다\.$/, en: (name) => `${name} left.` },
  { ko: /^([\s\S]+)님이 초대되었습니다\.$/, en: (name) => `${name} was invited.` },
];

/**
 * 화면에 그릴 문장 — **저장된 문장은 한국어 그대로 두고** 그릴 때만 표시 언어로 바꾼다
 * (2026-10-24).
 *
 * 줄의 `text` 는 중복 판정 키이기도 하고(같은 문장 · 같은 사건) 내 줄은 보안 저장소에도
 * 남는다. 언어마다 다른 문장을 저장하면 언어를 바꾼 뒤 재생된 같은 신호가 다른 줄로 보여
 * 두 번 찍히고, 이미 저장된 줄은 영영 한국어다. 그래서 위 세 틀(나감 · 강퇴 · 초대)만
 * 알아보고 영어로 옮긴다. 모르는 문장은 그대로 둔다.
 */
export function systemNoticeDisplayText(text: string, t: Translate = translate): string {
  for (const rule of NOTICE_TEXT_EN) {
    const match = rule.ko.exec(text);
    if (match === null) continue;
    const name = match[1] ?? '';
    const shownName = name === UNKNOWN_NOTICE_USER ? t('Unknown user', UNKNOWN_NOTICE_USER) : name;
    return t(rule.en(shownName), text);
  }
  return text;
}
