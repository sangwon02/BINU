import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';

/**
 * 강퇴 — 대상 한 명에게만 가는 폭파.
 *
 * ## 왜 폭파를 재사용하나
 *
 * 요구는 "강퇴하면 그 사람이 방 내용을 더는 못 본다" 였다. E2EE 라 서버가 대상 기기의
 * 평문을 지울 권한이 없으므로, 할 수 있는 것은 **대상 기기에게 스스로 지우라고 알리는
 * 것**뿐이다. 그 동작은 이미 폭파(`room_blast`)가 하고 있다 — 로컬 메시지 purge +
 * 모듈 슬롯 폐기. 그래서 새 배관을 만들지 않고 같은 경로에 타입만 하나 더 붙였다.
 *
 * ## 왜 peer 축인가
 *
 * 방 축(`room_id` 최상위)으로 보내면 서버가 **방 전원**에게 릴레이한다 — 한 명을
 * 내보내려다 방을 통째로 날린다. 대상만 지우려면 peer 축(`peer_user_id`)이어야 하고,
 * 어느 방을 지울지는 `payload.room_id` 로 따로 실어 보낸다(서버가 payload 를 WS
 * 이벤트 최상위로 splat 하므로 수신측이 방 축을 되찾는다).
 *
 * ## 순서
 *
 * **신호가 먼저다.** 서버의 peer 릴레이 게이트는 "친구 또는 같은 방 멤버" 를 요구하는데,
 * 멤버 행을 먼저 지우면 그 관계가 끊겨 신호가 403 으로 막힌다 — 서버에서는 쫓겨났는데
 * 그 사람 폰에는 방이 그대로 남는다.
 *
 * ## 이번 범위가 아닌 것
 *
 * 남은 멤버의 **키 교체는 하지 않는다.** 그룹 sender key seed 는 1:1 X3DH 봉투로
 * 배포되므로, 남은 사람끼리만 새 키로 갈아타려면 수신자 목록을 줄이는 경로부터 새로
 * 만들어야 한다. 그래서 지금의 강퇴는 "협조하는 앱에서는 지워진다" 까지다 —
 * 루팅·변조된 기기는 기존 키로 계속 복호할 수 있다. 어떤 메신저도 그건 못 막는다.
 */
export async function sendKickBlast(input: {
  /** 강퇴할 방 (그룹 id). */
  roomId: string;
  /** 내보낼 사람의 username. */
  targetUsername: string;
}): Promise<{ delivered: boolean }> {
  const { roomId, targetUsername } = input;
  const resp = await apiClient.request<{ delivered?: boolean }>(endpoints.signals, {
    method: 'POST',
    body: postSignalRequestSchema.parse({
      type: 'room_kick_blast',
      // 신호 계약상 필수 슬롯. 강퇴는 메시지 단위가 아니라 방 단위 사건이라 가리킬
      // 메시지가 없어 방 id 를 그대로 쓴다(폭파와 같은 규율).
      local_message_id: roomId,
      // ⚠️ 최상위 `room_id` 를 실으면 방 **전원**에게 간다. 반드시 peer 축이어야 한다.
      peer_user_id: targetUsername,
      payload: { room_id: roomId },
    }),
  });
  // peer 축은 **오프라인 큐가 없다** — 상대가 꺼져 있으면 서버가 그냥 버린다.
  // 예전에는 응답이 언제나 성공이라 방장이 그 사실을 알 수 없었고, "그 사람
  // 기기에서 대화가 삭제됩니다" 라는 안내만 보고 실제로는 아무 일도 안 일어난
  // 경우를 구분할 수 없었다 (2026-08-16 감사).
  //
  // 구버전 서버는 이 필드를 안 준다 — 그때는 예전처럼 성공으로 본다.
  return { delivered: resp?.delivered !== false };
}
