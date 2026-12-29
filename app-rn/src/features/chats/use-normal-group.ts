/**
 * Normal 그룹 채팅 파이프라인 훅 · Phase 1 M9 B3.
 *
 * UI 가 · 소비 · store 위에 · G2 파이프라인 (send · receive · lifecycle) 을 · 얹는다.
 *
 * 계약:
 *   • `messages` — 이미 · 복호화된 뷰 배열 (`NormalGroupMessage`).
 *   • `members` — 현재 · 그룹 멤버 user_id 배열 (자기 포함).
 *   • `sendMessage(text)` — 옵티미스틱 append (`pending`) + Sender Keys 봉인 +
 *     각 recipient 로 · Sealed Sender fan-out. 성공/실패에 따라 · status 승격.
 *   • `inviteMember(userId)` — 그룹에 · 참가자 초대 (lifecycle client 위임).
 *   • `leaveGroup()` — 방 나가기 · 로컬 wipe.
 *   • `retryMessage(id)` — 실패한 메시지 · 재전송.
 *   • `markRead()` — idempotent read-mark.
 *
 * Send 흐름 (§ 7 · § 13.3):
 *   1. sessionStore.loadSenderChain(groupId) → state · null 이면 · MissingGroupState throw.
 *   2. GroupEnvelopeCodec.encodeGroup(groupId, plaintext, state) → { wire=innerBytes, stateNext }
 *   3. saveSenderChain(stateNext) (송신 성공 여부와 무관하게 · state 는 · forward).
 *   4. fan-out: 각 memberId != self · sealGroupEnvelopeForRecipient(innerBytes, memberId, ...) → OuterEnvelope wire
 *      POST /messages/send { wire, delivery_token? }.
 *   5. 전 recipient 성공 → status='sent'. 하나라도 실패 → status='failed' · retryable.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';

import { useConversations } from '@/api/hooks/useConversations';
import {
  GroupEnvelopeCodec,
  sealGroupEnvelopeForRecipient,
  sealGroupEnvelopeForRecipientViaProvider,
} from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { randomBytes } from '@/crypto/normal/primitives';
import type { SessionStore } from '@/crypto/normal/session-store/session-store';
import { queryClient } from '@/lib/query-client';
import { translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { forEachLimited } from '@/lib/run-limited';
import { useCryptoStore } from '@/store/crypto-store';

import { encodeEditBodyText } from './normal-edit-body-codec';
import { inSendLane, withSenderChain } from './crypto-state-lock';
import {
  hasLockedOwnUnsent,
  INTERRUPTED_SEND_ERROR,
  OWN_KAUTHOR_WAIT_MS,
  planInterruptedSends,
  trackSend,
  transientFailuresToRetry,
  waitUntil,
} from './in-flight-sends';
import { isEditBodyText } from './message-edit';
import { noteGatedSendWithoutModule } from './module-gate-notice';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import { isSealedBodyText, presentNormalRow } from './normal-sealed-present';
import { useAuthorsModuleAttached } from './use-authors-module-attached';
import { mergeMessageRows } from './message-page';
import {
  fetchIdentityPub,
  sendMessage as apiSendMessage,
  type NormalSendOptions,
  type OutboundEnvelope,
} from './normal-message-api';
import { encodeCtDouble } from '@/crypto/normal/envelope';
import { isEpochGroupId } from '@/crypto/group/group-identity';

import { storeGroupEpochHeader, type GroupEpochChat } from './epoch/group-epoch-chat';
import { deleteGroupEpochRoom } from './epoch/use-epoch-conversation';
import { NORMAL_MESSAGE_STATUS } from './normal-chat-model';
import { useNormalGroupStore } from './normal-group-store-instance';
import type { NormalGroupMessage, NormalGroupMessageStatus } from './normal-group-message-db';
import {
  encodeMediaBodyText,
  messageIdBytesToHex,
  messageIdHexToBytes,
} from './normal-media-body-codec';
import type { MediaAlbumTag } from './media-album';
import type { MediaBody } from '@/crypto/normal/media';
import {
  createNormalGroup as createNormalGroupClient,
  distributeSenderKeyToMembers,
  inviteNormalGroupMember,
  joinNormalGroup as joinNormalGroupClient,
  leaveNormalGroup as leaveNormalGroupClient,
  NormalGroupInviteError,
  type CreateNormalGroupInput,
  type NormalGroupLifecycleCryptoDeps,
} from './normal-group-lifecycle-client';
import { pcCopyOf, queuePcSync } from '@/features/linked-devices/phone-device-service';
import { useGroupInfo } from './use-group-info';
import { useGroupSessionBootstrap } from './use-group-session-bootstrap';
import {
  loadSkdmDelivered,
  persistSkdmDelivered,
  seedSkdmDelivered,
} from './skdm-delivery-tracker';
import { refetchGroupState } from './app-leave-notice-handler';

/**
 * P2-E · 비밀 그룹 K_author 재봉인 · 메시지 저장 store 스왑 슬롯. 1:1 의
 * `NormalConversationDeps.secretConversation` 와 · 동일 패턴 · 정상 그룹 store
 * (`useNormalGroupStore`) 와 · 같은 shape (create factory 재사용) 이므로 · 훅 · 인
 * 터페이스 · 호환. 정상 그룹 · 훅은 · 이 슬롯 · 미주입 · 기존 · store 로 · 동작.
 */

/**
 * 단톡 한 통을 멤버들에게 동시에 보내는 최대 수 — 기기의 호스트당 동시 연결(iOS 6 · Android
 * OkHttp 5)보다 작게 둔다. 큰 방에서 요청을 한꺼번에 쏟지 않게.
 */
const GROUP_FANOUT_CONCURRENCY = 4;

export type NormalGroupMessageStoreHook = typeof useNormalGroupStore;

/**
 * 초대한 사람을 로컬 group meta 의 멤버 목록에 **합친다**(교체가 아니다).
 *
 * ⚠️ 로컬 meta 가 아예 없거나 비어 있으면 **아무것도 쓰지 않는다.** 여기서
 * `[나, 초대한 사람]` 만 써 넣으면 목록 길이가 0 이 아니게 되는데, 서버 참여자 sync
 * effect(이 파일 아래쪽 · `use-secret-group.ts` 에도 같은 것이 있다)는
 * `memberIds.length > 0` 이면 early-return 이라 **원래 방에 있던 나머지 사람들이
 * 영구히 fan-out 에서 빠진다.** 초대 하나 고치려다 방 전체를 깨는 쪽이 훨씬 나쁘다.
 * 이 경우엔 서버 참여자 목록이 도착하면 sync effect 가 초대된 사람까지 포함해서
 * 한 번에 채운다 — 서버는 이미 그 사람을 멤버로 갖고 있다.
 *
 * ⚠️ 절대 던지지 않는다. 초대(서버 + 키 배포)는 이미 끝난 뒤라, 여기서 DB 쓰기가
 * 실패했다고 호출부에 예외를 올리면 화면이 "초대 실패" 를 띄운다 — 실제로는 들어간
 * 사람을 안 들어갔다고 말하는, 가장 헷갈리는 거짓말이 된다.
 */
async function persistInvitedMember(
  groupId: string,
  inviteeId: string,
  currentUserId: string,
): Promise<void> {
  // ⚠️ **봉인 GroupState 캐시를 먼저 무효화한다** (2026-09-27).
  //
  // 이 캐시는 `memberIds` 의 두 번째 출처(`getServerMemberIds`)인데, **초대한 본인
  // 기기에서는 아무도 무효화하지 않았다** — `handleInviteNoticeSignal` 은 발신자
  // echo 를 먼저 return 해서 자기 invalidate 를 건너뛰고, 초대 UI 도
  // `inviteNormalGroupMember` 도 이 호출이 없다. 반면 나감 처리는 그 캐시를 줄어든
  // 값으로 세 번이나 갱신해 둔다.
  //
  // 그래서 재초대 뒤에도 방장의 목록이 "나감 직후" 에서 굳어, 그 사람에게 봉투가
  // 한 통도 안 나갔다. 아래 로컬 meta 갱신이 early return 으로 실패해도 이쪽은
  // 살아 있어야 한다 — 그래서 try 밖, 맨 앞에 둔다.
  refetchGroupState(groupId);

  try {
    const store = useNormalGroupStore.getState();
    const summary = store.groupSummaries.find((s) => s.groupId === groupId);
    // ⚠️ 로컬 meta 행이 없으면 예전에는 그냥 포기했다. 그러면 이 사람은 로컬
    // 출처에서 영영 안 보인다 — 위 캐시 무효화와 아래 합집합(memberIds)이
    // 그 구멍을 메운다.
    if (summary === undefined || summary.memberIds.length === 0) return;
    if (summary.memberIds.includes(inviteeId)) return;

    const memberIds = [...summary.memberIds, inviteeId];
    if (!memberIds.includes(currentUserId)) memberIds.push(currentUserId);
    await store.upsertGroupMeta({
      groupId,
      groupName: summary.groupName,
      ownerId: summary.ownerId,
      memberIds,
    });
  } catch (err) {
    if (__DEV__) {
      console.warn('[normal-group-e2ee] persistInvitedMember failed', (err as Error).message);
    }
  }
}

/**
 * 초대 + 로컬 기록(내 열쇠를 받은 사람 · 멤버 목록). 방 화면의 `inviteMember` 와 내 PC 의 부탁(`pc-room-requests`)이
 * 같이 쓴다.
 */
export async function inviteToNormalGroup(
  groupId: string,
  inviteeId: string,
  d: NormalGroupLifecycleCryptoDeps,
): Promise<{ delivered: string[] }> {
  try {
    const result = await inviteNormalGroupMember({ groupId, inviteeId }, d);
    // 초대 경로는 `memberIds` 를 보지 않고 **초대 대상을 직접 지정해** SKDM 을
    // 봉인·전송한다. 그 사실을 tracker 에 남겨야 다음 발신에서 같은 키를 또
    // 보내지 않는다 — 이미 받은 사람에게 현재 체인을 다시 심으면 그 사람의
    // 미처리 메시지가 replay 로 거부된다.
    //
    // 실패한 수신자는 넣지 않는다. 그래야 다음 발신이 재시도로 메운다.
    if (result !== undefined && Array.isArray(result.delivered)) {
      let known = await loadSkdmDelivered(groupId);
      if (known === undefined) {
        // 기록이 없으면(이 버전 이전 설치) 발신 경로와 같은 가정으로 시작한다 — 지금 멤버는
        // 이미 받았다. 빈 집합으로 시작하면 다음 발신이 기존 멤버 전원에게 키를 다시 심어
        // 그 사람들의 미처리 메시지가 replay 로 거부된다.
        const summary = useNormalGroupStore
          .getState()
          .groupSummaries.find((g) => g.groupId === groupId);
        known = await seedSkdmDelivered(
          groupId,
          (summary?.memberIds ?? []).filter((id) => id !== inviteeId),
        );
      }
      for (const id of result.delivered) known.add(id);
      persistSkdmDelivered(groupId);
    }
    await persistInvitedMember(groupId, inviteeId, d.currentUserId);
    // 내 목록 인원수도 바로 늘린다 — 예전엔 방을 닫을 때까지 옛 숫자였다.
    void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    return result;
  } catch (err) {
    // 서버엔 들어갔는데 키만 못 간 경우에도 로컬 멤버로 넣어 둔다. 그래야
    // 인원수·expectedReaders 가 실제 방과 맞고, 재시도가 ①을 건너뛴다.
    if (err instanceof NormalGroupInviteError && err.stage === 'key-distribution') {
      await persistInvitedMember(groupId, inviteeId, d.currentUserId);
    }
    throw err;
  }
}

/**
 * 훅 이 · 소비할 · 외부 의존성 컨테이너 (테스트 격리를 위한 · full injection).
 */
export interface NormalGroupDeps extends NormalGroupLifecycleCryptoDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  identityLookup?: (userId: string) => Promise<Uint8Array | null>;
  now: () => number;
  getDeliveryToken?: (peerId: string) => Uint8Array | null;

  /**
   * P2-E · 비밀 그룹 · 로컬 메시지 저장 · store 스왑 슬롯. 있으면:
   *   1. `messageStore` 로 · 로컬 store 를 · 대체 (메시지 · append/load/update).
   *   2. 그룹 name · owner · member · 읽음 (`groupSummaries` · `upsertGroupMeta`
   *      · `markGroupRead`) · 는 · 여전히 · 정상 그룹 store · 사용 (비밀 그룹도
   *      · Sender Keys transport 는 · 정상 그룹과 동일 · 메타 · 공유).
   *
   * 미주입 시 · 기존 정상 그룹 동작 (`useNormalGroupStore` · messages 도 · 여기).
   *
   * `groupId` 는 · storage 키 · normal store 의 · sender chain 축과 · 동일.
   * caller (`use-secret-group.ts`) 가 · groupId · 값을 · 그대로 · 실어 · 넘긴다.
   */
  secretGroup?: {
    groupId: string;
    messageStore: NormalGroupMessageStoreHook;
    /** 새 비밀 단톡(`sg_e_`) — 비밀번호 + 모듈 방 키로 봉인한다. 없으면 K_author 봉인. */
    epoch?: () => GroupEpochChat | null;
  };

  /**
   * Phase D · Wire K_author 봉인 · 자기 group K_author bytes 조회.
   *
   * 있으면 · send 시 · 각 recipient 별 · Sealed Sender wire 를 · 이 K_author 로 ·
   * 한 번 더 봉인 (ct_double) · 서버 · relay. 자기 · group K_author 축은 · (groupId,
   * authorId=self). 캐시 miss (모듈 세션 끊김 · BG flush) 시 · null 반환 · sendMessage
   * · 실패 (throw · optimistic row · failed 승격).
   *
   * 프로덕션 · `use-secret-group` · `useGroupKAuthorSessionStore.peek(groupId,
   * currentUserId)?.bytes ?? null` · 로 · 주입.
   *
   * 미주입 시 · 정상 그룹 · Phase 1 · 하위 호환 · 기존 · wire 그대로.
   */
  getMyGroupKAuthorBytes?: (groupId: string) => Uint8Array | null;

  /**
   * fan-out 멤버 폴백 · 로컬 그룹 store 캐시가 아직 안 채워졌을 때 쓰는 서버 출처
   * 멤버 목록 (봉인 GroupState 복호 결과 · `useGroupInfo`).
   *
   * ⚠️ 이게 없으면 방을 만든 직후처럼 로컬 캐시가 비어 있는 순간에 fan-out 대상이
   * 0명이 되어 **메시지가 아무데도 안 가는데 화면엔 '전송됨'** 으로 뜬다
   * (2026-08-06 실기기 · 비밀 그룹). 캐시 miss 와 진짜 1인 방을 구분하는 유일한
   * 근거라 · 주입 안 되면 fan-out 0 은 실패로 처리한다.
   */
  getServerMemberIds?: (groupId: string) => string[];
}

/**
 * caller (`useNormalMediaSend`) 가 · CDN 업로드 · 봉인까지 · 완료한 · MediaBody 와
 * outer messageId 를 · 확보한 뒤 · 이 hook 에 · 넘긴다. 1:1
 * (`use-normal-conversation.ts`) 와 · 동일한 계약.
 */
export interface SendGroupMediaMessageInput {
  mediaBody: MediaBody;
  /** 16B UUID · mediaSeal AD 와 · 반드시 · 동일. outer envelope messageId 로 · 그대로 · 사용. */
  messageId: Uint8Array;
  /** 옵션 · 원본 filename · 수신측 doc/audio bubble 라벨. */
  filename?: string;
  /** 옵션 · 여러 장 사진 묶음 표식 — 받는 쪽이 같은 묶음끼리 한 덩어리로 그린다. */
  album?: MediaAlbumTag;
}

export interface UseNormalGroupResult {
  messages: NormalGroupMessage[];
  members: string[];
  /**
   * 보낸 메시지 id — 사라지는 메시지 타이머가 대상 지정에 쓴다. 빈 문자열이면 미전송.
   *
   * 이 값은 **상대와 공유되는 id**, 즉 outer messageId 의 32자 hex 다. 수신측은
   * `normal-group-subscription.ts` 의 `decodedToRow` 가 봉투 messageId 의 hex 로
   * 행을 만들기 때문에, 이 id 로 보내는 시그널(3초펑 · 삭제 · 수정)이 그대로 매칭된다.
   *
   * `options.silent` — 원격 알림 없이(메시지 수정본 · 2026-10-31 · `NormalSendOptions`). 같은 계약을
   * 구현하는 비밀 그룹 훅은 이 인자를 받지 않아도 된다(비밀방은 원래 무알림).
   */
  sendMessage: (text: string, options?: NormalSendOptions) => Promise<string>;
  /**
   * 반환값이 void 인 것은 의도다. 미디어는 **호출부가 이미 outer messageId 를 쥐고
   * 있어서**(`input.messageId`) 돌려줄 필요가 없고, 행 id 도 그 16B 의 hex 로 저장된다
   * — 즉 상대와 공유되는 id 를 호출부가 이미 안다. 이 시그니처를 Promise<string> 으로
   * 바꾸면 같은 `UseNormalGroupResult` 를 구현하는 비밀 그룹 훅
   * (`option-b/use-secret-group.ts`) 까지 함께 고쳐야 해서 계약만 넓히지 않는다.
   */
  sendMediaMessage: (input: SendGroupMediaMessageInput) => Promise<void>;
  retryMessage: (messageId: string) => Promise<void>;
  /** 내 글 메시지 수정 — 일반 단톡만(비밀 단톡은 재봉인 경로). */
  editMessage?: (messageId: string, text: string) => Promise<void>;
  /**
   * 참가자 초대. 성공 시 `delivered` 는 sender key 배포 봉투가 **실제로 큐에 들어간**
   * 사람 목록이라, 여기 초대한 사람이 없으면 "서버 방엔 있는데 키가 없다" 는 뜻이다
   * (부분 성공을 뭉개지 말고 그대로 화면에 드러내라).
   *
   * 실패는 `NormalGroupInviteError` 로 던지며 `stage` 로 ①(초대 안 됨)과 ②③(서버엔
   * 추가됐지만 키 배포 실패)을 구분할 수 있다 — 두 경우는 사용자에게 할 말이 다르다.
   */
  inviteMember: (inviteeId: string) => Promise<{ delivered: string[] }>;
  leaveGroup: () => Promise<void>;
  markRead: () => void;
}

/** 일반 단톡 화면이 쓰는 라이브 훅의 결과 — 비밀 단톡은 이 훅을 지나지 않는다. */
export interface UseNormalGroupLive extends UseNormalGroupResult {
  /** 지금 보내면 실제로 나가는가. 거짓이면 `sendMediaMessage` 가 조용히 아무것도 하지 않는다. */
  sendReady: boolean;
  /**
   * 내 sender chain 이 만들어졌고 받을 사람을 아는가. 체인은 방에 들어온 뒤 비동기로 만들어져서
   * `sendReady` 가 참이어도 아직 없을 수 있고, 그때 보내면 줄이 실패로 남는다.
   */
  checkSendChain: () => Promise<boolean>;
}

/** 새 비밀 단톡이면 열린 방을 돌려준다. 잠겨 있으면 던져서 전송이 실패로 남는다. */
function openGroupEpoch(d: NormalGroupDeps, groupId: string): GroupEpochChat | undefined {
  if (d.secretGroup?.epoch === undefined) return undefined;
  const epoch = d.secretGroup.epoch();
  if (epoch === null || !epoch.isOpen(groupId)) throw new Error('group_epoch_room_locked');
  return epoch;
}

/** 내 화면 줄에 함께 저장할 봉인 정보 — 새 비밀 단톡만. */
function localEpochHeader(
  d: NormalGroupDeps,
  groupId: string,
  timestamp: number,
  messageId: Uint8Array,
): Pick<NormalGroupMessage, 'epochHeader'> {
  const epoch = openGroupEpoch(d, groupId);
  if (epoch === undefined) return {};
  return {
    epochHeader: storeGroupEpochHeader(
      epoch.createCommonHeader(groupId, BigInt(timestamp), messageId),
    ),
  };
}

/** 보낼 수 있나 — 준비 전에는 세션 · 신원 키 자리에 null 이 캐스팅돼 들어온다(`useNormalGroup`). */
function canSendWith(
  d: Pick<NormalGroupDeps, 'currentUserId' | 'sessionStore' | 'identityProvider'>,
): boolean {
  return (
    d.currentUserId !== '' &&
    (d.sessionStore as unknown) != null &&
    (d.identityProvider as unknown) != null
  );
}

/**
 * 실제 파이프라인 훅. `deps` 는 · 모든 · 외부 게이트를 · 열어 넣음.
 */
/** 그릴 때 쓸 빈 집합 — 준비 전 화면은 내 글만 푼다. */
const NO_ATTACHED_AUTHORS: ReadonlySet<string> = new Set();

/**
 * 일반 단톡 모듈 보호(2026-11-02 · UI 방식) — 저장 줄을 그릴 모양으로(`normal-sealed-present`). 내 글과 모듈이
 * 붙은 작성자(`attached` · 소문자)의 보호 글만 풀리고, 나머지는 가린다. 겉 정보는 원시 값으로만 싣는다.
 */
export function presentGroupRows(
  rows: readonly NormalGroupMessage[],
  selfUserId: string,
  attached: ReadonlySet<string>,
): NormalGroupMessage[] {
  const me = selfUserId.toLowerCase();
  const unlocked = (authorId: string): boolean => {
    const author = authorId.toLowerCase();
    return author === me || attached.has(author);
  };
  return rows.map((row) => {
    const { row: shown, meta } = presentNormalRow(row, unlocked);
    if (meta === null) return { ...shown };
    return {
      ...shown,
      protectedAuthor: true,
      ...(meta.sealedKind !== undefined && { sealedKind: meta.sealedKind }),
      ...(meta.sealedTargetId !== undefined && { sealedTargetId: meta.sealedTargetId }),
      ...(meta.sealedBroken === true && { sealedBroken: true as const }),
    };
  });
}

/** 남의 보호 글을 쓴 작성자(실제 id · 정렬) — 이 사람들만 모듈 상태를 받는다. */
function protectedAuthorsOf(rows: readonly NormalGroupMessage[], selfUserId: string): string[] {
  const me = selfUserId.toLowerCase();
  const authors = new Set<string>();
  for (const row of rows) {
    if (row.senderId.toLowerCase() !== me && isSealedBodyText(row.bodyText)) {
      authors.add(row.senderId);
    }
  }
  return [...authors].sort();
}

export function useNormalGroupWithDeps(
  groupId: string,
  deps: NormalGroupDeps,
): UseNormalGroupResult {
  // P2-E · 비밀 그룹 · 메시지 저장 · store 스왑. 1:1 secretConversation 패턴 그대로.
  // 메시지 계약 (append/load/update) 만 · 대상 · 그룹 name · owner · member · 읽음
  // 은 · 정상 그룹 store 가 · 정본 (비밀 그룹도 · Sender Keys transport 는 동일).
  //
  // ⚠️ Rules of Hooks · caller (`useSecretGroup` vs `useNormalGroup`) 는 · mount
  // 시점부터 · 같은 deps 형태를 · 유지하므로 · 같은 훅이 · 같은 순서로 · 호출된다.
  // 한 컴포넌트가 · 런타임에 · secret ↔ normal 을 · 오가지 않는 이상 · 안전.
  const messageStore = deps.secretGroup?.messageStore ?? useNormalGroupStore;
  const metaStore = useNormalGroupStore;
  const messagesByGroup = messageStore((s) => s.messagesByGroup);
  const groupSummaries = metaStore((s) => s.groupSummaries);
  const appendMessage = messageStore((s) => s.appendMessage);
  const updateMessageStatus = messageStore((s) => s.updateMessageStatus);
  const loadGroup = messageStore((s) => s.loadGroup);
  const markGroupRead = metaStore((s) => s.markGroupRead);
  // 저장소가 열린 뒤에 읽는다 (2026-10-27) — 위젯 · 딥링크로 앱을 켜면 방이 저장소보다 먼저
  // 떠서, 읽기가 `not bound` 로 실패한 채 방이 비어 있었다. 1:1 의 같은 자리 주석 참조.
  const daoReady = messageStore((s) => s.dao !== null);
  // 보낼 준비가 됐나 — 저장소가 암호화보다 먼저 열린 사이에는 끊긴 전송을 건드리지 않는다.
  const sendReady = canSendWith(deps);

  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  });

  // 일반 단톡 모듈 보호(2026-11-02) — 남의 보호 글은 그 작성자의 모듈이 붙어 있을 때만 보여 준다. 내 글은 늘
  // 보인다. 비밀 단톡은 지금 그대로(같은 훅 · K_author 잠금은 DAO 가 넣는다).
  const isSecretGroup = deps.secretGroup !== undefined || groupId.startsWith('sg_');
  const storedRows = messagesByGroup.get(groupId);
  const selfUserId = deps.currentUserId;
  const authorsKey = useMemo(
    () => (isSecretGroup ? '' : protectedAuthorsOf(storedRows ?? [], selfUserId).join('\n')),
    [isSecretGroup, storedRows, selfUserId],
  );
  const protectedAuthors = useMemo(
    () => (authorsKey === '' ? [] : authorsKey.split('\n')),
    [authorsKey],
  );
  const attachedAuthors = useAuthorsModuleAttached(
    groupId,
    protectedAuthors,
    protectedAuthors.length > 0,
  );
  const messages = useMemo<NormalGroupMessage[]>(() => {
    const rows = storedRows ?? [];
    if (isSecretGroup) return rows.map((m) => ({ ...m }));
    return presentGroupRows(rows, selfUserId, attachedAuthors);
  }, [storedRows, isSecretGroup, selfUserId, attachedAuthors]);

  const members = useMemo<string[]>(() => {
    const summary = groupSummaries.find((s) => s.groupId === groupId);
    return summary?.memberIds ?? [];
  }, [groupSummaries, groupId]);

  const sendViaPipelineRef = useRef<
    | ((
        id: string,
        text: string,
        outer?: Uint8Array,
        timestamp?: number,
        silent?: boolean,
      ) => Promise<unknown>)
    | null
  >(null);

  /**
   * 일시적으로 실패한 내 메시지(네트워크 · 시간 초과 · 앱이 뒤로 가 끊김)를 **자동으로 다시
   * 보낸다** — 방을 열 때와 앱이 다시 앞으로 나올 때 (2026-10-21 · `transientFailuresToRetry`).
   * 같은 메시지 id · 원래 시각이라 받는 쪽에 두 번 생기지 않는다.
   */
  const retryTransientFailures = useCallback(
    async (rows: readonly NormalGroupMessage[]): Promise<void> => {
      const d = depsRef.current;
      // 암호화 준비 전이면 손대지 않는다 — 빈 세션으로 나가면 다시 보낼 수 없는 오류로 굳는다.
      if (!canSendWith(d)) return;
      const epoch = d.secretGroup?.epoch;
      if (epoch !== undefined && epoch()?.isOpen(groupId) !== true) return;
      for (const row of transientFailuresToRetry(rows, d.currentUserId, d.now())) {
        const send = sendViaPipelineRef.current;
        if (send === null) return;
        const body = row.bodyText ?? '';
        const outer = messageIdHexToBytes(row.messageId) ?? undefined;
        try {
          await trackSend(row.messageId, async () => {
            await updateMessageStatus(row.messageId, NORMAL_MESSAGE_STATUS.pending);
            await send(row.messageId, body, outer, row.timestamp, isEditBodyText(body));
          });
        } catch {
          // 실패 표시는 파이프라인이 남긴다 — 다음 것을 계속 보낸다.
        }
      }
    },
    [groupId, updateMessageStatus],
  );
  const rowsRef = useRef<readonly NormalGroupMessage[]>([]);
  useEffect(() => {
    rowsRef.current = messagesByGroup.get(groupId) ?? [];
  });
  useEffect(() => {
    if (!groupId) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void retryTransientFailures(rowsRef.current);
    });
    return () => sub.remove();
  }, [groupId, retryTransientFailures]);

  useEffect(() => {
    if (!groupId) return;
    if (!daoReady) return;
    void loadGroup(groupId)
      .then(async (loaded) => {
        // 쪽 단위 store(비밀 단톡)는 최근 쪽만 읽는다 — 그 밖에 남은 내 미전송 행도 함께 본다.
        // 보내다가 앱이 죽어 수백 통이 "보내는 중" 으로 남으면 대부분이 최근 쪽 밖에 있다.
        const withOwnUnsent = async (base: NormalGroupMessage[]) =>
          mergeMessageRows(
            base,
            await messageStore
              .getState()
              .loadOwnUnsentGroup(groupId, depsRef.current.currentUserId)
              .catch(() => []),
          );
        let rows = await withOwnUnsent(loaded);
        // 비밀 단톡 — 진입 직후엔 내 K_author 를 받아 오는 중이라 내 행이 잠겨 본문을 못 읽는다.
        // 그대로 계획하면 보내다 끊긴 내 메시지가 전부 실패로 굳는다(`hasLockedOwnUnsent`).
        // 키가 올 때까지 잠깐 기다렸다 다시 읽는다.
        const myKey = depsRef.current.getMyGroupKAuthorBytes;
        if (myKey !== undefined && hasLockedOwnUnsent(rows, depsRef.current.currentUserId)) {
          const ready = await waitUntil(() => myKey(groupId) !== null, OWN_KAUTHOR_WAIT_MS);
          if (ready) rows = await withOwnUnsent(await loadGroup(groupId));
        }
        // 암호화가 아직 준비 중이면(콜드 스타트) 읽기만 한다 — 준비되면 이 effect 가 다시 돈다.
        if (!sendReady) return;
        // 보내다가 앱이 죽어 "보내는 중" 으로 남은 내 메시지 → **자동으로 다시 보낸다**
        // (2026-10-21 · `planInterruptedSends`). 같은 메시지 id · 원래 시각이라 받는 쪽에
        // 두 번 생기지 않는다. 보낼 준비가 안 됐거나 하루가 지난 것만 실패로 돌린다.
        const d = depsRef.current;
        const canSend =
          d.currentUserId !== '' &&
          (d.sessionStore as unknown) != null &&
          (d.identityProvider as unknown) != null;
        const plan = planInterruptedSends(rows, d.currentUserId, { now: d.now(), canSend });
        for (const id of plan.fail) {
          await updateMessageStatus(id, NORMAL_MESSAGE_STATUS.failed, INTERRUPTED_SEND_ERROR);
        }
        for (const row of plan.resend) {
          const send = sendViaPipelineRef.current;
          const body = row.bodyText ?? '';
          if (send === null) {
            await updateMessageStatus(
              row.messageId,
              NORMAL_MESSAGE_STATUS.failed,
              INTERRUPTED_SEND_ERROR,
            );
            continue;
          }
          const outer = messageIdHexToBytes(row.messageId) ?? undefined;
          try {
            // 다시 보내는 수정본도 원격 알림 없이 (`NormalSendOptions`).
            await trackSend(row.messageId, () =>
              send(row.messageId, body, outer, row.timestamp, isEditBodyText(body)),
            );
          } catch {
            // 실패 표시는 파이프라인이 남긴다 — 다음 것을 계속 보낸다.
          }
        }
        // 일시적으로 실패해 남아 있던 것도 다시 보낸다 (위 `retryTransientFailures`).
        await retryTransientFailures(rows);
      })
      .catch(() => {
        // best-effort · 실패해도 · 빈 배열로 · 정상 렌더.
      });
  }, [
    groupId,
    daoReady,
    sendReady,
    loadGroup,
    messageStore,
    updateMessageStatus,
    retryTransientFailures,
  ]);

  /**
   * Sender Keys 봉인 · fan-out · 상태 승격을 · 하나로 수행.
   */
  const sendViaPipeline = useCallback(
    async (
      localMessageId: string,
      text: string,
      outerMessageIdOverride?: Uint8Array,
      /**
       * 봉투에 실을 발신 timestamp (ms epoch). caller 의 옵티미스틱 row 값과 **같아야**
       * 모든 멤버 기기의 정렬 키가 내 화면과 일치한다 (1:1 훅의 sendTs 와 같은 규율).
       * 미지정 시에만 d.now() (구 호출부 호환).
       */
      sendTimestamp?: number,
      /** 원격 알림 없이 — 메시지 수정본. 멤버마다 보내는 봉투에 모두 싣는다(`NormalSendOptions`). */
      silent?: boolean,
      /** 화면에 행이 없는 전송(메시지 수정 봉투) — 실패를 호출부에 throw 한다. */
      rethrow = false,
    ): Promise<void> => {
      const d = depsRef.current;
      const sendTs = sendTimestamp ?? d.now();
      if (d.currentUserId === '' || groupId === '') {
        if (rethrow) throw new Error('missing user id');
        await updateMessageStatus(localMessageId, NORMAL_MESSAGE_STATUS.failed, 'missing user id');
        return;
      }
      try {
        // 일반 단톡 모듈 보호(2026-11-02 · UI 방식) — 이 방에 '모듈 없으면 가리기' 를 켰으면 보호 표시로 싸서
        // 보낸다(기본 꺼짐 · 2026-11-03). 내 저장 줄은 평문 그대로다. 비밀 단톡은 손대지 않는다(같은 훅을 쓴다 ·
        // `useSecretGroup`). 설정 읽기는 잠금 밖에서 — 같은 그룹의 수신 복호를 막지 않게. 봉투 하나를 전원에게
        // 보내므로 한 번만 싼다.
        const wireText =
          d.secretGroup === undefined && !groupId.startsWith('sg_')
            ? await protectOutgoingIfRoomGated(text, d.currentUserId, groupId)
            : text;
        // 가렸는데 내 모듈이 없으면 내 화면 맨 아래에 안내 한 줄.
        if (wireText !== text) noteGatedSendWithoutModule(groupId);
        // PC 비누(2026-12-04) — 다 보낸 일반 단톡 글을 멤버들의 PC · 내 PC 에도. 기다리지 않는다. 수정본은 빼고,
        // 원문은 평범한 글 · 사진 · 영상이고 이 방이 가리기를 안 켰을 때만.
        const copyToPcs = (members: readonly string[]) => {
          if (d.secretGroup !== undefined || !groupId.startsWith('g_')) return;
          queuePcSync({
            kind: 'group',
            peer: groupId,
            id: localMessageId,
            ...pcCopyOf(text, wireText !== text),
            members: [...members],
          });
        };
        // 이 그룹으로 보내는 메시지는 **한 번에 하나씩, 보낸 순서대로** 나간다
        // (`crypto-state-lock.ts`). 그룹 체인은 건너뛴 키를 보관하지 않아서, 두 메시지의
        // fan-out 이 서버에 뒤집혀 도착하면 받는 쪽이 앞 메시지를 영영 못 연다.
        await inSendLane(`group:${groupId}`, async () => {
          const lookup = d.identityLookup ?? fetchIdentityPub;
          const epoch = openGroupEpoch(d, groupId);
          const messageId = outerMessageIdOverride ?? randomBytes(16);
          const epochHeader = epoch?.createCommonHeader(groupId, BigInt(sendTs), messageId);
          // 1~3 · 체인을 읽고 → 한 칸 전진 → 저장. 같은 그룹의 수신 복호와 같은 열쇠다 —
          // 체인은 내 체인과 멤버 체인을 한 덩어리로 저장해서, 겹치면 한쪽이 다른 쪽을 덮어
          // 내 카운터가 뒤로 돌아간다 (다음 메시지가 같은 번호로 나가 전원이 거부한다).
          const { state, enc } = await withSenderChain(d.sessionStore, groupId, async () => {
            // 1. sender chain 로드.
            const state = await d.sessionStore.loadSenderChain(groupId);
            if (state === null) {
              throw new Error(
                `useNormalGroup: no sender chain for group ${groupId} (MissingGroupState)`,
              );
            }
            // 초대만 · 받고 · 아직 · 자기 own chain 을 · 만들지 않은 상태 (owner 배포
            // · 수신 시 · installSenderChainSeed 는 · otherChains 만 · 채우고 · ownChain
            // 은 · 0 바이트로 남긴다). 이 경우 · encodeGroup 은 · 무의미한 · sign 을 ·
            // 시도하므로 · 여기서 · 명시적으로 · 실패 · UI 에 · 명확한 사유 표시.
            if (state.ownChain.chainKey.length === 0) {
              throw new Error(
                `useNormalGroup: own sender chain not yet initialized for group ${groupId} (bootstrap pending)`,
              );
            }

            // 2. Sender Keys encode (state forward).
            const codec = new GroupEnvelopeCodec({
              identityProvider: d.identityProvider,
              senderId: d.currentUserId,
              recipientLookup: lookup,
              // row 와 봉투의 timestamp 일치 (위 sendTs 주석 참조).
              now: () => sendTs,
            });
            const body = new TextEncoder().encode(wireText);
            const plaintext =
              epoch !== undefined && epochHeader !== undefined
                ? epoch.encodeCommonBody(epochHeader, body)
                : body;
            const enc = await codec.encodeGroup(groupId, plaintext, state);

            // 3. 새 state 저장 (fan-out 실패해도 · state 는 · forward — replay defense).
            await d.sessionStore.saveSenderChain(groupId, enc.stateNext);
            return { state, enc };
          });

          // 4. members 목록 조회 · 로컬 store 캐시 우선 · 비면 서버 출처로 폴백.
          //
          // 로컬 캐시는 loadGroup 이 채우는데, 방 생성 직후나 첫 진입에는 아직 비어
          // 있을 수 있다. 그 순간의 빈 배열을 "1인 방" 으로 오해하면 fan-out 이 0회
          // 돌고 전송 없이 'sent' 로 승격돼 **상대는 영영 못 받는데 화면엔 보내진
          // 것으로 보인다** (2026-08-06 실기기 · 비밀 그룹 · 서버 messages/send 0건).
          const store2 = useNormalGroupStore.getState();
          const summary = store2.groupSummaries.find((s) => s.groupId === groupId);
          const cachedMembers = (summary?.memberIds ?? []).filter((id) => id !== d.currentUserId);
          const serverFallback = (d.getServerMemberIds?.(groupId) ?? []).filter(
            (id) => id !== d.currentUserId && id !== '',
          );
          // 3차 폴백 · **Sender Chain 에 설치된 상대들**. 로컬 meta 와 서버 GroupState
          // 가 둘 다 비어도 (초대받은 쪽은 meta 를 안 만들고, 봉인 GroupState 는 마스터
          // 키가 없으면 복호가 안 된다) 여기엔 실제로 SKDM 을 주고받은 상대가 남는다 —
          // 암호학적으로 대화가 성립하는 유일한 근거라 가장 신뢰할 수 있다.
          // (2026-08-06 실기기 · bobb→alice 단방향 불통. bobb 는 GroupState 200 을
          //  받고도 복호 실패로 멤버 0명이 되어 전송이 조용히 0건이었다.)
          const chainMembers = [...state.otherChains.keys()].filter(
            (id) => id !== d.currentUserId && id !== '',
          );
          // ⚠️ **합집합이다. 우선순위 체인이 아니다** (2026-09-27 실기기·에뮬 3대 실측).
          //
          // 예전에는 `cached || server || chain` 순으로 **하나만** 골랐다. 그런데 이
          // 배열은 SKDM 대상(아래 `skdmTargets`)뿐 아니라 **실제 메시지 fan-out 대상**
          // 까지 결정한다. 그래서 앞선 출처가 낡으면 그 사람에게는 봉투가 아예 만들어
          // 지지 않는다 — 키 문제가 아니라 **주소 문제**다.
          //
          // 실제로 이렇게 깨졌다: 방장이 멤버를 재초대했는데
          //   · 로컬 meta 는 `persistInvitedMember` 가 meta 행이 없으면 조용히 return 해 안 늘고
          //   · 봉인 GroupState 캐시는 **초대한 본인 기기에서 무효화되지 않는다**
          //     (`handleInviteNoticeSignal` 이 발신자 echo 를 먼저 return 한다)
          // 반면 나감 처리는 그 캐시를 줄어든 값으로 확실히 갱신해 둔다. 그래서 방장의
          // 목록은 "나감 직후 3명" 에서 굳었고, 재입장자에게는 봉투가 한 통도 안 나갔다.
          //
          // 받는 쪽 복구(UnknownSender → `sender_key_dist/request`)는 **그 발신자의
          // 프레임이 도착해야** 발화하므로, 봉투가 안 나가면 복구가 시작될 방법조차
          // 없다 — 자기유지형 무통신이 된다.
          //
          // 합집합이면 세 출처 중 하나만 최신이어도 봉투가 나간다. 과잉 포함의 대가는
          // "이미 나간 사람에게 봉투가 한 번 더 간다" 정도이고, 서버가 멤버십을
          // 검사하므로(`POST /messages/send`) 실제로 배달되지도 않는다. 누락의 대가
          // (영구 무통신)와 견줄 수 없다.
          const allMembers = [...new Set([...cachedMembers, ...serverFallback, ...chainMembers])];
          const memberIds =
            epoch === undefined
              ? allMembers
              : epoch.members(groupId).filter((id) => id !== d.currentUserId);
          if (memberIds.length === 0) {
            // 세 출처 모두 비었다. Sender Chain 에 상대가 하나도 없다면 실제로 나 혼자인
            // 방이다 (누군가 있었다면 SKDM 교환 흔적이 남는다) — 로컬 echo 로 성공.
            // 조회 실패를 성공으로 위장하는 경우는 이 경로로 오지 않는다.
            await updateMessageStatus(localMessageId, NORMAL_MESSAGE_STATUS.sent);
            copyToPcs([]);
            return;
          }

          // ⚠️ **첫 발신 전 SKDM 배포 보장** (2026-08-06 실기기).
          //
          // Signal Sender Keys 는 SKDM 을 그 체인의 첫 메시지보다 **먼저** 배포해야
          // 한다. 늦으면 SKDM 의 messageNumber 가 이미 진행돼 수신자가 앞선 메시지를
          // 복호할 수 없다 (chain key 는 되돌릴 수 없다):
          //   'Replay: header.messageNumber=0 < chain.messageNumber=1'
          //
          // 초대받은 쪽은 방 진입 시 멤버 목록이 비어 SKDM 이 아무에게도 안 나갈 수
          // 있는데 부트스트랩은 완료로 표시한다. 그러면 **첫 답장만 영영 안 보이고
          // 두 번째부터 정상**인 증상이 된다. messageNumber === 0 (아직 이 체인으로
          // 아무것도 안 보냄) 인 지금이 배포를 보장할 마지막 지점이다.
          //
          // 이미 받은 멤버가 다시 받아도 무해하다 (같은 상태 재설치).
          //
          // 첫 발신이 아니어도, **아직 내 키를 못 받은 멤버가 있으면** 그 사람에게는
          // 지금 보낸다 (`skdmDeliveredTo` 주석 참고 — 나갔다 재입장한 사람이 남의
          // 메시지를 영영 못 보던 문제).
          const firstEverSend = state.ownChain.messageNumber === 0;
          // 기록은 재시작해도 남는다(`skdm-delivery-tracker` · 2026-10-21). 저장된 것이 없을
          // 때(이 버전 이전 설치)만 예전처럼 지금 멤버가 다 받았다고 보고 시작한다.
          let known = await loadSkdmDelivered(groupId);
          if (known === undefined) {
            // 뒤처진 멤버에게 현재 체인을 다시 심으면 그 사람의 미처리 메시지가
            // replay 로 거부되므로, 여기서 재배포하지 않는다 (기록이 없던 동안 나간 사람은 뺀다).
            known = await seedSkdmDelivered(groupId, firstEverSend ? [] : memberIds);
          } else if (firstEverSend) {
            // 새 체인 — 예전 기록(옛 체인 · 다른 계정)은 의미가 없다. 아래에서 전원에게 다시 준다.
            known.clear();
          }
          const skdmTargets = firstEverSend ? memberIds : memberIds.filter((id) => !known.has(id));
          if (skdmTargets.length > 0) {
            if (!firstEverSend) {
              console.warn(
                `[normal-group-e2ee] 새 멤버 감지 · SKDM 추가 배포 · group=${groupId} · ` +
                  `대상=[${skdmTargets.join(', ')}]`,
              );
            }
            try {
              const { delivered, failed } = await distributeSenderKeyToMembers(
                groupId,
                skdmTargets,
                state,
                {
                  currentUserId: d.currentUserId,
                  identityProvider: d.identityProvider,
                  identityPub: d.identityPub,
                  sessionStore: d.sessionStore,
                  prekeyStore: d.prekeyStore,
                  identityLookup: d.identityLookup,
                  now: d.now,
                },
              );
              // ⚠️ 숫자만 남기면 안 된다. 예전엔 `delivered=1/2` 만 찍혔고, 빠진 한
              // 명이 누구인지·왜인지 알 방법이 없어 진단이 서버 DB 조회까지 갔다
              // (2026-08-16). 실패자와 사유를 같은 줄에 남긴다.
              const failureNote =
                failed.length === 0
                  ? ''
                  : ` · 실패=[${failed
                      .map((f) => `${f.recipientId}${f.missingPrekeyBundle ? '(prekey없음)' : ''}`)
                      .join(', ')}]`;
              for (const id of delivered) known.add(id);
              if (delivered.length > 0) persistSkdmDelivered(groupId);
              console.log(
                `[normal-group-e2ee] ${firstEverSend ? '첫 발신 전' : '새 멤버'} SKDM 배포 · ` +
                  `group=${groupId} · delivered=${delivered.length}/${skdmTargets.length}${failureNote}`,
              );
            } catch (err) {
              // 배포 실패는 발신을 막지 않는다 — 상대의 SKDM 재요청 경로가 남아 있고,
              // 여기서 throw 하면 이미 되던 케이스까지 깨진다. 사유만 남긴다.
              console.warn(
                `[normal-group-e2ee] 첫 발신 전 SKDM 배포 실패 · group=${groupId} ·`,
                err,
              );
            }
          }

          // 5. fan-out.
          //    · legacy path (Jest): raw senderIdentityPrivProvider 훅.
          //    · production: identityProvider.sign 을 통한 · Keystore-safe 봉인.
          //    미디어 · outer messageId 는 · mediaSeal AD 와 · 반드시 · 일치해야 하므로
          //    · caller (`sendMediaMessage`) 가 · 미리 · 계산한 · 16B id 를 · 그대로
          //    · 사용. 텍스트 발송은 · 여기서 · 새로 · 생성.
          const timestamp = sendTs;
          const senderPubBytes = d.identityPub;

          const legacySenderPriv =
            d.senderIdentityPrivProvider !== undefined
              ? await d.senderIdentityPrivProvider()
              : null;
          // Phase D · 자기 group K_author · fanout 루프 밖에서 · 1회만 조회. 같은 그룹
          // 같은 세션이면 · 모든 recipient · 같은 K_author 로 · wrap.
          const kAuthorBytesForWrap =
            d.getMyGroupKAuthorBytes !== undefined ? d.getMyGroupKAuthorBytes(groupId) : null;
          if (d.getMyGroupKAuthorBytes !== undefined && kAuthorBytesForWrap === null) {
            throw new Error(
              `useNormalGroup: getMyGroupKAuthorBytes returned null · group=${groupId} · K_author 캐시 miss (자석 상태 확인 필요)`,
            );
          }
          // 멤버 한 명에게 실패해도 **나머지에게는 보낸다** (2026-10-20). 예전엔 첫 실패에서
          // 루프가 끝나 뒤 순서 멤버들이 통째로 못 받았다. 실패가 하나라도 있으면 이 메시지는
          // 'failed' 로 남아 재시도할 수 있다 — 이미 받은 멤버에게 다시 가도 같은 메시지 id 라
          // 받는 쪽에서 한 줄로 합쳐진다.
          const failedMembers: { memberId: string; reason: string }[] = [];
          try {
            // 멤버마다 차례로(조회 → 봉인 → 전송) 하던 것을 **동시에 몇 명씩** 한다 (2026-10-22).
            // 5명 방이면 서버 왕복이 한 통에 8번 연달아 일어나, 활발한 단톡에서 "보내는 중" 이 길고
            // 받는 쪽도 늦게 받았다(안드로이드 실기기에서 특히 눈에 띄었다). 멤버마다 봉투가 따로라
            // 서로 기다릴 이유가 없다. 메시지 사이의 순서는 바깥의 발신 줄(`inSendLane`)이 지킨다 —
            // 이 메시지의 fan-out 이 다 끝나야 다음 메시지가 시작한다.
            await forEachLimited(memberIds, GROUP_FANOUT_CONCURRENCY, async (memberId) => {
              try {
                const recipientPub = await lookup(memberId);
                if (recipientPub === null) {
                  throw new Error(`useNormalGroup: no identity_pub for recipient ${memberId}`);
                }
                let wire: Uint8Array;
                if (legacySenderPriv !== null) {
                  wire = sealGroupEnvelopeForRecipient({
                    innerEnvelopeBytes: enc.wire,
                    recipientId: memberId,
                    recipientIdentityPub: recipientPub,
                    timestamp,
                    messageId,
                    senderId: d.currentUserId,
                    senderIdentityPub: senderPubBytes,
                    senderIdentityPriv: legacySenderPriv,
                  });
                } else {
                  const provider = d.identityProvider;
                  wire = await sealGroupEnvelopeForRecipientViaProvider({
                    innerEnvelopeBytes: enc.wire,
                    recipientId: memberId,
                    recipientIdentityPub: recipientPub,
                    timestamp,
                    messageId,
                    senderId: d.currentUserId,
                    senderIdentityPub: senderPubBytes,
                    senderSign: (msg) => provider.sign(msg),
                  });
                }
                // Phase D · Wire K_author 봉인 · 비밀 그룹 (sg_) 전용.
                //
                // Sealed Sender wire (recipient 별로 · 다름) 위에 · Alice group K_author 로
                // · 한 번 더 봉인 · ct_double. Bob 은 · K_author 없이는 · Sealed Sender ·
                // unwrap · 시도조차 · 못 함 · Race window 구조적 폐쇄.
                //
                // 각 recipient · outer 가 다르므로 · nonce 도 매번 새 랜덤 · 봉인 결과도
                // 매번 다름. 같은 K_author 를 · 여러 봉인에 재사용해도 · nonce 유일성만 ·
                // 지키면 · AES-GCM 안전.
                if (epoch !== undefined && epochHeader !== undefined) {
                  wire = await epoch.sealWire({
                    roomId: groupId,
                    recipientId: memberId,
                    membershipEpoch: epochHeader.membershipEpoch,
                    secretVersion: epochHeader.secretVersion,
                    sentAtMs: epochHeader.sentAtMs,
                    messageId,
                    sealedSender: wire,
                  });
                } else if (kAuthorBytesForWrap !== null) {
                  const { ctDouble } = encodeCtDouble(kAuthorBytesForWrap, d.currentUserId, wire);
                  wire = ctDouble;
                }
                // conversationId · **필수** · 서버 MessageQueue · 그대로 · relay · WS drain/push
                // 시 · 수신측 · normal-message-subscription 이 · frame.conversation_id !== null 이면
                // · 정상 그룹 store 로 · 라우팅. 이 필드가 누락되면 · 수신측 · 정상 1:1 로 판정하여
                // · 상대방과의 1:1 방에 · 그룹 봉투가 · 잘못 · 저장된다 (2026-08-03 재현 · 그룹
                // 만들자마자 · 상대 1:1 방에 · g_... room_id 텍스트 도착).
                const outbound: OutboundEnvelope = {
                  recipientId: memberId,
                  wire,
                  conversationId: groupId,
                };
                const deliveryToken =
                  d.getDeliveryToken !== undefined ? d.getDeliveryToken(memberId) : null;
                if (deliveryToken !== null) outbound.deliveryToken = deliveryToken;
                if (silent === true) outbound.silent = true;
                await apiSendMessage(outbound);
              } catch (memberErr) {
                failedMembers.push({
                  memberId,
                  reason: memberErr instanceof Error ? memberErr.message : String(memberErr),
                });
              }
            });
            if (failedMembers.length > 0) {
              throw new Error(
                `useNormalGroup: fan-out ${failedMembers.length}/${memberIds.length} 실패 · ` +
                  failedMembers.map((f) => `${f.memberId}: ${f.reason}`).join(' | '),
              );
            }
            // 모든 fan-out 성공 → 옵티미스틱 row · sent 로 승격 (같은 messageId 유지).
            await updateMessageStatus(localMessageId, NORMAL_MESSAGE_STATUS.sent);
            copyToPcs(memberIds);
          } finally {
            if (legacySenderPriv !== null) legacySenderPriv.fill(0);
          }
        });
      } catch (err) {
        // 원인 없는 침묵 실패 금지 — UI 는 '재시도' 만 보여줘 진단이 안 된다
        // (2026-08-06 비밀 그룹 · vault/normal sessionStore split-brain 건이
        // 이 침묵 때문에 로그 0 줄로 나타났다).
        console.warn(`[normal-group-e2ee] send FAILED · group=${groupId} ·`, err);
        if (rethrow) throw err;
        await updateMessageStatus(
          localMessageId,
          NORMAL_MESSAGE_STATUS.failed,
          err instanceof Error ? err.message : String(err),
        );
      }
    },
    [groupId, updateMessageStatus],
  );

  /**
   * 발신 timestamp · Lamport 클램프 — 1:1 훅(`use-normal-conversation`)의
   * `nextSendTimestamp` 와 같은 규율. 기기 시계가 어긋나도(실측 5초) 답장이
   * 원문 위로 끼어들지 않도록 `max(내 시계, 방 마지막 ts + 1)` 로 찍는다.
   *
   * 비밀 그룹은 메시지가 스왑된 `messageStore` 에 있으므로 거기서 읽는다 —
   * 정상 그룹 store 를 읽으면 비밀 그룹 방은 항상 maxTs=0 이라 클램프가 죽는다.
   */
  const nextSendTimestamp = useCallback((): number => {
    const d = depsRef.current;
    const rows = messageStore.getState().messagesByGroup.get(groupId) ?? [];
    let maxTs = 0;
    for (const r of rows) if (r.timestamp > maxTs) maxTs = r.timestamp;
    return Math.max(d.now(), maxTs + 1);
  }, [messageStore, groupId]);

  const sendMessage = useCallback(
    async (text: string, options?: NormalSendOptions): Promise<string> => {
      if (text.length === 0) return '';
      const d = depsRef.current;
      if (__DEV__) {
        console.log(`[normal-group-e2ee] sendMessage · group=${groupId} · len=${text.length}`);
      }
      // Lamport 클램프 timestamp — 기기 시계가 어긋나도 답장이 원문 위로 안 끼어든다.
      const now = nextSendTimestamp();

      // 로컬 행 id 를 outer messageId 의 hex 로 **통일**한다.
      //
      // 예전엔 `makeLocalMessageId(now)` 로 `local-<ts>-<rand8>` 을 만들어 행 id 로
      // 쓰고 그걸 그대로 돌려줬다. 그런데 봉투 messageId 는 fan-out 직전에 따로
      // randomBytes(16) 으로 뽑혔고, 수신측 행 id 는 그 봉투 id 의 hex 였다
      // (`normal-group-subscription.ts` 의 `decodedToRow`). 즉 같은 메시지를 두 기기가
      // 서로 다른 id 로 들고 있었고, 이 반환값으로 거는 3초펑 · 삭제 · 수정 시그널이
      // 상대 쪽에서 매칭되지 않아 조용히 no-op 이었다 (2026-08-06 실기기 · 일반 그룹
      // 공감/삭제가 내 화면에만 반영. 1:1 은 use-normal-conversation.ts 에서 같은
      // 이유로 이미 고쳐져 있었다).
      //
      // 미디어 경로(`sendMediaMessage`)는 이미 이 규율을 지키고 있었으므로
      // 텍스트 경로를 거기에 맞춘 것이다. 로컬 행 id 와 반환값을 갈라 놓지 않고
      // 아예 하나로 합쳤다 — 스토어 조회(`updateMessageStatus`)도 낙관적 append 도
      // id 형식에 아무 가정이 없어서 통일이 가능했다.
      const messageIdBytes = randomBytes(16);
      const rowId = messageIdBytesToHex(messageIdBytes);
      const optimistic: NormalGroupMessage = {
        messageId: rowId,
        groupId,
        senderId: d.currentUserId,
        bodyText: text,
        timestamp: now,
        status: 'pending' as NormalGroupMessageStatus,
        ...localEpochHeader(d, groupId, now, messageIdBytes),
      };
      // 보내는 동안 "보내는 중" 으로 표시 — 방을 다시 열 때 중단된 전송과 구분한다.
      await trackSend(rowId, async () => {
        await appendMessage(optimistic);
        await sendViaPipeline(rowId, text, messageIdBytes, now, options?.silent === true);
      });
      return rowId;
    },
    [appendMessage, groupId, nextSendTimestamp, sendViaPipeline],
  );

  /**
   * 내 메시지 수정(일반 단톡 · 2026-10-31) — 1:1 `editMessage` 와 같다. 내 화면을 먼저 바꾸고
   * 수정 봉투를 평범한 메시지처럼 fan-out 한다. 실패하면 throw.
   */
  const editMessage = useCallback(
    async (messageId: string, text: string): Promise<void> => {
      const body = text.trim();
      if (body.length === 0) return;
      const d = depsRef.current;
      // 비밀 그룹이 이 훅을 쓰면 messageStore 가 비밀 store 라 수정을 모르는 DAO → false → throw.
      const changed = await messageStore
        .getState()
        .editMessageText(groupId, messageId, d.currentUserId, body);
      if (!changed) throw new Error('이 메시지는 수정할 수 없어요');
      const idBytes = randomBytes(16);
      await sendViaPipeline(
        messageIdBytesToHex(idBytes),
        encodeEditBodyText(messageId, body),
        idBytes,
        nextSendTimestamp(),
        true, // silent — 수정본은 원격 알림 없이
        true, // rethrow
      );
    },
    [groupId, messageStore, nextSendTimestamp, sendViaPipeline],
  );

  /**
   * 미디어 발송 · 1:1 계약 (`use-normal-conversation.sendMediaMessage`) 와 · 동일.
   *   1. MediaBody 를 · sentinel + JSON 텍스트로 · 인코딩.
   *   2. 옵티미스틱 · row · **outer messageId 의 hex 형태** 로 · appendMessage
   *      (수신측 echo 도 · 같은 hex · 자연 상충 없음).
   *   3. sendViaPipeline · 같은 · sentinel 텍스트 · outerMessageIdOverride 로 · mediaSeal AD 정합.
   */
  const sendMediaMessage = useCallback(
    async (input: SendGroupMediaMessageInput): Promise<void> => {
      const d = depsRef.current;
      if (input.messageId.length !== 16) {
        throw new Error(`sendMediaMessage: messageId must be 16B, got ${input.messageId.length}`);
      }
      const encoded = encodeMediaBodyText(input.mediaBody, {
        ...(input.filename !== undefined && { filename: input.filename }),
        ...(input.album !== undefined && { album: input.album }),
      });
      const now = nextSendTimestamp();
      const rowId = messageIdBytesToHex(input.messageId);
      const optimistic: NormalGroupMessage = {
        messageId: rowId,
        groupId,
        senderId: d.currentUserId,
        bodyText: encoded,
        timestamp: now,
        status: 'pending' as NormalGroupMessageStatus,
        mediaAttachmentId: input.mediaBody.attachmentId,
        mediaContentType: input.mediaBody.contentType,
        mediaOriginalSize: input.mediaBody.originalSize,
        ...localEpochHeader(d, groupId, now, input.messageId),
      };
      await trackSend(rowId, async () => {
        await appendMessage(optimistic);
        await sendViaPipeline(rowId, encoded, input.messageId, now);
      });
    },
    [appendMessage, groupId, nextSendTimestamp, sendViaPipeline],
  );

  // 위 hydrate effect 가 중단된 전송을 다시 보낼 때 쓴다 — effect 가 이 함수보다 먼저 선언돼
  // 있어 ref 로 최신 것을 건넨다.
  useEffect(() => {
    sendViaPipelineRef.current = sendViaPipeline;
  });

  const retryMessage = useCallback(
    async (messageId: string): Promise<void> => {
      const rows = messagesByGroup.get(groupId) ?? [];
      const row = rows.find((m) => m.messageId === messageId);
      if (row === undefined) return;
      if (row.bodyText === null || row.bodyText.length === 0) return;

      // 재시도는 봉투 messageId 를 **행 id 에서 되살려야** 한다.
      //
      // 예전엔 outerMessageIdOverride 를 안 넘겨서, sendViaPipeline 이 fan-out 직전에
      // randomBytes(16) 으로 새 봉투 id 를 뽑았다. 최초 발송 때는 행 id 안에 올바른
      // 16B 가 이미 들어 있었는데(행 id = 봉투 id 의 hex) 그걸 복원하지 않은 것이다.
      // 결과로 재시도한 메시지만 상대 쪽 행 id 가 내 행 id 와 달라져
      //   • 3초펑 · 삭제 · 수정 시그널이 상대 쪽에서 no-op 이 되고,
      //   • 미디어 행이면 봉투 messageId 가 mediaSeal AD 와 어긋나 받는 쪽이 첨부를
      //     복호하지 못했다(보낸 쪽엔 'sent' 로 보여서 더 찾기 어려웠다).
      //
      // hex 가 아닌 경우 = `local-<ts>-<rand8>` 형식으로 저장된 **옛 버전 앱이 남긴
      // 실패 행**. 그 행은 상대와 공유되는 id 자체가 없어 복원할 것이 없으므로,
      // 지금처럼 파이프라인이 새 16B 를 뽑게 둔다.
      const outerMessageId = messageIdHexToBytes(messageId);

      // timestamp 는 **원문 발송 시각(row.timestamp)** 그대로 — 재시도 시각으로 찍으면
      // 내 화면(원문 위치)과 멤버 화면(재시도 위치)의 순서가 갈린다.
      const body = row.bodyText;
      // 수정본을 다시 보낼 때도 원격 알림 없이 — 처음 보낼 때와 같다(`NormalSendOptions`).
      await trackSend(messageId, async () => {
        await updateMessageStatus(messageId, NORMAL_MESSAGE_STATUS.pending);
        await sendViaPipeline(
          messageId,
          body,
          outerMessageId ?? undefined,
          row.timestamp,
          isEditBodyText(body),
        );
      });
    },
    [groupId, messagesByGroup, sendViaPipeline, updateMessageStatus],
  );

  /**
   * 참가자 초대 — lifecycle client 호출 + **로컬 group meta 갱신**.
   *
   * ## 왜 store 갱신이 여기(훅 래퍼)에 있는가
   *
   * 예전엔 `inviteNormalGroupMember` 만 부르고 끝냈다. 그 함수는 서버 멤버 목록과
   * sender key 배포만 하고 로컬 store 는 건드리지 않는데, 전송 fan-out 대상은
   * `sendViaPipeline` 이 **로컬 store 의 `memberIds` 에서만** 읽는다. 그래서 초대는
   * "완료" 로 뜨는데 그 뒤로 내가 보내는 **모든** 메시지가 그 사람 봉투를 아예 만들지
   * 않았다. 헤더 인원수도, 안읽음 인원 수(`expectedReaders`)도 계속 초대 전 값이었다.
   * 게다가 서버 참여자 sync effect 는 `memberIds.length > 0` 이면 early-return 이라
   * 한 번 채워진 방은 다시 안 덮어써서 **영구히 복구되지 않았고**, WS
   * `group_member_joined` 는 소비처가 0 건이라 그쪽으로도 안 풀렸다.
   *
   * 갱신을 client 가 아니라 여기에 두는 근거는 `createNormalGroupAndPersist` 와 같다:
   * client(`normal-group-lifecycle-client.ts`)는 REST + crypto orchestration 만 하고
   * zustand 싱글턴을 import 하지 않는다(그 계층의 테스트는 DAO 를 bind 하지 않는다).
   * 그리고 이 래퍼는 일반 그룹(`useNormalGroup`)과 비밀 그룹(`useSecretGroup`)이
   * **둘 다 지나가는 유일한 지점**이라, 여기 한 번 고치면 양쪽이 같이 낫는다.
   *
   * ## 재시도는 언제나 전체 초대
   *
   * 예전엔 "로컬 멤버 목록에 이미 있으면 서버 초대(①)를 건너뛰고 키만 다시" 를 했다.
   * 그런데 이 로컬 목록은 **줄어드는 경로가 없다** — 멤버가 나가도(`onMemberLeft`
   * 소비처 0건) 그대로 남는다. 그래서 나갔던 사람을 재초대하면 ①을 건너뛰어
   * **서버에 영영 다시 안 들어가는데 화면은 "초대 완료" 라고** 하는 회귀가 났다.
   *
   * 서버 `POST /groups/invite` 는 idempotent 다 — 이미 멤버면 에러 없이
   * `already_member` 를 돌려준다. 그러니 건너뛸 이유가 없다. 언제나 ①을 부른다:
   * 새 초대·재초대·이미 멤버 어느 경우든 안전하고, 키 배포는 harmless 하게 다시 돈다.
   */
  const inviteMember = useCallback(
    (inviteeId: string) => inviteToNormalGroup(groupId, inviteeId, depsRef.current),
    [groupId],
  );

  const leaveGroup = useCallback(async (): Promise<void> => {
    const d = depsRef.current;
    await leaveNormalGroupClient({ groupId }, d);
    await useNormalGroupStore.getState().deleteGroup(groupId);
    // 비밀 그룹 · 메시지 store 도 · 함께 · 삭제. 정상 그룹 store 의 · deleteGroup
    // 은 · normal_group_messages 만 · 지우므로 · secret_group_messages 는 · 별도.
    if (d.secretGroup !== undefined) {
      await d.secretGroup.messageStore.getState().deleteGroup(groupId);
    }
    if (isEpochGroupId(groupId)) await deleteGroupEpochRoom(groupId);
  }, [groupId]);

  const markRead = useCallback((): void => {
    void markGroupRead(groupId).catch(() => {
      // best-effort — 다음 markRead 로 · 자연 복구.
    });
  }, [groupId, markGroupRead]);

  return {
    messages,
    members,
    sendMessage,
    sendMediaMessage,
    retryMessage,
    editMessage,
    inviteMember,
    leaveGroup,
    markRead,
  };
}

/**
 * `createGroup` 은 · 훅과 · 무관하게 · UI (new-group 화면) 에서 · 직접 호출 가능
 * 하도록 · 여기서 · re-export. Store 도 · 함께 갱신 (`upsertGroupMeta`).
 */
export async function createNormalGroupAndPersist(
  input: CreateNormalGroupInput,
  deps: NormalGroupLifecycleCryptoDeps,
  groupName?: string,
): Promise<{ groupId: string; delivered: string[] }> {
  const result = await createNormalGroupClient(input, deps);
  const memberIds = [...input.memberIds];
  if (!memberIds.includes(deps.currentUserId)) memberIds.push(deps.currentUserId);
  await useNormalGroupStore.getState().upsertGroupMeta({
    groupId: result.groupId,
    groupName: groupName ?? null,
    ownerId: deps.currentUserId,
    memberIds,
  });
  return { groupId: result.groupId, delivered: result.delivered };
}

let noopWarnedOnce = false;

/**
 * 프로덕션 wrapper · UI 가 · groupId 만 · 넘겨 사용.
 *
 * - `useAuthStore` · `useCryptoStore` 에서 · 라이브 slice 를 · 뽑아 deps 조립.
 * - 멤버 목록은 · `useConversations` (`ConversationSummary.participant_user_ids`)
 *   에서 · 조회 · 발송 fan-out 은 · 자기 제외.
 * - crypto/auth/멤버 준비 안 됨 → noop 스텁 반환 (첫 진입 시 · console.warn 1회).
 * - 준비 완료 → 실제 파이프라인 (`useNormalGroupWithDeps`) 로 delegate.
 *
 * Rules of Hooks: ready 여부와 무관하게 · 항상 · 같은 순서의 hook 을 호출한다.
 * 파이프라인은 · `depsRef.current` 로 · async callback 안에서 · deps 를 읽으므로 ·
 * placeholder deps 를 · 넘겨도 · ready 브랜치의 결과는 · 반환되지 않아 · 실제 호출로
 * · 이어지지 않는다 (1:1 `use-normal-conversation.ts` 와 · 동일 패턴).
 */
export function useNormalGroup(groupId: string): UseNormalGroupLive {
  const currentUserId = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  const identityPub = useCryptoStore((s) => s.identityPub);
  const cryptoReady = useCryptoStore((s) => s.ready);
  const identityRegistered = useCryptoStore((s) => s.identityRegistered);

  // 서버 conversations 리스트에서 · 이 그룹의 · participant_user_ids 조회.
  //   P2-B Step 2 (2026-08-03) 이후 · 서버는 · 그룹 멤버 목록을 · 알지 못한다 ·
  //   봉인 GroupState 로 · 이관. `useGroupInfo` 가 · 봉인 blob 을 · 로컬 · master
  //   key 로 · 복호해 · members 배열을 · 반환. 서버 conversations 응답은 · 하위
  //   호환 · fallback (P2-F 로컬 파생 재배선 · 이전까지 · 다른 UI 가 · 여전히 ·
  //   서버 응답을 · 참조하므로 · 훅 자체는 · 남긴다).
  const conversationsQuery = useConversations();
  const groupInfo = useGroupInfo(groupId);
  const serverMembers = useMemo<string[]>(() => {
    if (groupInfo.payload !== null && groupInfo.payload.members.length > 0) {
      return groupInfo.payload.members;
    }
    const summary = conversationsQuery.data?.find((c) => c.conversation_id === groupId);
    return summary?.participant_user_ids ?? [];
  }, [conversationsQuery.data, groupId, groupInfo.payload]);

  // Fallback (스토어 캐시 · store 에 · summary 가 · 있으면 · 우선) — noop 브랜치에서
  // · UI 가 · 곧바로 · 멤버를 · 볼 수 있도록.
  const store = useNormalGroupStore;
  const messagesByGroup = store((s) => s.messagesByGroup);
  const groupSummaries = store((s) => s.groupSummaries);
  // WS · SKDM · install 알림 · 카운터 · bootstrap effect 재실행 트리거. Map 은
  // Zustand · shallow · 비교 대상이 · 아니라 · 새 · Map 참조가 · 오면 · re-render
  // 되고 · 아래 · effect 의 · dep 가 · 갱신 · 즉시 · 재실행된다.
  const senderKeyInstalledBumps = store((s) => s.senderKeyInstalledBumps);
  const senderKeyBumpForGroup = senderKeyInstalledBumps.get(groupId) ?? 0;
  const fallbackMessages = useMemo<NormalGroupMessage[]>(() => {
    const rows = messagesByGroup.get(groupId) ?? [];
    if (groupId.startsWith('sg_')) return rows.map((m) => ({ ...m }));
    // 준비 전에는 작성자 모듈 상태를 모른다 — 내 보호 글만 푼다(1:1 과 같음).
    return presentGroupRows(rows, currentUserId ?? '', NO_ATTACHED_AUTHORS);
  }, [messagesByGroup, groupId, currentUserId]);
  const fallbackMembers = useMemo<string[]>(() => {
    const summary = groupSummaries.find((s) => s.groupId === groupId);
    if (summary && summary.memberIds.length > 0) return summary.memberIds;
    return serverMembers;
  }, [groupSummaries, groupId, serverMembers]);

  const noopSendMessage = useCallback(async (): Promise<string> => {
    throw new Error(
      translate(
        "Group chat encryption storage isn't ready. Please restart the app.",
        '그룹채팅 암호화 저장소가 준비되지 않았습니다. 앱을 다시 시작해 주세요.',
      ),
    );
  }, []);
  const noopAsync = useCallback(async () => {
    // deps 미주입 상태 · UI 는 · 정상 렌더 · 전송만 · 자연 무시.
  }, []);
  const noopInvite = useCallback(
    async (): Promise<{ delivered: string[] }> => ({ delivered: [] }),
    [],
  );
  const noopSync = useCallback(() => {
    // idempotent no-op.
  }, []);

  const ready =
    currentUserId !== '' &&
    cryptoReady &&
    identityRegistered &&
    identityProvider !== null &&
    sessionStore !== null &&
    prekeyStore !== null &&
    identityPub !== null;

  const checkSendChain = useCallback(async (): Promise<boolean> => {
    if (sessionStore === null) return false;
    const state = await sessionStore.loadSenderChain(groupId);
    if (state === null || state.ownChain.chainKey.length === 0) return false;
    // 받을 사람을 아직 하나도 모르면 fan-out 이 0명으로 끝나고 줄은 '보냄' 이 된다. 혼자 남은 방이면
    // 로컬 meta 에 나만 들어 있으니 통과한다.
    const summary = useNormalGroupStore
      .getState()
      .groupSummaries.find((candidate) => candidate.groupId === groupId);
    return (summary?.memberIds.length ?? 0) > 0 || state.otherChains.size > 0;
  }, [sessionStore, groupId]);

  // deps 객체는 · ready 여부와 무관하게 · 안정된 shape 로 생성 (Rules of Hooks · unconditional).
  const deps = useMemo<NormalGroupDeps>(
    () => ({
      currentUserId,
      identityProvider: identityProvider as IdentityKeyProvider,
      identityPub: identityPub as Uint8Array,
      sessionStore: sessionStore as SessionStore,
      prekeyStore: prekeyStore as PrekeyStore,
      identityLookup: (userId: string) => fetchIdentityPub(userId),
      now: Date.now,
    }),
    [currentUserId, identityProvider, identityPub, sessionStore, prekeyStore],
  );

  // 그룹 세션 부트스트랩 (로컬 meta sync + 자기 Sender Chain 생성/배포).
  //
  // 원래 이 자리에 두 effect 가 인라인으로 있었는데, 비밀 그룹 훅
  // (`useSecretGroup`) 은 이 wrapper 를 건너뛰고 `useNormalGroupWithDeps` 를 직접
  // 호출해서 **같은 배선이 없었다** — 정상 그룹은 되는데 비밀 그룹만 안 되는
  // 증상이 반복됐다 (2026-08-06 실기기). 공용 훅으로 빼서 양쪽이 같은 코드를
  // 쓰게 한다.
  useGroupSessionBootstrap({
    groupId,
    currentUserId,
    serverMembers,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    ready,
    senderKeyBump: senderKeyBumpForGroup,
  });

  // ready 여부와 무관하게 · 항상 · 호출 (Rules of Hooks).
  // ready 아닐 때 · 내부 파이프라인 dep 는 · placeholder 이지만 · 이 branch 의 결과는 · 사용하지 않는다.
  const wired = useNormalGroupWithDeps(groupId, deps);

  // 진단 로그는 effect 에서 — 모듈 플래그(noopWarnedOnce)를 render 중에 재할당하면
  // 리렌더 시점에 따라 동작이 달라지는 side effect 라 lint 가 막는다. 한 번만
  // 경고한다는 의도는 그대로 두고 실행 시점만 render 밖으로 옮긴다.
  useEffect(() => {
    if (ready || noopWarnedOnce) return;
    noopWarnedOnce = true;
    console.warn('[normal-group-e2ee] hook noop · reason ·', {
      currentUserId,
      cryptoReady,
      identityRegistered,
      identityProviderReady: identityProvider !== null,
      sessionStoreReady: sessionStore !== null,
      prekeyStoreReady: prekeyStore !== null,
      identityPubReady: identityPub !== null,
    });
  }, [
    ready,
    currentUserId,
    cryptoReady,
    identityRegistered,
    identityProvider,
    sessionStore,
    prekeyStore,
    identityPub,
  ]);

  if (!ready) {
    return {
      messages: fallbackMessages,
      members: fallbackMembers,
      // sendMessage 계약이 Promise<string>(messageId) 이라 미준비 fallback 도 빈 id 를 준다.
      sendMessage: noopSendMessage,
      sendMediaMessage: noopAsync,
      retryMessage: noopAsync,
      inviteMember: noopInvite,
      leaveGroup: noopAsync,
      markRead: noopSync,
      sendReady: false,
      checkSendChain,
    };
  }

  // 멤버의 **정본은 봉인 GroupState** 다(`serverMembers`). 초대도 나가기도 그것을
  // 갱신한다 — 초대는 `inviteNormalGroupMember` 가, 나가기는 떠나는 사람이 자기를
  // 빼고 PUT 한다(`leaveNormalGroup`).
  //
  // ⚠️ 회귀 (2026-08-19): 여기가 **로컬 store 캐시를 먼저** 보고, 그게 비었을 때만
  // 정본으로 떨어졌다. 캐시는 방을 만들 때 한 번 채워지고 그 뒤로 아무도 안 고친다
  // (나가기에 로컬 제거 경로가 없다). 그래서 헤더의 "N명" 이 **개설 시점 인원수에
  // 영구히 고정**됐다 — 제보: "지금은 처음 만들 때 사람수만 되거든".
  //
  // 정본이 있으면 정본을 쓴다. 캐시는 정본을 아직 못 받았을 때(첫 렌더 · 오프라인 ·
  // master key 부재로 복호 실패)의 폴백으로만 남긴다. 크립토 fan-out 은 여전히 자기
  // 소유 store 캐시를 쓰므로 이 반환값은 UI 표기 축이다.
  if (serverMembers.length > 0) {
    return { ...wired, members: serverMembers, sendReady: true, checkSendChain };
  }
  return { ...wired, sendReady: true, checkSendChain };
}
