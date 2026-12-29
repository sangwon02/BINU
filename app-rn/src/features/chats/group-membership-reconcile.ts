/**
 * 나간 사람을 **봉인 GroupState 에서 지우는** 방장 측 배선.
 *
 * ## 왜 필요한가 (2026-08-19)
 *
 * 그룹 멤버의 정본은 봉인 GroupState 이고, 그 blob 은 **방장 개인키로 서명**된다
 * (`signGroupState(sealed, ownerPriv)`). 그래서 일반 멤버는 자기가 나가면서 그것을
 * 고칠 수 없다 — `leaveNormalGroup` 의 갱신 블록은 통째로 `ownerPriv !== null` 안에
 * 있어서 방장이 나갈 때만 돈다.
 *
 * 결과: 일반 멤버가 나가면 **아무도** 멤버 목록을 안 고쳤고, 헤더의 "N명" 이 개설
 * 시점 인원수에 영구히 고정됐다(제보: "상단바에 몇 명 있는지 반영이 안 돼").
 * 나갔다는 사실 자체는 방 축 신호로 모두가 알고 있었는데, 그걸 정본에 반영할 수
 * 있는 사람이 아무도 안 하고 있었을 뿐이다.
 *
 * 그래서 **방장 기기가 나감 신호를 받는 순간** 대신 갱신한다. 방장은 서명 키를
 * 가진 유일한 사람이고, 나감 신호는 방 축이라 방장에게도 반드시 간다.
 *
 * ## 규율
 *
 * - **방장이 아니면 아무것도 안 한다.** 서명을 못 하므로 시도 자체가 무의미하다
 *   (서버가 거절한다). 대신 각 기기는 화면 표시용으로 자기 로컬에서 뺄 수 있다.
 * - **없는 사람을 지우지 않는다.** 이미 빠져 있으면 PUT 을 건너뛴다 — 불필요한
 *   epoch 증가는 다른 기기의 캐시를 헛되이 무효화한다.
 * - **절대 던지지 않는다.** 이건 알림 처리의 곁가지다. 여기서 실패해도 "OOO님이
 *   나갔습니다" 줄은 떠야 한다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { parseGroupMembers } from '@/api/hooks/useGroups';

import { getGroupState, updateGroupState } from './group-api';
import { getGroupMasterKey, getGroupOwnerPriv } from './group-master-key-store';
import {
  sealGroupState,
  signGroupState,
  unsealGroupState,
  type GroupStatePayload,
} from './group-state-crypto';

export interface ReconcileResult {
  /** 정본을 실제로 갱신했는가. 방장이 아니거나 이미 빠져 있으면 false. */
  updated: boolean;
  reason:
    | 'not-owner'
    | 'no-master-key'
    | 'no-state'
    | 'already-absent'
    | 'already-present'
    | 'not-server-member'
    | 'inviter-not-allowed'
    | 'rejoined'
    | 'updated'
    | 'failed';
}

/**
 * `leftUserId` 를 이 그룹의 봉인 GroupState 에서 제거한다 (방장 기기에서만 성사).
 *
 * @param leaveEventAt 나간 사건의 **서버 시각**(ms · 신호의 `ts`). 주면, 그 사람이 그 뒤에
 *   **다시 들어와 있으면 빼지 않는다** (2026-10-21 · 에뮬 실측). 나감 신호는 서버에 30일 남아
 *   방장이 앱을 다시 켤 때마다 재생되는데, 그때마다 이미 재초대된 사람을 정본에서 다시 뺐다 —
 *   그 사람은 남들의 K_author 를 못 받고 자기 키 요청에도 "멤버 아님" 으로 답이 없어, 비밀
 *   단톡에서 서로의 메시지가 잠긴 채로 남았다. 두 시각 모두 서버 시계라 시계 차가 없다.
 *   나감 신호는 서버에서 나가기 **전에** 보내지므로 "지금 서버 멤버인가" 로는 가를 수 없다.
 */
export async function removeMemberFromGroupState(
  groupId: string,
  leftUserId: string,
  now: () => number = Date.now,
  leaveEventAt: number | null = null,
): Promise<ReconcileResult> {
  if (groupId === '' || leftUserId === '') return { updated: false, reason: 'failed' };

  let ownerPriv: Uint8Array | null = null;
  let masterKey: Uint8Array | null = null;
  try {
    ownerPriv = await getGroupOwnerPriv(groupId);
    // 방장이 아니면 서명을 못 한다 — 조용히 물러난다(정상 경로다).
    if (ownerPriv === null) return { updated: false, reason: 'not-owner' };

    if (leaveEventAt !== null && (await rejoinedAfter(groupId, leftUserId, leaveEventAt))) {
      return { updated: false, reason: 'rejoined' };
    }

    masterKey = await getGroupMasterKey(groupId);
    if (masterKey === null) return { updated: false, reason: 'no-master-key' };

    const server = await getGroupState(groupId);
    if (server === null) return { updated: false, reason: 'no-state' };

    const prior = unsealGroupState(server.encryptedStateBlob, masterKey, server.pinnedOwnerPubKey);
    if (prior === null) return { updated: false, reason: 'no-state' };
    if (!prior.members.includes(leftUserId)) {
      return { updated: false, reason: 'already-absent' };
    }

    const next: GroupStatePayload = {
      ...prior,
      members: prior.members.filter((id) => id !== leftUserId),
      epoch: prior.epoch + 1,
      updatedAt: new Date(now()).toISOString(),
    };
    const sealed = sealGroupState(next, masterKey, server.pinnedOwnerPubKey);
    await updateGroupState({
      groupId,
      encryptedStateBlob: sealed.encryptedBlob,
      stateSignature: signGroupState(sealed.encryptedBlob, ownerPriv),
    });
    console.warn(
      `[group-membership] 방장이 정본에서 제거 · group=${groupId} · left=${leftUserId} ` +
        `· ${prior.members.length}명 → ${next.members.length}명`,
    );
    return { updated: true, reason: 'updated' };
  } catch (err) {
    console.warn(
      `[group-membership] 정본 갱신 실패 · group=${groupId} · left=${leftUserId} ·`,
      (err as Error).message,
    );
    return { updated: false, reason: 'failed' };
  } finally {
    ownerPriv?.fill(0);
    masterKey?.fill(0);
  }
}

/** 그 사람이 `eventAt`(서버 시각) **뒤에** 이 방에 (다시) 들어왔는가. 확인 못 하면 false. */
async function rejoinedAfter(groupId: string, userId: string, eventAt: number): Promise<boolean> {
  try {
    const members = parseGroupMembers(
      await apiClient.request(endpoints.conversationMembers(groupId)),
    );
    const joined = members.find((m) => m.username === userId)?.joined_at;
    if (typeof joined !== 'string' || joined === '') return false;
    // 서버는 마이크로초(6자리)까지 찍는다 — 3자리만 남겨야 어느 엔진에서든 읽힌다.
    const joinedAt = Date.parse(joined.replace(/(\.\d{3})\d+/, '$1'));
    return Number.isFinite(joinedAt) && joinedAt > eventAt;
  } catch {
    return false; // 확인 못 하면 예전처럼 뺀다.
  }
}

/**
 * 방장이 아닌 사람이 초대한 사람을 **봉인 GroupState 에 넣는다** (방장 기기에서만 성사 ·
 * 2026-10-21).
 *
 * 일반 단톡은 멤버 누구나, 비밀 단톡은 부방장이 초대할 수 있게 됐다. 그런데 봉인 state 는
 * 방장 키로만 서명되므로 초대한 사람이 직접 고칠 수 없다 — 나감과 같은 구조라
 * (`removeMemberFromGroupState`) 같은 방식으로 방장 기기가 초대 알림을 받는 순간 대신
 * 넣는다. 비밀 단톡은 봉인 state 의 멤버에게만 K_author 가 다시 퍼지므로, 이게 돼야
 * 초대받은 사람이 메시지를 연다.
 *
 * ## 서명 전에 확인하는 것
 *
 * - 초대받은 사람이 **서버 방 멤버**인가 (`GET /conversations/{id}/members`). 서버가 초대
 *   권한(일반: 멤버 · 비밀: 방장/부방장)을 이미 검사했다 — 그 결과만 봉인 state 에 옮긴다.
 * - 비밀 단톡은 **초대한 사람이 방장 · 부방장**인가. 알림 하나로 아무나 넣지 못하게.
 *
 * 절대 던지지 않는다 — 알림 처리의 곁가지다.
 */
export async function addMemberToGroupState(
  groupId: string,
  inviteeId: string,
  inviterId: string,
  now: () => number = Date.now,
): Promise<ReconcileResult> {
  if (groupId === '' || inviteeId === '') return { updated: false, reason: 'failed' };

  let ownerPriv: Uint8Array | null = null;
  let masterKey: Uint8Array | null = null;
  try {
    ownerPriv = await getGroupOwnerPriv(groupId);
    if (ownerPriv === null) return { updated: false, reason: 'not-owner' };
    masterKey = await getGroupMasterKey(groupId);
    if (masterKey === null) return { updated: false, reason: 'no-master-key' };

    const members = parseGroupMembers(
      await apiClient.request(endpoints.conversationMembers(groupId)),
    );
    if (!members.some((m) => m.username === inviteeId)) {
      return { updated: false, reason: 'not-server-member' };
    }
    if (groupId.startsWith('sg_')) {
      const inviter = members.find((m) => m.username === inviterId);
      if (inviter === undefined || (inviter.role !== 'owner' && inviter.role !== 'admin')) {
        return { updated: false, reason: 'inviter-not-allowed' };
      }
    }

    const server = await getGroupState(groupId);
    if (server === null) return { updated: false, reason: 'no-state' };
    const prior = unsealGroupState(server.encryptedStateBlob, masterKey, server.pinnedOwnerPubKey);
    if (prior === null) return { updated: false, reason: 'no-state' };
    if (prior.members.includes(inviteeId)) return { updated: false, reason: 'already-present' };

    const next: GroupStatePayload = {
      ...prior,
      members: [...prior.members, inviteeId],
      epoch: prior.epoch + 1,
      updatedAt: new Date(now()).toISOString(),
    };
    const sealed = sealGroupState(next, masterKey, server.pinnedOwnerPubKey);
    await updateGroupState({
      groupId,
      encryptedStateBlob: sealed.encryptedBlob,
      stateSignature: signGroupState(sealed.encryptedBlob, ownerPriv),
    });
    console.warn(
      `[group-membership] 방장이 정본에 추가 · group=${groupId} · invitee=${inviteeId} ` +
        `· by=${inviterId} · ${prior.members.length}명 → ${next.members.length}명`,
    );
    return { updated: true, reason: 'updated' };
  } catch (err) {
    console.warn(
      `[group-membership] 정본 추가 실패 · group=${groupId} · invitee=${inviteeId} ·`,
      (err as Error).message,
    );
    return { updated: false, reason: 'failed' };
  } finally {
    ownerPriv?.fill(0);
    masterKey?.fill(0);
  }
}
