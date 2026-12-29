import type { PostSignalResponse } from '@/api/hooks/useMessages';

/**
 * 상대가 꺼져 있어 **전달되지 못한** 1:1 읽음 커서 (2026-10-27) — 상대가 접속하면 한 번 다시 보낸다.
 *
 * 1:1 커서는 서버에 큐가 없는 라이브 릴레이다(`_queue_signal_for_peer`). 상대 앱이 꺼져 있으면
 * 서버가 버리고 응답에 `delivered: false` 를 싣는다. 그런데 커서는 다음 메시지를 읽을 때까지
 * 다시 나가지 않아서, 상대가 앱을 다시 켜도 내 읽음이 안 가고 상대 화면의 "1" 이 남았다.
 * 상대가 그 방을 열어 `req` 를 보내야만 풀렸다.
 *
 * 그래서 (방, 상대, 커서) 를 기억해 두고, 서버가 친구 접속을 알리면(`presence_change` ·
 * online) 그때 한 번 다시 보낸다. 서버에는 아무것도 저장하지 않는다 — 기억은 이 앱의 RAM 에만
 * 있고, 앱이 꺼지면 사라진다(그때는 상대의 `req` 가 여전히 안전망이다).
 */

export interface UndeliveredReadCursor {
  /** 저장 축 방 id (일반 1:1 = 상대 username · 비밀 1:1 = `sd_…`). */
  roomId: string;
  /** 라우팅 상대 username. */
  peer: string;
  upTo: number;
}

/** 방 id → 가장 최근에 전달 못 한 커서. 방마다 하나면 된다(커서는 큰 값이 앞의 것을 대신한다). */
const undelivered = new Map<string, UndeliveredReadCursor>();

/**
 * 1:1 커서 전송 결과를 기록한다. `delivered: false` 면 기억하고, 전달됐으면 그 값까지 지운다.
 * 칸이 없는 응답(옛 서버)은 전달 여부를 모르므로 건드리지 않는다.
 */
export function noteReadCursorDelivery(
  entry: UndeliveredReadCursor,
  response: PostSignalResponse | undefined | null,
): void {
  const delivered = response?.delivered;
  if (delivered === undefined) return;
  const existing = undelivered.get(entry.roomId);
  if (delivered === false) {
    if (existing === undefined || existing.upTo <= entry.upTo) undelivered.set(entry.roomId, entry);
    return;
  }
  // 전달됐다 — 그 값 이하로 기억해 둔 것은 더 보낼 필요가 없다.
  if (existing !== undefined && existing.upTo <= entry.upTo) undelivered.delete(entry.roomId);
}

/** 이 상대에게 전달 못 한 커서들을 꺼낸다(꺼낸 것은 지운다 — 다시 보내는 것은 한 번). */
export function takeUndeliveredReadCursors(peer: string): UndeliveredReadCursor[] {
  const who = peer.toLowerCase();
  const out: UndeliveredReadCursor[] = [];
  for (const [roomId, entry] of undelivered) {
    if (entry.peer.toLowerCase() !== who) continue;
    out.push(entry);
    undelivered.delete(roomId);
  }
  return out;
}

/** 로그아웃 · 계정 전환 — 이전 계정의 기억을 남기지 않는다. */
export function clearUndeliveredReadCursors(): void {
  undelivered.clear();
}

/** 테스트용 — 지금 기억하고 있는 것. */
export function __undeliveredReadCursorsForTest(): UndeliveredReadCursor[] {
  return [...undelivered.values()];
}
