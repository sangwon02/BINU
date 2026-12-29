import { createRecentIdStore, pushRecentId } from '@/lib/recent-ids';

import {
  reconcileRowMarks,
  toRowMarks,
  type RequestRowRef,
  type RowMarks,
} from './request-row-marks';

/**
 * Contact Request 모달을 **이미 한 번 띄운** 요청 — 2026-10-22 사용자 지시:
 * "모달 알림은 처음에만 띄우고, 이후에는 사용자가 목록에서 알아서 처리".
 *
 * 한 번 보여 준 요청은 앱을 다시 켜도 모달로 안 띄운다. 처리는 친구 탭 헤더의 요청
 * 아이콘 → `/friend-requests` 화면 몫이다. 비밀이 아니라 MMKV 에 둔다.
 *
 * 계정마다 따로 센다(키에 내 username) — 한 기기에서 계정을 바꾸면 다른 사람의
 * 요청 기록이 섞이지 않게. 200개면 미처리 요청이 그보다 많을 일은 없다.
 *
 * ⚠️ 2026-10-27: 표시는 요청 id 가 아니라 **그 줄**(id + 만든 시각)에 단다(`request-row-marks`).
 * id 는 두 사람마다 고정이라, 예전에는 한 번 띄운 요청을 거절한 뒤 같은 사람이 다시 보낸 요청이
 * 모달 없이 묻혔다. 옛 앱이 적은 id 만의 표시는 다음 목록에서 그 줄에 묶이거나(아직 있으면)
 * 지워진다(없으면) — 업데이트해도 이미 띄운 요청이 다시 뜨지 않는다.
 */
const SEEN_LIMIT = 200;

function storeFor(username: string) {
  return createRecentIdStore({
    mmkvId: 'binu.contact-request',
    key: `contact-request.seen.${username}`,
    limit: SEEN_LIMIT,
  });
}

export function loadSeenContactRequests(username: string): RowMarks {
  return toRowMarks(storeFor(username).load());
}

/** 모달에 띄운 줄을 적는다 — `requestRowKey` 로 만든 값. */
export function markContactRequestSeen(username: string, rowKey: string): void {
  const store = storeFor(username);
  const ids = store.load();
  if (ids.includes(rowKey)) return;
  store.save(pushRecentId(ids, rowKey, SEEN_LIMIT));
}

/** 받은 목록을 새로 받았다 — 지워진 줄의 표시는 지우고 옛 id 표시는 줄에 묶는다. */
export function reconcileSeenContactRequests(
  username: string,
  received: readonly RequestRowRef[],
): void {
  const store = storeFor(username);
  const next = reconcileRowMarks(store.load(), received);
  if (next !== null) store.save(next);
}
