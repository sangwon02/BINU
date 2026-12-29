/**
 * 채팅방 메시지를 **쪽 단위로** 읽기 위한 공용 조각 (2026-10-22).
 *
 * 비밀방 행은 한 통씩 작성자 K_author 로 봉인돼 저장되고, 읽을 때 한 통씩 푼다
 * (`SqliteSecretGroupMessageDao.rowToMessage` · `SqliteSecretSignalMessageDao.rowToMessage`).
 * 예전엔 방을 열 때 · K_author 가 도착할 때 · 회수 1초 타이머가 돌 때마다 **방 전체**를
 * 다시 읽어 전부 풀었다 — 메시지가 쌓인 비밀 단톡이 느려진 원인이다(에뮬 실측: 3000통
 * 방에서 한 번에 약 160ms, 수신 한 통마다 화면이 0.6~0.9초 멈춤).
 *
 * 이제 화면에 필요한 최근 {@link ROOM_PAGE_SIZE} 통만 풀고, 위로 올리면 그 위
 * 한 쪽을 더 푼다. 일반방도 같은 방식이다 — 풀 것은 없지만 쌓인 방을 통째로 메모리에 올려
 * 그리던 비용이 같았다(사용자 요청 "모두 개선").
 */

/** 정렬 · 쪽 경계의 기준 — 시각이 같으면 메시지 id 로 결정적으로 가른다. */
export interface MessageCursor {
  timestamp: number;
  messageId: string;
}

/** 방이 한 번에 읽는 메시지 수 — 화면 서너 장 분량. */
export const ROOM_PAGE_SIZE = 30;

/** 오래된 것부터 — store 배열의 정렬 규칙과 같다. */
export function compareMessageCursor(a: MessageCursor, b: MessageCursor): number {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
  return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
}

/** `m` 이 `cursor` 보다 오래됐는가 (같은 메시지는 아니다). */
export function isOlderThanCursor(m: MessageCursor, cursor: MessageCursor): boolean {
  return compareMessageCursor(m, cursor) < 0;
}

/**
 * 이미 들고 있는 행에 다른 행을 합친다 — 같은 메시지 id 는 들고 있던 것이 이긴다(그 사이
 * 상태 · 본문이 바뀌었을 수 있다). 결과는 오래된 것부터.
 */
export function mergeMessageRows<T extends MessageCursor>(
  current: readonly T[],
  extra: readonly T[],
): T[] {
  const known = new Set(current.map((m) => m.messageId));
  const merged = [...extra.filter((m) => !known.has(m.messageId)), ...current];
  merged.sort(compareMessageCursor);
  return merged;
}

/** 이미 들고 있는 행 앞에 더 오래된 쪽을 붙인다 ({@link mergeMessageRows}). */
export function prependOlderPage<T extends MessageCursor>(
  current: readonly T[],
  older: readonly T[],
): T[] {
  return mergeMessageRows(current, older);
}

/** 아직 안 나간 내 메시지의 상태 — 방을 열 때 다시 보내거나 실패로 돌린다(`in-flight-sends`). */
export const UNSENT_STATUSES: readonly string[] = ['pending', 'sending', 'failed'];
