/**
 * Normal group WebSocket handler · Phase 1 M9 B3 (PROTOCOL_SPEC § 7 · § 8 · § 13.3).
 *
 * ## Transport
 * 서버 Signal E2EE delivery 는 · 1:1 · 그룹 · Sender Key 배포 모두 · 같은
 * `/messages/subscribe` 소켓 (`normalMessageSocket`) 으로 · flat frame
 * `{delivery_receipt_id, envelope_base64}` 로 · 도착한다. Wire 자체에는
 * envelope kind (1:1 · group · dist) 표시가 없고 · Sealed Sender unwrap 후
 * `InnerEnvelope` 의 · `group` / `oneToOne` 필드로만 · 구분된다.
 *
 * `chatSocket` (`/ws`) 는 · secret chat 전용 · Normal E2EE 는 · 절대로 그 소켓
 * 을 · 쓰지 않는다.
 *
 * ## Dispatch (peek by inner envelope)
 * 그룹 구독 핸들러는 · 모든 delivery 프레임에 대해:
 *   1. base64 → wire · unseal · decodeInnerEnvelope · inner 획득.
 *   2. inner.group 있으면  → processGroupDelivery.
 *   3. inner.oneToOne 있고 · 이미 · Sender Key distribution 을 · 담고 있다는
 *      · 확실한 방법은 없으므로 · processSenderKeyDist 는 · plaintext 를
 *      · decodeSenderKeyDistribution 로 · 시험 · 성공하면 · install ·
 *      · 실패하면 · silent drop (1:1 텍스트 · media 는 · 1:1 구독이 · 처리).
 *   4. 어느 것도 · 아니면 · silent drop · ack 안 함.
 *
 * 1:1 구독 (`normal-message-subscription.ts`) 은 · 여전히 · 같은 소켓에서
 * · 자기 몫만 · 처리 (plaintext 를 · decodeSenderKeyDistribution 로 · 시험
 * · 성공하면 · silent drop 한다 · 그룹 구독이 · 이미 · install 했다는 · 뜻).
 * ACK 는 · 각 소비자가 · 성공적으로 · 처리한 · 프레임에 대해서만 · 보낸다.
 * 서버는 · 동일 receipt 를 · 중복 ack 받으면 · rowcount 0 · 무해.
 *
 * ## 처리 절차 (group message · inner.group)
 *   1. sessionStore.loadSenderChain(groupId) → state · null 이면 · UnknownGroup drop.
 *   2. GroupEnvelopeCodec.decodeGroup(groupId, senderId, innerBytes, state).
 *   3. saveSenderChain(groupId, stateNext) · onDecodedGroupMessage · ack.
 *
 * ## 처리 절차 (sender key dist · inner.oneToOne · plaintext ≈ SenderKeyDistribution)
 *   1. loadSession / X3DH respond (없으면) → SessionState.
 *   2. SignalEnvelopeCodec.decode → plaintext.
 *   3. decodeSenderKeyDistribution(plaintext) 시험.
 *   4. 성공 → receiveSeed({state,distribution}) · saveSenderChain · saveSession
 *      · onSeedReceived · ack.
 *   5. 실패 → drop (이건 · 일반 · 1:1 텍스트 · 1:1 구독이 · 처리).
 *
 * ## Fail-closed
 *   - InvalidWireFormat / SealedSenderInvalid / DecryptFail / InvalidDistribution
 *     → onError 호출 · ack 안 함. 서버 재전송으로 · fresh 재시도.
 */

import { z } from 'zod';

import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { base64ToBytes } from '@/crypto/normal/prekeys';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import {
  CT_DOUBLE_VERSION,
  decodeCtDouble,
  GroupEnvelopeCodec,
  peekAuthorIdFromCtDouble,
  SignalEnvelopeCodec,
} from '@/crypto/normal/envelope';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import { decodeSenderKeyDistribution, receiveSeed } from '@/crypto/normal/sender-keys';
import type { SessionStore, SenderChainState } from '@/crypto/normal/session-store/session-store';
import { decodeInnerEnvelope } from '@/crypto/normal/wire';
import { zeroize } from '@/crypto/normal/primitives';

import { isEpochGroupId, isKAuthorGroupId } from '@/crypto/group/group-identity';
import { parseWire, type GroupMessageHeader } from '@/crypto/secret-epoch';

import { storeGroupEpochHeader, type StoredGroupEpochHeader } from './epoch/group-epoch-chat';
import { enqueueGroupEpochDelivery } from './epoch/group-epoch-pending';
import type { CtDoublePendingStore } from '@/features/module/option-b/ct-double-pending-store';

import { decodeGroupMasterKeyPayload } from './group-master-key-dist';
import { saveGroupMasterKey } from './group-master-key-store';
import { GROUP_RESEND_WINDOW_MS } from './group-resend-on-key-request';
import { inInboundLane, withPeerSession, withSenderChain } from './crypto-state-lock';
import { requestSenderKeyDist } from './normal-group-api';
import { popOneTimePrekeyForRespond, respondInboundSession } from './normal-session-bootstrap';
import { isOlderThanOpened, noteFrameOpened } from './peer-frame-watermark';
import { drainUnknownSender, enqueueUnknownSender } from './unknown-sender-pending-store';

// UnknownGroup · 자동 · SKDM · 재요청 · dedup: · (groupId,senderId) · 조합에 대해
// · 한 번 · 요청을 · 보냈으면 · 짧은 · 창 · 동안 · 다시 · 안 보낸다. sender 앱이
// · 응답 · SKDM 을 · 배포하기 전에 · 같은 · 그룹 · 메시지가 · 연달아 · 도착 · 여러
// 번 · 요청이 · 나가는 것을 · 방지. 요청 · 후 · 60초 · 지나면 · 재시도 · 가능
// (그 사이 · 앱이 · 다시 · 시작되거나 · 상대가 · 오프라인 · 이후 · 온라인 · 등).
const UNKNOWN_GROUP_REREQUEST_WINDOW_MS = 60_000;
const unknownGroupRerequestSentAt = new Map<string, number>();
function unknownGroupRerequestKey(groupId: string, senderId: string): string {
  return `${groupId}::${senderId}`;
}

// SignatureInvalid 로 보류한 프레임의 영수증별 상태. held = 키를 요청하고 기다리는 중,
// retried = 새 SKDM 설치 뒤 다시 열어 봤다. 새 키로도 서명이 안 맞으면 다시 보류하지 않는다 —
// 안 그러면 SKDM 이 올 때마다 보류와 재요청이 끝없이 돈다.
const SIGNATURE_HOLD_TRACK_LIMIT = 256;
const signatureHoldState = new Map<string, 'held' | 'retried'>();

/** 이 프레임을 키 요청과 함께 보류해도 되나. 새 키로 이미 다시 열어 본 프레임이면 false. */
function claimSignatureHold(receiptId: string): boolean {
  if (signatureHoldState.get(receiptId) === 'retried') return false;
  signatureHoldState.set(receiptId, 'held');
  if (signatureHoldState.size > SIGNATURE_HOLD_TRACK_LIMIT) {
    const oldest = signatureHoldState.keys().next().value;
    if (oldest !== undefined) signatureHoldState.delete(oldest);
  }
  return true;
}

/**
 * 수신 완료 · store 에 · append 될 · 디코드된 · 그룹 메시지.
 */
export interface DecodedNormalGroupMessage {
  groupId: string;
  senderId: string;
  /** 서버 · 발급 · message_id · 16B UUID · hex 표현. */
  messageId: string;
  /** 봉투 · 타임스탬프 · ms epoch. */
  timestamp: number;
  /** 복호된 · plaintext (UTF-8 텍스트 · 후속에서 · media JSON 도). */
  plaintext: Uint8Array;
  /** Sender Keys header.messageNumber · 저장 시 · 참고. */
  senderChainMessageNumber: number;
  /** 서버가 이 봉투를 다이내믹 아일랜드로 알렸나 (`NormalDeliveryFrame.live_activity_alerted`). */
  liveActivityAlerted?: boolean;
  epochHeader?: StoredGroupEpochHeader;
}

/** Sender Key 배포 수신 결과 (콜백 정보용). */
export interface ReceivedSenderKeyDistribution {
  groupId: string;
  senderId: string;
  messageNumber: number;
}

/**
 * 서버 이벤트 · 그룹 메시지 delivery · permissive 스키마.
 *
 * 실 서버는 · flat `{delivery_receipt_id, envelope_base64}` 를 · 푸시하지만
 * (Signal `/messages/subscribe`), 이전 typed 프레임 (`{type, envelope}`) 도
 * · 테스트 fixture 와 · 하위 호환을 위해 · 허용한다. `envelope_base64` /
 * `envelope` 중 하나는 · 반드시 · 있어야 하며 · 파서는 · 존재하는 쪽을
 * · payload 로 쓴다.
 */
export const wsGroupMessageDeliveryEventSchema = z
  .object({
    type: z.union([z.literal('group_message_delivery'), z.literal('group_delivery')]).optional(),
    ts: z.string().optional(),
    delivery_receipt_id: z.string().min(1),
    envelope: z.string().min(1).optional(),
    envelope_base64: z.string().min(1).optional(),
    group_id: z.string().min(1).optional(),
    // 서버가 다이내믹 아일랜드로 알린 봉투 (2026-10-27 · `NormalDeliveryFrame.live_activity_alerted`).
    live_activity_alerted: z.boolean().optional(),
  })
  .refine((v) => (v.envelope ?? v.envelope_base64) !== undefined, {
    message: 'either `envelope` or `envelope_base64` required',
  });
export type WsGroupMessageDeliveryEvent = z.infer<typeof wsGroupMessageDeliveryEventSchema>;

/** 서버 이벤트 · sender key distribution delivery. */
export const wsGroupSenderKeyDistEventSchema = z
  .object({
    type: z.union([z.literal('group_sender_key_dist'), z.literal('sender_key_dist')]).optional(),
    ts: z.string().optional(),
    delivery_receipt_id: z.string().min(1),
    envelope: z.string().min(1).optional(),
    envelope_base64: z.string().min(1).optional(),
    group_id: z.string().min(1).optional(),
  })
  .refine((v) => (v.envelope ?? v.envelope_base64) !== undefined, {
    message: 'either `envelope` or `envelope_base64` required',
  });
export type WsGroupSenderKeyDistEvent = z.infer<typeof wsGroupSenderKeyDistEventSchema>;

/**
 * Helper: pick the base64 envelope from either flat (`envelope_base64`) or
 * typed (`envelope`) shape. Both schemas above allow one-or-the-other.
 */
function pickEnvelopeB64(event: WsGroupMessageDeliveryEvent | WsGroupSenderKeyDistEvent): string {
  return (event.envelope_base64 ?? event.envelope) as string;
}

/** 서버 이벤트 · 멤버 나감 알림. */
export const wsGroupMemberLeftEventSchema = z.object({
  type: z.literal('group_member_left'),
  ts: z.string().optional(),
  group_id: z.string().min(1),
  leaving_user_id: z.string().min(1),
});
export type WsGroupMemberLeftEvent = z.infer<typeof wsGroupMemberLeftEventSchema>;

/** 서버 이벤트 · 멤버 참여 알림. */
export const wsGroupMemberJoinedEventSchema = z.object({
  type: z.literal('group_member_joined'),
  ts: z.string().optional(),
  group_id: z.string().min(1),
  joined_user_id: z.string().min(1),
});
export type WsGroupMemberJoinedEvent = z.infer<typeof wsGroupMemberJoinedEventSchema>;

interface WsAckFrame {
  type: 'message_delivery_ack';
  delivery_receipt_id: string;
}

/** 1:1 · session 없을 때 · 첫 수신 respond 재료 (normal-message-ws 와 · 동일 shape). */
export interface RespondPrekeyMaterialProvider {
  loadRespondMaterial(): Promise<{
    bobIdentityPub: Uint8Array;
    bobSignedPrekeyPriv: Uint8Array;
    bobSignedPrekeyPub: Uint8Array;
  }>;
}

export interface NormalGroupWsConfig {
  /** 나 자신의 user_id. */
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  respondPrekeyMaterial: RespondPrekeyMaterialProvider;
  /** 상대 identity_pub 조회 훅. */
  identityLookup: (userId: string) => Promise<Uint8Array | null>;
  now: () => number;

  /**
   * 복호된 그룹 메시지를 저장한다. **저장이 끝나야 ACK 한다** — throw 하면 NO-ACK 이고
   * Sender Chain 도 전진시키지 않는다 (서버가 다시 보내면 같은 체인으로 다시 연다).
   */
  onDecodedGroupMessage: (msg: DecodedNormalGroupMessage) => Promise<void> | void;
  /** Sender Key 새 배포 수신 · store 로 · 알리는 콜백 (그룹 참여 확정 · 새 seed 반영). */
  onSenderKeyDistributionReceived?: (info: ReceivedSenderKeyDistribution) => void;
  /** 멤버 나감 이벤트 · lifecycle rekey 훅. */
  onMemberLeft?: (event: WsGroupMemberLeftEvent) => void;
  /** 멤버 참여 이벤트 · UI 갱신용. */
  onMemberJoined?: (event: WsGroupMemberJoinedEvent) => void;
  /** 처리 실패 · 로깅 · 상위 처리. */
  onError?: (err: Error, receiptId: string | null) => void;
  /**
   * 그룹 마스터 키 봉투를 열어 설치했을 때 · 상위 UI 갱신 훅.
   *
   * ⚠️ 이 경로는 2026-08-16 까지 **통째로 없었다**. owner 는
   * `POST /groups/{gid}/master_key_dist` 로 보내고 서버는 큐에 넣어 push 까지
   * 했는데, 앱에는 그 봉투를 열어 `saveGroupMasterKey` 를 부르는 코드가 한 줄도
   * 없었다(`decodeGroupMasterKeyPayload` 는 호출부 0건의 dead code 였다).
   * 결과: 초대받은 멤버는 봉인 GroupState 를 영영 못 열고 (`useGroupInfo.payload`
   * 가 항상 null · `sealedMemberIds=[]`), 그 프레임은 ack 도 안 돼 서버 큐에
   * 48h TTL 까지 남아 접속마다 재푸시되는 poison frame 이 됐다.
   */
  onGroupMasterKeyInstalled?: (groupId: string) => void;
  /**
   * 그룹 제어 프레임을 **내 세션으로 못 열었다** — 상대에게 1:1 세션 재수립을
   * 요청하는 훅. 1:1 축의 같은 이름 훅(`normal-message-ws`)과 같은 계약이다.
   *
   * 이게 없으면 두 사람의 Ratchet 이 한 번 어긋난 뒤 서로의 SKDM 을 영영 못 열고,
   * `ekPub` 없는 continuation 이라 재-init 도 못 탄다 (2026-08-17 실측:
   * 방장 것만 보이고 멤버끼리는 안 보이는 증상의 원인).
   */
  /** 그룹 축 프레임을 내 세션으로 못 열었다 — `groupId` 는 그 프레임의 방(2026-11-11 · 키 재요청에 쓴다). */
  onPeerSessionLost?: (peerId: string, groupId?: string) => void;

  // ── Phase D · Wire K_author 봉인 · 비밀 그룹 (sg_) 전용 ─────────────────────
  //
  // sg_ 프레임은 · Alice group K_author 로 · Sealed Sender wire 를 · 한 번 더 봉인
  // (ct_double). Bob 은 · Sealed Sender · unwrap 시도 전에 · K_author · 로 · 겉봉투
  // · 벗겨야 함. 없으면 · Signal 복호 시도조차 · 안 함 (Race window 구조적 폐쇄).
  //
  // 미주입 시 · Phase 1 · 하위 호환 · 기존 · Sealed Sender · 직접 · unwrap · 흐름.

  /**
   * 그룹 K_author bytes 조회 · axis (groupId, authorId=sender). 캐시 miss · null 반환
   * · handler 는 · 프레임을 · pending 큐에 · 넣고 · NO-ACK · 서버 재전송 대기.
   */
  getGroupKAuthorBytes?: (groupId: string, authorId: string) => Uint8Array | null;
  /** K_author 미도착 시 · ct_double · 임시 보관 (전 그룹/작성자 공용 store). */
  ctDoublePendingStore?: CtDoublePendingStore;
  /**
   * 캐시한 그룹 K_author 로 겉봉투가 안 열릴 때 · **그 키를 버리게** 하는 훅.
   *
   * 1:1 과 같은 이유다 (`normal-message-ws.ts` 의 `onStaleKAuthor` 주석 참고) —
   * 대부분 변조가 아니라 낡은 키이고, NO-ACK 재전송이 같은 실패를 무한 반복하며
   * 영영 복구되지 않는다. 버려야 다음 재전송이 "키 없음" 경로로 재획득을 탄다.
   */
  onStaleGroupKAuthor?: (groupId: string, authorId: string) => void;
  /**
   * 비밀 그룹 프레임인데 그 작성자의 K_author 가 없다 — 멤버들에게 다시 뿌려 달라고 할 자리
   * (2026-10-21 · `group-kauthor-request-signal`). 없으면 예전처럼 큐에 넣고 기다리기만 한다.
   */
  onMissingGroupKAuthor?: (groupId: string, authorId: string) => void;
  /** `sg_e_` 방의 겉 암호문을 연다. 방이 잠겨 있으면 throw — ACK 하지 않고 열릴 때 다시 처리한다. */
  openGroupEpochWire?: (
    frame: Uint8Array,
  ) => Promise<{ header: GroupMessageHeader; sealedSender: Uint8Array }>;
  decodeGroupEpochBody?: (header: GroupMessageHeader, body: Uint8Array) => Uint8Array;
}

/** 16B UUID bytes → hex 문자열. */
function messageIdToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    s += (b < 16 ? '0' : '') + b.toString(16);
  }
  return s;
}

function isGroupEpochFrame(wire: Uint8Array): boolean {
  try {
    return parseWire(wire).header.scope === 2;
  } catch {
    return false;
  }
}

function matchesEpochHeader(
  header: GroupMessageHeader,
  senderId: string,
  unseal: { messageId: Uint8Array; timestamp: number | bigint },
): boolean {
  return (
    senderId === header.authorId &&
    messageIdToHex(unseal.messageId) === messageIdToHex(header.messageId) &&
    BigInt(unseal.timestamp) === header.sentAtMs
  );
}

/**
 * group_message_delivery · 실제 · 그룹 메시지 처리.
 */
export async function processGroupDelivery(
  config: NormalGroupWsConfig,
  event: WsGroupMessageDeliveryEvent,
): Promise<void> {
  const receiptId = event.delivery_receipt_id;
  const envelopeB64 = pickEnvelopeB64(event);

  let wire: Uint8Array;
  try {
    wire = base64ToBytes(envelopeB64);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  // 0.5 Phase D · Wire K_author unwrap · 비밀 그룹 (sg_) 전용.
  //
  // Alice 가 · fanout wire (Sealed Sender) 를 · 자기 group K_author 로 · 한 번 더 봉인
  // (ct_double). Bob 은 · Sealed Sender · unwrap 시도 전에 · K_author · 로 · 겉봉투
  // · 벗겨야 함. K_author 캐시 miss (Alice 자석 뗌 · GKEK 미도착 등) 시 · pending 큐
  // + NO-ACK · 서버 재전송.
  //
  // sg_ 판정 · event.group_id (WS 프레임 · 서버 relay 시 · pass-through). SKDM 은
  // 별도 handler (`processSenderKeyDist`) · 1:1 Sealed Sender · Phase D 불필요.
  const eventGroupId = event.group_id;
  let epochHeader: GroupMessageHeader | null = null;
  if (eventGroupId !== undefined && isEpochGroupId(eventGroupId)) {
    if (!isGroupEpochFrame(wire)) {
      config.onError?.(new Error('group_epoch_unsupported_frame'), receiptId);
      ackDelivery(receiptId);
      return;
    }
    try {
      if (config.openGroupEpochWire === undefined) throw new Error('group_epoch_not_wired');
      const opened = await config.openGroupEpochWire(wire);
      if (opened.header.roomId !== eventGroupId) throw new Error('group_epoch_room_mismatch');
      epochHeader = opened.header;
      wire = opened.sealedSender;
    } catch (err) {
      enqueueGroupEpochDelivery({ roomId: eventGroupId, receiptId, envelopeBase64: envelopeB64 });
      config.onError?.(err as Error, receiptId);
      return;
    }
  }
  const isSecretGroupFrame =
    eventGroupId !== undefined &&
    isKAuthorGroupId(eventGroupId) &&
    config.getGroupKAuthorBytes !== undefined;
  // Phase D · authorIdFromCtDouble · 하단 Sealed Sender cert.senderId 재검증 참조.
  let authorIdFromCtDouble: string | null = null;
  if (isSecretGroupFrame) {
    try {
      authorIdFromCtDouble = peekAuthorIdFromCtDouble(wire);
    } catch (err) {
      // 버전/레이아웃 오류는 시간이 지나도 유효해질 수 없다 (K_author 미도착
      // pending 과 다름) — NO-ACK 로 두면 서버 큐에서 영구 재푸시 루프가 된다.
      // ack 로 폐기하고 에러만 남긴다 (v1 다운그레이드 fail-closed 는 유지 —
      // 메시지는 버려지지 저장되지 않는다).
      config.onError?.(err as Error, receiptId);
      ackDelivery(receiptId);
      return;
    }
    const kAuthorBytes = (
      config.getGroupKAuthorBytes as NonNullable<typeof config.getGroupKAuthorBytes>
    )(eventGroupId as string, authorIdFromCtDouble);
    if (kAuthorBytes === null) {
      // K_author 미도착 · pending 큐 · NO-ACK · 서버 재전송 시 K_author 있으면 성공.
      // 기다리기만 하면 작성자가 방을 다시 열 때까지 안 온다 — 달라고 요청한다.
      config.onMissingGroupKAuthor?.(eventGroupId as string, authorIdFromCtDouble);
      config.ctDoublePendingStore?.enqueue({
        authorId: authorIdFromCtDouble,
        ctDouble: wire,
        receiptId,
        enqueuedAt: config.now(),
        groupId: eventGroupId,
      });
      return; // ⚠️ NO ackDelivery · 서버 · 재전송 · K_author 도착 시 · 자연 복구.
    }
    const unwrapped = decodeCtDouble(kAuthorBytes, wire);
    if (unwrapped === null) {
      // 낡은 키면 **한 번만** 새 키를 받아 보고, 그래도 안 열리면 포기한다.
      // 무한 재시도는 모듈을 때려 AEAD counter 를 어긋나게 한다 (1:1 과 같은 처방 ·
      // `normal-message-ws.ts` 의 `staleKAuthorRetried` 주석에 전말).
      if (!hasRetriedStaleGroupKAuthor(receiptId)) {
        markStaleGroupKAuthorRetried(receiptId);
        config.onStaleGroupKAuthor?.(eventGroupId, authorIdFromCtDouble);
        config.ctDoublePendingStore?.enqueue({
          authorId: authorIdFromCtDouble,
          ctDouble: wire,
          receiptId,
          enqueuedAt: config.now(),
          groupId: eventGroupId,
        });
        config.onError?.(
          new Error(
            `normal-group-ws: ct_double GCM auth failed · group=${eventGroupId} · author=${authorIdFromCtDouble} · 낡은 K_author 폐기 후 1회 재획득`,
          ),
          receiptId,
        );
        return;
      }
      // 새 키로도 안 열렸다 = 작성자가 그 키를 폐기했다. 영구 복호 불가 · 놓아준다.
      clearStaleGroupKAuthorRetry(receiptId);
      config.onError?.(
        new Error(
          `normal-group-ws: ct_double 영구 복호 불가 · group=${eventGroupId} · author=${authorIdFromCtDouble} · 작성자가 K_author 를 폐기함 · 이 메시지는 버린다`,
        ),
        receiptId,
      );
      ackDelivery(receiptId);
      return;
    }
    clearStaleGroupKAuthorRetry(receiptId);
    wire = unwrapped.inner;
  }

  // 1. Sealed Sender unwrap · identityProvider.dh 로 · TEE 안에서 · DH 수행.
  let unseal;
  try {
    unseal = await unsealSenderViaProvider(wire, (peerPub) => config.identityProvider.dh(peerPub));
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  const senderId = unseal.cert.senderId;
  if (senderId === config.currentUserId) {
    ackDelivery(receiptId);
    return;
  }
  // Phase D · defense-in-depth · ct_double.authorId 와 Sealed Sender cert.senderId 일치 검증.
  // ct_double 헤더의 · authorId · 는 · 서버 라우팅용 평문 · Sealed Sender cert 의 · 실제
  // sender 와 · 다르면 · 발신자 사칭 시나리오 · fail-closed · NO-ACK.
  if (isSecretGroupFrame && senderId !== authorIdFromCtDouble) {
    config.onError?.(
      new Error(
        `normal-group-ws: authorId mismatch · ct_double header=${authorIdFromCtDouble} vs Sealed Sender cert=${senderId} · possible spoofing`,
      ),
      receiptId,
    );
    return;
  }

  if (epochHeader !== null && !matchesEpochHeader(epochHeader, senderId, unseal)) {
    config.onError?.(new Error('group_epoch_envelope_context_mismatch'), receiptId);
    return;
  }

  // 2. InnerEnvelope decode · group payload 확인.
  let inner;
  try {
    inner = decodeInnerEnvelope(unseal.innerEnvelopeBytes);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }
  if (inner.group === undefined) {
    config.onError?.(
      new Error('normal-group-ws: expected inner.group, got one_to_one or none'),
      receiptId,
    );
    return;
  }

  const groupId = inner.group.groupId;
  if (event.group_id !== undefined && event.group_id !== groupId) {
    config.onError?.(
      new Error(`normal-group-ws: group_id mismatch (wire=${groupId}, event=${event.group_id})`),
      receiptId,
    );
    return;
  }
  if (inner.group.senderId !== senderId) {
    config.onError?.(
      new Error(
        `normal-group-ws: senderCert.senderId (${senderId}) vs payload.senderId (${inner.group.senderId}) mismatch`,
      ),
      receiptId,
    );
    return;
  }

  // 3~5 · Sender Chain 을 읽고 → 열고 → 저장하는 구간은 그룹 하나씩만 돈다
  // (`crypto-state-lock.ts`). 보내기(`use-normal-group`)도 같은 열쇠를 쓴다 — 체인은
  // 내 체인과 멤버 체인을 한 덩어리로 저장해서, 겹치면 한쪽이 다른 쪽을 덮는다.
  const messageNumber = inner.group.messageNumber;
  const opened = await withSenderChain(config.sessionStore, groupId, () =>
    openWithSenderChain(config, {
      event,
      receiptId,
      groupId,
      senderId,
      unseal,
      messageNumber,
      epochHeader,
    }),
  );
  if (!opened) return;
  signatureHoldState.delete(receiptId);
  ackDelivery(receiptId);
}

/**
 * Sender Chain 구간 — 읽기 · 복호 · **메시지 저장** · 체인 저장.
 *
 * ⚠️ 저장 순서 (2026-10-20). 예전에는 체인을 먼저 저장하고 메시지 저장은 기다리지 않은 채
 * 바로 ACK 했다. 저장이 실패하면(앱을 막 켜서 저장소가 아직 안 열렸을 때 등) 서버 큐에서는
 * 이미 지워졌고 체인도 지나가 버려서, 그 메시지는 흔적 없이 사라졌다. 이제 메시지를 먼저
 * 저장하고, 성공해야 체인을 저장하고 ACK 한다. 메시지 저장은 같은 id 로 덮어쓰므로 다시
 * 와도 무해하다.
 *
 * @returns true 면 ACK 해도 된다.
 */
async function openWithSenderChain(
  config: NormalGroupWsConfig,
  input: {
    event: WsGroupMessageDeliveryEvent;
    receiptId: string;
    groupId: string;
    senderId: string;
    unseal: Awaited<ReturnType<typeof unsealSenderViaProvider>>;
    messageNumber: number;
    epochHeader: GroupMessageHeader | null;
  },
): Promise<boolean> {
  const { event, receiptId, groupId, senderId, unseal, epochHeader } = input;
  const state = await config.sessionStore.loadSenderChain(groupId);
  if (state === null) {
    // UnknownGroup · 자동 복구 · 서버에 · SKDM 재요청 · signal · 보낸다. sender 앱은
    // · WS `sender_key_dist_request` · 수신 · 이 · requester 에게만 · 새 SKDM 을
    // · 봉인/배포. 우리는 · 이 · 프레임을 · silent · drop (ack 하지 않음) · 서버
    // · 큐에 · 남겨두고 · 새 SKDM · 설치 · 후 · 다음 · subscribe 사이클에 · 재드레인.
    // dedup · 창으로 · 같은 · (group,sender) · 연달아 · 도착해도 · 요청은 · 한 번.
    triggerUnknownGroupRecovery(groupId, senderId);
    // SKDM 설치 시 재처리하도록 보류 (아래 UnknownSender 와 동일 규율 · 주석 참조).
    enqueueUnknownSender({
      groupId,
      senderId,
      envelopeBase64: pickEnvelopeB64(event),
      receiptId: receiptId ?? '',
      enqueuedAt: config.now(),
      ...(event.live_activity_alerted === true && { liveActivityAlerted: true }),
    });
    config.onError?.(new Error(`normal-group-ws: UnknownGroup groupId=${groupId}`), receiptId);
    return false;
  }
  if (!state.otherChains.has(senderId)) {
    // UnknownSender · 같은 · 복구 경로. otherChains 자체는 · 있지만 · 이 sender 의
    // · 체인이 · 아직 · 없음 (예: · sender 가 · 우리 초대 · 이후 · 새로 · 시작한 seed
    // · 아직 · 미배포). 재요청을 · 보내 · 새 SKDM 을 · 유도한다.
    triggerUnknownGroupRecovery(groupId, senderId);
    // SKDM 이 곧 도착해도 **이미 지나간 이 프레임은 아무도 다시 처리하지 않는다**
    // — NO-ACK 로 서버 큐에 남지만 재전송을 촉발하는 트리거가 없어, 앱을 껐다
    // 켜기 전까지 메시지가 보이지 않았다 (2026-08-06 실기기 · 비밀 그룹 첫 답장).
    // 보류해 두었다가 `processSenderKeyDist` 가 설치를 마치면 즉시 재처리한다.
    enqueueUnknownSender({
      groupId,
      senderId,
      envelopeBase64: pickEnvelopeB64(event),
      receiptId: receiptId ?? '',
      enqueuedAt: config.now(),
      ...(event.live_activity_alerted === true && { liveActivityAlerted: true }),
    });
    console.warn(
      `[normal-group-ws] UnknownSender 보류 등록 · group=${groupId} · sender=${senderId} · receipt=${receiptId ?? 'null'}`,
    );
    config.onError?.(
      new Error(`normal-group-ws: UnknownSender senderId=${senderId} groupId=${groupId}`),
      receiptId,
    );
    return false;
  }

  // 4. group decode.
  const codec = new GroupEnvelopeCodec({
    identityProvider: config.identityProvider,
    senderId: config.currentUserId,
    recipientLookup: config.identityLookup,
    now: config.now,
  });

  let decoded;
  try {
    decoded = await codec.decodeGroup(groupId, senderId, unseal.innerEnvelopeBytes, state);
  } catch (err) {
    // 이 발신자 체인이 이미 이 번호를 지났다 — 같은 메시지를 이미 열었거나(ACK 가 오프라인에서
    // 사라져 재전송됨) 키가 늦게 와 건너뛰어졌다. 어느 쪽이든 이 봉투로는 **영영 못 연다.**
    // NO-ACK 로 두면 접속할 때마다 다시 와서 같은 실패를 반복하고, 그룹 줄을 붙잡아 뒤의 새
    // 메시지까지 늦췄다(에뮬 2026-10-21: 재접속마다 6건). 1:1 의 "이미 연 번호" 와 같이 확인하고 버린다.
    if (err instanceof Error && err.name === 'Replay') {
      console.warn(
        `[normal-group-ws] 이미 지난 메시지 번호 · 확인 후 버림 · group=${groupId} · sender=${senderId} · receipt=${receiptId} · ${err.message}`,
      );
      return true;
    }
    // 같은 계정의 다른 기기가 체인을 바꾸면 보낸 쪽은 내가 옛 키를 쥔 줄 모르고 계속 보낸다.
    // 보낸 앱이 옛 버전이어도 낫도록 받는 쪽이 키를 다시 요청한다. 비밀 그룹은 K_author 복구
    // 경로가 따로 있어 예전 그대로 둔다.
    if (err instanceof Error && err.name === 'SignatureInvalid' && !groupId.startsWith('sg_')) {
      // 다시 보내기 창을 넘긴 옛 프레임은 키를 받아도 복구되지 않는다. 그런데 체인만 현재 번호로
      // 앞당겨, 뒤에 밀려 있던 멀쩡한 메시지가 Replay 로 ACK 되어 사라진다.
      const withinResendWindow = config.now() - Number(unseal.timestamp) <= GROUP_RESEND_WINDOW_MS;
      if (withinResendWindow && claimSignatureHold(receiptId)) {
        triggerUnknownGroupRecovery(groupId, senderId);
        enqueueUnknownSender({
          groupId,
          senderId,
          envelopeBase64: pickEnvelopeB64(event),
          receiptId: receiptId ?? '',
          enqueuedAt: config.now(),
          ...(event.live_activity_alerted === true && { liveActivityAlerted: true }),
        });
        console.warn(
          `[normal-group-ws] 서명 불일치 보류 등록 · group=${groupId} · sender=${senderId} · receipt=${receiptId}`,
        );
      }
    }
    config.onError?.(err as Error, receiptId);
    return false;
  }

  const timestamp =
    typeof unseal.timestamp === 'number' ? unseal.timestamp : Number(unseal.timestamp);
  let plaintext = decoded.plaintext;
  try {
    if (epochHeader !== null) {
      if (config.decodeGroupEpochBody === undefined) throw new Error('group_epoch_not_wired');
      plaintext = config.decodeGroupEpochBody(epochHeader, decoded.plaintext);
      decoded.plaintext.fill(0);
    }
    await config.onDecodedGroupMessage({
      groupId,
      senderId,
      messageId: messageIdToHex(unseal.messageId),
      timestamp,
      plaintext,
      senderChainMessageNumber: input.messageNumber,
      ...(epochHeader !== null && { epochHeader: storeGroupEpochHeader(epochHeader) }),
      ...(event.live_activity_alerted === true && { liveActivityAlerted: true }),
    });
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return false; // NO-ACK · 체인도 그대로 · 서버가 다시 보내면 같은 체인으로 다시 연다.
  }

  try {
    await config.sessionStore.saveSenderChain(groupId, decoded.stateNext);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return false;
  }
  return true;
}

/**
 * group_sender_key_dist · 새 Sender Key seed 수신 처리.
 * 1:1 세션으로 · 봉인된 · SenderKeyDistribution 을 · unwrap → sender chain 에 install.
 */
export async function processSenderKeyDist(
  config: NormalGroupWsConfig,
  event: WsGroupSenderKeyDistEvent,
): Promise<void> {
  const receiptId = event.delivery_receipt_id;
  const envelopeB64 = pickEnvelopeB64(event);

  let wire: Uint8Array;
  try {
    wire = base64ToBytes(envelopeB64);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  // 1. Sealed Sender unwrap · identityProvider.dh 로 · TEE 안에서 · DH 수행.
  let unseal;
  try {
    unseal = await unsealSenderViaProvider(wire, (peerPub) => config.identityProvider.dh(peerPub));
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  const senderId = unseal.cert.senderId;
  if (senderId === config.currentUserId) {
    ackDelivery(receiptId);
    return;
  }

  // 2. 1:1 session 로드 · 없으면 **또는 상대가 새로 X3DH init 했으면** X3DH respond.
  //
  // ⚠️ `session === null` 만 보면 안 된다 (2026-08-16 실측). 1:1 경로는 이미
  // `inner.ekPub` 이 실려 있으면 기존 세션이 있어도 재-init 하는데
  // (`normal-message-ws.ts:478-492`), **그룹 제어 프레임 경로에만 그게 없었다.**
  //
  // 그래서 두 기기의 Ratchet 이 한 번 어긋나면(상대가 재설치·세션 소실 후 X3DH 를
  // 새로 시작) 영원히 못 맞췄다. 상대는 새 SK 로 봉인해 보내는데 나는 옛 세션으로
  // 열려고 하니 `DecryptFail: AEAD tag verify failed` 가 나고, ACK 을 안 하니
  // 서버가 재전송하고, 다시 같은 실패 — **무한 루프**. 실기기에서 방금 만든 새
  // 그룹의 마스터키·SKDM 이 전부 이 이유로 죽고 있었다(로그 실측).
  //
  // ⚠️ 이 peek 은 **실패해도 여기서 죽으면 안 된다.** 봉투가 1:1 텍스트라 inner 가
  // 다른 모양일 수도 있고(그룹 구독은 모든 프레임을 훑는다) malformed 일 수도 있다.
  // 못 읽으면 "ekPub 없음" 으로 보고 예전 동작(session===null 일 때만 respond)으로
  // 떨어진다 — 진짜 디코드 오류는 아래 respond/decode 단계가 onError 로 보고한다.
  //
  // **정확히 한 번만** 디코드한다. 두 번 부르면 상위 라우터의 디코드와 합쳐 프레임
  // 하나당 세 번이 되고, 무엇보다 아래 respond 분기가 같은 값을 다시 필요로 한다.
  let innerPeek: ReturnType<typeof decodeInnerEnvelope> | null = null;
  try {
    innerPeek = decodeInnerEnvelope(unseal.innerEnvelopeBytes);
  } catch {
    innerPeek = null; // malformed · 아래 respond 분기가 onError 로 보고한다.
  }
  const peekedEk = innerPeek?.oneToOne?.ekPub;
  const incomingEkPub = peekedEk !== undefined && peekedEk.length > 0 ? peekedEk : null;
  // 2~3 · 이 상대와의 1:1 세션을 읽고 → 열고 → 저장하는 구간 (`crypto-state-lock.ts`).
  // 1:1 수신(`normal-message-ws`) · 보내기와 같은 열쇠다. 체인 설치(아래)는 이 구간 밖에서
  // 따로 잡는다 — 구간 안에서 다른 구간을 잡지 않는다.
  const sentAt = typeof unseal.timestamp === 'number' ? unseal.timestamp : Number(unseal.timestamp);
  const isStaleForSession = (): Promise<boolean> =>
    isOlderThanOpened(config.currentUserId, 'normal', senderId, sentAt).then((stale) => {
      if (stale) {
        console.warn(
          `[normal-group-ws] 옛 세션의 잔재 프레임 · 세션 리셋 안 함 · peer=${senderId} · receipt=${receiptId}`,
        );
      }
      return stale;
    });
  const decoded = await withPeerSession(config.sessionStore, senderId, async () => {
    let session = await config.sessionStore.loadSession(senderId);

    // 2.5. 신원 연속성 검증 — 기존 세션을 **덮어쓰기 전에** 같은 사람인지 확인한다.
    //      1:1 경로(`normal-message-ws.ts:514-549`)와 같은 방어다: Sealed Sender cert
    //      는 자기 서명이라 senderId 는 아무나 주장할 수 있고, ekPub 만 실으면 남의
    //      세션을 갈아치워 영구 복호 불능으로 만들 수 있다. 기존 세션 AD 앞 32B 가
    //      그 세션을 만든 상대의 identity_pub 이므로 로컬 비교로 대부분 끝난다.
    //      키가 실제로 다를 때만 서버 등록 pub 을 확인하고, 확인 못 하면 거부한다.
    if (session !== null && incomingEkPub !== null) {
      const knownSenderPub = session.associatedData.slice(0, 32);
      const certPub = unseal.cert.senderIdentityPub;
      const sameIdentity =
        certPub.length === knownSenderPub.length &&
        certPub.every((b, i) => b === knownSenderPub[i]);
      if (!sameIdentity) {
        let serverPub: Uint8Array | null = null;
        try {
          serverPub = await config.identityLookup(senderId);
        } catch {
          serverPub = null; // 조회 실패 · 아래 fail-closed.
        }
        const matchesServer =
          serverPub !== null &&
          serverPub.length === certPub.length &&
          certPub.every((b, i) => b === serverPub[i]);
        if (!matchesServer) {
          config.onError?.(
            new Error(
              `normal-group-ws: identity mismatch · sender=${senderId} · 기존 세션과 다른 키가 ` +
                `세션 재수립을 시도했고 서버 등록 키와도 일치하지 않는다 (사칭 또는 확인 불가) · 거부`,
            ),
            receiptId,
          );
          return null; // ⚠️ NO ackDelivery · 기존 세션은 그대로 살아 있다.
        }
        console.warn(
          `[normal-group-ws] identity rotated · sender=${senderId} · 서버 등록 키와 일치 · 세션 재수립 허용`,
        );
      }
    }

    if (session === null || incomingEkPub !== null) {
      try {
        const inner = innerPeek;
        if (inner?.oneToOne === undefined || incomingEkPub === null) {
          // ⚠️ 여기서 그냥 던지면 **영구 불통**이다 (2026-09-27 실기기·에뮬 실측).
          //
          // "내 세션은 없는데 상대는 continuation(`ekPub` 없음)을 보낸다" 는 뜻이다.
          // 상대만 세션을 갖고 있으니 내가 할 수 있는 게 없다 — ekPub 이 없어 아래
          // X3DH respond 도 못 타고, ACK 도 안 하니 서버가 같은 프레임을 무한 재전송한다.
          // 그 사이 그 발신자의 그룹 메시지는 `UnknownSender` 로 쌓이다가, 뒤늦게
          // SKDM 이 열렸을 때는 체인이 이미 진행돼 **그 메시지들이 영구 복호 불가**가
          // 된다 (`Replay: header.messageNumber=0 < chain.messageNumber=4`).
          //
          // 상대에게 세션을 버리라고 요청하면 다음 봉투가 X3DH init(`ekPub` 포함)으로
          // 나가 한 번에 복구된다. 1:1 축은 2026-08-16 부터 이 배관을 쓰는데
          // (`normal-message-ws` 의 같은 훅 → `requestSessionReset`), 그룹 축에는
          // **아래 decode 실패 경로에만** 붙고 이 경로에는 빠져 있었다.
          //
          // 아래 호출부와 같은 이유로 **그룹 축 프레임에서만** 발화한다 — 이 라우터는
          // 평범한 1:1 프레임도 흘려보내는데, 그건 1:1 구독이 이미 처리했을 수 있고
          // 그 중복 실패로 리셋을 쏘면 멀쩡한 세션을 무너뜨린다.
          //
          // ⚠️ 옛 세션의 잔재(이미 이 상대의 더 나중 프레임을 열었다)면 요청하지 않는다
          // (2026-10-21 · `peer-frame-watermark`). 10/20 의 SKDM 이 큐에 남아 접속할 때마다
          // 세션을 부쉈고, 바로 뒤의 1:1 메시지가 영구 복호 불가가 됐다.
          if (
            event.group_id !== undefined &&
            event.group_id !== '' &&
            !(await isStaleForSession())
          ) {
            config.onPeerSessionLost?.(senderId, event.group_id);
          }
          throw new Error(
            'normal-group-ws: sender_key_dist first receive · missing one_to_one.ekPub',
          );
        }
        const usedOtpId = inner.oneToOne.oneTimePrekeyId ?? null;
        const material = await config.respondPrekeyMaterial.loadRespondMaterial();
        let bobOtpPriv: Uint8Array | null = null;
        try {
          bobOtpPriv = await popOneTimePrekeyForRespond(config.prekeyStore, usedOtpId);
          if (usedOtpId !== null && bobOtpPriv === null) {
            throw new Error(
              `normal-group-ws: one_time_prekey id=${usedOtpId} not found in store (consumed?)`,
            );
          }
          const respondResult = await respondInboundSession({
            ekPub: incomingEkPub,
            senderIdentityPub: unseal.cert.senderIdentityPub,
            usedOneTimePrekeyId: usedOtpId,
            bobIdentityProvider: config.identityProvider,
            bobIdentityPub: material.bobIdentityPub,
            bobSignedPrekeyPriv: material.bobSignedPrekeyPriv,
            bobSignedPrekeyPub: material.bobSignedPrekeyPub,
            bobOneTimePrekeyPriv: bobOtpPriv,
          });
          session = respondResult.session;
        } finally {
          material.bobSignedPrekeyPriv.fill(0);
          if (bobOtpPriv !== null) zeroize(bobOtpPriv);
        }
      } catch (err) {
        config.onError?.(err as Error, receiptId);
        return null;
      }
    }

    // 3. 1:1 decode → SenderKeyDistribution plaintext.
    //    Sealed Sender unwrap 은 · identityProvider.dh 로 · Keystore-safe.
    const codec = new SignalEnvelopeCodec({
      identityProvider: config.identityProvider,
      senderId: config.currentUserId,
      recipientLookup: config.identityLookup,
      now: config.now,
    });

    let decoded;
    try {
      // 바깥 봉투는 위(1단계)에서 이미 열었다 — 다시 열지 않는다 (신원키 DH 한 번 절약).
      decoded = await codec.decodeUnsealed(senderId, unseal, session);
    } catch (err) {
      // ⚠️ 여기서 끝내면 **영구 불통**이다 (2026-08-17 실기기 실측).
      //
      // 이 실패는 "내 세션과 상대 세션이 어긋났다" 는 뜻이다. 상대는 자기 세션으로
      // continuation(`ekPub` 없음) 을 계속 봉인해 보내는데, 나는 그걸 못 열고 ACK 도
      // 안 하니 서버가 재전송하고, 다시 같은 실패 — 무한 루프다. `ekPub` 이 없으니
      // 위의 X3DH 재-init 도 못 탄다.
      //
      // 실제로 이렇게 나타났다: 방장↔멤버는 매번 새 X3DH 라 멀쩡한데, **멤버끼리는**
      // 예전부터 어긋난 1:1 세션 위에 continuation 이 나가서 서로의 SKDM 이 전부
      // 죽었다 — "방장 채팅만 보이고 다른 멤버 것은 안 보인다".
      //
      // 상대에게 세션을 버리라고 요청하면 다음 봉투가 X3DH init 으로 나가고
      // (`ekPub` 포함) 내가 위에서 재수립해 복구된다. 1:1 축이 이미 쓰는 배관이다
      // (`normal-message-ws` 의 같은 이름 훅 → `requestSessionReset`).
      //
      // **그룹 축 프레임에서만** 발화한다. 이 함수는 라우터가 모든 `inner.oneToOne`
      // 프레임을 흘려보내는 자리라 평범한 1:1 텍스트도 지나가는데, 그건 1:1 구독이
      // 이미 처리해 ratchet 을 진행시킨 뒤일 수 있다 — 그 중복 실패로 세션 리셋을
      // 쏘면 멀쩡한 세션을 계속 무너뜨린다.
      //
      // 옛 세션의 잔재면 요청하지 않는다 — 위 first receive 분기와 같은 이유.
      const groupAxis = event.group_id !== undefined && event.group_id !== '';
      const stale = groupAxis && (await isStaleForSession());
      if (groupAxis && !stale) {
        config.onPeerSessionLost?.(senderId, event.group_id);
      }
      // 옛 세션의 잔재가 다른 접속에서도 또 못 열리면 놓아준다 (`releaseStaleControlFrame`).
      if (stale && isRatchetDecryptFail(err) && releaseStaleControlFrame(receiptId, config.now())) {
        console.warn(
          `[normal-group-ws] 옛 세션의 잔재 · 영구 복호 불가 · ${String(STALE_CONTROL_RELEASE_AFTER)}번 확인 후 ACK(버림) · ` +
            `conversation=${event.group_id ?? '-'} · peer=${senderId} · receipt=${receiptId}`,
        );
        ackDelivery(receiptId);
        return null;
      }
      config.onError?.(err as Error, receiptId);
      return null;
    }

    try {
      await config.sessionStore.saveSession(senderId, decoded.sessionNext);
    } catch (err) {
      config.onError?.(err as Error, receiptId);
      return null;
    }
    noteFrameOpened(config.currentUserId, 'normal', senderId, sentAt);
    return decoded;
  });
  if (decoded === null) return;

  // 4. distribution 해석 · install.
  //
  // 실패했다고 곧바로 버리면 안 된다 — **그룹 마스터 키 봉투가 정확히 같은
  // 1:1 파이프라인으로 온다** (`group-master-key-dist.ts` 파일 주석: SKDM 과
  // 대칭 구조 · payload 만 다름). 둘을 구분하는 유일한 지점이 여기다.
  let distribution;
  try {
    distribution = decodeSenderKeyDistribution(decoded.plaintext);
  } catch (err) {
    // SKDM 이 아니면 · 마스터 키 payload 인지 시험한다.
    // (`[0x01][gid_len][gid][32B]` · 그 모양이 아니면 null → 평범한 1:1 텍스트)
    const master = decodeGroupMasterKeyPayload(decoded.plaintext);
    if (master !== null) {
      try {
        await saveGroupMasterKey(master.groupId, master.masterKey);
      } catch (saveErr) {
        config.onError?.(saveErr as Error, receiptId);
        return;
      } finally {
        master.masterKey.fill(0);
      }
      zeroize(decoded.plaintext);
      console.warn(
        `[normal-group-ws] 그룹 마스터키 설치 · group=${master.groupId} · from=${senderId}`,
      );
      config.onGroupMasterKeyInstalled?.(master.groupId);
      // ⚠️ ACK 이 핵심이다. 안 하면 이 프레임이 서버 큐에 48h 동안 남아
      // 접속마다 재푸시되고, 매번 X3DH respond 가 one-time prekey 를 태운다.
      ackDelivery(receiptId);
      return;
    }
    config.onError?.(err as Error, receiptId);
    return;
  }

  const groupId = distribution.groupId;
  if (event.group_id !== undefined && event.group_id !== groupId) {
    config.onError?.(
      new Error(`normal-group-ws: group_id mismatch (payload=${groupId}, event=${event.group_id})`),
      receiptId,
    );
    return;
  }

  // 배포자 신원 강제 — **자기 chain 만 등록할 수 있다** (2026-08-06 감사 fix).
  //
  // `distribution.senderId` 는 복호된 평문 안의 self-claimed 값이다. 반면
  // `senderId` 는 이 프레임을 실제로 봉인한 주체 (Sealed Sender cert · 복호에
  // 쓴 1:1 세션의 상대) 다. 둘을 대조하지 않으면 1:1 세션만 맺을 수 있는 누구든
  // **다른 멤버 이름으로 chain 을 덮어쓸 수 있다** (installSenderChainSeed 는
  // 같은 memberId 재호출 시 기존 entry 를 교체). 최소 그 멤버 발 메시지가 전부
  // SignatureInvalid 로 깨지는 영구 DoS 이고, 그 뒤 공격자가 자기 서명키로 만든
  // 그룹 봉투를 보내면 그 멤버로 위장한 메시지가 정상 표시된다.
  //
  // Signal 의 Sender Keys 는 SKDM 을 (groupId, 인증된 발신자 주소) 축으로 설치해
  // 이 성질을 프로토콜 차원에서 강제한다 — 여기서 같은 규율을 복원한다.
  if (distribution.senderId !== senderId) {
    config.onError?.(
      new Error(
        `normal-group-ws: SKDM sender mismatch · sealed=${senderId} · claimed=${distribution.senderId} · group=${groupId} · 다른 멤버 chain 덮어쓰기 시도로 간주하고 거부`,
      ),
      receiptId,
    );
    return;
  }

  try {
    // 체인 설치도 그룹 하나씩 — 같은 그룹의 메시지 복호 · 내 발신과 겹치면 서로 덮는다.
    await withSenderChain(config.sessionStore, groupId, async () => {
      const priorState = await config.sessionStore.loadSenderChain(groupId);
      const baseState: SenderChainState = priorState ?? {
        ownChain: {
          chainKey: new Uint8Array(0),
          signingPriv: new Uint8Array(0),
          signingPub: new Uint8Array(0),
          messageNumber: 0,
        },
        otherChains: new Map(),
      };
      const newState = receiveSeed({ state: baseState, distribution });
      await config.sessionStore.saveSenderChain(groupId, newState);
    });
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  config.onSenderKeyDistributionReceived?.({
    groupId,
    senderId: distribution.senderId,
    messageNumber: distribution.messageNumber,
  });
  // decoded.plaintext 는 · SenderKeyDistribution · 사용 후 zeroize.
  zeroize(decoded.plaintext);

  ackDelivery(receiptId);

  // 이 chain 이 없어서 보류해 둔 프레임을 **지금 바로** 재처리한다. 서버 재전송을
  // 기다리지 않으므로 사용자 눈에는 SKDM 도착과 동시에 메시지가 뜬다.
  // 재귀 방지: 재처리 경로는 이제 chain 이 있으므로 다시 보류되지 않는다.
  const pending = drainUnknownSender(groupId, distribution.senderId);
  console.warn(
    `[normal-group-ws] SKDM 설치 · 보류 drain · group=${groupId} · sender=${distribution.senderId} · count=${pending.length}`,
  );
  // 하나씩 **기다리며** 돈다. 이 함수는 그룹 줄(`inInboundLane`) 안에서 돌고 있어서,
  // 예전처럼 흘려보내면(`void`) 뒤이어 도착한 같은 발신자의 새 메시지와 경쟁하다 체인이
  // 먼저 지나가 보류분이 "이미 쓴 번호" 로 거부될 수 있다.
  for (const entry of pending) {
    // 새 키로 여는 기회는 한 번 — 또 서명이 안 맞으면 다시 보류하지 않는다 (`claimSignatureHold`).
    if (signatureHoldState.get(entry.receiptId) === 'held') {
      signatureHoldState.set(entry.receiptId, 'retried');
    }
    // ⚠️ `config` 를 그대로 쓰면 안 된다 — SKDM 은 routeDeliveryFrame 에서
    // **onError 를 삼키는 silentConfig** 로 들어온다 (1:1 텍스트 프레임을 조용히
    // 흘리기 위한 장치). 그 config 로 재처리하면 실패 사유가 통째로 사라진다.
    // 재처리 전용으로 onError 를 되살린다.
    const replayConfig: NormalGroupWsConfig = {
      ...config,
      onError: (err, rcp) => {
        console.warn(
          `[normal-group-ws] 보류 재처리 실패 · group=${entry.groupId} · sender=${entry.senderId} · receipt=${rcp ?? 'null'} ·`,
          err.message,
        );
      },
    };
    try {
      await processGroupDelivery(replayConfig, {
        delivery_receipt_id: entry.receiptId,
        envelope_base64: entry.envelopeBase64,
        group_id: entry.groupId,
        ...(entry.liveActivityAlerted === true && { live_activity_alerted: true }),
      });
    } catch (err: unknown) {
      console.warn(
        `[normal-group-ws] 보류 재처리 throw · group=${entry.groupId} · sender=${entry.senderId} ·`,
        err,
      );
    }
  }
}

/**
 * UnknownGroup / UnknownSender 감지 시 · 서버에 · SKDM 재요청 · signal 을 · 보낸다.
 * dedup: · (groupId,senderId) · 조합에 대해 · 최근 · 60초 · 안에 · 이미 · 요청했으면
 * · skip. 실패는 · silent (다음 · UnknownGroup · 도착 시 · 다시 · 시도).
 *
 * 이 · signal 자체는 · 서버 응답이 · 즉시 · 200 이지만 · 실제 · SKDM 이 · 우리에게 ·
 * 도착하는 · 것은 · sender 앱이 · WS `sender_key_dist_request` · 프레임을 · 받은
 * · 뒤 · 우리 앞으로 · 새 · Sealed Sender 봉투를 · `postSenderKeyDist` 로 · 보내
 * 오는 · 시점. 우리는 · 기존 · `/messages/subscribe` 채널에서 · 그 봉투를 · 받아 ·
 * `processSenderKeyDist` 로 · install 하며 · 정상 · 파이프라인이 · 흘러간다.
 */
function triggerUnknownGroupRecovery(groupId: string, senderId: string): void {
  const key = unknownGroupRerequestKey(groupId, senderId);
  const now = Date.now();
  const last = unknownGroupRerequestSentAt.get(key) ?? 0;
  if (now - last < UNKNOWN_GROUP_REREQUEST_WINDOW_MS) return;
  unknownGroupRerequestSentAt.set(key, now);
  void requestSenderKeyDist(groupId, senderId).catch((err: unknown) => {
    // 실패는 · 조용히 · 삼킨다 · dedup 창은 · 그대로 · 두어 · storm 을 · 막고 · 다음
    // · UnknownGroup · 프레임 · 도착 시 · 창이 · 지나면 · 재요청.
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        '[normal-group-ws] SKDM 재요청 실패 · group=',
        groupId,
        'sender=',
        senderId,
        (err as Error).message,
      );
    }
  });
}

/**
 * ACK: 예전 chatSocket (`/ws`) 이 · 요구했던 · `{type,delivery_receipt_id}`
 * 프레임은 · 하위 호환을 위해 · 유지하되 · 실제 발송은 · `normalMessageSocket.ack`
 * (flat `{delivery_receipt_id}`) 로 · 라우팅한다. `WsAckFrame` 는 · 이전 테스트
 * 코드가 · mock 으로 · 확인하던 · shape · 그대로 · 유지.
 */
/** 낡은 그룹 K_author 재획득을 이미 한 번 시도한 영수증 (1:1 과 같은 규율). */
const staleGroupKAuthorRetried = new Set<string>();

function hasRetriedStaleGroupKAuthor(receiptId: string): boolean {
  return staleGroupKAuthorRetried.has(receiptId);
}

function markStaleGroupKAuthorRetried(receiptId: string): void {
  staleGroupKAuthorRetried.add(receiptId);
}

function clearStaleGroupKAuthorRetry(receiptId: string): void {
  staleGroupKAuthorRetried.delete(receiptId);
}

/**
 * 옛 세션의 잔재라 **영영 못 여는** 그룹 제어 프레임(SKDM · 마스터 키)을 놓아준다
 * (2026-10-24 · QA 10/23).
 *
 * 그런 프레임은 NO-ACK 로 서버 큐에 7일 남아, 접속할 때마다 같은 발신자의 새 프레임보다
 * 먼저 와서 같은 복호 실패를 되풀이했다(실측: 접속마다 3건 · 건당 0.5~1.4초씩 그룹 줄을 붙잡음).
 *
 * ## 언제 놓아주나 — 셋 다일 때만
 *
 * 1. **옛 세션의 잔재다** — 이 상대에게서 이미 더 나중에 봉인된 프레임을 열었다
 *    (`peer-frame-watermark`, 두 시각 모두 보낸 사람 시계).
 * 2. **세션이 있는데 Ratchet 복호가 실패했다** (`DecryptFail`). 저장소 · 키 저장소 오류처럼
 *    지나가는 실패는 이 이름이 아니다.
 * 3. **다른 접속에서 한 번 더 실패했다** — 서버는 접속할 때만 다시 보내므로, 30초 넘게 떨어진
 *    두 실패는 서로 다른 접속이다.
 *
 * ## 왜 잃는 것이 없나
 *
 * 세션은 앞으로만 간다 — Ratchet 은 건너뛴 키만 남기고, 상대가 X3DH 를 새로 하면 다른 뿌리의
 * 새 세션이 된다. 이미 더 나중 프레임을 연 세션으로 못 연 옛 프레임은, 그 프레임을 봉인한 옛
 * 세션이 돌아오지 않는 한 나중에도 못 연다(옛 세션은 보관하지 않는다). 남은 틈은 하나다 —
 * 상대가 막 새 세션을 열었는데 그 첫 프레임(`ekPub`)이 다른 줄(1:1)에서 아직 처리 중이고
 * 상대 시계가 거꾸로 갔을 때. 3 이 그것을 막는다: 앞 접속에서 그 첫 프레임이 처리됐으면 다음
 * 접속에서는 열린다. 놓아준 제어 프레임의 내용(그 발신자의 sender key)은 다음 그룹 메시지의
 * UnknownSender 복구(`triggerUnknownGroupRecovery`)가 다시 받아 온다.
 */
const STALE_CONTROL_RELEASE_AFTER = 2;
const STALE_CONTROL_RETRY_GAP_MS = 30_000;
/** 기억하는 영수증 수 상한 — 옛 프레임은 몇 건뿐이다. */
const STALE_CONTROL_TRACK_LIMIT = 256;
const staleControlFailures = new Map<string, { count: number; lastAt: number }>();

/** Ratchet 복호 실패인가 (`crypto/normal/ratchet` 의 `DecryptFail`). */
function isRatchetDecryptFail(err: unknown): boolean {
  return err instanceof Error && err.name === 'DecryptFail';
}

/** 옛 세션 잔재의 실패를 하나 센다. 놓아줄 때가 됐으면 true (기록도 지운다). */
function releaseStaleControlFrame(receiptId: string, now: number): boolean {
  const prev = staleControlFailures.get(receiptId);
  if (prev !== undefined && now - prev.lastAt < STALE_CONTROL_RETRY_GAP_MS) return false;
  const count = (prev?.count ?? 0) + 1;
  if (count >= STALE_CONTROL_RELEASE_AFTER) {
    staleControlFailures.delete(receiptId);
    return true;
  }
  staleControlFailures.set(receiptId, { count, lastAt: now });
  if (staleControlFailures.size > STALE_CONTROL_TRACK_LIMIT) {
    const oldest = staleControlFailures.keys().next().value;
    if (oldest !== undefined) staleControlFailures.delete(oldest);
  }
  return false;
}

/** 테스트 격리 · 로그아웃 시 누적 방지. */
export function resetStaleGroupKAuthorRetryState(): void {
  staleGroupKAuthorRetried.clear();
  staleControlFailures.clear();
  signatureHoldState.clear();
}

function ackDelivery(receiptId: string): void {
  const frame: WsAckFrame = {
    type: 'message_delivery_ack',
    delivery_receipt_id: receiptId,
  };
  void frame; // shape retained for legacy tests that inspect the ack call site.
  normalMessageSocket.ack(receiptId);
}

/**
 * 그룹 구독 · flat delivery 프레임을 · peek 하여 · inner envelope kind 로
 * · 분기 (group / sender-key-dist / other=drop).
 *
 * 1:1 구독과 · 같은 소켓을 공유 · 서로 독립적으로 · 자기 몫만 · ack. 서버는
 * · 중복 ack 를 · rowcount 0 으로 · 무시하므로 · 안전.
 *
 * @returns unsubscribe · 훅 언마운트 · logout 시 · 호출.
 */
export function subscribeNormalGroupMessages(config: NormalGroupWsConfig): () => void {
  normalMessageSocket.connect();
  const off = normalMessageSocket.onDelivery((frame) => {
    const lane = groupInboundLaneOf(frame.conversation_id ?? null);
    if (lane === null) return; // 1:1 프레임 · normal-message-ws 몫.
    // 그룹마다 도착 순서대로 하나씩 (`crypto-state-lock.ts`). Sender Chain 은 건너뛴 키를
    // 보관하지 않아서, 같은 발신자의 두 메시지가 뒤집혀 처리되면 앞 메시지를 영영 못 연다.
    void inInboundLane(lane, async () => {
      // 같은 봉투의 두 번째 사본 — 앞 사본이 이미 열고 ACK 했다 (`wasAcked` 주석).
      if (normalMessageSocket.wasAcked?.(frame.delivery_receipt_id) === true) {
        normalMessageSocket.ack(frame.delivery_receipt_id);
        return;
      }
      await routeDeliveryFrame(config, frame);
    }).catch((err: unknown) => {
      console.warn('[normal-group-ws] routeDeliveryFrame threw:', (err as Error).message);
    });
  });
  return () => {
    off();
  };
}

/**
 * 그룹 프레임이 설 줄 — 그룹마다 하나. 그룹 축이 아니면 null (이 구독이 손대지 않는다).
 *
 * ⚠️ 1:1 프레임(conversation_id 없음)을 **열어 보지 않는다** (2026-10-20). 예전엔 SKDM 인지
 * 알아보려고 1:1 프레임도 1:1 세션으로 복호하고 **세션까지 저장**했다. 같은 프레임을 1:1
 * 구독도 동시에 열기 때문에, 먼저 끝난 쪽이 메시지 키를 써 버려 나머지 쪽이 "이미 쓴
 * 번호" 로 실패하거나, 새 상대의 첫 메시지에서 one-time prekey 를 먼저 꺼내 가 1:1 구독이
 * X3DH 를 못 해 **그 메시지가 영영 안 보였다.** SKDM 과 그룹 마스터 키는 서버가 언제나
 * conversation_id 에 그룹 id 를 싣고(`/groups/{gid}/sender_key_dist` · `master_key_dist`),
 * 그룹 메시지 fan-out 도 그룹 id 를 싣는다 — 그룹 축이 아닌 프레임은 이 구독의 몫이 아니다.
 */
export function groupInboundLaneOf(conversationId: string | null): string | null {
  if (conversationId === null) return null;
  if (!conversationId.startsWith('g_') && !conversationId.startsWith('sg_')) return null;
  return `group:${conversationId}`;
}

/** 보류했던 그룹 프레임 재처리도 원래 그룹 줄에 선다. */
export function groupInboundLane(groupId: string): string {
  return `group:${groupId}`;
}

/**
 * Delivery 프레임 하나를 · unseal → peek → dispatch. 어느 handler 도 · 자기 몫이
 * · 아니면 · silent drop (ack 없음 · 1:1 구독이 · 처리하도록 · 남긴다).
 *
 * 그룹 구독이 · 처리하는 것 = inner.group (그룹 메시지) 또는
 * inner.oneToOne 이고 · plaintext 가 · SenderKeyDistribution 인 · 경우.
 *
 * peek 단계 (unseal + decodeInnerEnvelope) 는 · 1:1 subscription 도 · 동일하게
 * 수행 · 결과 오버헤드는 · 프레임 하나당 · Sealed Sender AEAD 한 번 (수 마이크로초).
 * 성능이 · 이슈가 되면 · shared `NormalDeliveryRouter` 로 · 단일 unseal 로 · 통합.
 */
async function routeDeliveryFrame(
  config: NormalGroupWsConfig,
  frame: {
    delivery_receipt_id: string;
    envelope_base64: string;
    conversation_id?: string | null;
    live_activity_alerted?: boolean;
  },
): Promise<void> {
  const receiptId = frame.delivery_receipt_id;
  // 그룹 축이 아닌 프레임은 열지 않는다 (`groupInboundLaneOf` 주석).
  if (groupInboundLaneOf(frame.conversation_id ?? null) === null) return;

  // Phase D · sg_ 프레임은 **unseal 을 시도하면 안 된다** (2026-08-06 fix).
  //
  // 비밀 그룹 프레임의 겉면은 Sealed Sender wire 가 아니라 ct_double (version
  // 0x02 · 다른 레이아웃) 이다. 아래 unsealSenderViaProvider 는 반드시 throw 하고
  // `catch { return; }` 로 조용히 버려진다. 1:1 구독도 g_/sg_ 접두를 skip 하므로
  // 아무도 이 프레임을 처리하지 않아 **비밀 그룹 수신이 통째로 불통**이었다
  // (복호도 ACK 도 pending 적재도 안 됨 · 서버 큐에서 무한 재푸시).
  //
  // 서버가 relay 한 conversation_id 로 곧바로 그룹 경로에 넘긴다 —
  // processGroupDelivery 가 ct_double unwrap → K_author 조회 → Sealed Sender
  // 순으로 처리한다 (K_author 없으면 pending 큐 + NO-ACK).
  const conversationId = frame.conversation_id ?? null;
  if (conversationId !== null && conversationId.startsWith('sg_')) {
    // ⚠️ sg_ 앞으로 오는 프레임이 전부 ct_double 은 아니다 (2026-08-06 실기기).
    // 마스터키 배포 · SKDM 은 **1:1 Sealed Sender (v1)** 로 봉인된 제어 프레임이고
    // conversation_id 만 sg_ 를 단다. 이 분기가 전부 먹으면 peekAuthorIdFromCtDouble
    // 이 v1 에서 throw → 제어 프레임 전멸 → Bob 은 GKEK 는 받아도 sender key 가
    // 없어 방이 영영 안 열린다. 첫 바이트가 정본: 0x02 만 ct_double 채팅 경로.
    //
    // v1 채팅 메시지 다운그레이드는 뚫리지 않는다 — 아래 일반 peek 경로의
    // inner.group 분기가 processGroupDelivery(group_id=sg_) 로 넘기고, 거기서
    // peekAuthorIdFromCtDouble 이 v1 을 거부한다 (fail-closed 유지).
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(frame.envelope_base64);
    } catch {
      return; // malformed base64 · 1:1 구독도 어차피 실패 · drop.
    }
    if (bytes[0] === CT_DOUBLE_VERSION || isGroupEpochFrame(bytes)) {
      await processGroupDelivery(config, {
        delivery_receipt_id: receiptId,
        envelope_base64: frame.envelope_base64,
        group_id: conversationId,
        ...(frame.live_activity_alerted === true && { live_activity_alerted: true }),
      });
      return;
    }
    // v1 제어 프레임 → 아래 일반 unseal/peek 경로로 계속 (SKDM 설치 등).
  }

  let wire: Uint8Array;
  try {
    wire = base64ToBytes(frame.envelope_base64);
  } catch {
    return; // 1:1 구독이 · 이 프레임을 · 재시도한다.
  }

  let unseal;
  try {
    unseal = await unsealSenderViaProvider(wire, (peerPub) => config.identityProvider.dh(peerPub));
  } catch {
    return;
  }

  let inner;
  try {
    inner = decodeInnerEnvelope(unseal.innerEnvelopeBytes);
  } catch {
    return;
  }

  if (inner.group !== undefined) {
    await processGroupDelivery(config, {
      delivery_receipt_id: receiptId,
      envelope_base64: frame.envelope_base64,
      group_id: inner.group.groupId,
      ...(frame.live_activity_alerted === true && { live_activity_alerted: true }),
    });
    return;
  }

  if (inner.oneToOne !== undefined) {
    // Could be a 1:1 text/media message OR a sender-key distribution. We only
    // know after decrypting the ratchet · that requires the 1:1 session. Rather
    // than duplicate that work here, forward to `processSenderKeyDist`; on
    // failure it will call `onError` which we route to a silent drop (the 1:1
    // subscription will process the same frame independently).
    // Distribution 은 · SenderChain(chainKey+signingPub+groupId+senderId+
    // messageNumber) JSON · 문법으로만 · 성공. 실패는 · 대부분 · 이 프레임이
    // · 일반 1:1 텍스트/미디어인 · 경우 · 완전 silent drop 이 · 정답.
    //
    // ⚠️ 그러나 `conversation_id` 가 **그룹 축**이면 얘기가 다르다. 그 프레임은
    // 1:1 텍스트일 수가 없고(1:1 구독은 g_/sg_ 를 통째로 skip 한다) 오직 제어
    // 프레임 — SKDM 이거나 마스터 키 — 이다. 그런데도 예전엔 여기서 `void err`
    // 로 삼켜져, 초대받은 멤버의 SKDM 설치 실패가 **로그 0줄**로 사라졌다.
    // "안 왔다" 와 "왔는데 실패했다" 가 구분 불가였고, 진단이 서버 DB 조회까지
    // 갔다 (2026-08-16 · 실기기 test 의 미ACK SKDM 2건).
    const isGroupAxis =
      conversationId !== null &&
      (conversationId.startsWith('sg_') || conversationId.startsWith('g_'));
    const silentConfig: NormalGroupWsConfig = {
      ...config,
      onError: (err, rcp) => {
        if (!isGroupAxis) {
          // 진짜 · Sealed Sender / X3DH / Ratchet 에러도 · 여기서 삼켜지지만 ·
          // 그건 · 1:1 구독이 · 동일 프레임에 대해 · onError 로 · 상위 로깅.
          return;
        }
        console.warn(
          `[normal-group-ws] 그룹 제어 프레임 처리 실패 · conversation=${conversationId} · ` +
            `receipt=${rcp ?? 'null'} · ACK 안 함(서버가 재전송한다) ·`,
          err.message,
        );
      },
    };
    await processSenderKeyDist(silentConfig, {
      delivery_receipt_id: receiptId,
      envelope_base64: frame.envelope_base64,
      // 방 축을 함께 넘긴다. 두 가지에 쓰인다:
      //   · SKDM payload 의 groupId 와 대조 (기존 mismatch 검사가 강화된다)
      //   · 복호 실패 시 세션 재수립 요청을 **그룹 축에서만** 쏘기 위한 판별
      //     (평범한 1:1 텍스트는 1:1 구독이 이미 처리했을 수 있어, 그 중복
      //      실패로 리셋을 쏘면 멀쩡한 세션을 무너뜨린다)
      ...(isGroupAxis && conversationId !== null && { group_id: conversationId }),
    });
    return;
  }

  // 어느 payload 도 없음 · 무해하게 drop.
}

// ─── Testing surface ──────────────────────────────────────────────
/** 테스트 · single frame handler entrypoint. */
export async function __processGroupDeliveryForTest(
  config: NormalGroupWsConfig,
  event: WsGroupMessageDeliveryEvent,
): Promise<void> {
  return processGroupDelivery(config, event);
}
export async function __processSenderKeyDistForTest(
  config: NormalGroupWsConfig,
  event: WsGroupSenderKeyDistEvent,
): Promise<void> {
  return processSenderKeyDist(config, event);
}
