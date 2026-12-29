/**
 * "봉인 GroupState 를 고쳤다" 는 **방장 → 남은 사람들** 통보.
 *
 * ## 왜 필요한가 (2026-08-19)
 *
 * 그룹 멤버의 정본은 봉인 GroupState 이고, 그 blob 은 **방장 키로 서명**된다. 그래서
 * 일반 멤버가 나가도 정본을 고칠 수 있는 사람은 방장뿐이고, 방장은 나감 신호를 받은
 * 뒤에야 고친다. 실측 간격이 이랬다:
 *
 *   22:57:10.121  [leave-notice] 수신          ← 모든 기기가 여기서 캐시를 무효화
 *   22:57:10.398  [group-membership] 정본 갱신  ← 0.28초 뒤
 *
 * 즉 **모두가 방장이 고치기 전에 다시 받아와** 옛 멤버 목록을 그대로 캐시했고, 그 뒤
 * 아무도 다시 무효화하지 않아 영영 그대로였다. 방장 화면만 맞았던 이유는 자기 갱신
 * 성공 직후 한 번 더 받아오는 분기를 타기 때문이다 — 제보: "방장은 1이 지워진 걸로
 * 보이는데 다른 사람은 아니네".
 *
 * 그래서 **고친 쪽이 고쳤다고 말한다.** 재시도·폴링으로 때우지 않는 이유는, 언제
 * 고쳐질지 모르는 것을 기다리는 대신 아는 사람이 알리는 쪽이 정확하고 조용하기 때문이다.
 *
 * ## 축
 *
 * 방 축이다. 서버가 남은 멤버 전원에게 중계한다. 페이로드가 필요 없다 — "다시
 * 받아와라" 는 사실 자체가 전부이고, 내용은 각자 서버에서 읽는다(정본은 하나뿐이다).
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';

import { isGroupRoomId } from './group-model';

/** 신호 `type`. 서버는 해석하지 않고 그대로 중계한다. */
export const GROUP_STATE_CHANGED_SIGNAL = 'group_state_changed';

/**
 * 정본을 고쳤음을 방에 알린다. **fire-and-forget** — 실패해도 갱신 자체는 이미 끝났다.
 *
 * 못 받은 사람은 방을 다시 열 때 정본을 새로 읽으므로 자연 복구된다. 그래서 여기서
 * 실패를 시끄럽게 다룰 이유가 없다.
 */
export function sendGroupStateChanged(roomId: string): void {
  if (roomId === '' || !isGroupRoomId(roomId)) return;

  const body = postSignalRequestSchema.parse({
    type: GROUP_STATE_CHANGED_SIGNAL,
    local_message_id: roomId,
    room_id: roomId,
  });

  console.warn(`[group-state] 정본 변경 통보 발신 · room=${roomId}`);
  void apiClient.request(endpoints.signals, { method: 'POST', body }).catch(() => {
    // 조용히 삼킨다 — 통보 실패는 다음 방 열기에서 자연 복구된다.
  });
}
