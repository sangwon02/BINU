/**
 * "OOO님이 나갔습니다" 를 **상대에게 알리는 신호**.
 *
 * ## 왜 새로 만들었나
 *
 * 방 안 시스템 알림(`system-notice-store`)은 2026-08 에 만들어 뒀는데 **트리거가 없었다.**
 * `use-realtime-list-sync` 가 `secret_group_member_left` 를 기다리고 있었지만 서버는 그
 * 이벤트를 한 번도 보낸 적이 없다(전 소스 grep 0건). 그래서 그룹조차 알림이 안 떴고,
 * 비밀 1:1 은 애초에 경로 자체가 없었다.
 *
 * 서버를 고치지 않는다. 이미 있는 `POST /signals` 릴레이가 임의 `type` 을 그대로
 * 중계하기 때문이다(서버에 allowlist 가 없다 — `room_blast` · `room_kick_blast` 가
 * 같은 방식으로 흐른다). 새 엔드포인트 없이 축만 맞추면 된다.
 *
 * ## 축
 *
 * - **비밀 1:1(`sd_`)** — peer 축. 서버에 방이 없어서 방 축 브로드캐스트 대상이 0명이다.
 *   `peer_user_id` 로 상대를 직접 지목하고 방 id 는 `payload.room_id` 에 싣는다
 *   (`kick-member.ts` 와 같은 규율 — 최상위 `room_id` 를 쓰면 서버가 방 축으로 착각한다).
 * - **그룹(`sg_` · `g_`)** — 방 축. 서버가 남은 멤버 전원에게 중계한다.
 *
 * ## 이름을 함께 싣는 이유
 *
 * 받는 쪽은 나간 사람을 **이미 목록에서 못 찾을 수 있다**(친구가 아니거나, 멤버 행이
 * 먼저 지워졌거나). 그때 아이디로 폴백하면 `u19es7mlr8um4님이 나갔습니다` 가 뜬다 —
 * 아이디가 서버 생성값이 된 뒤로는 사람이 읽을 수 없는 문자열이다. 그래서 나가는 쪽이
 * 자기 표시명을 실어 보낸다. 이 값은 어차피 상대가 이미 아는 정보다(대화 상대였다).
 *
 * ## 사건 id (2026-10-14)
 *
 * 나갈 때마다 새 `event_id` 를 싣는다. 받는 쪽은 "같은 신호가 다시 온 것"(재접속 때
 * 재생 · 두 경로 수신)과 "그 사람이 정말 또 나간 것" 을 이것으로 가른다
 * (`system-notice-store` 의 중복 판정). 이게 없을 때는 같은 사람의 나감을 **한 번만**
 * 남겨서, 상대가 늘 같은 사람인 비밀 1:1 에서는 두 번째부터 나감이 기록되지 않았다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';

import { isGroupRoomId } from './group-model';

/** 신호 `type`. 서버는 해석하지 않고 그대로 중계한다. */
export const ROOM_LEAVE_SIGNAL = 'room_leave';

/** 이번 나감 한 번을 가리키는 id — 중복 판정용이라 추측하기 어려울 필요는 없다. */
function newLeaveEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface SendLeaveNoticeInput {
  /** 나가는 방. `sd_` · `sg_` · `g_` 또는 일반 1:1 의 상대 username. */
  roomId: string;
  /** 나가는 사람의 표시명. 비면 받는 쪽이 자기 캐시로 폴백한다. */
  displayName: string;
  /** 비밀 1:1 에서 상대 username. 그룹이면 불필요. */
  peerUserId?: string;
  /** 내보내진 것인가(강퇴). 문장이 갈린다. */
  kicked?: boolean;
  /**
   * **방을 떠나는 당사자**의 username.
   *
   * 자진 나가기에서는 발신자(`sender`)와 같아서 생략해도 됐지만, 강퇴에서는 다르다 —
   * 신호를 보내는 쪽이 **방장**이고 떠나는 사람은 강퇴 대상이다. 이 값이 없으면
   * 받는 쪽이 두 가지를 동시에 틀린다 (2026-08-16 감사):
   *
   *   1. `byUserId` 에 방장이 저장돼, **방장이 한마디 하면** 그 사람이 "돌아왔다"고
   *      판정돼 `clearForUser` 가 "OOO님이 내보내졌습니다" 줄을 지워 버린다.
   *   2. 강퇴 **당사자 본인**도 방 축 릴레이로 이 신호를 받는데, 자기 제외 조건이
   *      `sender === me` 뿐이라 자기 이름의 3인칭 줄("나님이 내보내졌습니다")을 본다.
   *      (멤버 행 삭제는 `.finally()` 라 알림 시점엔 아직 멤버다.)
   */
  targetUsername?: string;
}

/**
 * 나감 사실을 상대에게 알린다. **fire-and-forget** — 실패해도 나가기 자체를 막지 않는다.
 *
 * 알림은 편의 기능이라, 이걸 기다리다 나가기가 늦어지거나 실패하면 손해가 더 크다.
 * 상대가 오프라인이면 서버가 신호를 버린다(방 축은 큐에 남는다) — 그건 받아들인다.
 * 못 받은 알림 한 줄보다 나가기가 확실히 되는 쪽이 중요하다.
 */
export function sendLeaveNotice(input: SendLeaveNoticeInput): void {
  const { roomId, displayName, peerUserId, kicked = false, targetUsername } = input;
  if (roomId === '') return;

  const isGroup = isGroupRoomId(roomId);
  // 그룹이 아니면 peer 축이라 상대를 알아야 한다 — 모르면 보낼 곳이 없다.
  if (!isGroup && (peerUserId === undefined || peerUserId === '')) return;

  // 떠나는 당사자. 자진 나가기는 발신자와 같으므로 생략 가능하고, 그때는 받는 쪽이
  // `sender` 로 폴백한다 (옛 프레임 호환).
  const target = targetUsername !== undefined && targetUsername !== '' ? targetUsername : undefined;
  const common = {
    display_name: displayName,
    kicked,
    event_id: newLeaveEventId(),
    ...(target !== undefined && { target_username: target }),
  };

  const body = postSignalRequestSchema.parse({
    type: ROOM_LEAVE_SIGNAL,
    local_message_id: roomId,
    ...(isGroup
      ? { room_id: roomId, payload: common }
      : {
          peer_user_id: peerUserId,
          // ⚠️ 방 id 는 **payload 안**에 둔다. 최상위 `room_id` 를 함께 실으면 서버가
          // 방 축으로 라우팅해 버려 비밀 1:1(서버에 방이 없음)에서는 아무에게도 안 간다.
          payload: { room_id: roomId, ...common },
        }),
  });

  // ⚠️ release 에서도 남긴다 — 받는 쪽 로그와 짝을 맞춰야 "몇 번 보냈나 / 몇 번 왔나"
  // 를 가를 수 있다.
  console.warn(`[leave-notice] 발신 · room=${roomId} · axis=${isGroup ? 'room' : 'peer'}`);
  void apiClient.request(endpoints.signals, { method: 'POST', body }).catch(() => {
    // 조용히 삼킨다 — 알림 실패가 나가기를 막으면 안 된다.
  });
}
