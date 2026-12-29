import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { ApiRequestError, apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { chatSocket } from '@/api/ws/socket-client';
import { onIncomingNormalMessage } from '@/features/notifications/incoming-message-bus';
import { isSecretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';
import { isBlockedUser } from '@/features/friends/blocked-users-store';

/**
 * '작성 중' 표시 (2026-10-30) — 상대가 입력창에 쓰는 동안 채팅방 맨 아래에 그 사람의 마스티콘이 작게
 * 서고 점 세 개가 움직인다(인스타 DM 처럼). 일반 · 비밀, 1:1 · 단톡 네 방 모두.
 *
 * ## 길
 *
 * 보내는 쪽은 입력하는 동안 {@link TYPING_PING_INTERVAL_MS} 마다 `POST /typing`(start)을 보내고,
 * 입력창이 비면(지웠거나 보냈다) stop 을 보낸다. 서버는 **저장하지 않고** 지금 접속한 사람에게만
 * WS `typing` 이벤트로 넘긴다(server `relay_typing`). 받는 쪽은 start 를 받으면
 * {@link TYPING_SHOW_MS} 동안 보이고, stop · 그 사람의 새 메시지 · 시간이 지나면 내린다.
 *
 * 보내는 내용은 "누가 · 어느 방에서 · 쓰는 중" 과 내가 고른 마스티콘(무늬 설정)뿐이다 — 글자는 싣지
 * 않는다. 비밀방도 같다.
 *
 * 옛 서버(`/typing` 이 없다)면 404 — 그 뒤 {@link TYPING_UNSUPPORTED_RETRY_MS} 동안 보내지 않는다.
 * 다시 로그인하거나 소켓이 다시 붙으면(서버를 새로 올렸을 수 있다) 곧바로 다시 해 본다 (2026-10-31).
 * 옛 앱은 모르는 WS 이벤트를 무시한다(WS 경계는 타입을 거르지 않는다).
 */

/** 입력하는 동안 start 를 다시 보내는 간격. 받는 쪽 표시 시간({@link TYPING_SHOW_MS})보다 짧아야 끊기지 않는다. */
export const TYPING_PING_INTERVAL_MS = 3000;
/** start 하나로 보이는 시간 — 다음 start 가 안 오면(앱을 닫음 · 망 끊김) 이만큼 뒤에 저절로 내린다. */
export const TYPING_SHOW_MS = 6000;

/**
 * 서버 `TYPING_MAX_PEERS` 와 같다 — 요청 하나에 실을 수 있는 사람 수. 단톡은 1000명까지라 넘으면
 * 이만큼씩 나눠 보낸다 (2026-10-31). 예전에는 앞에서부터 이만큼에게만 알렸다.
 */
export const TYPING_MAX_PEERS = 100;

/**
 * stop · 메시지 뒤 이만큼 안에 온 start 는 버린다 (2026-10-31). 요청은 따로따로 가서 순서가 바뀔 수
 * 있다 — 늦게 닿은 start 가 stop · 메시지 뒤에 오면 이미 멈춘 사람이 {@link TYPING_SHOW_MS} 동안
 * "쓰는 중" 으로 남았다. 정말 다시 쓰기 시작했다면 다음 start({@link TYPING_PING_INTERVAL_MS} 뒤)가 세운다.
 */
export const TYPING_RESTART_GUARD_MS = 1500;

/** start 요청의 시간 제한 (2026-10-31) — 늦게 닿는 start 는 쓸모가 없다(위 순서 뒤바뀜의 원인이다). */
export const TYPING_START_TIMEOUT_MS = 2000;

/**
 * 옛 서버(`/typing` 없음 · 404)로 판명난 뒤 다시 해 보기까지 (2026-10-31). 예전에는 앱이 켜져 있는
 * 동안 영영 안 보냈다 — 새 앱이 아직 안 올린 서버에 붙어 있으면, 서버를 올린 뒤에도 며칠씩 꺼져 있었다.
 */
export const TYPING_UNSUPPORTED_RETRY_MS = 10 * 60 * 1000;

/** 받는 쪽 표시 키 — 일반/비밀 + 방(단톡 · 비밀 1:1 은 방 id, 일반 1:1 은 상대 = 보낸 사람). */
export function typingKey(secret: boolean, conversationId: string): string {
  return `${secret ? 's' : 'n'}:${conversationId}`;
}

// ───────────────────────────── 받는 쪽 ─────────────────────────────

export interface Typer {
  userId: string;
  masticon: MasticonId;
  /** 이 시각(ms)이 지나면 내린다. */
  until: number;
}

interface TypingState {
  /** 표시 키 → (사람 → 쓰는 중). */
  byKey: Record<string, Record<string, Typer>>;
  noteTyping(key: string, userId: string, masticon: MasticonId, now: number): void;
  stopTyping(key: string, userId: string, now?: number): void;
  /** 그 사람을 모든 방에서 내린다 — 메시지를 보냈다(이제 쓰는 중이 아니다). */
  clearUser(userId: string, now?: number): void;
  reset(): void;
}

/**
 * 마지막으로 내린 시각 (2026-10-31 · {@link TYPING_RESTART_GUARD_MS}) — `${표시 키}|${사람}`(stop) 과
 * `*|${사람}`(메시지를 보냄 · 모든 방). 화면이 읽지 않으니 저장소 밖에 둔다. 사람은 소문자.
 */
const lastClearedAt = new Map<string, number>();
/** 이만큼 쌓이면 지난 기록을 쓸어 낸다 — 거르는 창이 짧아 오래된 기록은 쓸모가 없다. */
const CLEARED_MEMORY_MAX = 256;
const ALL_ROOMS = '*';

function clearedKey(key: string, userId: string): string {
  return `${key}|${userId.toLowerCase()}`;
}

function noteCleared(mapKey: string, now: number): void {
  if (lastClearedAt.size >= CLEARED_MEMORY_MAX) {
    for (const [k, at] of lastClearedAt) {
      if (now - at >= TYPING_RESTART_GUARD_MS) lastClearedAt.delete(k);
    }
  }
  lastClearedAt.set(mapKey, now);
}

/** 방금(stop · 메시지 뒤 {@link TYPING_RESTART_GUARD_MS} 안) 내린 사람인가. */
function clearedRecently(key: string, userId: string, now: number): boolean {
  const at = Math.max(
    lastClearedAt.get(clearedKey(key, userId)) ?? Number.NEGATIVE_INFINITY,
    lastClearedAt.get(clearedKey(ALL_ROOMS, userId)) ?? Number.NEGATIVE_INFINITY,
  );
  const elapsed = now - at;
  return elapsed >= 0 && elapsed < TYPING_RESTART_GUARD_MS;
}

export const useTypingStore = create<TypingState>((set) => ({
  byKey: {},
  noteTyping: (key, userId, masticon, now) =>
    set((s) => ({
      byKey: {
        ...s.byKey,
        [key]: { ...s.byKey[key], [userId]: { userId, masticon, until: now + TYPING_SHOW_MS } },
      },
    })),
  stopTyping: (key, userId, now = Date.now()) => {
    noteCleared(clearedKey(key, userId), now);
    set((s) => {
      const room = s.byKey[key];
      if (room?.[userId] === undefined) return s;
      const { [userId]: _gone, ...rest } = room;
      return { byKey: { ...s.byKey, [key]: rest } };
    });
  },
  clearUser: (userId, now = Date.now()) => {
    noteCleared(clearedKey(ALL_ROOMS, userId), now);
    set((s) => {
      let changed = false;
      const next: Record<string, Record<string, Typer>> = {};
      for (const [key, room] of Object.entries(s.byKey)) {
        if (room[userId] === undefined) {
          next[key] = room;
          continue;
        }
        changed = true;
        const { [userId]: _gone, ...rest } = room;
        next[key] = rest;
      }
      return changed ? { byKey: next } : s;
    });
  },
  reset: () => {
    lastClearedAt.clear();
    set({ byKey: {} });
  },
}));

/**
 * 아직 시간이 남은 사람들(먼저 쓰기 시작한 순서는 신경 쓰지 않는다 — 이름순으로 고정).
 *
 * `allow` 를 주면 그 사람들만 남긴다 (2026-10-31) — 1:1 은 상대 한 명, 단톡은 멤버. 표시 키의 방 id 는
 * **보낸 사람이 정한 값**이고 서버는 보낸 사람 ↔ 받는 사람 사이만 본다 — 나에게 메시지를 보낼 수 있는
 * 아무나(공개 계정이면 모르는 사람도) 친구와의 1:1 키나 아는 단톡 id 로 "쓰는 중" 을 띄울 수 있었다.
 * 없으면(undefined) 거르지 않는다.
 */
export function activeTypers(
  room: Record<string, Typer> | undefined,
  now: number,
  selfId: string,
  allow?: readonly string[],
): Typer[] {
  if (!room) return [];
  const allowed = allow === undefined ? null : new Set(allow.map((u) => u.toLowerCase()));
  return Object.values(room)
    .filter(
      (t) =>
        t.until > now &&
        t.userId.toLowerCase() !== selfId.toLowerCase() &&
        (allowed === null || allowed.has(t.userId.toLowerCase())),
    )
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

function toMasticon(value: unknown): MasticonId {
  return typeof value === 'string' && (MASTICON_IDS as readonly string[]).includes(value)
    ? (value as MasticonId)
    : 'lime';
}

/** WS `typing` 이벤트 한 장을 저장소에 반영한다. 모양이 이상하면 버린다. */
export function applyTypingEvent(event: unknown, now: number): void {
  if (typeof event !== 'object' || event === null) return;
  const e = event as Record<string, unknown>;
  const sender = e.sender;
  if (typeof sender !== 'string' || sender.length === 0) return;
  // 내가 차단한 사람은 그리지 않는다 (2026-10-31) — 서버 관계 게이트는 잠깐 캐시라 차단 직후에도 넘어올
  // 수 있다. 표시뿐이라 저장분만 차단이라고 해도(낡았을 수 있어도) 거른다.
  if (isBlockedUser(sender)) return;
  const secret = e.secret === true;
  const conversation =
    typeof e.conversation_id === 'string' && e.conversation_id.length > 0
      ? e.conversation_id
      : sender;
  const key = typingKey(secret, conversation);
  const store = useTypingStore.getState();
  if (e.state === 'stop') store.stopTyping(key, sender, now);
  else if (!clearedRecently(key, sender, now)) {
    store.noteTyping(key, sender, toMasticon(e.masticon), now);
  }
}

/**
 * 앱 전역 — WS `typing` 이벤트를 받고, 누가 메시지를 보내면 그 사람의 '작성 중' 을 내린다. 로그인 셸에
 * 한 번 마운트한다(`(app)/_layout.tsx`).
 *
 * 로그인(마운트) · 소켓이 다시 붙을 때(`ws_open`)는 "옛 서버" 판정을 지운다 (2026-10-31) — 그 사이
 * 서버가 새로 올라갔을 수 있다(배포는 소켓을 끊는다).
 */
export function useTypingEvents(): void {
  useEffect(() => {
    clearTypingUnsupported();
    const offTyping = chatSocket.onType('typing', (event) => applyTypingEvent(event, Date.now()));
    const offOpen = chatSocket.onType('ws_open', () => clearTypingUnsupported());
    const offMessage = onIncomingNormalMessage(({ senderId }) =>
      useTypingStore.getState().clearUser(senderId),
    );
    return () => {
      offTyping();
      offOpen();
      offMessage();
      useTypingStore.getState().reset();
    };
  }, []);
}

// ───────────────────────────── 보내는 쪽 ─────────────────────────────

export interface TypingTarget {
  /** 알릴 사람 — 1:1 은 상대, 단톡은 나를 뺀 멤버. */
  peers: readonly string[];
  /**
   * 받는 앱이 표시할 방 — 일반 1:1 · 옛 비밀 1:1 은 null(보낸 사람이 곧 방), 그 밖은 방 id.
   * 비밀 1:1 은 {@link secretDirectTypingConversationId}.
   */
  conversationId: string | null;
  secret: boolean;
}

/**
 * 비밀 1:1 이 '작성 중' 에 실을 방 id (2026-10-31). 방장별 방(`sd_…`)은 그 id 를 싣는다 — 같은 상대와
 * 방이 둘일 수 있다. 옛 비밀 1:1(방 id 가 `sd_` 형식이 아니다)은 null — 그 방 id 는 양쪽에서 **각자
 * 상대 이름**이라(A 쪽은 'B', B 쪽은 'A') 'B' 를 실으면 B 가 엉뚱한 키(s:B)에 적고 화면은 s:A 를 읽어
 * 어느 쪽에도 안 보였다. null 이면 받는 쪽이 보낸 사람을 방으로 쓴다(s:A) — B 화면의 방 id 와 같다.
 */
export function secretDirectTypingConversationId(roomId: string): string | null {
  return isSecretDirectRoomId(roomId) ? roomId : null;
}

// 옛 서버(`/typing` 없음)로 판명나면 이 시각(ms)까지 보내지 않는다 — 0 이면 보낸다 (2026-10-31 ·
// 예전에는 앱이 켜져 있는 동안 영영 안 보냈다).
let typingUnsupportedUntil = 0;

function clearTypingUnsupported(): void {
  typingUnsupportedUntil = 0;
}

/** 테스트 격리용 — 프로덕션에서 부르지 않는다. */
export function __resetTypingSupport(): void {
  clearTypingUnsupported();
}

export function postTyping(target: TypingTarget, state: 'start' | 'stop'): void {
  if (Date.now() < typingUnsupportedUntil || target.peers.length === 0) return;
  const masticon = useVeilPatternStore.getState().pattern;
  // 서버는 요청 하나에 TYPING_MAX_PEERS 명까지 받는다 — 큰 단톡은 나눠 보낸다 (2026-10-31). 서버는
  // 받는 사람 묶음마다 따로 거르므로(`relay_typing` 의 거르기 키) 나눈 요청끼리 서로 막지 않는다.
  for (let i = 0; i < target.peers.length; i += TYPING_MAX_PEERS) {
    const body: Record<string, unknown> = {
      peer_user_ids: target.peers.slice(i, i + TYPING_MAX_PEERS),
      conversation_id: target.conversationId,
      secret: target.secret,
      state,
      masticon,
    };
    apiClient
      .request(endpoints.typing, {
        method: 'POST',
        body,
        // 늦게 닿는 start 는 stop · 메시지 뒤에 도착해 멈춘 사람을 다시 세운다 — 짧게 끊는다.
        // stop 은 늦어도 닿는 편이 낫다(제한 없음).
        ...(state === 'start' ? { timeoutMs: TYPING_START_TIMEOUT_MS } : {}),
      })
      .catch((error: unknown) => {
        // 404/405 = 이 서버에는 `/typing` 이 없다. 그 밖(망 끊김 · 시간 초과 등)은 다음 start 가
        // 다시 해 본다.
        if (error instanceof ApiRequestError && (error.status === 404 || error.status === 405)) {
          typingUnsupportedUntil = Date.now() + TYPING_UNSUPPORTED_RETRY_MS;
        }
      });
  }
}

/**
 * 보내는 쪽 — 입력창 글자(`text`)를 보고 start/stop 을 보낸다. 방을 열 때 저장된 임시 글이 들어 있어도
 * 보내지 않는다 — 글자가 **바뀌어야** 쓰는 중이다. 방을 떠나거나 앱이 뒤로 가면 stop 을 보낸다.
 * `target` 이 null 이면(상대를 아직 모름) 아무것도 안 한다.
 */
export function useTypingSender(target: TypingTarget | null, text: string): void {
  const typing = useRef(false);
  const lastStartAt = useRef(0);
  const lastText = useRef(text);
  const targetRef = useRef(target);
  // 렌더마다 새 배열이어도 사람 · 방이 같으면 같은 대상이다.
  const targetKey = target
    ? `${target.secret ? 's' : 'n'}|${target.conversationId ?? ''}|${target.peers.join(',')}`
    : '';

  useEffect(() => {
    targetRef.current = target;
  });

  useEffect(() => {
    if (text === lastText.current) return;
    lastText.current = text;
    const current = targetRef.current;
    if (current === null) return;
    if (text.trim().length > 0) {
      const now = Date.now();
      if (!typing.current || now - lastStartAt.current >= TYPING_PING_INTERVAL_MS) {
        typing.current = true;
        lastStartAt.current = now;
        postTyping(current, 'start');
      }
    } else if (typing.current) {
      typing.current = false;
      postTyping(current, 'stop');
    }
  }, [text]);

  // 대상이 바뀌거나(다른 방) 화면을 떠나면, 쓰는 중이었으면 stop.
  useEffect(() => {
    const stop = () => {
      const current = targetRef.current;
      if (typing.current && current !== null) {
        typing.current = false;
        postTyping(current, 'stop');
      }
    };
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') stop();
    });
    return () => {
      sub.remove();
      stop();
    };
  }, [targetKey]);
}
