/**
 * "OOO님이 초대되었습니다" 를 **방 안 사람들에게 알리는 신호**.
 *
 * 나감 알림(`leave-notice-signal`)의 정확한 짝이다 — 같은 `POST /signals` 릴레이,
 * 같은 방 축, 같은 `system-notice-store` 로 떨어진다. 나가는 줄과 들어오는 줄이
 * 서로 다른 방식으로 그려지면 대화 흐름에서 둘이 따로 놀기 때문이다.
 *
 * ## 그룹 전용이다
 *
 * 1:1 에는 "초대" 라는 사건이 없다. 그래서 방 축만 쓰고, peer 축 분기가 없다
 * (나감 신호는 비밀 1:1 때문에 두 축을 다 갖는다).
 *
 * ## 표시명을 함께 싣는 이유
 *
 * 나감 신호와 같다 — 받는 쪽은 **초대된 사람을 아직 모른다**(친구가 아니고, 방금
 * 들어와서 멤버 캐시에도 없다). 아이디로 폴백하면 `uxe99po2s1p6x님이 초대되었습니다`
 * 가 뜬다. 초대하는 쪽은 친구 목록에서 고른 참이라 표시명을 확실히 안다.
 *
 * ## 보내는 사람도 자기 화면에 띄운다
 *
 * 나감은 "내가 나갔습니다" 를 내 화면에 띄우지 않는다(내가 그 방을 떠나므로 볼 일이
 * 없다). 초대는 반대다 — 초대한 사람은 그 방에 그대로 있고, 자기가 부른 사람이
 * 들어왔다는 줄은 **봐야 한다**. 그래서 수신 핸들러가 발신자 자신을 걸러내지 않는다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';

import { isGroupRoomId } from './group-model';

/** 신호 `type`. 서버는 해석하지 않고 그대로 중계한다. */
export const ROOM_INVITE_SIGNAL = 'room_invite';

export interface SendInviteNoticeInput {
  /** 초대가 일어난 방. 그룹(`sg_` · `g_`) 만 의미가 있다. */
  roomId: string;
  /** 초대된 사람의 username. */
  inviteeId: string;
  /** 초대된 사람의 표시명. 비면 받는 쪽이 자기 캐시로 폴백한다. */
  displayName: string;
}

/**
 * 초대 사실을 방에 알린다. **fire-and-forget** — 실패해도 초대 자체를 막지 않는다.
 *
 * 나감 신호와 같은 규율이다: 알림은 편의 기능이라, 이걸 기다리다 초대가 늦어지거나
 * 실패하면 손해가 더 크다. 초대는 이미 서버 멤버 등록과 키 배포까지 끝난 뒤다.
 */
export function sendInviteNotice(input: SendInviteNoticeInput): void {
  const { roomId, inviteeId, displayName } = input;
  if (roomId === '' || inviteeId === '') return;
  // 그룹이 아니면 초대라는 사건이 없다.
  if (!isGroupRoomId(roomId)) return;

  const body = postSignalRequestSchema.parse({
    type: ROOM_INVITE_SIGNAL,
    local_message_id: roomId,
    room_id: roomId,
    payload: { display_name: displayName, target_username: inviteeId },
  });

  // ⚠️ release 에서도 남긴다 — 받는 쪽 로그와 짝을 맞춰야 "몇 번 보냈나 / 몇 번 왔나"
  // 를 가를 수 있다 (나감 신호와 같은 이유).
  console.warn(`[invite-notice] 발신 · room=${roomId} · invitee=${inviteeId}`);
  void apiClient.request(endpoints.signals, { method: 'POST', body }).catch(() => {
    // 조용히 삼킨다 — 알림 실패가 초대를 막으면 안 된다.
  });
}
