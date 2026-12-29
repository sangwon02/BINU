/**
 * "나 이 비밀 그룹의 GKEK 가 없다" 를 **멤버가 직접 신고**한다.
 *
 * ## 왜 필요한가 (2026-08-17 실측)
 *
 * GKEK 배포는 방장 → 멤버 **단방향 relay** 다:
 *   - 서버 `POST /groups/{gid}/gkek_wrap` 은 **저장하지 않는다** — 받는 사람이 그
 *     순간 접속해 있지 않으면 `_push_to_recipient` 가 그냥 버린다(오프라인 큐 없음).
 *   - 방장 앱은 방 화면 mount 마다 `fanoutGkekToMembers` 로 다시 뿌린다 —
 *     하지만 그건 **방장이** 그 방을 열었을 때 얘기다.
 *   - 멤버에게는 달라고 요청할 방법이 **하나도 없었다.**
 *
 * 그래서 멤버가 초대 시점에 앱을 안 켜 뒀거나 프레임 한 장을 놓치면, 그 방에서
 * 영영 발신하지 못했다 — `sealGroupKAuthorUnderGkek` 이 GKEK 를 못 찾아
 * `unknown_room` 을 던지고, 전송이 `SecretGroupInsertError(kauthor_missing_self)`
 * 로 죽는다. 화면에는 "전송 실패" 만 뜬다.
 *
 * 어제 SKDM 축에 같은 구멍을 메웠는데(`use-group-session-bootstrap` 의
 * `requestSenderKeysFrom`) GKEK 축에는 그 대칭이 없었다.
 *
 * ## 왜 방 축 signal 인가
 *
 * `POST /signals` 는 임의 `type` 을 그대로 중계한다(allowlist 없음). 방 축으로
 * 보내면 **서버가 오프라인 큐에 담아** 방장이 다음에 접속할 때 재생한다
 * (`_queue_signal_for_room` → OutboundMessage). peer 축은 큐가 없어서 방장이 마침
 * 접속 중이어야만 하는데, 그러면 이 기능이 고치려는 문제를 그대로 반복한다.
 *
 * 방 전원이 이 신호를 받지만 **방장만** 반응한다(로컬 owner_priv 보유 여부로 판정).
 * 서버는 방장이 누구인지 모르므로 그게 유일한 근거다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';

/** 신호 `type`. 서버는 해석하지 않고 그대로 중계한다. */
export const GKEK_REQUEST_SIGNAL = 'gkek_request';

/**
 * 같은 방에 대한 반복 요청을 접는 창.
 *
 * hydration effect 는 방 진입·모듈 재부착마다 돌고, 실패하면 다음 트리거에 또
 * 돈다. 창이 없으면 같은 신호가 무더기로 나가 방장 앱이 fanout 을 연달아 돌린다.
 * 방장이 응답해 GKEK 가 도착하기까지 한 왕복이 필요하므로 그보다 길게 잡는다.
 */
const GKEK_REQUEST_WINDOW_MS = 60_000;
const requestedAt = new Map<string, number>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetGkekRequestDedup(): void {
  requestedAt.clear();
}

/**
 * GKEK 재배포를 요청한다. **fire-and-forget** — 실패해도 화면을 막지 않는다.
 * 다음 mount 에서 같은 판정이 다시 나므로 재시도는 자연히 일어난다.
 */
export function requestGkek(groupId: string): void {
  if (groupId === '') return;
  const now = Date.now();
  const last = requestedAt.get(groupId);
  if (last !== undefined && now - last < GKEK_REQUEST_WINDOW_MS) return;
  requestedAt.set(groupId, now);

  // ⚠️ release 에서도 남긴다. 이 신호가 나갔는지 여부가 "왜 아직도 못 보내지" 를
  // 가르는 유일한 단서다 — 방장 쪽 fanout 로그와 짝을 맞춰 본다.
  console.warn(`[P2-E] GKEK 재배포 요청 · gid=${groupId}`);
  void apiClient
    .request(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: GKEK_REQUEST_SIGNAL,
        // 신호 계약상 필수 슬롯. 방 단위 사건이라 가리킬 메시지가 없어 방 id 를 쓴다.
        local_message_id: groupId,
        room_id: groupId,
      }),
    })
    .catch((err: unknown) => {
      console.warn(`[P2-E] GKEK 재배포 요청 실패 · gid=${groupId} ·`, (err as Error).message);
    });
}
