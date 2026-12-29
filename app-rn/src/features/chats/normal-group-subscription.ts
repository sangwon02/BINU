/**
 * Normal group WS subscription wiring · Phase 1 M9 B3.
 *
 * `_layout.tsx` 는 · 이미 · `useNormalMessageSubscription` 으로 · 1:1 파이프
 * 를 · 열고 있다. 이 훅은 · **동일한** `normalMessageSocket` 을 · 재사용하여
 * · 그룹 payload (group message · sender-key distribution) 만 · 추가로 · peek
 * & dispatch 한다. Signal E2EE 소켓은 · 앱 전역 · 하나만 · 유지.
 *
 * 게이팅 규율은 · 1:1 훅과 · 동일:
 *   • username && 로컬 스토어(identityProvider · identityPub · sessionStore · prekeyStore).
 * 재로그인 · 계정 전환 시 · effect cleanup 이 · 이전 구독을 · 정리하고 · 새로 연다.
 *
 * 수신된 · 그룹 메시지 · plaintext 는 · `useNormalGroupStore.appendMessage`
 * 로 · 저장 · UI 는 · 자동 · reactivity. Sender Key distribution 수신 은 ·
 * store · side-effect 없이 · session_store 에만 · install (다음 · send 는
 * · 이 chain 을 · 인식).
 */

import { useEffect } from 'react';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';

import { adjustIncomingBody } from './module-gate-peer';
import { decodeEditBodyText, isEditBodyText } from './normal-edit-body-codec';
import { decodeTtlBodyText } from './normal-ttl-body-codec';
import { holdTtl, isTtlMessage, rememberTtl, scheduleTtlDelete, ttlLeftSec } from './ttl-schedule';
import { publishIncomingNormalMessage } from '@/features/notifications/incoming-message-bus';

import { fetchIdentityPub, requestSessionReset } from './normal-message-api';
import { requestSenderKeyDist } from './normal-group-api';
import { dropPeerSessionsLocally } from './session-reset-request-handler';

import { NORMAL_MESSAGE_STATUS } from './normal-chat-model';
import { isEditBodyText as isEditReplyBodyText } from './message-edit';
import { useMessageReactionsStore } from './message-reactions-store';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useReadReceiptStore } from './read-receipt-store';
import type { NormalGroupMessage } from './normal-group-message-db';
import { decodeMediaBodyText, isMediaBodyText } from './normal-media-body-codec';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSystemNoticeStore } from './system-notice-store';
import type { SecretGroupMessageDao } from './secret-group-message-db';
import { inInboundLane } from './crypto-state-lock';
import {
  HISTORY_PER_PEER,
  historyRowsOf,
  pcCopyOf,
  queuePcSync,
} from '@/features/linked-devices/phone-device-service';
import type { DeviceHistoryRow } from '@/features/linked-devices/device-message-protocol';
import { isModuleGateRoom } from './module-gate-room-store';
import {
  groupInboundLane,
  processGroupDelivery,
  subscribeNormalGroupMessages,
  type DecodedNormalGroupMessage,
  type NormalGroupWsConfig,
  type RespondPrekeyMaterialProvider,
} from './normal-group-ws';
import { isSealedBodyText } from './normal-sealed-envelope';
import { buildDefaultRespondPrekeyMaterial } from './respond-prekey-material';
import { bytesToBase64 } from '@/crypto/normal/prekeys';
import { registerGroupEpochReplay } from './epoch/group-epoch-pending';
import { getGroupEpochChat } from './epoch/use-epoch-conversation';
import {
  getCtDoublePendingStore,
  registerCtDoubleReplayHandler,
  registerPendingInsertFlusher,
} from '@/features/module/option-b/ct-double-pending-store';
import { listMySecretGroups } from '@/features/module/option-b/group-kauthor-revoke';
import { requestGroupKAuthors } from '@/features/module/option-b/group-kauthor-request-signal';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId } from '@/features/module/option-b/types';

/**
 * 그룹 축 세션 재수립 요청 dedup 창.
 *
 * 세션이 한 번 어긋나면 그 상대의 제어 프레임이 여러 개 밀려 있어, 프레임마다
 * 요청하면 같은 signal 이 무더기로 나간다. 상대가 세션을 버리고 다음 배포를
 * 하기까지의 왕복을 감안해 넉넉히 잡는다 — 그래도 안 나으면 다음 창에서 다시 요청한다.
 * (1:1 축 `normal-message-subscription` 의 같은 상수와 같은 값·같은 이유.)
 */
const GROUP_SESSION_RESET_DEDUP_MS = 30_000;
const groupSessionResetRequestedAt = new Map<string, number>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetGroupSessionResetDedup(): void {
  groupSessionResetRequestedAt.clear();
}

export interface BuildNormalGroupWsConfigInput {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  onDecodedGroupMessage: (msg: DecodedNormalGroupMessage) => void;
  onSenderKeyDistributionReceived?: NormalGroupWsConfig['onSenderKeyDistributionReceived'];
  onGroupMasterKeyInstalled?: NormalGroupWsConfig['onGroupMasterKeyInstalled'];
  onPeerSessionLost?: NormalGroupWsConfig['onPeerSessionLost'];
  onError?: (err: Error, receiptId: string | null) => void;
  now?: () => number;
  identityLookup?: (userId: string) => Promise<Uint8Array | null>;
  respondPrekeyMaterial?: RespondPrekeyMaterialProvider;
}

/**
 * Assemble a `NormalGroupWsConfig` from crypto store material.  1:1 훅과 · 동일
 * 한 · `respondPrekeyMaterial` 을 · 재사용 (X3DH respond 재료).
 */
export function buildNormalGroupWsConfig(
  input: BuildNormalGroupWsConfigInput,
): NormalGroupWsConfig {
  return {
    currentUserId: input.currentUserId,
    identityProvider: input.identityProvider,
    sessionStore: input.sessionStore,
    prekeyStore: input.prekeyStore,
    identityLookup: input.identityLookup ?? fetchIdentityPub,
    now: input.now ?? (() => Date.now()),
    respondPrekeyMaterial:
      input.respondPrekeyMaterial ??
      buildDefaultRespondPrekeyMaterial({
        identityPub: input.identityPub,
        prekeyStore: input.prekeyStore,
      }),
    onDecodedGroupMessage: input.onDecodedGroupMessage,
    ...(input.onSenderKeyDistributionReceived !== undefined && {
      onSenderKeyDistributionReceived: input.onSenderKeyDistributionReceived,
    }),
    ...(input.onGroupMasterKeyInstalled !== undefined && {
      onGroupMasterKeyInstalled: input.onGroupMasterKeyInstalled,
    }),
    ...(input.onPeerSessionLost !== undefined && {
      onPeerSessionLost: input.onPeerSessionLost,
    }),
    ...(input.onError !== undefined && { onError: input.onError }),
    openGroupEpochWire: async (frame) => {
      const epoch = getGroupEpochChat();
      if (epoch === null) throw new Error('group_epoch_module_not_ready');
      return epoch.openWire(frame);
    },
    decodeGroupEpochBody: (header, body) => {
      const epoch = getGroupEpochChat();
      if (epoch === null) throw new Error('group_epoch_module_not_ready');
      return epoch.decodeCommonBody(header, body);
    },
    // Phase D · Wire K_author 봉인 · sg_ 프레임 · unwrap 재료.
    //
    // 상대 group K_author lookup · axis (groupId, authorId=sender). 캐시 miss · null
    // 반환 → recv handler · ct_double 을 · pending 큐에 · 넣고 · NO-ACK · 서버 재전송
    // 시 · K_author 있으면 · 자연 복구.
    getGroupKAuthorBytes: (groupId: string, authorId: string) => {
      const cached = useGroupKAuthorSessionStore
        .getState()
        .peek(groupId as GroupId, authorId as AuthorId);
      return cached?.bytes ?? null;
    },
    ctDoublePendingStore: getCtDoublePendingStore(),
    // 겉봉투가 안 열리면 낡은 키다 — 버려야 다음 재전송이 "키 없음" 경로를 타고
    // 재획득(hydration)으로 이어진다. 안 버리면 같은 실패를 무한 반복한다.
    // 키가 없으면 멤버들에게 다시 뿌려 달라고 한다(방 단위 · 30초 창). 앱을 다시 켠 뒤 남의
    // 비밀 그룹 메시지가 안 보이던 문제 (2026-10-21 · `group-kauthor-request-signal`).
    onMissingGroupKAuthor: (groupId: string, authorId: string) => {
      requestGroupKAuthors(groupId, Date.now(), [authorId]);
    },
    onStaleGroupKAuthor: (groupId: string, authorId: string) => {
      useGroupKAuthorSessionStore
        .getState()
        .releaseGroupKAuthor(groupId as GroupId, authorId as AuthorId);
    },
  };
}

/**
 * DecodedNormalGroupMessage → local `NormalGroupMessage` row 매핑.
 * plaintext 는 · UTF-8 텍스트로 decode. sentinel prefix (`\x1EMEDIA\x1E`) 감지
 * 시 · MediaBody 를 · 추출해 · DB row 의 · media 컬럼을 · 채운다 (1:1
 * `normal-message-subscription.ts` 와 · 동일 계약). Body 텍스트 · 자체는 · 그대
 * 로 · 저장 (렌더 · 헬퍼가 · 다시 · sentinel 을 · 파싱해 · MediaBubble 로 · 분기).
 */
function decodedToRow(msg: DecodedNormalGroupMessage, currentUserId: string): NormalGroupMessage {
  const raw = new TextDecoder().decode(msg.plaintext);
  // 3초펑 — 타이머 껍질은 **저장 전에 벗긴다.** 화면·DAO 는 타이머를 몰라도 되고,
  // 껍질째 저장하면 본문에 헤더가 그대로 보인다. 카운트는 여기서 걸지 않는다 —
  // 받은 순간이 아니라 **읽은 순간**부터여야 한다 (`markReadWithTtl`).
  const ttl = decodeTtlBodyText(raw);
  // 상대가 이 방의 '모듈 없으면 가리기' 를 켜거나 끈 시각 이전 글이면 그 설정대로 저장한다(2026-11-03).
  const bodyText = adjustIncomingBody(msg.groupId, msg.senderId, msg.timestamp, ttl?.body ?? raw);
  if (ttl !== null) {
    // 내 PC 가 보낸 내 글은 받은 글이 아니다 — 보낸 때부터 센다(옛 앱 멤버에게 넘길 글은 `holdTtl` 이 먼저 잡아 뒀다).
    if (msg.senderId === currentUserId) {
      const left = Math.max(1, ttlLeftSec(ttl.sec, msg.timestamp));
      scheduleTtlDelete(msg.groupId, msg.messageId, left);
    } else rememberTtl(msg.groupId, msg.messageId, ttl.sec);
  }
  const base: NormalGroupMessage = {
    messageId: msg.messageId,
    groupId: msg.groupId,
    senderId: msg.senderId,
    bodyText,
    timestamp: msg.timestamp,
    status: NORMAL_MESSAGE_STATUS.delivered,
    ...(msg.senderChainMessageNumber >= 0 && {
      senderChainMessageNumber: msg.senderChainMessageNumber,
    }),
    ...(msg.epochHeader !== undefined && { epochHeader: msg.epochHeader }),
  };
  if (isMediaBodyText(bodyText)) {
    try {
      const decoded = decodeMediaBodyText(bodyText);
      base.mediaAttachmentId = decoded.body.attachmentId;
      base.mediaContentType = decoded.body.contentType;
      base.mediaOriginalSize = decoded.body.originalSize;
    } catch {
      // Sentinel 파싱 실패 · legacy 봉투 · corrupt 등 · text fallback 유지.
    }
  }
  return base;
}

/**
 * Root layout 훅. auth + crypto 준비되면 · 그룹 구독을 · 한 번만 · 열고 ·
 * username 변화 · 언마운트 시 · 언서브. 재구독은 · React effect cleanup 이
 * · 담당. 1:1 훅과 · 병렬로 · 실행 · 같은 소켓 공유.
 */
/**
 * 그룹 제어 프레임을 내 세션으로 못 열었다 — 상대에게 1:1 세션 재수립을 요청하고, 그 뒤 그 방 키를
 * 다시 요청한다 (2026-08-17 · 2026-11-11). 구독 훅이 그대로 넘긴다(테스트가 직접 부른다).
 */
/**
 * 아이디가 뒤인 쪽이 키를 늦게 요청하는 간격 — 양쪽이 동시에 새 세션을 맺지 않게 (2026-11-11). 앞쪽
 * 요청에 대한 상대의 첫 키(새 세션)가 이 안에 도착해야 한다. 그보다 늦으면 세션이 엇갈릴 수 있다
 * (검토 재현 · 양쪽이 서로의 키를 동시에 잃고 네트워크가 이만큼 늦을 때만).
 */
export const KEY_REQUEST_TIEBREAK_MS = 15_000;
/** 키를 한 번 더 요청하는 간격 — 상대가 옛 앱이면 10초 중복 억제에 첫 요청이 걸릴 수 있다. */
export const KEY_REQUEST_RETRY_MS = 12_000;

export function handleGroupPeerSessionLost(peerId: string, groupId?: string): void {
  const now = Date.now();
  const last = groupSessionResetRequestedAt.get(peerId) ?? 0;
  if (now - last < GROUP_SESSION_RESET_DEDUP_MS) return;
  groupSessionResetRequestedAt.set(peerId, now);
  console.warn(`[normal-group-subscription] 1:1 세션 재수립 요청 · peer=${peerId}`);
  // ⚠️ **내 세션도 버린다.** 한쪽만 버리면 그 순간부터 반대 방향이 깨진다
  // (`dropPeerSessionsLocally` 주석 — 실기기에서 방장 메시지 4건이 영구
  // 복호 불가가 된 경위가 적혀 있다).
  void dropPeerSessionsLocally(peerId);
  void requestSessionReset(peerId)
    .then(async () => {
      // 세션을 새로 맺은 뒤 그 사람 단톡 키를 다시 달라고 한다 (2026-11-11). 예전엔 그 사람이
      // 다음에 단톡에서 말할 때까지 기다렸고, 말하지 않으면 그 사람 메시지를 계속 못 열었다.
      // 리셋 요청 **뒤에** 보내야 상대가 새 세션으로 키를 봉인한다(같은 사람이 보낸 두 요청은
      // 서버가 차례로 전한다). 키가 필요한 이쪽(새 앱)이 요청한다 — 상대가 먼저 최신 키를
      // 밀어 보내면 옛 앱은 아직 못 연 앞 메시지를 버린다.
      if (groupId === undefined || !groupId.startsWith('g_')) return;
      // ⚠️ 양쪽이 서로의 키를 동시에 못 열었으면 둘 다 이 길로 온다. 둘이 한꺼번에 키를 요청하면 둘 다
      // 새 세션을 먼저 맺으려 해 세션이 엇갈린다(검토 재현). 아이디가 앞인 쪽만 바로 요청하고, 뒤인
      // 쪽은 잠깐 기다린다 — 그 사이 앞쪽 요청으로 세션이 한쪽 방향으로 맺어진다.
      const me = (useAuthStore.getState().username ?? '').toLowerCase();
      const first = me !== '' && me < peerId.toLowerCase() ? 0 : KEY_REQUEST_TIEBREAK_MS;
      const ask = () =>
        void requestSenderKeyDist(groupId, peerId).catch((err: unknown) => {
          console.warn(
            `[normal-group-subscription] 키 재요청 실패 · group=${groupId} · peer=${peerId}:`,
            (err as Error).message,
          );
        });
      setTimeout(ask, first);
      // 한 번 더 — 상대가 옛 앱이면 방금 옛 세션으로 키를 보낸 기록이 10초 중복 억제에 걸려 첫 요청을
      // 버릴 수 있다. 두 번 받아도 이 앱은 같은 키를 문제없이 다시 깐다.
      setTimeout(ask, first + KEY_REQUEST_RETRY_MS);
    })
    .catch((err: unknown) => {
      // 실패해도 다음 프레임에서 같은 판정이 다시 나므로 재시도는 자연히 일어난다.
      console.warn(
        `[normal-group-subscription] 세션 재수립 · 키 재요청 실패 · peer=${peerId}:`,
        (err as Error).message,
      );
    });
}

/**
 * 이 방에 그 메시지가 이미 저장돼 있는가 — 화면 캐시를 먼저 보고, 없으면 저장소를 본다.
 * 저장소를 못 읽으면 "없다" 로 본다(예전처럼 저장 · 알림 — 빠뜨리는 것보다 낫다).
 */
export async function isGroupMessageAlreadyStored(
  store: typeof useNormalGroupStore,
  groupId: string,
  messageId: string,
): Promise<boolean> {
  const state = store.getState();
  if (state.messagesByGroup.get(groupId)?.some((m) => m.messageId === messageId) === true) {
    return true;
  }
  try {
    return (await state.dao?.hasMessage?.(groupId, messageId)) === true;
  } catch {
    return false;
  }
}

/**
 * 열린 일반 · 비밀 단톡 메시지 하나를 저장하고 알린다 — 단톡 소켓과 기기 봉투(PC 비누 · 2026-12-04)가 같이 쓴다.
 * viaLinkedDevice = 기기 봉투로 왔다(그 기기가 내 PC 들에도 직접 보냈으니 PC 로 다시 넘기지 않는다).
 */
export async function acceptNormalGroupMessage(
  msg: DecodedNormalGroupMessage,
  currentUserId: string,
  viaLinkedDevice = false,
): Promise<void> {
  // 비밀 그룹 라우팅 · **groupId 접두가 정본** (2026-08-06 fix).
  //
  // 판정은 SQLCipher + K_author 이중 봉인 store 로 보낼지, 평문 정상 그룹 DB
  // 로 보낼지를 가른다. 예전엔 `useSelfSecretGroupsStore.has()` 로 판정했는데
  // 그 store 는 **화면이 떠 있는 동안만** 등록된 RAM 목록이었다 (hydration
  // hook 의 unmount cleanup 이 removeGroup 호출). 반면 복호에 쓰는 그룹
  // K_author 캐시는 화면과 무관하게 살아 있고 앱-레벨 WS 구독자가 설치하므로,
  // **방을 보고 있지 않은 동안 도착한 비밀 그룹 메시지가 전부 복호에 성공한 뒤
  // 평문으로 정상(비암호화) DB 에 저장**됐다. K_author 사후 폐기의 전제인
  // "K_author 없으면 평문 없음" 이 로컬 저장 층에서 무너지는 누출이었다.
  //
  // groupId 접두 (`sg_`) 는 그룹 id 자체에 박혀 있어 화면 상태·타이밍과 무관
  // 하다. 방 폭파 경로 (secret-room-purge.ts) 도 같은 기준을 쓴다.
  const isSecret = msg.groupId.startsWith('sg_');
  const row = decodedToRow(msg, currentUserId);
  // 내 PC 가 보낸 내 글(기기 봉투) — 단톡 소켓은 내 글을 돌려주지 않으니 이 경우뿐이다.
  if (msg.senderId === currentUserId) row.status = NORMAL_MESSAGE_STATUS.sent;
  // 나갔던 사람이 다시 말을 걸어도 **나감 줄을 거두지 않는다** (2026-09-27).
  // 거두면 "OOO님이 나갔습니다" 가 기록에서 통째로 사라진다 — 나감도 대화의
  // 사건이라 남는 편이 맞다는 결정.
  //
  // ⚠️ 저장이 끝나야 돌아간다 (2026-10-20). 예전엔 기다리지 않고 바로 ACK 해서,
  // 저장이 실패하면 서버 큐에서도 지워진 채 메시지가 흔적 없이 사라졌다. 이제
  // 실패하면 throw → NO-ACK · 체인도 그대로라 서버가 다시 보내면 다시 연다.
  const targetStore = isSecret ? useSecretGroupMessageStore : useNormalGroupStore;
  // 메시지 수정(일반 단톡 · 2026-10-31) — 새 말풍선이 아니라 같은 방 · 같은 작성자의 원래
  // 메시지 본문만 바꾼다. 알림 · 배지 없이 돌아간다. 작성자 · 방 검증은 DAO 가 SQL 에서 한다.
  if (!isSecret && isEditBodyText(row.bodyText)) {
    const edit = decodeEditBodyText(row.bodyText);
    if (edit !== null) {
      await useNormalGroupStore
        .getState()
        .editMessageText(row.groupId, edit.targetId, row.senderId, edit.text);
    }
    return;
  }
  // 이미 있는 메시지가 다시 왔다 — 키를 잃은 멤버에게 발신자가 최근 메시지를 다시 보냈거나
  // (`group-resend-on-key-request`) 발신자가 재시도했다. 배지 · 알림을 다시 올리지 않는다.
  if (await isGroupMessageAlreadyStored(targetStore, row.groupId, row.messageId)) {
    console.log(
      `[normal-group-subscription] 이미 있는 메시지 · 건너뜀 · group=${row.groupId} · id=${row.messageId}`,
    );
    return;
  }
  try {
    await targetStore.getState().appendMessage(row);
  } catch (err: unknown) {
    // release 에서도 남긴다 — 수신 실패는 "메시지가 안 보인다" 로 직결된다.
    console.warn(
      `[normal-group-subscription] appendMessage failed (${isSecret ? 'secret' : 'normal'}):`,
      (err as Error).message,
    );
    throw err;
  }

  // 목록 안읽음 배지 · 대화 목록 갱신 (2026-08-17).
  //
  // ⚠️ 이 발행이 **그룹 축에는 통째로 없었다.** `publishIncomingNormalMessage`
  // 호출부가 1:1 구독 하나뿐이라, 단톡방은 메시지가 몇 개가 쌓여도 목록
  // 배지가 영원히 0 이었다 — 화면에 아무 신호가 없어 "안 온 것" 과 구분되지
  // 않았다.
  //
  // `isSecret` 는 **비밀 1:1** 을 뜻하는 플래그라 그룹은 항상 false 다
  // (`unread-store` 의 버킷 규칙: 비밀 그룹은 방 id 버킷을 그대로 쓴다).
  // 비밀 그룹의 무알림은 별도 플래그로 지정한다 — 이 둘을 겸용 플래그로
  // 묶으면 배지를 살리려다 **본문이 알림 표시줄에 노출된다**.
  //
  // 자기 에코는 구독자(`chat-notifications`)가 senderId 로 거르지만, 굳이
  // 흘려보낼 이유가 없어 여기서도 막는다.
  if (msg.senderId !== currentUserId) {
    publishIncomingNormalMessage({
      conversationId: msg.groupId,
      senderId: msg.senderId,
      bodyText: row.bodyText ?? '',
      isSecret: false,
      suppressNotification: isSecret,
      sentAt: msg.timestamp,
      ...(msg.liveActivityAlerted === true && { liveActivityAlerted: true }),
      // 모듈 보호(2026-11-02) — 보호 글은 알림에 내용을 싣지 않는다(깨진 봉투 포함 · 1:1 과 같음).
      ...(!isSecret && isSealedBodyText(row.bodyText) && { contentFree: true }),
    });
  }
  // PC 비누 — 휴대폰이 받은 일반 단톡 글을 내 PC 들에도(옛 앱 멤버는 PC 로 직접 못 보낸다). 신형 멤버의 기기는
  // 내 PC 에 직접도 보내니 두 길로 갈 수 있다 — PC 가 id 로 합친다. 원문은 받은 그대로(타이머 · 보호)를 보고 정한다.
  if (!isSecret && !viaLinkedDevice && msg.senderId !== currentUserId) {
    queuePcSync({
      kind: 'group_forward',
      peer: msg.groupId,
      id: row.messageId,
      ...pcCopyOf(new TextDecoder().decode(msg.plaintext), isSealedBodyText(row.bodyText)),
    });
  }
}

/**
 * 기기 봉투로 온 일반 단톡 글(멤버의 PC · 신형 휴대폰, 내 PC) — 단톡 소켓으로 온 것과 같은 길로 저장한다. 내 PC 가
 * 보낸 내 글이면 '보냄' 으로 남고 알림이 없다(`acceptNormalGroupMessage`). 사라지는 내 글은 보낸 때부터 센다 — held(옛
 * 앱 멤버에게 넘길 글)면 다 넘긴 뒤부터, 휴대폰이 꺼진 사이 이미 사라졌으면 남기지 않는다.
 */
export async function acceptDeviceGroupMessage(
  m: {
    groupId: string;
    senderId: string;
    messageId: string;
    timestamp: number;
    text: string;
    held?: true;
  },
  currentUserId: string,
): Promise<void> {
  if (!m.groupId.startsWith('g_')) return;
  const ttl = m.senderId === currentUserId ? decodeTtlBodyText(m.text) : null;
  if (ttl !== null) {
    if (m.held === true) holdTtl(m.groupId, m.messageId);
    else if (ttlLeftSec(ttl.sec, m.timestamp) <= 0) return;
  }
  await acceptNormalGroupMessage(
    {
      groupId: m.groupId,
      senderId: m.senderId,
      messageId: m.messageId,
      timestamp: m.timestamp,
      plaintext: new TextEncoder().encode(m.text),
      senderChainMessageNumber: -1, // 단톡 체인으로 온 글이 아니다
    },
    currentUserId,
    true,
  );
}

/** PC 로 보낼 단톡 글 원문 — 지워졌거나 없으면 null. */
export async function loadGroupMessageForPc(
  groupId: string,
  messageId: string,
): Promise<{ bodyText: string; timestamp: number; senderId: string } | null> {
  const row = await useNormalGroupStore.getState().dao?.loadMessage?.(groupId, messageId);
  if (!row || row.bodyText === null || row.bodyText === undefined) return null;
  return { bodyText: row.bodyText, timestamp: row.timestamp, senderId: row.senderId };
}

/** 그 시각 뒤에 온 남의 글 수 — PC 에서 읽은 뒤 이 휴대폰에 남는 안 읽은 수(수정본은 새 글이 아니다). */
export async function groupUnreadAfter(groupId: string, upTo: number, me: string): Promise<number> {
  const rows = (await useNormalGroupStore.getState().dao?.loadByGroup(groupId)) ?? [];
  return rows.filter(
    (m) => m.timestamp > upTo && m.senderId !== me && !isEditReplyBodyText(m.bodyText),
  ).length;
}

/** 연결한 PC 에 줄 이전 단톡 대화 — 일반 단톡마다 최근 메시지. 보호 · 타이머 · 가리기를 켠 방의 내 글은 자리만. */
export async function loadGroupHistoryForPc(
  me: string,
): Promise<{ group: string; rows: DeviceHistoryRow[]; groupReads: Record<string, number> }[]> {
  const dao = useNormalGroupStore.getState().dao;
  if (!dao) return [];
  const out: { group: string; rows: DeviceHistoryRow[]; groupReads: Record<string, number> }[] = [];
  for (const s of await dao.loadAllGroupSummaries()) {
    if (!s.groupId.startsWith('g_')) continue;
    const rows = await dao.loadByGroup(s.groupId, HISTORY_PER_PEER);
    const roomGated = await isModuleGateRoom(s.groupId);
    out.push({
      group: s.groupId,
      rows: historyRowsOf(rows, {
        me,
        roomGated,
        isTtl: (id) => isTtlMessage(s.groupId, id),
        reactionsOf: useMessageReactionsStore.getState().reactionsOf,
      }),
      groupReads: useReadReceiptStore.getState().cursors[s.groupId] ?? {},
    });
  }
  return out;
}

export function useNormalGroupSubscription(): void {
  const username = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const identityPub = useCryptoStore((s) => s.identityPub);
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  // appendMessage 는 · 콜백 안에서 · 대상 store (normal or secret) 를 · 런타임에
  // · 선택하므로 · 여기서 · reactive select 하지 않고 · 콜백에서 · getState() 로
  // · 최신 참조를 · 뽑는다. dao 는 · 부트 후 · 앱 lifetime 동안 · 안정.
  const markSenderKeyInstalled = useNormalGroupStore((s) => s.markSenderKeyInstalled);

  useEffect(() => {
    // crypto `ready` · 서버 등록(`identityRegistered`)을 기다리지 않는다 — 1:1 훅
    // (`normal-message-subscription.ts`)과 같은 이유. 로컬 스토어만 있으면 받는다.
    if (username.length === 0) return;
    if (
      identityProvider === null ||
      identityPub === null ||
      sessionStore === null ||
      prekeyStore === null
    )
      return;

    const config = buildNormalGroupWsConfig({
      currentUserId: username,
      identityProvider,
      identityPub,
      sessionStore,
      prekeyStore,
      onDecodedGroupMessage: (msg) => acceptNormalGroupMessage(msg, username),
      onSenderKeyDistributionReceived: (info) => {
        // Bump · groupId · React 반응 신호. `use-normal-group.ts` bootstrap
        // effect 가 · 이 값을 · dep 로 · 구독해 · 자기 own chain 이 · 아직 · 없는
        // 경우 · joinNormalGroup 을 · 자동 실행. sessionStore 자체는 · SQL 인
        // 스턴스 · 참조가 · 안 바뀌므로 · effect · 재실행의 유일한 · 신호.
        markSenderKeyInstalled(info.groupId);
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.log(
            `[normal-group-subscription] sender key installed · group=${info.groupId} · sender=${info.senderId}`,
          );
        }
      },
      // 그룹 제어 프레임을 내 세션으로 못 열었다 — 상대에게 1:1 세션 재수립을
      // 요청한다 (2026-08-17). 1:1 축(`normal-message-subscription`)이 이미 쓰는
      // 배관을 그대로 재사용한다: 상대가 자기 세션을 버리면 다음 봉투가 X3DH init
      // 으로 나가고(`ekPub` 포함) 내가 재수립해 복구된다.
      //
      // 이게 없어서 **멤버끼리** 서로의 SKDM 을 영영 못 열었다 — 방장은 매번 새
      // X3DH 라 멀쩡한데, 멤버끼리는 어긋난 세션 위에 continuation 이 나가서
      // "방장 채팅만 보인다" 가 됐다.
      onPeerSessionLost: handleGroupPeerSessionLost,
      onGroupMasterKeyInstalled: (groupId) => {
        // 마스터 키가 생겼다 = **봉인 GroupState 를 이제 열 수 있다**. 그 전까지
        // 초대받은 멤버는 `GET /groups/{gid}/state` 를 200 으로 받고도 복호를 못
        // 해 멤버 목록·방장·방 이름이 전부 비어 있었다.
        //
        // 같은 bump 를 쓴다 — 이 신호를 dep 로 구독하는 훅(부트스트랩·그룹 정보)
        // 이 모두 재실행돼야 하고, 그 목록은 SKDM 도착 시와 정확히 같다.
        markSenderKeyInstalled(groupId);
        console.log(
          `[normal-group-subscription] 그룹 마스터키 설치 · group=${groupId} · 봉인 GroupState 복호 가능`,
        );
      },
      onError: (err, receiptId) => {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[normal-group-subscription] delivery error (receipt=${receiptId ?? 'null'}):`,
            err.message,
          );
        }
      },
    });

    // Phase D · pending ct_double 그룹 재처리 handler 등록.
    // K_author 도착 시 · pending 큐 · entry.groupId 있는 것만 · 여기로 라우팅.
    //
    // 원래 그룹 줄에 세운다 — 같은 그룹의 새 메시지와 겹쳐 체인을 동시에 고치지 않게.
    // **기다리지 않는다**: K_author 도착 알림이 그 줄 안에서 올 수 있고, 거기서 같은 줄을
    // 기다리면 서로를 기다리며 멈춘다 (`crypto-state-lock.ts`).
    registerCtDoubleReplayHandler('group', async (entry) => {
      const groupId = entry.groupId;
      if (groupId === undefined) return; // 방어 · 라우팅 오류 시 · no-op
      void inInboundLane(groupInboundLane(groupId), () =>
        processGroupDelivery(config, {
          delivery_receipt_id: entry.receiptId,
          envelope_base64: bytesToBase64(entry.ctDouble),
          group_id: groupId,
        }),
      ).catch((err: unknown) => {
        console.warn('[normal-group-subscription] 보류 재처리 실패:', (err as Error).message);
      });
    });

    // 그룹 DAO 안쪽 pending 큐도 K_author 도착 시 비운다.
    // ⚠️ 그룹 축에는 이 배선이 **아예 없었다** (2026-08-16). 1:1 은 수신 catch 안에서
    // 인라인으로라도 한 번 비웠는데 그룹은 그마저 없어서, K_author 를 늦게 받으면
    // 그 메시지는 앱이 켜져 있는 동안 영영 화면에 안 떴다.
    // DAO 계약이 (groupId, authorId) 라 내가 속한 비밀 그룹을 훑는다 — 큐가 비어 있는
    // 그룹은 즉시 0 을 돌려주므로 비용이 없다.
    registerPendingInsertFlusher('group', async (authorId) => {
      // 1:1 경로와 같은 규율 — store 의 dao 필드는 상위 타입이라 비밀 DAO 로 좁힌다.
      const dao = useSecretGroupMessageStore.getState().dao as SecretGroupMessageDao | null;
      if (dao === null) return 0;
      let total = 0;
      for (const groupId of listMySecretGroups()) {
        try {
          total += await dao.flushPendingForAuthor(groupId, authorId);
        } catch (err) {
          // 한 방이 실패해도 나머지는 계속한다 — 다음 도착에서 다시 시도된다.
          console.warn(`[normal-group-subscription] pending flush failed · gid=${groupId}`, err);
        }
      }
      return total;
    });

    const unregisterEpochReplay = registerGroupEpochReplay((entry) =>
      inInboundLane(groupInboundLane(entry.roomId), () =>
        processGroupDelivery(config, {
          delivery_receipt_id: entry.receiptId,
          envelope_base64: entry.envelopeBase64,
          group_id: entry.roomId,
        }),
      ),
    );

    const unsubscribe = subscribeNormalGroupMessages(config);
    return () => {
      unregisterEpochReplay();
      unsubscribe();
    };
  }, [username, identityProvider, identityPub, sessionStore, prekeyStore, markSenderKeyInstalled]);
}
