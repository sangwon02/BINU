/**
 * `gkek_request` 를 받아 **방장이 GKEK 를 다시 뿌린다.**
 *
 * `app-blast-handler` · `app-leave-notice-handler` 와 같은 자리(인증 셸)에
 * 마운트한다. 방 화면이 열려 있든 아니든 반응해야 하기 때문이다 — 애초에
 * "방장이 그 방을 열었을 때만 재-fanout 이 돈다" 는 것이 이 기능이 고치는 문제다.
 *
 * ## 왜 방장만 반응하나
 *
 * 신호는 방 축이라 전원에게 간다. 서버는 방장이 누구인지 모르므로(owner_id 는
 * 봉인 blob 안) 판정 근거는 **로컬 방장 서명키 보유 여부** 하나다 —
 * `getGroupOwnerPriv(gid) !== null` 은 그 방을 만든 폰에서만 참이다
 * (`secret-blast.ts` 의 폭파 권한 판정과 같은 규율).
 *
 * ## 왜 여기서 GKEK 를 mint 도 하나
 *
 * 방장이 모듈을 새로 붙였거나 앱을 재설치했으면 GKEK 자체가 없을 수 있다.
 * `mintGkek` 는 멱등이라 이미 있으면 같은 값이 유지되고, 없으면 만들어진다 —
 * 그래야 요청에 답할 수 있다.
 */

import { useEffect } from 'react';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { getGroupOwnerPriv } from '@/features/chats/group-master-key-store';
import { signalConversationId } from '@/features/chats/signal-axis';

import { GKEK_REQUEST_SIGNAL } from './gkek-request-signal';
import { fanoutGkekToMembers } from './use-group-kauthor-hydration';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { useSelfSecretGroupsStore } from './self-secret-groups-store';
import { SecretModuleRequestError } from './types';

/**
 * 같은 방의 반복 요청을 접는 창. 멤버가 여럿이면 각자 보내므로 짧은 시간에
 * 여러 장이 몰린다 — 한 번의 fanout 이 전원을 덮으므로 한 번만 돌면 된다.
 */
const FANOUT_DEDUP_WINDOW_MS = 15_000;
const fanoutAt = new Map<string, number>();

/** 테스트 격리용. */
export function __resetGkekFanoutDedup(): void {
  fanoutAt.clear();
}

/**
 * 순수 처리부 — 테스트가 소켓 없이 직접 부른다.
 *
 * @returns fanout 을 실제로 돌렸으면 true.
 */
export async function handleGkekRequestSignal(
  signal: WsSignalEvent,
  currentUserId: string,
): Promise<boolean> {
  if (signal.signal_type !== GKEK_REQUEST_SIGNAL) return false;
  const groupId = signalConversationId(signal);
  if (typeof groupId !== 'string' || !groupId.startsWith('sg_')) return false;
  if (currentUserId === '') return false;

  // 내가 이 방의 방장인가 — 로컬 서명키가 유일한 근거다.
  let ownerPriv: Uint8Array | null = null;
  try {
    ownerPriv = await getGroupOwnerPriv(groupId);
  } catch {
    ownerPriv = null;
  }
  if (ownerPriv === null) return false; // 방장이 아니다 · 조용히 무시.
  ownerPriv.fill(0);

  const now = Date.now();
  const last = fanoutAt.get(groupId);
  if (last !== undefined && now - last < FANOUT_DEDUP_WINDOW_MS) return false;
  fanoutAt.set(groupId, now);

  const members = useSelfSecretGroupsStore.getState().groups.get(groupId) ?? [];
  if (members.length === 0) {
    console.warn(`[P2-E] GKEK 요청 수신 · 멤버 목록이 비어 fanout 불가 · gid=${groupId}`);
    return false;
  }

  try {
    const client = getGroupSecretModuleClient();
    // 방장이 모듈을 새로 붙였으면 GKEK 자체가 없을 수 있다 — mint 는 멱등이다.
    await client.mintGkek(groupId);
    await fanoutGkekToMembers(client, groupId, currentUserId, members);
    console.warn(`[P2-E] GKEK 요청 수신 · 재배포 완료 · gid=${groupId}`);
    return true;
  } catch (err) {
    if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
      // 모듈이 아직 안 붙었다 — 창이 지나면 다음 요청에서 다시 시도된다.
      fanoutAt.delete(groupId);
      console.warn(`[P2-E] GKEK 요청 수신 · 모듈 미배선 · 다음 요청에 재시도 · gid=${groupId}`);
      return false;
    }
    console.warn(`[P2-E] GKEK 요청 수신 · 재배포 FAILED · gid=${groupId} ·`, err);
    return false;
  }
}

/** 인증 셸에서 한 번 마운트. `useAppBlastPurge` 와 같은 수명. */
export function useGkekRequestHandler(currentUserId: string): void {
  useEffect(() => {
    const off = chatSocket.onType('signal', (event) => {
      void handleGkekRequestSignal(event as WsSignalEvent, currentUserId);
    });
    return off;
  }, [currentUserId]);
}
