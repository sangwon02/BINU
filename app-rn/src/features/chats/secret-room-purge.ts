/**
 * 비밀 방 · 로컬 · purge 유틸 · 방 폭파 · 나가기 · 서버 broadcast 수신 · 공통 정리.
 *
 * ## 왜 필요
 *
 * 방 폭파 / 나가기 시 · 이 · 폰 · 에서 · 지워야 할 · 로컬 자산 · 여러 개:
 *   1. **secretMessageStore** · 옛 · SQLite · secret_messages (legacy · 아직 · migration 중)
 *   2. **useSecretSignalMessageStore** · 새 · SQLCipher · secret_signal_messages (K_author 이중봉인)
 *   3. **useKAuthorSessionStore** · RAM · K_author cache · 그 대상 · 관련 · 모든 · 작성자
 *   4. **useNormalGroupStore (binu-normal-groups.db)** · 그룹 방 · 메시지·메타
 *      · + 그 방의 Sender Chain (binu-normal-sessions.db) — 단 · 이건
 *      `purgeGroupRoomLocal` **별도 export** 로 분리 (원격 blast 로 아무 방이나
 *      지워지면 안 된다 · `purgeSecretRoomLocal` 안 ⚠️ 주석 참고)
 *
 * 이 · 자산들 · 항상 · 함께 · 정리해야 · UI · 잔존 없이 · 완전 · 폭파.
 * 단일 · 유틸 · 로 · 노출 · 방 폭파 · 관련 · 코드 · 여러 곳 (settings sheet · WS blast handler
 * · 방 나가기 · 그룹 처리 · 등) · 에서 · drift · 없이 · 사용.
 *
 * ## 사용
 *
 * ```typescript
 * await purgeSecretRoomLocal(id);
 * // → 세 가지 자산 정리 · UI 자동 반영 (Map · Zustand · TanStack)
 * ```
 *
 * ## Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 비밀 1:1 은 · id 슬롯이 · peerUserId (서버 방 없음). 비밀 그룹 · P2-E · 는 · 여전히
 * 서버 방 id · 사용. 이 유틸은 · id · 자체를 · opaque · 로 · 받아 · 두 케이스 · 공통 처리.
 * K_author cache · 정리는 · `flushPeer` · (원 · `flushRoom` · 이름 정리 · Step 5).
 */

import { isEpochGroupId } from '@/crypto/group/group-identity';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';
import {
  useGroupKAuthorSessionStore,
  type GroupId,
} from '@/features/module/option-b/group-kauthor-session-store';
import { revokeMyGroupKAuthor } from '@/features/module/option-b/group-kauthor-revoke';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
import { deleteGroupEpochRoom } from './epoch/use-epoch-conversation';
import { getGroupSecretModuleClient } from '@/features/module/option-b/group-secret-module-provider';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';

import { useChatDraftStore } from './chat-draft-store';
import { useCopresenceStore } from './copresence-lock-store';
import { cancelTtlForConversation } from './ttl-schedule';
import { getSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { queryClient } from '@/lib/query-client';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { useNormalGroupStore } from './normal-group-store-instance';
import { isSecretDirectRoomId } from './secret-direct-room-id';
import { secretMessageStore } from './secret-message-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSecretPeerConversationsStore } from './secret-peer-conversations-store';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';
import { useSystemNoticeStore } from './system-notice-store';

/**
 * 그룹 방(비밀 그룹 · 일반 그룹 공통)의 로컬 자산 정리.
 *
 * 지우는 것:
 *   • `useNormalGroupStore.deleteGroup` — `normal_group_messages` 의 그 방 메시지
 *     rows + `normal_group_summaries` 의 메타/읽음 커서, 그리고 메모리 Map/summary.
 *     DAO 가 이미 "방 나가기용" 으로 이 셋을 한 번에 지우도록 만들어져 있어
 *     (`normal-group-message-db.ts` `deleteGroup`) 새 API 를 만들지 않고 그걸 쓴다.
 *   • `sessionStore.deleteSenderChain(groupId)` — 그 방의 Sender Chain 상태
 *     (내 chainKey + Ed25519 signingPriv, 그리고 다른 멤버들의 chainKey).
 *
 * 비밀 그룹(sg_)도 이걸 부른다 — 메시지 본문은 SQLCipher 비밀 store 로 갔지만
 * (`use-secret-group.ts` 의 `secretGroup` store 스왑), 메타(이름·owner·멤버·읽음)와
 * Sender Chain 은 여전히 정상 그룹 스택에 산다. sg_ 특화 자산(K_author · GKEK ·
 * secret_group_messages rows)은 `purgeSecretRoomLocal` 의 sg_ 분기가 담당하고,
 * 이 함수는 그 나머지를 지운다.
 *
 * ## Sender Chain 을 왜 **지우는** 쪽으로 정했나
 *
 * 지우면 재입장 시 복구가 필요하고, 안 지우면 키 재료가 남는다. 셋 다 지우는 쪽 근거:
 *   1. 이미 그게 이 앱의 나가기 계약이다 — 서버 `POST /groups/leave` 를 타는
 *      `leaveNormalGroup`(`normal-group-lifecycle-client.ts`)이 leave 직후
 *      `deleteSenderChain` 을 부른다. WS `leave` 프레임으로 나가는 경로만 체인을
 *      남기면 같은 "나가기" 가 경로에 따라 다른 상태를 남기게 된다.
 *   2. 남겨 두면 그 방 메시지를 풀 수 있는 키 재료가 `binu-normal-sessions.db` 에
 *      계속 앉아 있다. 메시지만 지우고 키를 남기는 건 비밀방에서 특히 나쁘다.
 *   3. 재입장 복구 경로가 이미 있다 — 체인이 없으면(state=null) 수신측은
 *      남은 멤버들의 재배포를 기다렸다가 `use-group-session-bootstrap.ts` 의
 *      auto-bootstrap 이 자기 체인을 새로 만든다. 게다가 PROTOCOL_SPEC § 7.5 상
 *      누군가 나가면 남은 전원이 어차피 rekey 후 새 seed 를 다시 배포하므로, 들고
 *      나간 옛 체인은 재입장 시점엔 이미 쓸모가 없다.
 *
 * 1:1 방 id 로 불려도 안전하다 — 지울 row 도 체인도 없어 전부 no-op 이다.
 * (그래서 호출자가 방 종류를 몰라도 그냥 부르면 된다.)
 */
export async function purgeGroupRoomLocal(groupId: string): Promise<void> {
  // 쓰던 글(임시 저장)도 함께 버린다 — 같은 id 로 다시 들어와도 옛 글이 뜨지 않게.
  useChatDraftStore.getState().clearRoom(groupId);
  // 안내줄(나감 · 초대)도 — 내보내진 뒤 다시 초대되면 메시지는 비었는데 그 전 줄만 맨 위에
  // 남았다(2026-10-21 · 실기기). 스스로 나가기(`leaveConversation`)는 이미 지운다.
  useSystemNoticeStore.getState().clearRoom(groupId);
  try {
    await useNormalGroupStore.getState().deleteGroup(groupId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] useNormalGroupStore.deleteGroup · FAILED', err);
    }
  }

  try {
    const sessionStore = useCryptoStore.getState().sessionStore;
    if (sessionStore !== null) {
      await sessionStore.deleteSenderChain(groupId);
    }
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] sessionStore.deleteSenderChain · FAILED', err);
    }
  }
}

/**
 * 특정 · 방 · 로컬 · 자산 · 완전 · 정리. 각 단계 · best-effort · 한 단계 · 실패해도 · 다른
 * 단계 · 진행 (부분 정리 · 하나도 · 안 되는 것 · 보다 · 낫다).
 */
export async function purgeSecretRoomLocal(roomId: string): Promise<void> {
  // 1. 옛 · secret_messages · SQLite · row · 삭제. Phase 3 · 이 · store · 폐기 시 · 제거.
  try {
    await secretMessageStore.clearRoom(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] legacy secretMessageStore.clearRoom · FAILED', err);
    }
  }

  // 2. 새 · secret_signal_messages · SQLCipher · K_author 이중봉인 DB · 해당 방 · row · 삭제.
  try {
    await useSecretSignalMessageStore.getState().deleteConversation(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(
        '[secret-room-purge] useSecretSignalMessageStore.deleteConversation · FAILED',
        err,
      );
    }
  }

  // ⚠️ 그룹 공용 저장소(`purgeGroupRoomLocal` · useNormalGroupStore + Sender Chain)는
  // 여기서 부르지 않는다.
  //
  // 한 번 여기에 넣었다가 뺐다. 이 함수는 `app-blast-handler` 를 통해 **원격
  // `room_blast` 시그널로 트리거된다** — 그것도 payload 의 conversation_id 를 그대로
  // 쓰고 방 종류·참여 여부·발신자가 방장인지 아무 검증이 없다. 여기에 그룹 정리를
  // 얹는 순간, 아무나 `{signal_type:'room_blast', conversation_id:'<피해자가 참여 중인
  // 일반 단톡방>'}` 하나만 보내면 그 방의 메시지·메타·Sender Chain 이 통째로 날아간다
  // (나가지도 않은 방의 대화가 사라지고 재배포 전까지 그 방 송수신이 죽는다).
  // 비밀 1:1 자산과 아래 3.6 sg_ 분기의 비밀 그룹 자산은 blast 파괴가 **의도된
  // 대상**이라 여기서 지워도 되지만, 일반 단톡방 저장소까지 넓히면 **검증 없는
  // 원격 파괴 프리미티브**가 된다.
  //
  // 그래서 그룹 공용 저장소 정리는 **사용자가 스스로 나가거나 폭파한 로컬 경로에서만**
  // 부른다 (`leave-conversation.ts`, 설정 시트). 원격 blast 는 `app-blast-handler` 가
  // 방 종류를 확인한 뒤에만 그룹까지 지운다. 확인이 안 되면 **안 지운다** — 안 지운
  // 데이터는 나중에 지울 수 있지만 잘못 지운 데이터는 되돌릴 수 없다.

  // 3. RAM · K_author cache · **양쪽 축 모두** zeroize + Map 제거. UI · 즉시 · 잠금.
  //    zustand · listener · 자동 · rerender · 대화창 · 이미 · unmount · 됐어도 · 안전.
  //
  //    ⚠️ 방 축에서는 `flushConversation(roomId)` **한 번이면 충분하다** — 내 키도
  //    (self, roomId), 상대 키도 (peer, roomId) 라 두 축이 같은 방 id 로 합쳐졌다
  //    (`deriveKAuthorConversationId` 가 방 id 에서 항등함수).
  //
  //    ⭐ **한 방 폭파가 같은 상대의 다른 방을 죽이면 안 된다.** `flushConversation`
  //    은 그 conversationId 항목만 지우므로 `H(나,상대)` 를 폭파해도 `H(상대,나)` 의
  //    키는 그대로 남는다. 반면 아래 `flushAuthor` 는 **그 작성자의 전 대화**를 날린다
  //    — 그래서 방 id(`sd_…`)에는 부르지 않는다. 옛 peer 축 id(=상대 username)로
  //    불렸을 때만 예전 대칭(내 것은 conversation 축 · 상대 것은 author 축)이 필요해
  //    그대로 남긴다.
  //
  //    예전에는 대화 축 flush 만 불러서 **상대의 키가 살아남았다**. 그래서 상대가
  //    폭파 뒤 새 K_author 를 발급하면, 내 RAM 의 낡은 키와 맞지 않아 새 메시지가
  //    통째로 안 들어왔다 — 방이 목록에 아예 안 생겼다 (2026-08-06 실기기:
  //    "bobb 이 폭파한 뒤 alice 가 다시 만들어 보내면 bobb 화면에 방이 안 보인다").
  //    폭파의 의미상으로도 상대 키가 남는 건 틀렸다 — 지울 것을 안 지운 것이다.
  try {
    // 3초펑 예약 · "내 메시지 잠금" 설정도 이 방과 함께 없어진다. 남겨 두면 같은
    // 이름으로 방을 다시 만들었을 때 옛 설정과 예약을 물려받는다.
    cancelTtlForConversation(roomId);
    useCopresenceStore.getState().forgetMine(roomId);
    // 쓰던 글(임시 저장)도 함께 — 같은 이름으로 다시 만든 방에 옛 글이 뜨지 않게.
    useChatDraftStore.getState().clearRoom(roomId);
    // 방장 각자 생성 방 기록 (task #14) 도 함께 — 안 지우면 폭파/나가기 한 방이
    // 이 기록의 union 때문에 **빈 행으로 목록에 부활한다.** 폭파·나가기·원격
    // blast 모두 이 함수로 수렴하므로 여기 한 곳이면 대칭이 성립한다. 비밀 1:1
    // 이 아닌 id(sg_ 등)면 기록이 없어 no-op.
    //
    // 지우지 않고 **지운 방 표식**으로 남긴다 (2026-10-20). 통째로 지우면 "지웠다" 는
    // 사실도 사라져, 폭파를 못 받은 상대의 소유권 재발신이 이 방을 빈 행으로 되살리고
    // 키까지 새로 만들었다. 표식이 있으면 그 신호는 막히고, 상대가 **지운 뒤에** 새
    // 메시지를 보낼 때만 방이 그 메시지부터 새로 생긴다 (`secret-peer-conversations-store`).
    useSecretPeerConversationsStore.getState().markDeleted(roomId);
    const store = useKAuthorSessionStore.getState();
    store.flushConversation(roomId);
    if (!isSecretDirectRoomId(roomId)) store.flushAuthor(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] useKAuthorSessionStore flush · FAILED', err);
    }
  }

  // 3.3. RAM 미디어 평문 캐시 · 그 방 · 전량 zeroize + 삭제. 복호된 사진/영상 바이트
  //      가 · 방 폭파 후에도 · RAM 에 · 남으면 · K_author 회수의 · 의미가 · 없다.
  //      (2026-08-06 · 조사에서 · clearConversation 정의만 있고 · 호출처 0건 · 발견 · 배선.)
  try {
    useSecretMediaCache.getState().clearConversation(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] useSecretMediaCache.clearConversation · FAILED', err);
    }
  }

  // 3.4. 같은 이유로 · option-b · 미디어 평문 RAM 캐시도 · 그 방 · 전량 zeroize.
  //      (2026-08-18 · 방 수명 캐시 신설과 함께 배선 — 신설과 동시에 회수 경로를
  //      잇지 않으면 K_author 회수 뒤에도 평문이 RAM 에 남는다.)
  try {
    useSecretPlaintextCache.getState().clearConversation(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] useSecretPlaintextCache.clearConversation · FAILED', err);
    }
  }

  // 3.5. 모듈 · NVS · K_author · 물리 삭제 (op 0x32 DESTROY_KAUTHOR). RAM cache · flush ·
  //      · 앱 · 재부팅 후 · 다음 · MINT · 시 · 이 · 방 · slot · 재사용 · 되지만 · 진짜 · 폐기
  //      · 를 · 위해 · NVS · 도 · zero 처리. 모듈 · offline · 시 · throw · try 로 · 삼킴 · 다음
  //      · 연결 · 시 · 다시 · 시도할 · 수 · 있는 · queue · 는 · 후속 · 배선 (지금은 · fire-and-
  //      forget · 실패해도 · RAM · 부분 · 정리 · 는 · 유효).
  try {
    const client = getSecretModuleClient();
    await client.destroyKAuthor(roomId);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(
        '[secret-room-purge] module.destroyKAuthor · FAILED (모듈 미연결일 수 있음)',
        err,
      );
    }
  }

  // 3.6. sg_ · 비밀 그룹 · 로컬 자산 · 완전 정리 (2026-08-05 · Gap B 수정).
  //      · 위 · 1:1 자산 · 정리 · 만으로는 · 비밀 그룹 · 데이터 · 잔존. sg_ 특화 · 4개 · 정리:
  //        (a) secret_group_messages · SQLCipher · row · 삭제 (K_author 이중봉인 · 소실).
  //        (b) 그룹 K_author RAM · flushGroup · 그 그룹 · 모든 작성자 · 32B zeroize.
  //        (c) 모듈 · GKEK · zeroize (0x53 DESTROY_GKEK · idempotent).
  //        (d) 모듈 · per-group · K_author · zeroize (0x55 DESTROY_GROUP_KAUTHOR · idempotent).
  //      각 단계 · best-effort · 모듈 offline · 시 · try 로 · 삼킴.
  if (isEpochGroupId(roomId)) {
    try {
      await useSecretGroupMessageStore.getState().deleteGroup(roomId);
    } catch (err) {
      console.warn('[secret-room-purge] 메시지 삭제 실패', err);
    }
    try {
      await deleteGroupEpochRoom(roomId);
    } catch (err) {
      console.warn('[secret-room-purge] 모듈에 방 키가 남았다 (모듈 미연결)', err);
    }
  } else if (roomId.startsWith('sg_')) {
    // (a-0) 남은 멤버에게 **내 K_author 를 버리라고 지시한다.**
    //
    // ⚠️ 이게 없어서 "비밀 그룹을 나갔는데 상대가 여전히 내 메시지를 본다" 가
    // 됐다 (2026-08-06 실기기). 나가기·폭파는 1:1 과 같은 `sendAuthorOffline` 만
    // 보냈는데, 서버는 그 신호의 수신자를 RoomMember 로 찾고 비밀 그룹에는 그
    // 행이 없다 — 아무에게도 안 갔다. 자석 뗌 경로에만 있던 fan-out 을 세 경로가
    // 공유하도록 `revokeMyGroupKAuthor` 로 모았다.
    //
    // **멤버 목록을 읽어야 하므로 아래 removeGroup 보다 먼저** 와야 한다.
    try {
      const self = useAuthStore.getState().username;
      if (self !== '') await revokeMyGroupKAuthor(roomId as GroupId, self);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[secret-room-purge] revokeMyGroupKAuthor · FAILED', err);
      }
    }
    try {
      await useSecretGroupMessageStore.getState().deleteGroup(roomId);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[secret-room-purge] useSecretGroupMessageStore.deleteGroup · FAILED', err);
      }
    }
    try {
      useGroupKAuthorSessionStore.getState().flushGroup(roomId);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[secret-room-purge] useGroupKAuthorSessionStore.flushGroup · FAILED', err);
      }
    }
    // 참여 목록에서 제거 — 이제 이 방은 Hall detach revoke fan-out 대상이 아니다.
    // (2026-08-06) 이전에는 화면 unmount 가 이 일을 했는데, 그러면 방을 잠깐
    // 벗어난 것만으로 fan-out 에서 빠져 자석 뗌이 상대에게 전달되지 않았다.
    // 실제로 방을 떠나는 이 지점이 제거의 올바른 자리다.
    try {
      useSelfSecretGroupsStore.getState().removeGroup(roomId as GroupId);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[secret-room-purge] useSelfSecretGroupsStore.removeGroup · FAILED', err);
      }
    }
    try {
      const groupClient = getGroupSecretModuleClient();
      try {
        await groupClient.destroyGroupKAuthor(roomId);
      } catch (err) {
        if (!(err instanceof SecretModuleRequestError && err.kind === 'not_connected')) {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn(
              '[secret-room-purge] module.destroyGroupKAuthor · FAILED · non-fatal',
              err,
            );
          }
        }
      }
      try {
        await groupClient.destroyGkek(roomId);
      } catch (err) {
        if (!(err instanceof SecretModuleRequestError && err.kind === 'not_connected')) {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn('[secret-room-purge] module.destroyGkek · FAILED · non-fatal', err);
          }
        }
      }
    } catch {
      // getGroupSecretModuleClient · 자체 · 실패 · 극히 드묾 · best-effort.
    }
  }

  // 4. TanStack Query · conversations 리스트 · invalidate → 서버 · 재조회 · 나간/폭파된 방
  //    · 목록에서 · 자동 · 제거. 이 없이는 · 로컬 · 정리 · 는 · 되어도 · 채팅 목록 · UI · 그
  //    방 · 여전히 · 보임. `useConversations` · queryKey · `['conversations']` (useConversations.ts).
  try {
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[secret-room-purge] conversations · invalidate · FAILED', err);
    }
  }
}
