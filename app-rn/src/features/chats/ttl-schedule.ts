/**
 * 3초펑 타이머 — **양쪽이 각자 자기 시계로 세고, 앱을 껐다 켜도 살아남는다.**
 *
 * ## 왜 신호를 주고받지 않는가
 *
 * 타이머 값은 이미 암호화된 본문 안에 실려 간다 (`normal-ttl-body-codec.ts`).
 * 그러니 "몇 초짜리인지" 를 따로 알릴 필요가 없고, 시작 시점도 서로 다르다:
 *
 *   - **보낸 사람** — 보낸 순간부터 센다
 *   - **받은 사람** — **자기가 읽은 순간**부터 센다
 *
 * 둘 다 자기가 아는 시각이라 왕복이 필요 없다. 그룹에서 "각자 읽은 시점" 도
 * 자동으로 만족된다 — 각자 자기 폰에서 자기가 읽은 때부터 센다. 서버는 누가
 * 몇 초짜리를 보냈는지 모른다.
 *
 * ## 왜 `setTimeout` 만으로는 안 되나
 *
 * 예약이 JS 런타임 수명까지만 살아서, 앱을 껐다 켜면 **사라졌어야 할 메시지가
 * 되살아난다.** 폭파 기능에서 그건 그냥 두면 안 되는 종류의 구멍이다.
 *
 * 그래서 **만료 시각(절대 epoch ms)** 을 저장해 둔다. 부팅 때 다시 읽어:
 *   - 이미 지난 것은 **즉시 지우고**
 *   - 남은 것은 남은 시간만큼 타이머를 다시 건다
 *
 * 행에 컬럼을 더하지 않고 예약 자체를 저장하는 이유: 비밀 1:1 과 비밀 그룹이
 * **같은 DB 파일을 공유**하고 `user_version` 이 어긋나면 파일을 통째로 지우는
 * 구조라, 4개 테이블 DDL 변경은 대화 전체를 날릴 위험을 진다. 저장할 값은 방
 * id · 메시지 id · 시각뿐이라 다른 로컬 취향값들과 같은 SecureStore JSON 단건
 * 패턴으로 충분하다.
 *
 * ## 한계 (정직하게)
 *
 * 이건 정직한 클라이언트에 대한 약속이다 — 앱을 개조하면 타이머를 무시할 수
 * 있고, 화면을 찍으면 그것도 남는다. 비밀채팅의 진짜 보장은 K_author 쪽에 있다
 * (작성자가 모듈을 떼면 그 시점부터 못 읽는다). TTL 은 그 위에 얹는 층이다.
 */

import * as SecureStore from 'expo-secure-store';

import { isGroupConversationId } from '@/crypto/group/group-identity';

import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';

const STORAGE_KEY = 'binu.chats.ttl-schedule';

/**
 * 저장 항목 상한. 넘치면 **만료가 임박한 것부터** 남긴다 — 곧 지워야 할 것을
 * 버리면 그 메시지가 영영 안 사라진다.
 */
const MAX_ENTRIES = 500;

/**
 * 저장 키 구분자 — U+001F (unit separator). 방 id 와 메시지 id 에는 절대 안 나오는
 * 문자라야 키를 되쪼갤 수 있다. 소스에 raw 제어문자를 두면 리뷰가 안 되므로
 * (`no-binary-source` 가드) 코드포인트로 만든다.
 */
const SEP = String.fromCharCode(31);

interface Persisted {
  /** 카운트가 이미 시작된 것 — 절대 만료 시각(epoch ms). */
  due: Record<string, number>;
  /** 받았지만 아직 안 읽은 것 — 초. 읽는 순간 `due` 로 옮긴다. */
  unread: Record<string, number>;
}

/** 살아 있는 타이머 핸들. 저장 대상이 아니다 (부팅 때 다시 건다). */
const timers = new Map<string, ReturnType<typeof setTimeout>>();

let due: Record<string, number> = {};
let unread: Record<string, number> = {};
let hydrated = false;
/** 내 PC 에서 먼저 본 글 — PC 의 알림이 글보다 먼저 닿으면 글이 올 때까지(앱이 켜져 있는 동안만) 기억한다. */
const seenOnPc = new Set<string>();

function key(conversationId: string, messageId: string): string {
  return `${conversationId}${SEP}${messageId}`;
}

function splitKey(k: string): { conversationId: string; messageId: string } | null {
  const at = k.indexOf(SEP);
  if (at < 0) return null;
  return { conversationId: k.slice(0, at), messageId: k.slice(at + 1) };
}

function cap(map: Record<string, number>, ascending: boolean): Record<string, number> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_ENTRIES) return map;
  const sorted = keys.sort((a, b) =>
    ascending ? (map[a] ?? 0) - (map[b] ?? 0) : (map[b] ?? 0) - (map[a] ?? 0),
  );
  const next: Record<string, number> = {};
  for (const k of sorted.slice(0, MAX_ENTRIES)) next[k] = map[k] ?? 0;
  return next;
}

function persist(): void {
  // 만료가 임박한 순(오름차순)으로 남긴다 — 곧 지울 것을 버리면 안 된다.
  due = cap(due, true);
  unread = cap(unread, true);
  const payload: Persisted = { due, unread };
  void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(payload)).catch(() => {
    // best-effort. 저장 실패해도 이번 세션 타이머는 그대로 돈다.
  });
}

function parse(raw: string | null): Persisted {
  if (raw === null) return { due: {}, unread: {} };
  try {
    const v = JSON.parse(raw) as Partial<Persisted>;
    return {
      due: typeof v.due === 'object' && v.due !== null ? v.due : {},
      unread: typeof v.unread === 'object' && v.unread !== null ? v.unread : {},
    };
  } catch {
    return { due: {}, unread: {} };
  }
}

/**
 * 그 방이 쓰는 저장소들에서 메시지 1건을 지운다.
 *
 * 정상/비밀은 **이 자리에서 구분할 수 없다** (방 종류는 id 접두로 그룹/1:1 만
 * 갈린다). 둘 다 치는 이유는 삭제 신호 처리와 같다 — 없는 행 삭제는 idempotent
 * no-op 이라 헛치는 비용이 조용히 안 지워지는 것보다 싸다.
 */
async function deleteEverywhere(conversationId: string, messageId: string): Promise<void> {
  const stores = isGroupConversationId(conversationId)
    ? [useNormalGroupStore, useSecretGroupMessageStore]
    : [useNormalSignalMessageStore, useSecretSignalMessageStore];
  for (const store of stores) {
    try {
      await store.getState().deleteMessage(conversationId, messageId);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[ttl] 삭제 실패', err);
      }
    }
  }
}

/** 만료 시각에 맞춰 타이머를 건다. 이미 지났으면 즉시 지운다. */
function arm(k: string, expiresAtMs: number, nowMs: number): void {
  if (timers.has(k)) return;
  const parts = splitKey(k);
  if (parts === null) return;
  const fire = (): void => {
    timers.delete(k);
    delete due[k];
    persist();
    void deleteEverywhere(parts.conversationId, parts.messageId);
  };
  const remain = expiresAtMs - nowMs;
  if (remain <= 0) {
    fire();
    return;
  }
  timers.set(k, setTimeout(fire, remain));
}

/**
 * 부팅 시 한 번 호출 — 저장된 예약을 되살린다.
 *
 * **이미 지난 것을 먼저 지우는 것**이 이 함수의 존재 이유다. 앱이 꺼져 있던
 * 사이에 만료된 메시지가 그대로 보이면 타이머를 건 의미가 없다.
 */
export async function hydrateTtlSchedule(nowMs: number = Date.now()): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  const stored = parse(await SecureStore.getItemAsync(STORAGE_KEY).catch(() => null));
  due = stored.due;
  unread = stored.unread;
  for (const [k, at] of Object.entries(due)) arm(k, at, nowMs);
  persist();
}

/**
 * `sec` 초 뒤에 이 메시지를 지운다. 같은 메시지에 두 번 걸면 **먼저 것이 이긴다** —
 * 읽음 판정이 여러 번 돌아도 카운트가 리셋되면 안 된다.
 */
export function scheduleTtlDelete(
  conversationId: string,
  messageId: string,
  sec: number,
  nowMs: number = Date.now(),
): void {
  if (!Number.isFinite(sec) || sec <= 0) return;
  if (conversationId === '' || messageId === '') return;
  const k = key(conversationId, messageId);
  if (due[k] !== undefined) return;
  due[k] = nowMs + Math.floor(sec) * 1000;
  delete unread[k];
  persist();
  arm(k, due[k], nowMs);
}

/**
 * 수신 시 호출 — 타이머 값만 기억해 둔다 (카운트는 아직 시작하지 않는다).
 *
 * 내가 보낸 메시지에는 쓰지 않는다. 보낸 쪽은 `scheduleTtlDelete` 로 **보낸
 * 순간부터** 세기 때문이다.
 */
export function rememberTtl(conversationId: string, messageId: string, sec: number): void {
  if (!Number.isFinite(sec) || sec <= 0) return;
  if (conversationId === '' || messageId === '') return;
  const k = key(conversationId, messageId);
  if (due[k] !== undefined) return; // 이미 세는 중이면 되돌리지 않는다.
  if (seenOnPc.delete(k)) return scheduleTtlDelete(conversationId, messageId, sec);
  unread[k] = Math.floor(sec);
  persist();
}

/** 내 PC 에서 본 사라지는 메시지 — 이 휴대폰에서도 지금부터 센다. 아직 안 온 글이면 오는 대로 센다. */
export function startTtlSeenOnPc(conversationId: string, messageId: string): void {
  const k = key(conversationId, messageId);
  if (unread[k] !== undefined) startTtlForMessage(conversationId, messageId);
  else if (due[k] === undefined) seenOnPc.add(k);
}

/** 보낸 때부터 세는 글이 늦게 들어왔다(내 PC 가 보낸 글) — 남은 초. 0 이하면 이미 사라진 글이다. */
export function ttlLeftSec(sec: number, sentAt: number, nowMs: number = Date.now()): number {
  return Math.min(sec, sec + Math.ceil((sentAt - nowMs) / 1000));
}

/** 보낼 목록이 포기하는 때와 같다(`phone-device-service` GIVE_UP_MS). */
const HOLD_SEC = 7 * 24 * 60 * 60;

/**
 * 내 PC 가 쓴 단톡 글 — 옛 앱 멤버에게 넘길 때까지 지우지 않는다(원문을 이 휴대폰에서 읽어 보낸다). 다 넘기면
 * {@link releaseTtl} 이 센다. 끝내 못 넘겨도 7일 뒤에는 지운다.
 */
export function holdTtl(conversationId: string, messageId: string): void {
  scheduleTtlDelete(conversationId, messageId, HOLD_SEC);
}

export function releaseTtl(conversationId: string, messageId: string, sec: number): void {
  const k = key(conversationId, messageId);
  clearTimeout(timers.get(k));
  timers.delete(k);
  delete due[k];
  scheduleTtlDelete(conversationId, messageId, sec);
}

/**
 * 3초펑 메시지인가 (2026-10-31) — 이 기기에 타이머가 걸렸거나(보낸 것 · 읽은 것) 읽는 순간 걸릴
 * (받고 아직 안 읽은 것) 메시지. 받은 3초펑은 껍질을 벗겨 저장하므로 본문만 봐서는 모른다 — 메뉴가
 * '댓글' 을 세울지 볼 때 쓴다(`canCommentOn`). 곧 사라질 메시지에 단 댓글은 인용에 그 글을 사본으로
 * 담은 채 계속 남는다.
 *
 * 동기 조회다 — 부팅 때 저장본을 되살리기(`hydrateTtlSchedule`) 전에는 모른다고(false) 답한다.
 */
export function isTtlMessage(conversationId: string, messageId: string): boolean {
  if (conversationId === '' || messageId === '') return false;
  const k = key(conversationId, messageId);
  return due[k] !== undefined || unread[k] !== undefined;
}

/**
 * 읽음 판정 시 호출 — 그 방의 **안 읽은 타이머 메시지들** 카운트를 시작한다.
 *
 * 방을 열어 화면에 떴다 = 읽었다로 본다. 메시지별 읽음 이벤트가 따로 없고(읽음
 * 커서는 시각 기반), 사용자 체감상으로도 방을 연 순간이 "봤다" 는 시점이다.
 */
export function startTtlForRead(conversationId: string, nowMs: number = Date.now()): void {
  const prefix = `${conversationId}${SEP}`;
  for (const [k, sec] of Object.entries(unread)) {
    if (!k.startsWith(prefix)) continue;
    scheduleTtlDelete(conversationId, k.slice(prefix.length), sec, nowMs);
  }
}

/**
 * 그 방에서 받고 아직 카운트를 시작하지 않은 메시지 id (일반 1:1 모듈 보호 · 2026-11-01). 화면이 읽을 수
 * 있다고 확인한 것만 {@link startTtlForMessage} 로 건다 — 잠긴 메시지 · 아직 화면에 없는 메시지를 방을
 * 열었다는 이유만으로 세지 않게.
 */
export function pendingTtlMessageIds(conversationId: string): string[] {
  const prefix = `${conversationId}${SEP}`;
  const ids: string[] = [];
  for (const k of Object.keys(unread)) if (k.startsWith(prefix)) ids.push(k.slice(prefix.length));
  return ids;
}

/** 받고 아직 안 센 메시지 하나의 카운트를 지금 시작한다. 기다리는 것이 아니면(이미 세는 중 · 없음) 그대로. */
export function startTtlForMessage(
  conversationId: string,
  messageId: string,
  nowMs: number = Date.now(),
): void {
  const sec = unread[key(conversationId, messageId)];
  if (sec === undefined) return;
  scheduleTtlDelete(conversationId, messageId, sec, nowMs);
}

/** 방 폭파·나가기 — 그 방 예약을 정리한다 (타이머 누수 방지). */
export function cancelTtlForConversation(conversationId: string): void {
  const prefix = `${conversationId}${SEP}`;
  for (const k of Object.keys(unread)) if (k.startsWith(prefix)) delete unread[k];
  for (const k of Object.keys(due)) {
    if (!k.startsWith(prefix)) continue;
    const t = timers.get(k);
    if (t !== undefined) clearTimeout(t);
    timers.delete(k);
    delete due[k];
  }
  persist();
}

/** 로그아웃 · 테스트 격리. 저장본까지 비운다. */
export function cancelAllTtl(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  due = {};
  unread = {};
  seenOnPc.clear();
  hydrated = false;
  void SecureStore.deleteItemAsync(STORAGE_KEY).catch(() => {
    // best-effort
  });
}

/** 진단용 · 카운트 중인 예약 수. */
export function scheduledTtlCount(): number {
  return Object.keys(due).length;
}

/** 진단용 · 아직 안 읽어 대기 중인 수. */
export function pendingTtlCount(): number {
  return Object.keys(unread).length;
}
