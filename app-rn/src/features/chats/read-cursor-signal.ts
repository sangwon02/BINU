import { ApiRequestError } from '@/api/client';
import type { PostSignalVars } from '@/api/hooks/useMessages';

import { isEpochRoomId } from './epoch/epoch-room-id';
import { isSecretDirectRoomId } from './secret-direct-room-id';
import { secretDirectRoomScope } from './signal-axis';

/**
 * 읽음 커서 신호의 **모양과 규칙** — 방 화면(`use-read-receipts`)과 앱 전역 처리
 * (`app-read-cursor-handler`)가 함께 쓴다 (2026-10-27).
 *
 * 예전엔 방 화면 안에만 있었다. 방 밖(채팅 목록 · 다른 화면)에서 온 커서는 받을 곳이 없어
 * 버려졌고, 상대의 "네 커서도 알려 줘"(`req`)도 그 방을 열어 둔 순간에만 답했다 — 읽음 "1" 이
 * 방을 다시 열 때까지 안 사라지던 원인이다. 앱 전역 처리가 같은 모양으로 보내고 받도록
 * 규칙을 한 곳에 둔다.
 */

/** 읽음 커서 시그널 타입. 서버는 type 을 검사하지 않고 방 참여자에게 그대로 흘린다. */
export const READ_CURSOR_SIGNAL = 'read_cursor';

/**
 * "네 커서도 알려 줘" 요청 플래그.
 *
 * 커서는 값이 전진할 때만 나가므로, 한쪽이 끊겼다 돌아오거나 방에 다시 들어와서 읽음
 * 정보를 잃으면 상대는 보낼 것이 없다 — 이미 읽었기 때문이다. 그래서 방에 들어갈 때와
 * 재연결 직후에는 내 커서를 `req: 1` 로 보내고, 그걸 받은 쪽이 자기 커서를 `req: 0`
 * 으로 한 번 되쏜다. 응답에는 다시 요청을 달지 않으므로 왕복은 1회로 끝난다.
 */
export const CURSOR_REQ_FIELD = 'req';

/** 프레임이 "네 커서도 알려 줘" 를 달았나. */
export function cursorRequested(frame: object): boolean {
  return Number((frame as Record<string, unknown>)[CURSOR_REQ_FIELD]) === 1;
}

/**
 * 서버가 /ws 접속 때 **다시 준** 1:1 커서라는 표시 (2026-10-27 · server
 * `PEER_READ_CURSOR_REPLAY_FIELD`). 라이브 프레임에는 없다.
 *
 * 열린 비밀 1:1 방 화면은 방을 지목하지 않은 커서도 받는다(방 필드를 안 싣는 옛 발신 빌드 호환).
 * 일반 1:1 커서의 재생도 방을 지목하지 않아서, 비밀 방을 연 채 재접속할 때마다 상대가 일반 방에서
 * 읽은 시각이 비밀 메시지의 "1" 을 지웠다. 그래서 재생은 방 화면이 받지 않고 앱 전역 처리
 * (`app-read-cursor-handler`)가 엄격한 판정으로 기록한다. 재생은 `/ws?read_cursor_replay=1` 로
 * 붙은 새 앱에만 오므로 옛 앱은 이 칸을 보지 않는다.
 */
export const CURSOR_REPLAY_FIELD = 'replay';

/** 서버가 다시 준 프레임인가 — 서버는 `true` 로만 싣는다. */
export function cursorReplayed(frame: object): boolean {
  return (frame as Record<string, unknown>)[CURSOR_REPLAY_FIELD] === true;
}

/**
 * 비밀 1:1 방으로 온 커서 프레임이 **어느 방 것이라고 말하는가** — 모르면 null
 * (2026-10-20).
 *
 * 1. 방 필드 — 새 발신측이 payload 에 실은 `room_id` 를 서버가 top-level 로 펴 준 값.
 * 2. `local_message_id` 가 비밀 1:1 방 id 형식이면 그 값 — 발신측은 이 자리에 늘 자기
 *    대화 id 를 채워 왔고(`readCursorSignalVars`), 비밀 1:1 의 대화 id 는 양쪽이 같은 방
 *    id 다. 그래서 방 필드를 안 싣는 옛 빌드의 프레임도 방을 가려낼 수 있다.
 *
 * 그 밖의 `local_message_id`(옛 빌드의 상대 username 등)는 방 id 형식이 아니라 null 로
 * 떨어진다 — 예전처럼 상대만 본다.
 */
export function cursorTargetRoom(room: string | null, localMessageId: unknown): string | null {
  if (room !== null && room !== '') return room;
  if (
    typeof localMessageId === 'string' &&
    (isSecretDirectRoomId(localMessageId) || isEpochRoomId(localMessageId))
  ) {
    return localMessageId;
  }
  return null;
}

export interface ReadCursorTarget {
  /** 저장 · 표시 축 — 방 id (1:1 은 상대 username · 비밀 1:1 은 `sd_…` · 그룹은 그룹 id). */
  conversationId: string;
  /** `'peer'` 1:1 (POST /signals · peer_user_id) · `'room'` 그룹 (room_id). */
  signalAxis: 'peer' | 'room';
  /** 라우팅 슬롯에 실을 값 — 미지정이면 `conversationId` (비밀 1:1 은 상대 username). */
  signalTargetId?: string;
}

/** 커서 한 번의 `POST /signals` 요청. `req` 면 상대에게 "네 것도 알려 줘" 를 함께 요청한다. */
export function readCursorSignalVars(
  target: ReadCursorTarget,
  upTo: number,
  req: boolean,
): PostSignalVars {
  const { conversationId, signalAxis, signalTargetId } = target;
  // 1:1 (P2-CD 이후 서버 방 없음) · peer_user_id · 축 · 사용. 그룹은 · room_id.
  const routingId = signalTargetId ?? conversationId;
  const axisFields = signalAxis === 'peer' ? { peerUserId: routingId } : { roomId: routingId };
  return {
    type: READ_CURSOR_SIGNAL,
    // 이 시그널은 특정 메시지가 아니라 커서라, 대상 메시지 id 가 없다. 서버 계약이
    // local_message_id 를 요구하므로 대화 id 를 넣어 자리만 채운다.
    localMessageId: conversationId,
    ...axisFields,
    payload: {
      up_to_ts: upTo,
      ...(req && { [CURSOR_REQ_FIELD]: 1 }),
      // 비밀 1:1 은 같은 상대와 방이 둘일 수 있어 어느 방 커서인지 방 id 를 함께
      // 싣는다 (2026-10-20). 그룹(방 축)은 서버가 방 필드를 이미 채운다.
      ...(signalAxis === 'peer' && secretDirectRoomScope(conversationId)),
    },
  };
}

// ── 열린 방 ─────────────────────────────────────────────────────────

/**
 * 지금 화면에 열려 있는 방 — 방 id(소문자) → 열린 횟수.
 *
 * 열린 방의 커서는 방 화면(`use-read-receipts`)이 받고 답한다. 앱 전역 처리는 **열려 있지
 * 않은 방**만 맡아 둘이 같은 프레임을 두 번 처리(특히 `req` 에 두 번 답)하지 않게 한다.
 * 같은 방이 잠깐 두 번 마운트될 수 있어(화면 전환 중) 횟수로 센다.
 *
 * 소문자로 센다 — 일반 1:1 의 방 id 는 상대 username 이고, 앱의 사용자 동일성은 대소문자를
 * 가리지 않는다(`sameUsername`). 그룹 · 비밀 1:1 id 는 원래 소문자 hex 다.
 */
const openRooms = new Map<string, number>();

/** 방이 열렸다 — 닫을 때 부를 함수를 돌려준다(여러 번 불러도 한 번만 닫는다). */
export function markReadCursorRoomOpen(roomId: string): () => void {
  const key = roomId.toLowerCase();
  openRooms.set(key, (openRooms.get(key) ?? 0) + 1);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const left = (openRooms.get(key) ?? 1) - 1;
    if (left <= 0) openRooms.delete(key);
    else openRooms.set(key, left);
  };
}

export function isReadCursorRoomOpen(roomId: string): boolean {
  return openRooms.has(roomId.toLowerCase());
}

/** 테스트 격리. */
export function __resetReadCursorOpenRoomsForTest(): void {
  openRooms.clear();
}

// ── 재시도 ──────────────────────────────────────────────────────────

/**
 * 커서 전송 재시도 간격 (2026-10-27) — 최대 3번.
 *
 * 전송이 실패하면 **상대 화면의 안읽은 숫자가 영영 안 내려간다**. 커서는 다음 메시지를 읽을
 * 때까지 다시 나가지 않기 때문이다. 망이 잠깐 흔들린 것이라면 몇 초 뒤 다시 보내면 된다.
 */
export const READ_CURSOR_RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const;

/**
 * 다시 보내 볼 만한 실패인가 — 네트워크 · 시간 초과 · 서버 일시 오류(5xx)만.
 *
 * 401 · 403(관계 없음) · 400 처럼 다시 보내도 같은 결과인 실패는 건드리지 않는다. 특히 401 을
 * 되풀이하면 세션 만료 처리만 거듭 부른다.
 */
export function isRetryableReadCursorError(err: unknown): boolean {
  if (err instanceof ApiRequestError) return err.status === 0 || err.status >= 500;
  // fetch 자체가 실패(망 끊김)하면 RN 은 `TypeError: Network request failed` 를 던진다.
  if (err instanceof TypeError) return true;
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' && /network request failed|timed out/i.test(message);
}

/** `attempt` 번째 실패(0부터) 뒤 기다릴 시간 — 다시 보내지 않을 실패거나 다 썼으면 null. */
export function readCursorRetryDelay(err: unknown, attempt: number): number | null {
  if (!isRetryableReadCursorError(err)) return null;
  return READ_CURSOR_RETRY_DELAYS_MS[attempt] ?? null;
}
