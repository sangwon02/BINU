/**
 * Normal group REST client · Phase 1 M9 B3 (PROTOCOL_SPEC § 13.3).
 *
 * P2-B Step 2 (2026-08-03) 재배선:
 *   - `POST /groups/create · /groups/invite · /groups/leave · GET /groups/{gid}/members`
 *     서버 라우터는 · P2-B Step 1 에서 · **폐기**됐다. 이 파일의 · 동일 이름 함수들
 *     (`postCreateGroup · postInviteMember · postLeaveGroup · fetchGroupMembers`)
 *     은 · 이제 · 봉인 GroupState API (`group-api.ts`) 와 · 로컬 store 로 · 재라우팅
 *     · 되어 · 상위 lifecycle 계약 (`normal-group-lifecycle-client.ts`) 은 · 그대로
 *     · 유지. 크립토 모듈 (`crypto/normal/sender-keys/server-api.ts`) 은 · 손대지
 *     · 않는다 (FROZEN · 규율).
 *   - `POST /groups/sender_key_dist · sender_key_dist/request` 는 · 여전히 · 서버
 *     · 활성 · 그대로 · 유지.
 *
 * `crypto/normal/sender-keys/server-api.ts` 가 · 이미 · JSON encode/decode 를
 * 제공하므로 · 여기선 · REST 호출만 · 담당. Bearer 토큰은 · `apiClient` 자동 주입.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  decodeSenderKeyDistributionResponse,
  encodeSenderKeyDistributionRequest,
  type SenderKeyDistributionEnvelope,
} from '@/crypto/normal/sender-keys';

import { getGroupState } from './group-api';
import { getGroupMasterKey } from './group-master-key-store';
import { unsealGroupState } from './group-state-crypto';

/** 서버 REST 계약 · JSON snake_case. */
export const NORMAL_GROUP_ENDPOINTS = {
  senderKeyDist: '/groups/sender_key_dist',
  senderKeyDistRequest: (groupId: string) =>
    `/groups/${encodeURIComponent(groupId)}/sender_key_dist/request`,
} as const;

/**
 * P2-B Step 2 (2026-08-03) · 서버 · create/invite/leave/members 라우터 · 폐기.
 * 아래 stub 들은 · 상위 lifecycle 계약 (`normal-group-lifecycle-client.ts`) 을
 * · 깨지 않도록 · shape 만 · 유지 · 실제 · 서버 · 상태 · 변경은 · 봉인
 * GroupState (`group-api.ts`) · lifecycle 층에서 · 담당한다.
 *
 * `postCreateGroup` 은 · 서버 fresh id 발급 라우터가 · 없어졌으므로 · caller 가
 * · 반드시 · `input.groupId` 를 · 넘겨야 한다 (client 발급). 상위
 * `createNormalGroup` 은 · 봉인 GroupState 를 · 먼저 · 만든 뒤 · 그 · id 를
 * · 여기 · pass-through.
 */
export interface PostCreateGroupInput {
  ownerId: string;
  initialMembers: string[];
  /**
   * P2-B Step 2 이후 · **필수**. client 발급 (봉인 GroupState 의 · id 와 · 동일).
   */
  groupId: string;
}

export interface PostCreateGroupResult {
  groupId: string;
}

/**
 * 봉인 GroupState 이후 · 서버 create 라우터는 · 없다. caller 가 · 먼저 봉인
 * · state 를 · POST 한 · 뒤 · 그 · id 를 · 이 함수에 · 넘긴다. 이 함수는
 * · 서버 · 호출 · 없이 · 그 · id 를 · 그대로 · 반환 (상위 lifecycle 계약
 * · 보존).
 */
export async function postCreateGroup(input: PostCreateGroupInput): Promise<PostCreateGroupResult> {
  if (typeof input.groupId !== 'string' || input.groupId.length === 0) {
    throw new Error('postCreateGroup: groupId is required after P2-B Step 2');
  }
  return { groupId: input.groupId };
}

/**
 * 초대받은 사람을 **서버 방 멤버로 등록**한다.
 *
 * ⚠️ 회귀 (2026-08-19): 이 함수가 통째로 no-op 이었다. 주석은 "봉인 GroupState 가
 * 멤버의 정본이라 서버 invite 라우터가 필요 없다" 고 적고 있었는데, **채팅 목록은
 * 그 정본을 안 본다** — `GET /conversations` 는 서버 `RoomMember` 행으로 만들어진다.
 *
 * 그래서 초대받은 사람은 마스터키도 SKDM 도 다 받아 놓고(실기기 로그로 확인:
 * "그룹 마스터키 설치" · "봉인 GroupState 복호 가능" · "SKDM 설치 count=2")
 * **방 자체가 목록에 안 떴다.** 제보: "초대 보내도 채팅방이 안 보여".
 *
 * 서버에는 `POST /conversations/{id}/members` 가 처음부터 있었다. 앱이 그것을
 * 부르지 않았을 뿐이다.
 *
 * 서버 규칙(`add_group_members`):
 *   • 이미 멤버면 조용히 건너뛴다 — 재초대가 안전하다.
 *   • **방장·관리자만** 부를 수 있다(403). 일반 멤버의 초대는 여기서 막힌다.
 *   • 정원 초과 409 · 없는 사용자 404.
 */
export async function postInviteMember(groupId: string, inviteeId: string): Promise<void> {
  await apiClient.request(endpoints.conversationMembers(groupId), {
    method: 'POST',
    body: { usernames: [inviteeId] },
  });
}

/**
 * 봉인 GroupState 이후 · 서버 leave 라우터는 · 없다. 상위 lifecycle 이 ·
 * PUT /groups/{gid}/state 로 · 자기를 · members 에서 · 제거 (owner 인 경우)
 * · 또는 · 로컬 · master key SecureStore 만 · 삭제 (일반 · 멤버). 남은
 * 참가자 · rekey (`rekeyOnPeerLeft`) 는 · owner 가 · WS 이벤트로 · 알림받아
 * · 처리 (P2-B 후속 · Sealed Sender 스텝).
 */
export async function postLeaveGroup(_groupId: string): Promise<void> {
  // No-op · 봉인 GroupState update 는 · 상위 lifecycle 이 · 처리.
}

export interface PostSenderKeyDistResult {
  delivered: string[];
}

/**
 * `POST /groups/sender_key_dist` — Sender Key 배포 봉투 fan-out.
 * 각 envelope 는 · 특정 수신자를 위해 · 1:1 Signal 세션 (Double Ratchet) 로
 * 봉인된 · Sealed Sender OuterEnvelope wire bytes 를 · base64 로 · 감싼 형태.
 */
export async function postSenderKeyDist(
  groupId: string,
  envelopes: SenderKeyDistributionEnvelope[],
): Promise<PostSenderKeyDistResult> {
  const bodyJson = encodeSenderKeyDistributionRequest({ groupId, envelopes });
  const raw = await apiClient.request<unknown>(NORMAL_GROUP_ENDPOINTS.senderKeyDist, {
    method: 'POST',
    body: JSON.parse(bodyJson),
  });
  const parsed = decodeSenderKeyDistributionResponse(JSON.stringify(raw));
  return { delivered: parsed.delivered };
}

/**
 * `POST /groups/{group_id}/sender_key_dist/request` — UnknownGroup · 자동
 * 복구용 · SKDM 재요청. 수신자 (requester) 가 · 그룹 메시지 도착 · 후 · 로컬 ·
 * Sender Chain 이 · 없을 때 · 호출. 서버는 · sender 에게 · WS signal 을 · push
 * · sender 앱이 · requester 에게만 · 새 SKDM 을 · 재배포. 서버 응답은 · 200 (성공)
 * · 실제 · SKDM 도착은 · WS 로 · 후속 · 비동기.
 */
export async function requestSenderKeyDist(groupId: string, senderId: string): Promise<void> {
  await apiClient.request<unknown>(NORMAL_GROUP_ENDPOINTS.senderKeyDistRequest(groupId), {
    method: 'POST',
    // `persist` (2026-11-11) — 상대가 접속해 있지 않으면 서버가 보관했다가 다음 접속 때 전한다. 이 앱은
    // 늦게 온 최신 키를 받아도 아직 못 연 앞 메시지를 잃지 않는다(건너뛴 번호 키 보관). 옛 서버는 모르는
    // 필드라 무시한다.
    body: { sender_id: senderId, persist: true },
  });
}

/**
 * P2-B Step 2 (2026-08-03) · 봉인 GroupState 로 · 재배선.
 *
 * 서버 · `GET /groups/{gid}/members` · 라우터는 · 폐기됐다. 이 함수는 · 봉인
 * · GroupState blob 을 · fetch 해 · 로컬 · master key 로 · 복호 · members
 * 배열을 · 반환한다. 로컬 · master key 가 · 없으면 (아직 · X3DH 배포 · 미수신)
 * · 빈 배열 (호출자 · rekey · fanout · 시 · no-op) — 상위 lifecycle 이
 * · 다음 · WS · master key 배포 · 도착 시 · 재시도.
 */
export async function fetchGroupMembers(groupId: string): Promise<string[]> {
  const state = await getGroupState(groupId);
  if (state === null) return [];
  const masterKey = await getGroupMasterKey(groupId);
  if (masterKey === null) return [];
  try {
    const payload = unsealGroupState(state.encryptedStateBlob, masterKey, state.pinnedOwnerPubKey);
    if (payload === null) return [];
    return payload.members;
  } finally {
    masterKey.fill(0);
  }
}
