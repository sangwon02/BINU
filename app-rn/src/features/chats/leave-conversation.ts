import type { QueryClient } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { messagesKeys } from '@/api/hooks/useMessages';
import { wsLeave } from '@/api/ws/outbound';
import { chatSocket } from '@/api/ws/socket-client';
import { assistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { kauthorRelayDispatcher } from '@/features/module/option-b/kauthor-relay-dispatcher';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { chatRowKey } from './chats-model';
import { conversationsCacheStore } from './conversations-cache-store';
import {
  leaveNormalGroup as leaveNormalGroupClient,
  type NormalGroupLifecycleCryptoDeps,
} from './normal-group-lifecycle-client';
import { normalMessageStore } from './normal-message-store';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useReadReceiptStore } from './read-receipt-store';
import { sendLeaveNotice } from './leave-notice-signal';
import { isSecretDirectRoomId } from './secret-direct-room-id';
import { useSystemNoticeStore } from './system-notice-store';
import { useChatDraftStore } from './chat-draft-store';
import { dropModuleGateSignal } from './module-gate-outbox';
import { useModuleGateRoomStore } from './module-gate-room-store';
import { useTapToRevealStore } from './tap-to-reveal-store';
import { purgeGroupRoomLocal, purgeSecretRoomLocal } from './secret-room-purge';

/**
 * 일반 1:1 히스토리를 지운다.
 *
 * ⚠️ 방 id 로만 지우면 **아무것도 안 지워진다.** 라이브 일반 1:1 메시지는
 * `useNormalSignalMessageStore` 에 **상대 user_id** 를 키로 저장된다(스레드도 그
 * 키로 읽는다 — `use-normal-conversation` 의 `storageKey = peerUserId`).
 * `normalMessageStore.clearRoom(roomId)` 이 건드리는 건 레거시 평문 스레드가 쓰는
 * 다른 저장소다. 그래서 방을 나가도 대화가 기기에 그대로 남았고, 같은 사람과 방을
 * 새로 만들면 **옛 대화가 통째로 되살아났다**.
 *
 * 상대 id 는 호출자가 알면 그대로 받고(목록 스와이프의 `row.peerUsername`), 모르면
 * (방 안 설정 시트) 대화 목록 캐시에서 되짚는다.
 *
 * ⚠️ **그 되짚기는 1:1 방에서만 뜻이 있다** (2026-08-16 감사).
 * 참가자가 여럿인 그룹 방에서 `find(u => u !== me)` 를 돌리면 "아무나 한 명" 이
 * 뽑히고, 그 사람과의 **무관한 1:1 대화가 통째로 삭제된다** — 되돌릴 수 없다.
 * 단톡방을 나갔을 뿐인데 그 방에 있던 누군가와의 개인 대화가 사라지는 것이다.
 *
 * 호출자가 `isGroup` 을 넘겨도 막히지 않았다는 점이 중요하다 — purge 표의
 * `normal_group` 행도 `normalDirectHistory: true` 라 이 함수까지 그대로 왔다.
 * 그래서 방 종류를 여기서 직접 확인한다(방어를 한 겹으로 모은다).
 */
async function purgeNormalDirectHistory(
  roomId: string,
  username: string,
  peerUserId: string | undefined,
  isGroupRoom: boolean,
): Promise<void> {
  // 레거시 평문 스레드 저장소는 방 id 축이라 그룹에서도 그대로 정리한다 (무해).
  await normalMessageStore.clearRoom(roomId).catch(() => {});

  let peer = peerUserId;
  if (peer === undefined || peer === '') {
    // 그룹에서는 **절대 추론하지 않는다.** 추론 결과가 남의 1:1 대화를 지운다.
    if (isGroupRoom) return;
    const summaries = await conversationsCacheStore.loadAll().catch(() => []);
    const summary = summaries.find((c) => c.conversation_id === roomId);
    // 참가자가 나 말고 2명 이상이면 1:1 이 아니다 — 접두가 없는 레거시 그룹 id
    // 방어. 여기서 하나를 고르면 그게 곧 오삭제다.
    const others = (summary?.participant_user_ids ?? []).filter((u) => u !== username && u !== '');
    if (others.length !== 1) return;
    peer = others[0];
  }
  if (peer === undefined || peer === '') return;
  await useNormalSignalMessageStore
    .getState()
    .deleteConversation(peer)
    .catch(() => {});
}

/**
 * 방 종류 — 나갈 때 지워야 할 로컬 자산이 종류마다 **다른 저장소**에 있다.
 *
 * 예전엔 `isSecret` boolean 하나로 뭉뚱그렸고, 그래서 비밀 그룹이 "비밀방" 가지로
 * 들어가 비밀 **1:1** 저장소만 지우고 끝났다. 비밀 그룹의 메시지는 거기가 아니라
 * `useNormalGroupStore`(`binu-normal-groups.db`) 에 살기 때문에 방을 나가도 대화가
 * 기기에 그대로 남았다. 종류를 이름으로 갈라 두면 새 종류가 생겼을 때 아래 표에
 * 줄이 하나 늘어야 한다는 게 코드에서 보인다.
 */
export type LeaveRoomKind = 'secret_direct' | 'secret_group' | 'normal_direct' | 'normal_group';

/** 나가기 한 번에 정리되는 로컬 자산 묶음. 각 필드가 실제 호출 한 개에 대응한다. */
export interface LeaveLocalPurgePlan {
  /**
   * `purgeSecretRoomLocal` — 비밀 1:1 저장소 3종(옛 SQLite · SQLCipher · K_author RAM)
   * + 모듈 NVS 의 K_author 물리 삭제. 그룹 저장소 정리도 그 함수가 함께 한다.
   */
  secretRoomLocal: boolean;
  /** `normalMessageStore.clearRoom` + persisted 메시지 쿼리 캐시(일반방 히스토리). */
  normalDirectHistory: boolean;
  /** `purgeGroupRoomLocal` — 그룹 메시지·메타·Sender Chain. */
  groupStores: boolean;
  /** `sendAuthorOffline` — 남은 참여자 화면에서 내 메시지가 즉시 🔒 로 잠긴다. */
  authorOffline: boolean;
}

/** 호출자가 아는 두 축(비밀 여부 · 그룹 여부)을 방 종류로 접는다. */
export function resolveLeaveRoomKind(input: {
  isSecret: boolean;
  isGroup: boolean;
}): LeaveRoomKind {
  if (input.isSecret) return input.isGroup ? 'secret_group' : 'secret_direct';
  return input.isGroup ? 'normal_group' : 'normal_direct';
}

/**
 * 방 종류 → 무엇을 지우는가. 이 표가 이 파일의 본체다.
 *
 * `secret_group` 이 `secretRoomLocal` 도 켜 두는 건 낭비가 아니다: 비밀 그룹도 방
 * 단위로 모듈 K_author 를 잡고 있을 수 있고, 안 쓰는 1:1 저장소 쪽 단계는 지울 게
 * 없어 no-op 이다.
 *
 * `normal_group` 이 `normalDirectHistory` 도 켜는 건 **레거시 평문 스레드 저장소와
 * 메시지 쿼리 캐시**를 방 id 축으로 비우기 위해서다. 그게 전부다.
 *
 * ⚠️ 예전 주석은 근거로 `group/[conversationId]/index.tsx` 의 `leaveDone` 을 들었는데
 * 그 함수는 코드베이스에 없다(2026-08-16 확인). 더 중요한 건, 이 플래그가 켜져 있어도
 * `purgeNormalDirectHistory` 는 그룹 방에서 **상대 추론을 하지 않는다** — 예전엔 했고,
 * 그래서 단톡방을 나가면 그 방 참가자 중 아무나 한 명과의 1:1 대화가 비가역적으로
 * 삭제됐다.
 */
export function resolveLeavePurgePlan(kind: LeaveRoomKind): LeaveLocalPurgePlan {
  switch (kind) {
    case 'secret_direct':
      return {
        secretRoomLocal: true,
        normalDirectHistory: false,
        groupStores: false,
        authorOffline: true,
      };
    case 'secret_group':
      return {
        secretRoomLocal: true,
        normalDirectHistory: false,
        groupStores: true,
        authorOffline: true,
      };
    case 'normal_direct':
      return {
        secretRoomLocal: false,
        normalDirectHistory: true,
        groupStores: false,
        authorOffline: false,
      };
    case 'normal_group':
      return {
        secretRoomLocal: false,
        normalDirectHistory: true,
        groupStores: true,
        authorOffline: false,
      };
  }
}

/**
 * 이 방이 E2EE 그룹 leave(`leaveNormalGroup`)를 타야 하는 방인가.
 *
 * 그룹 id 는 클라이언트가 파생한다 — `g_<hex>`(일반) · `sg_<hex>`(비밀),
 * `crypto/group/group-identity.ts` `deriveGroupId`. 1:1 방 id 는 이 접두를 가질 수
 * 없으므로 접두만으로 판별이 된다. 오늘의 호출자(목록 스와이프 · 설정 시트)는
 * `isGroup` 을 안 넘기기 때문에(파일 위 `isGroup` 주석 참고) **접두가 유일하게
 * 믿을 수 있는 신호**다. `isGroup === true` 도 함께 받는 건 접두 없는 레거시
 * 그룹 id 방어인데, 그런 방엔 E2EE 자산(마스터키·체인)이 없어 전 단계가 no-op 이라
 * 잘못 불러도 해가 없다.
 */
export function shouldRunE2eeGroupLeave(roomId: string, isGroup: boolean | undefined): boolean {
  if (roomId.startsWith('g_') || roomId.startsWith('sg_')) return true;
  return isGroup === true;
}

/**
 * E2EE 그룹 나가기 배선 (2026-08-08 머지 감사 · major #1 수정).
 *
 * UI 나가기 두 경로(설정 시트 · 목록 스와이프)는 `leaveConversation` 만 탔고, 그 안은
 * WS `leave` + 로컬 purge 뿐이었다. 훅의 `leaveGroup`(`use-normal-group.ts`)은 반환만
 * 되고 소비처가 0건이라, 그룹을 나가도:
 *   • 봉인 GroupState 의 멤버 목록에 내가 그대로 남고 (owner self-remove 미실행),
 *   • 내 group master key 가 SecureStore 에 영구히 남았다 (`deleteGroupMasterKey`
 *     호출처가 코드베이스 전체에서 미호출 함수 내부 한 곳뿐이었다).
 * 남은 멤버들의 fan-out 소스는 leaver 를 계속 포함해 나간 사람에게 봉투를 계속 보냈다.
 *
 * 그래서 여기 — 두 UI 경로가 공유하는 유일한 seam — 에서 `leaveNormalGroup` 을 함께
 * 부른다. 그 함수가 봉인 GroupState self-remove(owner 일 때) · sender chain 삭제 ·
 * master key 폐기 · (sg_) 모듈 GKEK/K_author zeroize 를 순서대로 한다. 전 단계가
 * 멱등이라 `purgeGroupRoomLocal`(sender chain 을 이쪽도 지운다)과 겹쳐도 안전하다.
 *
 * fire-and-forget 인 이유: 나가기는 화면을 막지 않는 계약이고(이 파일의 다른 purge
 * 단계와 동일), 서버 self-remove 는 `leaveNormalGroup` 내부에서 best-effort 다 —
 * 실패해도 로컬 키 폐기는 진행된다.
 *
 * 크립토 스토어가 아직 부트스트랩 전이면(전 필드 null) 건너뛴다 — 이때 나가기를
 * 막으면 로그아웃 직후 등 엣지에서 방을 못 나가게 되고, 로컬 purge 는 어차피
 * 위에서 진행된다. 건너뛴 사실은 경고로 남긴다.
 */
function runE2eeGroupLeave(roomId: string, username: string): void {
  const { sessionStore, identityProvider, prekeyStore, identityPub } = useCryptoStore.getState();
  const currentUserId = username !== '' ? username : useAuthStore.getState().username;
  if (
    currentUserId === '' ||
    sessionStore === null ||
    identityProvider === null ||
    prekeyStore === null ||
    identityPub === null
  ) {
    console.warn(
      `[leave-conversation] E2EE group leave · crypto 미준비 · skip · room=${roomId} (로컬 purge 는 진행됨)`,
    );
    return;
  }
  const deps: NormalGroupLifecycleCryptoDeps = {
    currentUserId,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    now: Date.now,
  };
  void leaveNormalGroupClient({ groupId: roomId }, deps).catch((err: unknown) => {
    // best-effort — 로컬 purge 는 이미 병행 진행 중이다. 실패를 삼키되 흔적은 남긴다.
    console.warn(
      `[leave-conversation] E2EE group leave · FAILED (non-fatal) · room=${roomId}`,
      err,
    );
  });
}

/**
 * 라임이(AI) 정리 — 그 방의 AI 켬 · 켰던 방 표시를 먼저 빼고(열린 스레드가 분석기를 다시 열지 않게), 기억 ·
 * 판정 · 제안 · 기록(판정 기록에는 원문이 있다)을 지운다. 라임이는 일반방에만 있다.
 *
 * 행 키는 둘 다 지운다 — 목록 스와이프는 `isGroup` 을 안 넘기므로 1:1 · 단톡을 여기서 가를 수 없고, 없는 키를
 * 지우는 것은 무해하다.
 */
async function forgetLimeRoom(roomId: string): Promise<void> {
  const rowKey = (isGroup: boolean) =>
    chatRowKey({ id: roomId, isSecret: false, isSecretGroup: false, isGroup });
  // AI 를 켠 적 없는 방(대부분)은 라임이 DB 를 열지 않는다 — 열면 봉인 DB 파일이 새로 생긴다.
  if (await useAssistantSettingsStore.getState().forgetRoomAi([rowKey(false), rowKey(true)])) {
    await assistantService.forgetRoom(roomId);
  }
}

export interface LeaveConversationInput {
  roomId: string;
  isSecret: boolean;
  /**
   * 그룹 방인가. **안 넘기면 "모른다"** 로 취급해 그룹 저장소 정리를 그냥 돌린다.
   *
   * 오늘의 호출자(목록 스와이프 · 방 안 설정 시트)는 둘 다 이걸 안 넘긴다. 목록
   * 화면은 `row.isSecret || row.isSecretGroup` 로 이미 뭉갠 값을 주고, 여기서
   * 로컬로 되짚을 방법도 없다 — 그룹 store 는 부팅 직후 비어 있어(부트 시
   * `loadAllSummaries` 를 부르는 곳이 없다) "그룹 아님" 으로 잘못 읽힌다.
   * 그룹이 아닌 방에 대한 그룹 정리는 지울 row 가 없어 no-op 이므로, 잘못 지울
   * 위험보다 안 지우고 남기는 위험이 훨씬 크다는 판단으로 기본을 "돈다" 로 뒀다.
   */
  isGroup?: boolean;
  /** 내 username — 비밀방 나가기의 author_offline 발신자. 빈 값이면 그 단계를 건너뛴다. */
  username: string;
  /**
   * 1:1 상대 user_id. 일반 1:1 히스토리의 **저장 키**라 이게 있어야 로컬 대화가
   * 실제로 지워진다. 안 넘기면 대화 목록 캐시에서 되짚는다(설정 시트 경로).
   */
  peerUserId?: string;
  queryClient: QueryClient;
  /**
   * 비밀방 로컬 ciphertext 폐기를 여기서 하지 않는다.
   *
   * 방 안 설정 시트는 `executeDestructiveAction` 이 폐기 여부를 판정하는 seam 을
   * 이미 들고 있고(그 판정이 mutation 테스트로 고정돼 있다), 거기서 부를 때만 true.
   * 목록 스와이프처럼 그 orchestrator 를 안 타는 경로는 기본값(폐기함)을 쓴다.
   */
  skipLocalPurge?: boolean;
}

/**
 * 방 나가기 — 목록 스와이프와 방 안 설정 시트가 **같은 경로**를 타도록 모은 것.
 *
 * 원래 이 로직은 `ConversationSettingsSheet` 의 버튼 안에만 있었다. 목록에서도
 * 나갈 수 있게 되면서 복붙하면, 보안상 중요한 단계(로컬 ciphertext 폐기 ·
 * author_offline)가 한쪽에만 빠지는 순간 조용히 새는 경로가 된다.
 *
 * 하는 일:
 *   1. 서버에서 나가기 — 그룹은 REST self-leave(`DELETE /conversations/{id}/
 *      members/{me}`, **방장 승계 포함**), 1:1 은 WS `leave` 프레임.
 *      (왜 갈리는지는 아래 호출부 주석 참고.)
 *   2. 방 종류별 로컬 정리 — `resolveLeavePurgePlan` 표가 유일한 판단 지점이다.
 *      (일반방 히스토리 · 비밀 1:1 ciphertext · 그룹 저장소 · author_offline)
 *      방 id 축 방별 상태(읽음 · 알림 줄 · 눌러서 보기 · 임시 글 · 일반방의 라임이)는 표와 별개로 늘 지운다.
 *   3. E2EE 그룹이면(`g_`/`sg_` 접두 또는 `isGroup`) `leaveNormalGroup` — 봉인
 *      GroupState self-remove · sender chain · group master key 폐기.
 *      (`runE2eeGroupLeave` 주석 참고 — 이게 빠져 있던 게 2026-08-08 머지 감사의
 *      major #1 이다.)
 *   4. 대화 목록 무효화 — 나간 방이 목록에서 바로 사라진다.
 *
 * ⚠️ 비밀방 **소유자의 '폭파'** 는 여기 없다. 폭파는 서버 DELETE 가 성공해야만
 * 로컬을 지우는 별도 흐름이라(실패한 폭파에 로컬만 날리면 안 된다) 설정 시트에
 * 그대로 남겨 둔다. 목록 스와이프는 언제나 '나가기' 다.
 *
 * 서버 나가기가 끝나면 null, 실패했으면 그 오류로 끝난다(던지지 않는다). 화면은 기다리지 않는다.
 */
export function leaveConversation({
  roomId,
  isSecret,
  isGroup,
  username,
  peerUserId,
  queryClient,
  skipLocalPurge = false,
}: LeaveConversationInput): Promise<unknown> {
  // ⚠️ **나가기 전에** 알린다 (2026-08-16). 방을 떠난 뒤에는 그룹 축 브로드캐스트
  // 대상에서 내가 빠져 신호가 아무에게도 안 가고, 비밀 1:1 은 아래 purge 가 상대
  // username 을 지워 보낼 곳을 잃는다. 실패해도 나가기는 그대로 진행된다.
  sendLeaveNotice({
    roomId,
    displayName: useAuthStore.getState().nickname || username,
    ...(peerUserId !== undefined && peerUserId !== '' && { peerUserId }),
    // 자진 나가기 — 떠나는 사람이 곧 발신자지만, 받는 쪽 계약을 강퇴와 같게
    // 맞춰 두면 폴백 경로에 기대지 않아도 된다.
    ...(username !== '' && { targetUsername: username }),
  });

  // 서버에서 나간다.
  //
  // ⚠️ 그룹은 **REST self-leave** 를 쓴다 (2026-08-16 감사). 두 경로가 하는 일이
  // 다르기 때문이다:
  //   · WS `leave` (`services/rooms.py:172-210`) — RoomMember 삭제 + 마지막이면
  //     Room drop. **그게 전부다. 방장 승계가 없다.** 방장이 나가면 그 방은 방장
  //     없는 방이 되어, 남은 사람 누구도 강퇴·정보수정·폭파를 못 한다.
  //     시스템 로그도 영문(`"{nick} left the room"`)이다.
  //   · REST `DELETE /conversations/{id}/members/{me}`
  //     (`services/group_conversations.py:314-420`) — 자동 승계(admin 우선 →
  //     joined_at asc, `room.owner_username` 갱신) · 마지막이면 Room drop ·
  //     한글 시스템 로그. **이미 구현돼 있는데 자진 나가기가 안 타고 있었다.**
  //
  // 1:1 은 그대로 WS 다 — REST 는 그룹 전용 라우터고(`_load_group_room` 가 방
  // 종류를 검사한다) 1:1 에는 승계 개념 자체가 없다.
  let serverLeft: Promise<unknown> = Promise.resolve(null);
  if (shouldRunE2eeGroupLeave(roomId, isGroup)) {
    const me = username !== '' ? username : useAuthStore.getState().username;
    if (me !== '') {
      serverLeft = apiClient
        .request(endpoints.conversationMember(roomId, me), { method: 'DELETE' })
        // 아래의 목록 무효화는 서버가 나를 빼기 전에 읽어 갈 수 있다(나간 방이 목록에 남았다) — 빠진 뒤 한 번 더.
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['conversations'] });
          return null;
        })
        .catch((err: unknown) => {
          // best-effort — 로컬 정리는 아래에서 그대로 진행된다. 실패하면 서버에는
          // 남지만, 다음 나가기 시도나 방 목록 동기화로 복구된다.
          console.warn(
            `[leave-conversation] REST self-leave 실패 (non-fatal) · room=${roomId} ·`,
            (err as Error).message,
          );
          return err;
        });
    }
  } else {
    chatSocket.send(wsLeave(roomId));
  }

  // 읽음 커서는 기기에 남는 값이라(방 재진입 시 표시가 되살아나지 않도록) 방을 실제로
  // 떠날 때 같이 지운다 — 남겨 두면 없는 방의 커서가 계속 저장돼 있다.
  useReadReceiptStore.getState().clearRoom(roomId);
  // 내가 나간 방의 시스템 알림 줄은 같이 버린다 — 다시 들어와도 옛 줄이 남으면 안 된다.
  useSystemNoticeStore.getState().clearRoom(roomId);
  // 방별 '눌러서 보기' 도 버린다. 방 id 는 재사용되므로(일반 1:1 은 상대 이름, 비밀
  // 1:1 은 H(방장,상대)) 안 버리면 같은 상대와 다시 만든 방이 옛 설정을 물려받는다.
  useTapToRevealStore.getState().clearRoom(roomId);
  useModuleGateRoomStore.getState().clearRoom(roomId);
  dropModuleGateSignal(roomId);
  // 쓰던 글(임시 저장)도 같은 이유로 버린다 — 다시 만든 방에 옛 글이 뜨면 안 된다.
  useChatDraftStore.getState().clearRoom(roomId);
  // 라임이 기억 · AI 켬 표시도 같은 이유로 — 안 버리면 다시 만든 방이 AI 가 켜진 채 옛 약속 · 장소를 물려받는다.
  if (!isSecret) {
    void forgetLimeRoom(roomId).catch((err: unknown) => {
      console.warn(`[leave-conversation] 라임이 정리 실패 (non-fatal) · room=${roomId}`, err);
    });
  }

  const kind = resolveLeaveRoomKind({ isSecret, isGroup: isGroup === true });
  const plan = resolveLeavePurgePlan(kind);

  if (plan.secretRoomLocal && !skipLocalPurge) {
    void purgeSecretRoomLocal(roomId);
  }
  if (plan.normalDirectHistory) {
    // 그룹 판정은 `shouldRunE2eeGroupLeave` 와 같은 근거를 쓴다 — 접두가 정본이고
    // `isGroup` 은 접두 없는 레거시 그룹 id 방어다. 여기서 잘못 판정하면 남의
    // 1:1 대화가 지워지므로 두 신호를 모두 본다.
    void purgeNormalDirectHistory(
      roomId,
      username,
      peerUserId,
      shouldRunE2eeGroupLeave(roomId, isGroup),
    );
    queryClient.removeQueries({ queryKey: messagesKeys.persisted(roomId) });
  }
  if (plan.authorOffline && username !== '') {
    // ⚠️ 비밀 1:1 은 **이 방만** 회수한다 (2026-10-20). 같은 상대와 방이 둘일 수 있는데
    // 범위 없는 author_offline 은 상대가 내 키를 통째로 버리게 해 나가지 않은 다른 방까지
    // 잠갔다 (`secret-blast` 4단계와 같은 이유 · 같은 프레임). 그룹 · 상대를 모를 때는
    // 예전 그대로 범위 없이 보낸다.
    if (isSecretDirectRoomId(roomId) && peerUserId !== undefined && peerUserId !== '') {
      kauthorRelayDispatcher.sendAuthorOffline(username, [peerUserId], [roomId]);
    } else {
      kauthorRelayDispatcher.sendAuthorOffline(username);
    }
  }

  // 그룹 저장소 정리는 위 표와 별개로 "그룹 여부를 모를 때"도 돈다 — `isGroup` 주석 참고.
  // `skipLocalPurge` 로 막지 않는 것도 의도다: 그 플래그는 비밀 **ciphertext** 폐기를
  // 설정 시트의 `executeDestructiveAction` seam 에 넘기기 위한 것이지, 그룹 로컬 정리를
  // 끄기 위한 게 아니다. 그 seam(`clearRoom`)도 결국 `purgeSecretRoomLocal` 을 타서
  // 같은 정리를 하므로 여기서 한 번 더 불려도 idempotent 하게 no-op 이 된다.
  if (plan.groupStores || isGroup === undefined) {
    void purgeGroupRoomLocal(roomId);
  }

  // E2EE 그룹 leave — 봉인 GroupState self-remove(owner) · sender chain · master key
  // 폐기 · (sg_) 모듈 zeroize. `skipLocalPurge` 로 막지 않는 것도 위와 같은 이유다:
  // 설정 시트 경로(skipLocalPurge=true)에서도 키 폐기는 반드시 일어나야 한다.
  if (shouldRunE2eeGroupLeave(roomId, isGroup)) {
    runE2eeGroupLeave(roomId, username);
  }

  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
  return serverLeft;
}
