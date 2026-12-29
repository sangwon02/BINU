import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';
import { toBase64 } from '@/crypto/encoding';
import { kauthorRelayDispatcher } from '@/features/module/option-b/kauthor-relay-dispatcher';

import { getGroupOwnerPriv } from './group-master-key-store';
import { signGroupState } from './group-state-crypto';
import {
  addPendingSecretBlast,
  SECRET_BLAST_DELIVERY,
  sendSecretBlastSignal,
} from './pending-secret-blasts';
import {
  isSecretDirectRoomId,
  resolveSecretDirectOwner,
  SECRET_DIRECT_OWNER,
} from './secret-direct-room-id';
import { purgeGroupRoomLocal, purgeSecretRoomLocal } from './secret-room-purge';

/**
 * 비밀방 폭파 — 방을 **없던 것으로** 만든다.
 *
 * ## 나가기와 무엇이 다른가
 *
 * 나가기는 내 기기만 정리하고 상대는 대화를 이어간다. 폭파는 **참여자 전원의
 * 기기**에서 방을 지운다. 그래서 권한이 다르다:
 *
 *   - 비밀 1:1 — **방장만** (2026-08-10 · 방장별 방 분리). 같은 상대와 방이 둘이고
 *     각자 자기 방의 주인이라, 손님이 남의 방을 없앨 수 없다. 판정은 방 id 도출
 *     (`resolveSecretDirectOwner`) — 방 id 자체가 (방장, 상대) 쌍이다.
 *   - 비밀 그룹 — **방장만**. 방장은 방을 처음 만든 사람이고, 이 기기에 방장
 *     서명키(`group.owner_priv.<gid>`)가 있는지로 판정한다. 서버는 방장이
 *     누구인지 모르므로(owner_id 는 봉인 blob 안) 그 키가 유일한 근거다.
 *
 * ## 무엇이 실제로 보장되나
 *
 * 가장 강한 보장은 **파일 삭제가 아니라 키 파기**다. 폭파는 내 K_author 를 모듈
 * NVS 에서 지우므로, 상대 기기에 암호문 바이트가 살아남아도 **내가 쓴 메시지는
 * 영원히 복호 불가**다. 상대가 앱을 개조해 아래 폐기 지시를 무시해도 마찬가지다.
 *
 * 폐기 지시(`room_blast` 신호)는 그 위에 얹는 층이다 — 정직한 클라이언트라면
 * 자기 기기의 암호문·키·캐시까지 함께 지운다.
 *
 * ## 순서가 중요하다
 *
 *   1. `room_blast` 신호 릴레이 (참여자에게 폐기 지시)
 *   2. 그룹이면 서버 group row 삭제 (목록에서 사라짐 · 오프라인 멤버도 커버)
 *   3. 내 기기 전체 폐기
 *   4. `author_offline` — 남은 화면이 즉시 잠기도록
 *
 * 2 를 1 보다 먼저 하면 **릴레이 대상 계산에서 멤버가 안 잡혀 아무에게도 지시가
 * 가지 않는다** (서버가 group/RoomMember 로 대상을 찾는다).
 *
 * ## 보장하지 못하는 것 (정직하게)
 *
 *   - **오프라인 상대 (비밀 1:1 만)** — peer 축 신호는 서버가 큐에 담지 않는다.
 *     상대가 꺼져 있으면 서버가 지시를 버리고 `delivered: false` 를 돌려준다.
 *     예전에는 이 값을 보지 않아 상대 폰에 방이 영구히 남았다(2026-10-14). 이제는
 *     전달되지 않은 지시를 보관했다가 둘 다 접속해 있을 때 다시 보낸다
 *     (`pending-secret-blasts`). 그 전까지도 내 메시지는 키가 없어 못 읽는다.
 *
 *     그룹은 폭파가 `rooms` row 까지 지우므로 오프라인 멤버의 **목록에서도** 사라진다.
 *     단, 방 축 신호를 담은 `OutboundMessage` 는 `rooms` FK CASCADE 로 함께 지워져
 *     재접속 때 재생되지 않는다 — 오프라인이던 멤버 기기에는 그 방의 로컬 저장본이
 *     목록에 보이지 않는 채로 남는다(2026-10-14 확인 · 미해결).
 *
 *     ⚠️ 예전 주석은 "그룹은 서버 row 를 지우므로" 라고만 적었는데 그때
 *     `delete_group` 은 `groups` 한 줄만 지웠다 — `rooms` 는 남아 폭파한 방이
 *     목록에 되살아났다. 2026-08-16 감사에서 `rooms` 삭제를 같은 트랜잭션에
 *     넣으면서 이제 주석이 사실이 됐다.
 *   - **디스크 잔존 바이트** — SQLite DELETE 는 free page 에, Zephyr NVS 삭제는
 *     flash 섹터에 옛 바이트를 남길 수 있다. 위의 "키 파기" 가 그 위험을 덮는다.
 */

export interface BlastSecretConversationInput {
  /** 비밀 1:1 이면 방 id(`sd_…`) · 비밀 그룹이면 `sg_…` group id. */
  conversationId: string;
  /** 내 username — `author_offline` 발신자. 빈 값이면 그 단계를 건너뛴다. */
  username: string;
  /**
   * 비밀 1:1 의 **상대 username** — peer 축 신호 라우팅에 쓴다.
   *
   * 서버는 `sd_` 방을 모른다 (비밀 1:1 은 서버 리소스가 없다). 방 id 를
   * `peer_user_id` 슬롯에 넣으면 없는 사용자로 라우팅돼 **상대에게 폐기 지시가 아예
   * 안 간다.** 방 id 는 대신 payload 로 실어 보내고, 서버가 그걸 WS 이벤트 top-level
   * 로 splat 하면 수신측이 `signalConversationId` 로 방 축을 되찾는다.
   */
  peerUserId?: string;
}

/** 이 대화가 그룹인가 — id 접두가 정본 (서버 type 은 못 믿는다). */
function isGroupConversation(conversationId: string): boolean {
  return conversationId.startsWith('g_') || conversationId.startsWith('sg_');
}

/**
 * 이 기기가 그 그룹의 방장인가.
 *
 * 방장 서명키는 **방을 만든 폰에만** 저장된다. 그래서 키의 존재 자체가 방장
 * 판정이자, 서버에 폭파를 인가받을 유일한 수단이다.
 */
export async function canBlastGroup(
  groupId: string,
  /**
   * 서버가 알려 준 내 역할(`GET /conversations` 의 `my_role`). `'owner'` 면
   * 서명키가 없어도 폭파할 수 있다.
   */
  myRole?: string | null,
): Promise<boolean> {
  if (!isGroupConversation(groupId)) return false;
  // 방을 만든 기기 — 서명키가 있으면 역할과 무관하게 가능하다.
  if ((await getGroupOwnerPriv(groupId)) !== null) return true;
  // ⚠️ 위임받은 방장 (2026-08-20). 방장 위임(`PATCH /conversations/{id}/owner`)은
  // **서명키를 넘기지 않는다** — 그 키는 방을 만든 기기에만 있고 전달 경로가 없다.
  // 그래서 예전에는 위임받은 사람이 화면상 방장인데 폭파가 안 됐다(제보).
  // 서버가 같은 규칙으로 인가하므로(role='owner') 화면도 같은 근거를 쓴다.
  return myRole === 'owner';
}

/** `canBlastConversation` 이 비밀 1:1 방장을 도출하는 데 필요한 두 이름. */
export interface BlastPermissionContext {
  /** 내 username. */
  selfUserId?: string;
  /** 이 방의 상대 username. */
  peerUserId?: string;
  /**
   * 서버가 알려 준 내 역할(`my_role`). 그룹에서 **위임받은 방장**을 알아보는 유일한
   * 근거다 — 위임은 서명키를 넘기지 않으므로 로컬 키만 보면 영영 false 다.
   */
  myRole?: string | null;
}

/**
 * 폭파를 실행할 수 있는가 — **방장만**.
 *
 * ## 왜 1:1 도 방장만인가 (2026-08-10 · 방장별 방 분리)
 *
 * 예전엔 비밀 1:1 이 무조건 true 였다. 그때는 상대당 방이 하나뿐이라 "둘만의 방이니
 * 한쪽이 없애면 그게 끝" 이 말이 됐다. 이제는 같은 상대와 방이 **둘** 있고 각자
 * 자기 방의 주인이다 — 남의 방을 없앨 권한은 없다. 손님은 나가기만 할 수 있다
 * (`resolveDestructiveActions({isSecret:true, canBlast:false})`).
 *
 * 판정 근거는 **방 id 도출**이다 (`resolveSecretDirectOwner`) — 방 id 자체가
 * (방장, 상대) 쌍이라 별도 기록·서버 조회 없이 결정된다. self/peer 를 모르면 도출이
 * 안 되므로 false (모르면 침묵 · 잘못 열어 주는 것보다 낫다).
 *
 * 그룹은 그대로 — 이 기기에 방장 서명키가 있는지로 판정한다.
 *
 * ⚠️ 이건 **UI 판정일 뿐이다.** 실제 방어는 수신측 `app-blast-handler` 가 원격
 * `room_blast` 의 발신자가 그 방의 방장인지 검증하는 데 있다. 버튼만 숨기면 프레임
 * 한 장으로 남의 방을 계속 날릴 수 있다.
 */
export async function canBlastConversation(
  conversationId: string,
  context: BlastPermissionContext = {},
): Promise<boolean> {
  if (isGroupConversation(conversationId)) return canBlastGroup(conversationId, context.myRole);
  if (isSecretDirectRoomId(conversationId)) {
    return (
      resolveSecretDirectOwner(conversationId, context.selfUserId, context.peerUserId) ===
      SECRET_DIRECT_OWNER.self
    );
  }
  // 방 축 이전(peer 축)의 옛 id — 이제 새로 만들어지지 않는다. 옛 계약(누구나)을
  // 그대로 둔다: 그런 방에는 지울 로컬 자산도 사실상 없다.
  return true;
}

/** 폭파 대상 대화가 그룹일 때, 서버 group row 를 방장 서명으로 삭제. */
async function deleteGroupOnServer(groupId: string): Promise<void> {
  const ownerPriv = await getGroupOwnerPriv(groupId);
  if (ownerPriv === null) {
    // 위임받은 방장 — 서명키가 없다. 서버가 역할(role='owner')로 인가한다.
    // 서명을 못 만드는 것이 곧 권한 없음은 아니다(2026-08-20).
    await apiClient.request(endpoints.groupBlast(groupId), { method: 'DELETE', body: {} });
    return;
  }
  // 서버 `services.groups.group_blast_signed_message` 와 **바이트가 같아야 한다.**
  // 액션 이름을 함께 서명해 state 갱신 서명을 폭파에 재사용하지 못하게 한다.
  const message = new TextEncoder().encode(`binu/group-blast/v1:${groupId}`);
  const signature = signGroupState(message, ownerPriv);
  await apiClient.request(endpoints.groupBlast(groupId), {
    method: 'DELETE',
    body: { signature_base64: toBase64(signature) },
  });
}

export interface BlastSecretConversationResult {
  /**
   * 상대에게 폐기 지시가 지금 전달됐는가. 비밀 1:1 에서 상대 앱이 서버에 연결돼 있지
   * 않거나 관계가 없어 서버가 거부하면(403) false. 그룹은 서버 큐가 있어 항상 true.
   */
  peerNotified: boolean;
  /** `peerNotified` 가 false 인 이유가 관계 없음(403)인가 — 안내 문구를 다르게 쓴다. */
  peerNoRelation: boolean;
  /**
   * 전달하지 못한 지시를 보관해 다시 보내는가. 상대를 모르는 옛 id 거나 보관이 실패하면
   * false — 그때는 "나중에 지워진다" 고 안내하면 안 된다.
   */
  willRetry: boolean;
}

/**
 * 폭파 실행. 실패하면 throw — 호출부가 **로컬 폐기를 되돌리지 않고** 그대로
 * 사용자에게 알린다 (실패한 폭파에 로컬만 날리면 안 되므로 폐기는 성공 뒤에 온다).
 *
 * 비밀 1:1 에서 상대에게 지금 전달하지 못한 것(상대 오프라인 · 관계 없음 403)은 실패가
 * 아니다 — 폭파는 방장 권한이고, 실제 보장은 아래 3 의 키 파기다. 지시는 보관했다가 다시
 * 보내고 결과의 `peerNotified` 로 알린다.
 */
export async function blastSecretConversation(
  input: BlastSecretConversationInput,
): Promise<BlastSecretConversationResult> {
  const { conversationId, username, peerUserId } = input;
  const isGroup = isGroupConversation(conversationId);
  let peerNotified = true;
  let peerNoRelation = false;
  let willRetry = false;

  // 1. 참여자에게 폐기 지시. 그룹은 방 축 · 1:1 은 peer 축.
  //    local_message_id 는 신호 계약상 필수라 대화 id 를 그대로 쓴다 (폭파는
  //    메시지 단위가 아니라 방 단위 사건이라 가리킬 메시지가 없다).
  //
  //    ⚠️ 비밀 1:1 은 **라우팅과 대상이 다른 축**이다 (방장별 방 분리):
  //      - 라우팅 `peer_user_id` = 상대 username (서버는 `sd_` 방을 모른다)
  //      - 대상   `payload.room_id` = 폭파할 방 id
  //    서버가 payload 를 WS 이벤트 top-level 로 splat 하므로(`_queue_signal_for_peer`)
  //    수신측 `signalConversationId` 가 방 필드를 먼저 읽어 방 축을 그대로 되찾는다.
  //    이게 없으면 상대는 "어느 방을 지우라는 건지" 를 알 수 없어, 같은 상대의 두 방
  //    중 엉뚱한 쪽을 지우거나(=상대 username 축) 아무것도 못 지운다.
  const hasPeer = peerUserId !== undefined && peerUserId !== '';
  const peerAxisTarget = hasPeer ? peerUserId : conversationId;
  if (isGroup) {
    await apiClient.request(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: 'room_blast',
        local_message_id: conversationId,
        room_id: conversationId,
      }),
    });
  } else {
    const delivery = await sendSecretBlastSignal(conversationId, peerAxisTarget);
    if (delivery !== SECRET_BLAST_DELIVERY.delivered) {
      peerNotified = false;
      peerNoRelation = delivery === SECRET_BLAST_DELIVERY.noRelation;
      // 아래 로컬 폐기 **전에** 보관한다 — 폐기 도중 앱이 죽어도 방장의 의도는 남는다.
      // 상대를 모르는 옛 id 는 다시 보낼 곳이 없어 보관하지 않는다.
      // 보관이 실패해도 폭파는 진행한다 — 예전(지시 유실)보다 나빠지지 않는다.
      if (hasPeer && username !== '') {
        try {
          await addPendingSecretBlast({
            roomId: conversationId,
            peerUserId,
            ownerUsername: username,
            createdAt: Date.now(),
            ...(peerNoRelation && { noRelation: true }),
          });
          willRetry = true;
        } catch (err: unknown) {
          console.warn('[secret-blast] 미전달 폐기 지시 보관 실패', err);
        }
      }
    }
  }

  // 2. 그룹이면 서버 row 삭제 — **릴레이 뒤에** (먼저 지우면 대상이 안 잡힌다).
  if (isGroup) {
    await deleteGroupOnServer(conversationId);
  }

  // 3. 내 기기 전체 폐기 — SQLCipher row · K_author RAM · 모듈 NVS (1:1 K_author ·
  //    GKEK · per-group K_author) · 미디어 캐시 · 읽음 커서까지.
  await purgeSecretRoomLocal(conversationId);

  // 3-b. 그룹이면 **그룹 저장소도** 지운다 (2026-08-16 감사).
  //
  // ⚠️ 예전에는 이 줄이 없어서 비대칭이 생겼다: 폭파 신호를 받은 상대 기기는
  // `app-blast-handler` 가 `purgeGroupRoomLocal` 까지 돌려 깨끗해지는데, **폭파를
  // 누른 방장 본인 폰**에만 그룹 메시지·요약·Sender Chain 이 남았다. 방을 없앤
  // 사람 기기에 그 방 흔적이 제일 오래 남는 셈이었다.
  //
  // 그룹 메시지는 `purgeSecretRoomLocal` 이 보는 1:1 저장소가 아니라
  // `useNormalGroupStore`(`binu-normal-groups.db`) 에 산다 — 두 함수가 보는 곳이
  // 다르므로 둘 다 불러야 한다. 멱등이라 겹쳐도 안전하다.
  if (isGroup) {
    await purgeGroupRoomLocal(conversationId);
  }

  // 4. 내 K_author 가 사라졌음을 알린다 — 남의 화면에 떠 있는 내 메시지가 즉시 잠긴다.
  //
  //    ⚠️ 비밀 1:1 은 **이 방만** 회수한다 (2026-10-20). 같은 상대와 방이 둘(H(나,상대)
  //    · H(상대,나))일 수 있는데, 범위 없는 author_offline 은 상대가 내 키를 통째로
  //    버리게 해(`flushAuthor`) 폭파하지 않은 다른 방까지 내 다음 author_online 전까지
  //    잠겼다. 범위를 주면 서버가 그 상대에게만 `reason: 'copresence'` 로 보내고, 받는
  //    쪽은 지목된 방의 키만 놓는다(`handleInboundRevoke`) — 방 재실 게이트가 이미 쓰는
  //    프레임 그대로다. 그룹 · 상대를 모르는 옛 id 는 예전 그대로 범위 없이 보낸다.
  if (username !== '') {
    if (!isGroup && hasPeer && isSecretDirectRoomId(conversationId)) {
      kauthorRelayDispatcher.sendAuthorOffline(username, [peerUserId], [conversationId]);
    } else {
      kauthorRelayDispatcher.sendAuthorOffline(username);
    }
  }

  return { peerNotified, peerNoRelation, willRetry };
}
