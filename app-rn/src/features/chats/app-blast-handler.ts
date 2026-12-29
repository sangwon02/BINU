import { useEffect } from 'react';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';

import { queryClient } from '@/lib/query-client';
import type { ConversationSummary } from '@/api/schemas/conversations';
// ⚠️ 키를 손으로 쓰지 말 것 (2026-08-16).
// `['conversations']` 로 적었다가 **비밀 그룹 폭파가 상대측에서 100% 거부**됐다.
// 실제 키는 `['conversations', 'all']` 이고 getQueryData 는 해시 정확 일치라 항상
// undefined 를 돌려줬다 → owner=null → fail-closed → 폐기가 하나도 안 돌았다.
// invalidateQueries 는 접두 일치라 다른 곳에서는 티가 안 났다.
import { conversationsQueryKey } from '@/api/hooks/useConversations';

import { isEpochRoomId } from './epoch/epoch-room-id';
import { useBlastedRoomsStore } from './blasted-rooms-store';
import { purgeGroupRoomLocal, purgeSecretRoomLocal } from './secret-room-purge';
import { isGroupRoomId } from './group-model';
import { isSecretDirectRoomId, secretDirectRoomId } from './secret-direct-room-id';
import { isRoomTeardownSignal } from './secret-room-model';
import { signalConversationId } from './signal-axis';
import { useAuthStore } from '@/store/auth-store';

/**
 * 이 blast 대상이 **내가 아는 그룹 방**인가.
 *
 * ⚠️ 왜 확인하는가: 이 핸들러는 원격 시그널로 트리거되고, 대상 방 id 를 payload 에서
 * 그대로 받는다. 방 종류도, 내가 참여자인지도, 보낸 사람이 방장인지도 검증하지 않는다.
 * 1:1 저장소만 지울 때는 남의 방 id 가 실려 와도 지울 row 가 없어 무해했지만, 그룹
 * 저장소(메시지·메타·Sender Chain)까지 지우면 **아무나 프레임 하나로 내가 참여 중인
 * 단톡방을 통째로 날릴 수 있다.**
 *
 * 그래서 서버가 내려준 대화 목록에 **그 방이 실제로 있을 때만** 그룹 정리를 돌린다.
 * 캐시가 비어 있으면(콜드 스타트 직후) **안 지운다** — 못 지운 건 나중에 방을 나가거나
 * 다시 blast 하면 정리되지만, 잘못 지운 건 되돌릴 방법이 없다. 방어의 본체는 이
 * "내 목록에 있는가" 가드이고, 접두는 방 종류 판별일 뿐이다.
 *
 * ⚠️ 예전에는 통과 조건이 **비밀 그룹(sg_)뿐**이었다 (2026-08-16 감사에서 수정).
 * 그래서 일반 단톡방(`g_`)에서 강퇴당한 사람의 기기에서는 아무것도 지워지지 않았고,
 * 방장이 본 확인 문구("그 사람 기기에서 이 방의 대화가 삭제됩니다")가 거짓이었다.
 * 강퇴 폐기는 방 종류와 무관한 계약이므로 그룹이면 종류를 가리지 않는다.
 */
export function isKnownGroupRoom(roomId: string): boolean {
  const summaries = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
  if (!summaries) return false;
  const room = summaries.find((c) => c.conversation_id === roomId);
  if (room === undefined) return false;
  // ⚠️ 서버 `type` 만 보면 안 된다. 서버는 sg_ 방도 `conversation_type="group"` 으로
  // 저장하고(생성 경로가 그 값을 하드코딩한다) 직렬화도 그대로 내려보내므로
  // `type === 'secret_group'` 은 도입 이후 한 번도 참이 된 적이 없다.
  // `chats-model` · `chat-search-model` 도 같은 이유로 접두를 함께 본다.
  const type = (room.type ?? '').toLowerCase();
  return (
    type === 'group' ||
    type === 'secret_group' ||
    roomId.startsWith('sg_') ||
    roomId.startsWith('g_')
  );
}

/**
 * App-level `room_blast` purge. A blast tears a whole secret room down, and the
 * peer must drop its locally-persisted ciphertext for that room (legacy
 * `purgeLocalSecretMessages`). The in-room handler (secret-chat-thread) only runs
 * while that room is open; this app-level subscriber runs the purge no matter
 * which screen is mounted — so a blast for a CLOSED/background room is honored too.
 *
 * Scope: `room_blast` ONLY. The single-message `delete` signal is handled
 * elsewhere and is intentionally untouched here. `clearRoom` is an idempotent
 * `DELETE` so double-purging (in-room + app-level) is safe.
 */

/** 폭파 대상 대화 id. 그룹은 방 축 · 비밀 1:1 은 peer 축 (`signal-axis`). */
export function blastTargetConversationId(signal: WsSignalEvent): string | null {
  return signalConversationId(signal);
}

export interface BlastPurgeDeps {
  clearRoom: (roomId: string) => Promise<void> | void;
  /**
   * 내 username. 비밀 1:1 방장 검증에 필요하다 — 방 id 는 (방장, 상대) 쌍의 해시라
   * 내 이름을 알아야 "이 발신자가 이 방의 방장인가" 를 도출할 수 있다.
   *
   * 안 넘기면 검증을 할 수 없으므로 `sd_` 방 폭파는 **거부**한다 (fail-closed).
   */
  currentUserId?: string;
}

/**
 * 이 `room_blast` 를 보낸 사람이 그 방을 없앨 권한이 있는가.
 *
 * ## [보안] 왜 이 검증이 필요한가 (2026-08-10)
 *
 * 이 핸들러는 원격 프레임으로 트리거되고, 예전엔 **발신자가 방장인지 아무 검증도
 * 하지 않았다.** 상대당 방이 하나뿐이고 "1:1 은 누구나 폭파" 였을 때는 그게 계약과
 * 일치했지만, 방장별 방 분리로 폭파가 방장 전용 권한이 되면서 그대로 두면 UI 에서만
 * 버튼이 숨고 **프레임 한 장으로 남의 방을 계속 날릴 수 있다.**
 *
 * 판정은 방 id 도출이다. `sd_` 방의 id 는 `H(방장, 상대)` 이므로, 참여자가 {나,
 * 발신자} 인 방 중 발신자가 방장인 방은 `H(발신자, 나)` 하나뿐이다 — 그 값과
 * 일치할 때만 통과시킨다. 기록도 서버 조회도 필요 없다.
 *
 * `sd_` 가 아닌 대상(그룹 · 옛 peer 축 id)은 여기서 판정하지 않는다. 그룹은
 * `isKnownGroupRoom` 게이트가 따로 있고, 옛 id 는 새로 만들어지지 않는다.
 */
export function isAuthorizedBlast(
  signal: WsSignalEvent,
  target: string,
  currentUserId: string | undefined,
): boolean {
  // Epoch rooms use their authenticated control channel, never legacy blast signals.
  if (isEpochRoomId(target)) return false;
  // 그룹 대상은 **방장이 보냈을 때만** 통과시킨다.
  //
  // 강퇴(`room_kick_blast`)가 생기면서 그룹 방 id 가 실린 폐기 지시를 개인에게 보낼 수
  // 있게 됐다. 예전에는 그룹 폭파가 방 축(전원 릴레이)이라 서버가 멤버십을 검사해 줬고
  // `isKnownGroupRoom` 하나로 충분했지만, peer 축은 서버가 "친구 또는 같은 방 멤버"
  // 까지만 본다 — 같은 방의 **아무 멤버나** 남의 방을 지우라고 보낼 수 있다는 뜻이다.
  //
  // 방장은 서버 대화 요약의 `owner_username` 이 정본이다. 요약이 없거나 방장을 모르면
  // **거부**한다(fail-closed) — 못 지운 건 나중에 정리되지만 잘못 지운 건 못 되돌린다.
  if (isGroupRoomId(target)) {
    const sender = signal.sender ?? signal.peer_user_id ?? null;
    if (typeof sender !== 'string' || sender === '') return false;
    const summaries = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
    const owner = summaries?.find((c) => c.conversation_id === target)?.owner_username ?? null;
    if (typeof owner !== 'string' || owner === '') return false;
    return owner.toLowerCase() === sender.toLowerCase();
  }
  if (!isSecretDirectRoomId(target)) return true;
  const sender = signal.sender ?? signal.peer_user_id ?? null;
  if (typeof sender !== 'string' || sender === '') return false;
  if (currentUserId === undefined || currentUserId === '') return false;
  // "발신자가 방장인 방" 은 하나뿐이다 — 그 값과 같아야 한다.
  return target === secretDirectRoomId(sender, currentUserId);
}

/**
 * Purge the target room's persisted secret messages on a `room_blast`. Returns
 * true when it handled a blast, false otherwise (non-blast signal · no target ·
 * 방장이 아닌 발신자).
 */
export function handleAppBlastSignal(signal: WsSignalEvent, deps: BlastPurgeDeps): boolean {
  if (!isRoomTeardownSignal(signal.signal_type)) return false;
  const target = blastTargetConversationId(signal);
  if (!target) return false;
  if (!isAuthorizedBlast(signal, target, deps.currentUserId)) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[app-blast] room_blast 거부 · 발신자가 이 방의 방장이 아니다 · room=${target} · sender=${String(signal.sender)}`,
      );
    }
    return false;
  }
  void deps.clearRoom(target);
  return true;
}

/**
 * Subscribe the app-level blast purge for the lifetime of the authed shell. Mount
 * once near the app root so it is always listening, independent of the open screen.
 */
export function useAppBlastPurge(): void {
  useEffect(() => {
    const off = chatSocket.onType('signal', (event) => {
      handleAppBlastSignal(event as WsSignalEvent, {
        // 방장 검증에 필요 (`isAuthorizedBlast`). 로그아웃 직후 등으로 비어 있으면
        // `sd_` 방 폭파는 거부된다 — fail-closed 가 맞다.
        currentUserId: useAuthStore.getState().username,
        // 옛 · secretMessageStore + 새 · secret-signal-message-db + K_author RAM cache · 모두 · 통합 정리.
        // 그룹 저장소는 **대상이 내 목록에 있는 그룹 방일 때만** — 위 `isKnownGroupRoom` 주석 참조.
        clearRoom: async (roomId) => {
          // ⚠️ **먼저** 표식을 남긴다 (2026-08-16). 아래 purge 는 await 이 길어서
          // (SQLCipher · 모듈 NVS · 서버 무효화) 그 사이 사용자가 방을 보고 있으면
          // 텅 빈 방을 계속 들여다보게 된다. 표식이 먼저 서면 방 화면이 즉시 나간다.
          //
          // 화면 이동을 여기서 직접 하지 않는 이유: 이 훅은 `_layout` 에 마운트돼
          // 어느 방이 열려 있는지 모른다. 방 화면이 자기 id 를 아는 유일한 주체다.
          useBlastedRoomsStore.getState().mark(roomId);
          await purgeSecretRoomLocal(roomId);
          if (isKnownGroupRoom(roomId)) await purgeGroupRoomLocal(roomId);
        },
      });
    });
    return off;
  }, []);
}
