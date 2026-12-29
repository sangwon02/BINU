/**
 * Normal 1:1 messages WebSocket handler · Phase 1 M9 B2 (PROTOCOL_SPEC § 8 · § 13.2).
 *
 * 서버 → 클라이언트 push 이벤트 (실 서버 · /messages/subscribe):
 *   `{ delivery_receipt_id, envelope_base64 }`  · type 필드 없음.
 *
 * 서버 · 클라이언트 ack:
 *   `{ delivery_receipt_id }`  · type 필드 없음.
 *
 * 처리 절차 (per delivery):
 *   1. base64 wire → Uint8Array
 *   2. decodeOuterEnvelope → outer
 *   3. Sealed Sender unwrap (recipient priv) → cert.senderId
 *   4. 세션 조회 · 없으면 · InnerEnvelope 의 · ek_pub · one_time_prekey_id 로 · X3DH respond (첫 수신).
 *   5. envelopeCodec.decode → { plaintext, sessionNext }
 *   6. 세션 저장 · 콜백으로 · G1 store 에 · append (plaintext 는 · UTF-8 텍스트 · 후속에서 · media JSON 도).
 *   7. WS ack → 서버 큐 삭제.
 *
 * Fail-closed:
 *   - InvalidWireFormat / SealedSenderInvalid / DecryptFail → onError 호출 · ack 안 함.
 *     (서버는 · 미 ack 프레임을 · 재전송 · 클라이언트는 · 로컬 복호 실패 시 · 세션 손상 alert.)
 *   - Zod 파싱 실패 → 조용히 · drop (서버 이벤트 스키마 진화 대비).
 *
 * 재진입 안전성:
 *   - config 는 · ref 로 잡아 · handler identity 변화가 · 재구독을 · 유발하지 않도록 함 (secret-group-ws 패턴).
 *   - 반환 함수는 · unsubscribe.
 */

import { z } from 'zod';

import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { base64ToBytes, bytesToBase64 } from '@/crypto/normal/prekeys';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { decodeCtDouble, peekCtDoubleHeader, SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import { decodeSenderKeyDistribution } from '@/crypto/normal/sender-keys';
import { decodeInnerEnvelope } from '@/crypto/normal/wire';
import { zeroize } from '@/crypto/normal/primitives';

import type { CtDoublePendingStore } from '@/features/module/option-b/ct-double-pending-store';

import { inInboundLane, withPeerSession } from './crypto-state-lock';
import { popOneTimePrekeyForRespond, respondInboundSession } from './normal-session-bootstrap';
import { isOlderThanOpened, noteFrameOpened, type PeerSessionAxis } from './peer-frame-watermark';

/**
 * 수신 완료 · G1 store 에 · append 될 · 디코드된 · 메시지.
 * (G1 의 · store 는 · 이 shape 을 · 그대로 · 소비 · zustand · SQLCipher · 뒤로 · 저장.)
 */
export interface DecodedNormalMessage {
  /**
   * 이 메시지가 속한 **대화의 저장 축**.
   *
   * - 정상 1:1 · v2 비밀 봉투 → `senderId` (peer 축 · 예전 그대로).
   * - v3 비밀 봉투 → 봉투 헤더가 인증한 **방 id** (`sd_…`). 같은 상대와 방이 둘
   *   있을 수 있으므로 발신자만으로는 어느 방인지 정해지지 않는다.
   *
   * ⚠️ Signal 세션 키(=`senderId`)와 **다른 값**일 수 있다. 세션은 peer 축을
   * 유지한다 (수신 시 세션을 열기 전엔 방을 알 수 없어 나눌 수 없다).
   */
  conversationId: string;
  /** 상대 sender_id (cert 에서 · 봉인 해제 후 · 획득). */
  senderId: string;
  /** 서버 · 발급 · message_id · 16B UUID · hex 표현. */
  messageId: string;
  /** 봉투 · 타임스탬프 · ms epoch. */
  timestamp: number;
  /** 복호된 · plaintext · Uint8Array · UI 는 · UTF-8 텍스트로 · decode. */
  plaintext: Uint8Array;
  /** 서버가 이 봉투를 다이내믹 아일랜드로 알렸나 (`NormalDeliveryFrame.live_activity_alerted`). */
  liveActivityAlerted?: boolean;
  /**
   * Phase 1 M9 · Option B · 서버 · WS 프레임에 · 실린 · roomId · opaque relay.
   * P2-CD Step 9 (2026-08-03) 이후 · 비밀 1:1 은 · 이 필드를 · 사용하지 않는다 ·
   * (서버 방 개념 · 폐기 · pattern `^[rg]_[0-9a-f]{8,62}$` · 위반 방지). 그룹만
   * 이 값을 · 계속 · 사용. 정상 1:1 · 비밀 1:1 · 둘 다 · null.
   */
  serverConversationId: string | null;
  /**
   * P2-CD Step 9 (2026-08-03) · 비밀 1:1 라우팅 축 · 서버 opaque hint.
   * 'secret' · 이면 · SecretSignalMessageStore · 로 라우팅. 그 외 (null · 'text'
   * · 'signal' · 등) · 정상 store. 서버는 · 봉투를 · 열지 않고 · pass-through.
   */
  serverMessageKind: string | null;
  /** PC 비누 — 다른 사람의 PC 가 기기 메시지함으로 보낸 것. 내 PC 로 다시 전달하지 않는다(그 PC 가 직접 보냈다). */
  viaLinkedDevice?: boolean;
}

/**
 * WS `/messages/subscribe` 이벤트 permissive 스키마.
 *
 * 실 서버 (normal_e2ee/messages.py) 는 · 타입 필드 없이 · flat 하게
 *   `{ delivery_receipt_id, envelope_base64 }` 만 · 푸시한다.
 * 전용 `normalMessageSocket` 이 이 flat 프레임을 그대로 넘겨준다. type 필드는
 * 호환을 위해 optional 로 남겨둔다 (테스트 fixture · 그리고 이후 서버가 감싼
 * 프레임을 · 도입할 · 경우 · 대비).
 */
export const wsMessageDeliveryEventSchema = z.object({
  type: z.literal('message_delivery').optional(),
  ts: z.string().optional(),
  delivery_receipt_id: z.string().min(1),
  envelope_base64: z.string().min(1),
  // Phase 1 M9 · Option B · 서버 · MessageQueue.conversation_id · relay.
  // 정상 채팅은 · null/미존재 · 비밀 채팅은 · "r_xxxxxxxx".
  conversation_id: z.string().nullish(),
  // Phase 1 · Envelope 스키마 재설계 (2026-08-02) · Sealed Sender (Phase 8) 자리.
  // sender_hint · UI/디버그 힌트만 · 인증·라우팅 판단에 · 사용 금지. Phase 8 이후
  //   서버가 · 항상 · null · 통일 예정. 지금은 · optional pass-through.
  // kind · 서버 · opaque 라우팅 hint · 'text' | 'signal' | 'author-key' | 'media-ref'.
  //   봉투는 · 여전히 · decode 되지 않음 · 이 필드는 · 힌트일 뿐.
  sender_hint: z.string().nullish(),
  kind: z.string().optional(),
  // 서버가 다이내믹 아일랜드로 알린 봉투 (2026-10-27 · `NormalDeliveryFrame.live_activity_alerted`).
  live_activity_alerted: z.boolean().optional(),
});
export type WsMessageDeliveryEvent = z.infer<typeof wsMessageDeliveryEventSchema>;

/**
 * Bob 자기 · prekey 재료 조회 · 첫 수신 시 · X3DH respond 에 · 필요.
 *
 * ⚠️ M9 refactor: 하드웨어 봉인된 · Bob 자기 identity_priv 는 · 더 이상 · JS 로 · 노출하지
 * 않는다. `respondInboundSession` 이 · `bobIdentityProvider.dh(ek_pub)` 를 · 통해 · DH2 를
 * · 계산 · 결과만 · 32B 로 · 얻는다. 여기서 · 반환하는 재료는 · identity_pub + signed prekey
 * (priv/pub) 뿐. signed prekey priv 는 · 앱이 · JS 에서 · 생성해 · 자체 보관하는 · 값이므로
 * · 계속 · raw 로 유통해도 · Keystore 노출 원칙에 · 저촉되지 않는다.
 */
export interface RespondPrekeyMaterialProvider {
  /**
   * 지금 · X3DH respond 에 · 사용 가능한 · Bob 자기 · signed prekey + identity_pub 반환.
   * (identity_priv 는 · 노출 금지 · `identityProvider.dh` 로 · 대체.)
   * signed prekey priv 는 · 새 사본 · caller 가 · 사용 후 · zeroize.
   */
  loadRespondMaterial(): Promise<{
    bobIdentityPub: Uint8Array;
    bobSignedPrekeyPriv: Uint8Array;
    bobSignedPrekeyPub: Uint8Array;
  }>;
}

/**
 * SignalEnvelopeCodec 생성 · 파라미터.
 * codec 은 · 매 프레임마다 · 새로 만드는 게 · 아니라 · subscribe 시 · 한 번 · 만들어 · 재사용.
 * (identity_provider · recipient_priv 훅 등이 · 매 프레임마다 · 필요.)
 */
export interface NormalMessageWsConfig {
  /** 나 자신의 user_id (senderCert 검증 · outer.recipient_id 검증). */
  currentUserId: string;
  /** 나 자신의 identity provider. */
  identityProvider: IdentityKeyProvider;
  /** 세션 저장소 (loadSession / saveSession). 정상 채팅 · frame · 대상. */
  sessionStore: SessionStore;
  /** 자기 prekey 재고 (첫 수신 시 · one_time_prekey pop). */
  prekeyStore: PrekeyStore;
  /** 첫 수신 시 · signed prekey 재료 조회 (identity_priv 는 · provider.dh 로 · 대체). */
  respondPrekeyMaterial: RespondPrekeyMaterialProvider;
  /**
   * Slice 10 · Option A · § 7 · chain_state · vault 이관.
   * 서버가 · WS 프레임에 · `conversation_id` 를 · 실어보내면 · secret 채팅 대상.
   * 이 · 프레임의 · Signal 세션 · 상태 (chain_state) 는 · vault SessionStore 에 · 저장·조회.
   * 미제공 (null) 이면 · 비밀 채팅 · 라우팅 · 비활성 · 모든 프레임 · 정상 sessionStore 사용
   * (Slice 9 · 이전 · 동작 · 하위호환).
   *
   * PrekeyStore 는 · 정상/비밀 · 공유 유지 (Signal · X3DH · 서버 계약 · 사용자당
   * 프리키 · 하나 · 표준). `respondPrekeyMaterial` · `prekeyStore` · 도 · 같은 값 재사용.
   */
  secretSessionStore?: SessionStore | null;
  /**
   * 상대 identity_pub 조회 훅 (SignalEnvelopeCodec 은 · encode 에 · 쓰나 · decode 에도 · sender cert 재검사에 사용 가능).
   * `normalMessageApi.fetchIdentityPub` 를 · 감싸 · 로컬 캐시 하는 층 (상위에서 제공).
   */
  identityLookup: (userId: string) => Promise<Uint8Array | null>;
  /** ms epoch · now (테스트 결정성 · 프로덕션은 Date.now). */
  now: () => number;
  /**
   * 복호된 메시지를 · G1 store 로 · 넘기는 콜백.
   *
   * Slice 10 · code-review · CRIT #4 · fix: 반환 · 타입 · Promise<void> · 로 · 확장.
   * processDelivery · 는 · 이 · 결과를 · **반드시 · await** 한 · 후 · `ackDelivery` ·
   * 실행. 콜백 · 에서 · throw · 하면 · onError · NO-ACK · 서버 · 재전송 · 유도.
   * 이전 · 동기 · 시그니처 · fire-and-forget · void.catch · store · bind · 경합 시
   * · appendMessage · 실패 · ack · 이미 · 발사 · 서버 · row · 삭제 · 메시지 · 영구
   * · 소실 · 유발.
   */
  onDecodedMessage: (msg: DecodedNormalMessage) => Promise<void> | void;
  /** 처리 실패 (Wire · Sealed Sender · Ratchet · X3DH) · 로깅 · 상위 처리. */
  onError?: (err: Error, receiptId: string | null) => void;

  /**
   * **내 세션이 죽었다**는 확정 신호 (2026-08-16).
   *
   * 내 세션이 없는데 상대가 ek_pub 없는 continuation 봉투를 보냈다 = 상대는 세션이
   * 살아 있다고 믿는다. 이 상태는 스스로 낫지 않는다 — 상대가 재-init 을 해 줘야
   * 하는데, 상대는 자기 봉투가 버려지는 걸 알 방법이 없다. 그래서 여기서 상대에게
   * 알린다(`POST /messages/session_reset/request`). 상대 앱이 자기 세션을 버리면
   * 다음 발송이 X3DH init 을 타고 ek_pub 이 실려 복구된다.
   *
   * 그룹 축의 `sender_key_dist_request` 자가치유와 같은 모양이다. fire-and-forget —
   * 실패해도 다음 프레임에서 같은 판정이 다시 나므로 재시도가 자연히 일어난다.
   */
  onPeerSessionLost?: (peerId: string) => void;
  /**
   * 상대가 새 identity 로 세션을 새로 맺어 왔다 (재설치 · 서버 등록 키와 일치). 그 전에 내가 보낸
   * 메시지는 옛 identity 로 봉인돼 상대가 못 연다 — 다시 보내는 자리다
   * (`resendAfterPeerIdentityRotated`). 기다리지 않는다.
   */
  onPeerIdentityRotated?: (peerId: string) => void;
  /**
   * 그 메시지(같은 메시지 id)가 이미 저장돼 있는가. 그렇다면 **열지 않고** 확인만 한다 — 키를 잃은
   * 상대가 새 세션으로 다시 받은 뒤 남은 옛 세션의 원본은 어떤 세션으로도 못 열어, 열려고 하면
   * 접속할 때마다 실패하며 큐에 7일씩 남는다 (`direct-resend-on-session-reset`).
   */
  isAlreadyStored?: (
    conversationId: string,
    messageId: string,
    secret: boolean,
  ) => Promise<boolean>;

  // ── Phase D · Wire K_author 봉인 (2026-08-05) ─────────────────────────────
  //
  // 비밀 프레임 (isSecretFrame=true) 은 · Alice 가 · Signal Sealed Sender 를 · K_author
  // 로 · 한 번 더 · 봉인 (ct_double). Bob 이 · Sealed Sender · unwrap · 시도 전에 ·
  // 먼저 · K_author · 로 · 겉봉투 · 벗겨야 함. 없으면 · Signal 복호 시도조차 · 안 함
  // (Race window 구조적 폐쇄).
  //
  // 미주입 시 · Phase 1 · 하위 호환 · 기존 · Sealed Sender · 직접 · unwrap · 흐름.

  /**
   * 상대 (author=sender) K_author bytes 조회.
   *
   * 두 번째 인자가 **K_author 축**이다 (`ConversationId`). 봉투 버전이 정한다:
   *   - v3 (방장별 방) → 봉투 헤더의 **방 id**. 양쪽이 같은 값을 쓴다.
   *   - v2 (구버전 상대) → `currentUserId`. 옛 비대칭 축 그대로
   *     (`deriveKAuthorConversationId` — 상대가 작성자면 내 이름).
   *
   * 캐시 miss · null 반환 · handler 는 · 프레임을 · pending 큐에 · 넣고 · NO-ACK · 서버
   * · 재전송 · 기다림.
   */
  getRemoteKAuthorBytes?: (authorId: string, conversationId: string) => Uint8Array | null;
  /**
   * K_author 미도착 시 · ct_double 프레임 · 임시 보관. 도착 후 · dispatcher · drain ·
   * 정상 처리. 없으면 · pending 기능 없이 · NO-ACK · 서버 재전송에만 의존.
   */
  ctDoublePendingStore?: CtDoublePendingStore;
  /**
   * K_author 캐시 miss 시 · **그 자리에서 릴레이 획득을 시작**하는 훅 (2026-08-06 fix).
   *
   * 이게 없으면 새 상대의 첫 비밀 메시지가 영영 안 보인다. pending 큐에 넣고
   * NO-ACK 만 하면 drain 은 `notifyKAuthorArrived` (획득 성공 후) 에서만 일어나는데,
   * 프로덕션에서 획득을 시작하는 곳은 (a) 수신자가 그 상대와의 비밀방을 직접 여는
   * 진입 effect, (b) 작성자 재부착/재시작 때의 restore 스윕뿐이었다. 첫 메시지는
   * 복호 전이라 store 삽입도 알림도 배지도 없어서 **수신자는 대화의 존재 자체를
   * 모르고**, 따라서 방을 열 이유가 없다 — 작성자가 앱을 재시작할 때까지 무기한
   * 지연됐다. Phase D 이전에는 Signal 복호 후 `kauthor_missing_remote` 를 잡아
   * 즉시 릴레이 획득하는 경로가 있었지만, Phase D 이후 그 경로는 ct_double unwrap
   * 성공(=K_author 이미 존재)을 전제로만 도달 가능해 dead code 가 됐다.
   *
   * fire-and-forget. 실패는 서버 재전송 + 방 진입 effect 가 최후 안전망.
   * 중복 호출은 store 의 in-flight coalescing 이 합친다.
   */
  onRemoteKAuthorMissing?: (authorId: string, conversationId: string) => void;
  /**
   * 캐시한 K_author 로 겉봉투가 안 열릴 때 · **그 키를 버리게** 하는 훅.
   *
   * 대부분은 변조가 아니라 **낡은 키**다. 상대가 방을 폭파하면 자기 K_author 를
   * 파기하고 다시 대화를 시작할 때 새로 발급하는데, 내 RAM 에 옛 키가 남아 있으면
   * 새 메시지가 하나도 안 열린다. 그런데 이 경로는 NO-ACK 이라 서버가 계속 재전송
   * 하고, 재전송마다 같은 옛 키로 또 실패한다 — **영원히 복구되지 않는다.**
   * 실기기에서 "폭파한 쪽 화면에는 새 대화가 아예 안 생긴다" 로 나타났다.
   *
   * 옛 키를 버리면 다음 재전송은 "키 없음" 경로를 타고, 그쪽이 이미 릴레이 재획득
   * + pending drain 을 한다. 버리는 것 자체는 안전을 낮추지 않는다 — 검증 없이
   * 무언가를 받아들이는 게 아니라, 못 여는 키를 버리고 정품 키를 다시 받아올 뿐이다.
   */
  onStaleKAuthor?: (authorId: string, conversationId: string) => void;
}

/**
 * 16B UUID bytes → hex 문자열 (message_id 정규화).
 */
function messageIdToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    s += (b < 16 ? '0' : '') + b.toString(16);
  }
  return s;
}

/**
 * 볼트가 아직 안 열려 NO-ACK 로 둔 비밀 1:1 프레임 (2026-10-21 · 실기기).
 *
 * 서버는 **새 소켓이 붙을 때만** 큐를 다시 보낸다(server `_drain_pending`). 앱을 켜면 소켓이
 * 볼트보다 먼저 붙어 비밀 프레임이 여기서 NO-ACK 로 떨어지는데, 볼트가 열리며 구독이 다시
 * 걸려도 **소켓은 그대로**라 서버가 다시 보내지 않았다 — 앱을 다시 켠 직후 받은 비밀 메시지가
 * 다음 재접속(네트워크 변경 · 앱 재시작)까지 안 보였다(아이폰 실측: 서버 큐에 그대로 남음).
 *
 * 그래서 들고 있다가 볼트가 열린 구독(`subscribeNormalMessages`)에서 다시 처리한다. 처리하면
 * 그때 ACK 되고, 서버가 나중에 같은 것을 또 보내도 `wasAcked` 로 걸러진다.
 */
const deferredUntilVault = new Map<string, WsMessageDeliveryEvent>();
const DEFERRED_UNTIL_VAULT_MAX = 500;

/** 볼트를 기다리게 둔다 — 같은 봉투(영수증 id)는 한 번만. 넘치면 서버 재전송(재접속)에 맡긴다. */
export function rememberDeferredUntilVault(event: WsMessageDeliveryEvent): void {
  if (deferredUntilVault.size >= DEFERRED_UNTIL_VAULT_MAX) return;
  deferredUntilVault.set(event.delivery_receipt_id, event);
}

/** 미뤄 둔 것을 전부 꺼낸다(꺼낸 것은 지운다) — 도착 순서 그대로. */
export function drainDeferredUntilVault(): WsMessageDeliveryEvent[] {
  const frames = [...deferredUntilVault.values()];
  deferredUntilVault.clear();
  return frames;
}

/** 테스트 격리. */
export function __resetDeferredUntilVault(): void {
  deferredUntilVault.clear();
}

/**
 * WS 이벤트 dispatch · 실제 배송 처리.
 */
// Phase D · pending drain hook 재사용 위해 · export.
export async function processDelivery(
  config: NormalMessageWsConfig,
  event: WsMessageDeliveryEvent,
): Promise<void> {
  const { delivery_receipt_id: receiptId, envelope_base64: envelopeB64 } = event;
  const serverConversationId =
    event.conversation_id === undefined || event.conversation_id === null
      ? null
      : event.conversation_id;
  // ⚠️ 그룹 프레임은 · **여기서 통째로 skip**. `normal-group-ws` 가 · 같은 소켓에 ·
  // 별도 handler 로 · 구독돼있어 · 그룹 fan-out 봉투를 · 자기 store 로 · 라우팅한다.
  // 이 subscription 이 · 그룹 봉투에 · 손을 대면:
  //   - group inner envelope 를 · 1:1 로 파싱 · `InnerEnvelopeKindMismatch`
  //   - 성공하는 케이스는 · storage key=g_... 로 · **정상 1:1 store 에 저장** · UI 에서
  //     · 상대 정상 1:1 방에 · groupId 문자열이 · 그대로 · 뜸 (2026-08-03 재현).
  // 서버 · MessageSendReq · conversation_id · pattern `^[rg]_[0-9a-f]{8,62}$` · 이므로
  // · 이 · prefix 로 · 확실한 · 분류. 정상 1:1 · conversation_id === null · 비밀 1:1 ·
  // conversation_id === null + kind='secret' · 그룹 · conversation_id = `g_`/`sg_`.
  if (
    serverConversationId !== null &&
    (serverConversationId.startsWith('g_') || serverConversationId.startsWith('sg_'))
  ) {
    return;
  }
  // P2-CD Step 9 (2026-08-03) · 비밀 1:1 라우팅 축 · message_kind 로 이관.
  // 정상 채팅 · null · 비밀 1:1 · 'secret'. 서버는 · opaque · pass-through.
  const serverMessageKind = event.kind === undefined || event.kind === null ? null : event.kind;

  let wire: Uint8Array;
  try {
    wire = base64ToBytes(envelopeB64);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  // 0.5 Phase D · Wire K_author unwrap · 비밀 프레임 전용.
  //
  // Alice 가 · Sealed Sender wire 를 · K_author 로 · 한 번 더 · 봉인 (ct_double).
  // Bob 은 · Sealed Sender · unwrap · 시도 전에 · K_author · 로 · 겉봉투 · 벗겨야 함.
  // K_author · 캐시 miss (Alice 자석 뗌 · BG flush 후) 시 · ct_double · pending 큐에 ·
  // 넣고 · NO-ACK · 반환 → 서버 · 재전송 · K_author 도착 후 · drain · 자동 복구.
  //
  // Race window 구조적 폐쇄 · 이 경로에서 · 평문은 · 앱 RAM 어디에도 · 만들어지지 않음.
  //
  // 판정 축 · isSecretFrame · = · serverMessageKind === 'secret'. 정상 프레임 · 이 로직
  // · 통과 · 기존 · Sealed Sender · 직접 unwrap.
  const isSecretFrameEarly = serverMessageKind === 'secret';
  // Phase D · authorIdFromCtDouble · 하단 Sealed Sender cert.senderId 재검증 시 · 참조.
  let authorIdFromCtDouble: string | null = null;
  /**
   * 봉투가 인증한 방 id (v3) · v2 면 null.
   *
   * ⚠️ AAD 안에 있으므로 GCM 태그가 위조를 잡는다 — 중간에서 방만 바꿔치기해
   * 남의 방으로 떨어뜨릴 수 없다 (ct-double-codec "왜 roomId 도" 참조).
   */
  let roomIdFromCtDouble: string | null = null;
  /**
   * K_author 축. v3 면 방 id · v2 면 예전 그대로 나 자신.
   *
   * 이 값이 상대의 mint 축과 **정확히 같아야** 모듈 NVS 슬롯이 맞는다. v3 를 보낸
   * 상대는 방 id 로 mint 했고, v2 를 보낸 (구버전) 상대는 내 이름으로 mint 했다.
   */
  let remoteKAuthorAxis: string = config.currentUserId;
  if (isSecretFrameEarly && config.getRemoteKAuthorBytes !== undefined) {
    try {
      const header = peekCtDoubleHeader(wire);
      authorIdFromCtDouble = header.authorId;
      roomIdFromCtDouble = header.roomId;
    } catch (err) {
      config.onError?.(err as Error, receiptId);
      return;
    }
    remoteKAuthorAxis = roomIdFromCtDouble ?? config.currentUserId;
    const kAuthorBytes = config.getRemoteKAuthorBytes(authorIdFromCtDouble, remoteKAuthorAxis);
    if (kAuthorBytes === null) {
      // K_author 미도착 · pending 큐에 · 보관 · NO-ACK · 서버 재전송 · K_author 도착 시 ·
      // dispatcher · drain · 정상 처리.
      config.ctDoublePendingStore?.enqueue({
        authorId: authorIdFromCtDouble,
        ctDouble: wire,
        receiptId,
        enqueuedAt: config.now(),
      });
      // 큐에 넣는 것만으로는 아무도 K_author 를 가져오지 않는다 — 여기서 릴레이
      // 획득을 시작해야 새 상대의 첫 메시지가 보인다 (위 필드 주석 참고).
      config.onRemoteKAuthorMissing?.(authorIdFromCtDouble, remoteKAuthorAxis);
      return; // ⚠️ NO ackDelivery · 서버 · 재전송 · K_author 도착 시 · drain.
    }
    const unwrapped = decodeCtDouble(kAuthorBytes, wire);
    if (unwrapped === null) {
      // GCM auth 실패 · fail-closed — 평문은 만들지 않는다. 그다음 처리는 **한 번만**
      // 새 키를 받아 보고, 그래도 안 열리면 포기한다 (아래 상수 주석 참고).
      if (!hasRetriedStaleKAuthor(receiptId)) {
        markStaleKAuthorRetried(receiptId);
        config.onStaleKAuthor?.(authorIdFromCtDouble, remoteKAuthorAxis);
        config.ctDoublePendingStore?.enqueue({
          authorId: authorIdFromCtDouble,
          ctDouble: wire,
          receiptId,
          enqueuedAt: config.now(),
        });
        config.onRemoteKAuthorMissing?.(authorIdFromCtDouble, remoteKAuthorAxis);
        config.onError?.(
          new Error(
            `normal-message-ws: ct_double GCM auth failed · author=${authorIdFromCtDouble} · 낡은 K_author 폐기 후 1회 재획득`,
          ),
          receiptId,
        );
        return;
      }
      // 새 키로도 안 열렸다 = **작성자가 그 키를 폐기했다.** 이 암호문은 영구히
      // 복호 불가다. 여기서 ACK 하지 않으면 서버가 영원히 재전송하고, 그때마다
      // 멀쩡한 현재 키를 버리고 모듈에 재획득을 때린다 (실기기에서 초당 3회
      // 릴레이 왕복 + AEAD counter 어긋나 AUTH_FAIL · 2026-08-06). 죽은 암호문을
      // 붙들고 있는 것보다 놓아주는 게 맞다 — 폭파의 의미가 그것이다.
      clearStaleKAuthorRetry(receiptId);
      config.onError?.(
        new Error(
          `normal-message-ws: ct_double 영구 복호 불가 · author=${authorIdFromCtDouble} · 작성자가 K_author 를 폐기함 · 이 메시지는 버린다`,
        ),
        receiptId,
      );
      ackDelivery(receiptId);
      return;
    }
    // 열렸다 = 이 영수증은 살아 있다. 재시도 표식을 지워 다음 실패가 다시 한 번의
    // 기회를 갖게 한다 (키 회전은 대화 수명 동안 여러 번 일어난다).
    clearStaleKAuthorRetry(receiptId);
    // unwrap 성공 · wire 를 · 내부 Sealed Sender bytes 로 · 교체 · 이후 흐름 unchanged.
    wire = unwrapped.inner;
  }

  // 1. Sealed Sender unwrap · Bob (=우리) identityProvider.dh 로 · outer 열기.
  //    priv 은 · Keystore/Keychain 안에서만 · 사용된다.
  let unseal;
  try {
    unseal = await unsealSenderViaProvider(wire, (peerPub) => config.identityProvider.dh(peerPub));
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return;
  }

  const senderId = unseal.cert.senderId;
  if (senderId === config.currentUserId) {
    // 자기가 · 자기에게 · 보낸 · 프레임 (예: · 다중 디바이스) · Phase 2 스코프 · drop.
    ackDelivery(receiptId);
    return;
  }
  // Phase D · defense-in-depth · ct_double.authorId 와 Sealed Sender cert.senderId 일치 검증.
  // ct_double 헤더 · authorId · 는 · 평문 라우팅 정보 · K_author 소유자를 · 서버가 · 알아야
  // 라우팅 가능. 이 · authorId · 가 · Sealed Sender cert 의 · 실제 sender 와 · 다르면 ·
  // 발신자 사칭 시나리오 (K_author 없이 · 라우팅 헤더만 바꿔치기) · fail-closed · NO-ACK.
  if (isSecretFrameEarly && senderId !== authorIdFromCtDouble) {
    config.onError?.(
      new Error(
        `normal-message-ws: authorId mismatch · ct_double header=${authorIdFromCtDouble} vs Sealed Sender cert=${senderId} · possible spoofing`,
      ),
      receiptId,
    );
    return;
  }
  // Signal 세션 축은 **언제나 peer(=sender_id)** 다 — 방을 나눠도 세션은 공유한다.
  // 수신 시 세션을 열기 전엔 어느 방인지 알 수 없고(닭-달걀), Double Ratchet 은
  // 공유해도 순서가 꼬이지 않는다. 이 값은 loadSession/saveSession/codec.decode 에만
  // 쓴다.
  const conversationId = senderId;

  /**
   * 로컬 저장 축 — 방장별 방 분리로 세션 축과 갈라졌다.
   *
   * v3 봉투는 방 id 를 인증해 싣고 오므로 그 방으로 떨어진다. v2 봉투(구버전 상대)는
   * 방 정보가 없어 예전처럼 발신자 축으로 떨어진다 — **하위 호환의 전부가 이 한 줄**
   * 이다. 정상 프레임도 발신자 축 그대로다.
   */
  const storageConversationId = roomIdFromCtDouble ?? senderId;

  // Slice 10 · Option A · § 7 · chain_state · vault 이관.
  // 라우팅 · 3 · 상태 · 명확화:
  //   1. 정상 · 프레임 (isSecretFrame=false) → 정상 sessionStore
  //   2. 비밀 · 프레임 (isSecretFrame=true) + vault 준비 → vault sessionStore
  //   3. 비밀 · 프레임 + vault 미준비 → **에러 · NO-ACK** · 서버 · 재전송 · 유도.
  //      Slice 10 · code-review · CRIT #1 · fix: 이전 · fallback → 정상 store · 은
  //      Ratchet · 상태를 · 잘못된 · store 로 · 이관 · 세션 · 영구 · 분열 · 유발.
  //      대신 · vault · 오픈 · 후 · 재드레인 · 대기 (서버 · 큐 · TTL · 48h · 여유).
  //
  // P2-CD Step 9 (2026-08-03) · 판정 축 · serverConversationId · → · serverMessageKind.
  // 서버 · MessageSendReq.conversation_id · pattern `^[rg]_[0-9a-f]{8,62}$` · 이 · peer
  // username · 을 · 거부 · 그래서 · 비밀 1:1 · 은 · conversation_id · 대신 · kind='secret'
  // 로 · relay. 그룹은 · conversation_id 유지 (여전히 · r_/g_ · pattern · 통과).
  const isSecretFrame = serverMessageKind === 'secret';
  if (isSecretFrame && config.secretSessionStore == null) {
    rememberDeferredUntilVault(event);
    config.onError?.(
      new Error(
        'normal-message-ws: secret frame arrived but vault SessionStore not ready · NO-ACK · awaiting vault open',
      ),
      receiptId,
    );
    return; // ⚠️ NO ackDelivery · 서버 · 재전송 · vault · 오픈 시점에 · 처리.
  }
  const sessionStore = isSecretFrame
    ? (config.secretSessionStore as SessionStore)
    : config.sessionStore;

  const timestamp =
    typeof unseal.timestamp === 'number' ? unseal.timestamp : Number(unseal.timestamp);
  const deliver = async (plaintext: Uint8Array): Promise<void> => {
    await config.onDecodedMessage({
      conversationId: storageConversationId,
      senderId,
      messageId: messageIdToHex(unseal.messageId),
      timestamp,
      plaintext,
      serverConversationId,
      serverMessageKind,
      ...(event.live_activity_alerted === true && { liveActivityAlerted: true }),
    });
  };

  // 이미 저장된 메시지가 다시 왔다(키를 잃은 상대에게 다시 보낸 뒤의 옛 원본 · 발신자 재시도) —
  // 열지 않고 확인만 한다. 세션을 건드리지 않으므로 다음 메시지에 영향이 없다.
  if (
    (await config
      .isAlreadyStored?.(storageConversationId, messageIdToHex(unseal.messageId), isSecretFrame)
      .catch(() => false)) === true
  ) {
    console.log(
      `[normal-message-ws] 이미 있는 메시지 · 열지 않고 확인 · conv=${storageConversationId} · receipt=${receiptId}`,
    );
    ackDelivery(receiptId);
    return;
  }

  // 2~5 · 세션을 읽고 → 열고 → 저장하는 구간은 **이 상대와의 세션 하나씩만** 돈다
  // (`crypto-state-lock.ts`). 보내기(`use-normal-conversation`)도 같은 열쇠를 쓴다 —
  // 겹치면 한쪽 저장이 다른 쪽을 덮어 카운터가 뒤로 돌아간다.
  const outcome = await withPeerSession(sessionStore, conversationId, () =>
    openWithSession({
      config,
      sessionStore,
      conversationId,
      receiptId,
      unseal,
      senderId,
      isSecretFrame,
      deliver,
    }),
  );
  if (outcome === null) return;
  const { plaintext, delivered } = outcome;

  // 5.a. Distribution frame? Signal E2EE delivery 는 · 1:1 · 그룹 메시지 ·
  // Sender Key 배포 모두 · 같은 소켓 · 같은 1:1 세션 shape 으로 흐른다. 이
  // 프레임의 · plaintext 가 · SenderKeyDistribution JSON 이면 · 그룹 구독이
  // · 이미 · install 했을 것이므로 · 1:1 store 에 · 텍스트로 · 삽입하지 않는다.
  // ACK 는 · 그래도 · 우리가 · 세션은 · 소비했으므로 · 여기서 수행 (동일 receipt
  // 를 · 그룹 구독이 · 다시 ack 해도 · 서버 rowcount 0 · 무해).
  if (isSenderKeyDistribution(plaintext)) {
    zeroize(plaintext);
    ackDelivery(receiptId);
    return;
  }

  if (!delivered) {
    // Slice 10 · code-review · CRIT #4 · fix: onDecodedMessage · 결과 · **반드시 · await** 후 · ack.
    // 상위 · 콜백이 · store.appendMessage · 를 · 실패 · throw 하면 · onError · NO-ACK · 서버 재전송.
    try {
      await deliver(plaintext);
    } catch (err) {
      config.onError?.(err as Error, receiptId);
      return; // NO-ACK · 서버 · 재전송 · 다음 · 시도.
    }
  }

  ackDelivery(receiptId);
}

function isSenderKeyDistribution(plaintext: Uint8Array): boolean {
  try {
    decodeSenderKeyDistribution(plaintext);
    return true;
  } catch {
    return false; // 정상 · 텍스트/미디어 · plaintext.
  }
}

/**
 * 세션 구간 — 읽기 · (필요하면) X3DH respond · 복호 · 저장.
 *
 * @returns 실패면 null (사유는 onError 로 이미 보고 · NO-ACK). 성공이면 평문과, 그 평문을
 *          이미 저장소에 넘겼는지(`delivered`).
 *
 * ⚠️ **저장 순서** (2026-10-20). 이미 세워진 세션 위의 정상 메시지는 메시지를 먼저
 * 저장하고 그다음 세션을 저장한다. 예전에는 세션을 먼저 저장해서, 메시지 저장이 실패하면
 * (앱을 막 켜서 저장소가 아직 안 열렸을 때 등) 그 메시지 키가 이미 소비된 뒤라 서버가
 * 다시 보내도 영영 못 열었다. 메시지 저장은 같은 id 로 덮어쓰므로 두 번 들어가도 무해하다.
 *
 * 순서를 바꾸지 않는 두 경우:
 *   - 비밀 프레임 — 저장 단계가 K_author 를 기다리며 수십 초 걸릴 수 있어 세션 구간을 그만큼
 *     잡고 있게 된다 (그동안 이 상대에게 보내기가 막힌다).
 *   - X3DH respond 프레임 — one-time prekey 를 이미 꺼내 썼으므로 세션을 버리면 다시 열 수
 *     없다. 저장하고 넘어간다.
 */
async function openWithSession(input: {
  config: NormalMessageWsConfig;
  sessionStore: SessionStore;
  conversationId: string;
  receiptId: string;
  unseal: Awaited<ReturnType<typeof unsealSenderViaProvider>>;
  senderId: string;
  isSecretFrame: boolean;
  deliver: (plaintext: Uint8Array) => Promise<void>;
}): Promise<{ plaintext: Uint8Array; delivered: boolean } | null> {
  const {
    config,
    sessionStore,
    conversationId,
    receiptId,
    unseal,
    senderId,
    isSecretFrame,
    deliver,
  } = input;

  // 2. 세션 · loadSession(conversationId).
  let session = await sessionStore.loadSession(conversationId);
  const axis: PeerSessionAxis = isSecretFrame ? 'secret' : 'normal';
  const sentAt = typeof unseal.timestamp === 'number' ? unseal.timestamp : Number(unseal.timestamp);

  // 3. 세션 없으면 · 또는 · 상대가 · 새로 · X3DH · init · 한 · 첫봉투 (inner.ekPub 존재) ·
  //    → · X3DH · respond · 강제 재-init.
  //
  //    ⚠️ 왜 · ekPub · 감지 · 시 · 재-init 이 · 필수인가:
  //    Alice · pm clear · reinstall · 등 · 사유로 · 로컬 · 세션 · 소실 · 후 · 다시 ·
  //    peer · 로 · 보낼 때 · session 이 · null · X3DH · init · 새 · SK · 새 · 봉투는 ·
  //    inner.ekPub · 를 · 포함. Bob 이 · 옛 · 세션 · (이전 · X3DH 로부터 · 저장된 것) ·
  //    을 · 그대로 · 쓰면 · SK · 달라 · AEAD · fail. Bob 도 · 같이 · 재-init · 해야 ·
  //    Alice · 와 · 동일 · SK · 로 · 정합.
  const inner = decodeInnerEnvelope(unseal.innerEnvelopeBytes);
  const incomingEkPub =
    inner.oneToOne?.ekPub !== undefined && inner.oneToOne.ekPub.length > 0
      ? inner.oneToOne.ekPub
      : null;
  const shouldRespondFresh = session === null || incomingEkPub !== null;

  // 3.5. 신원 연속성 검증 — **기존 세션을 덮어쓰기 전에** 같은 사람인지 확인한다
  //      (2026-08-06 감사 fix · Sealed Sender 사칭 방어).
  //
  // Sealed Sender cert 는 자기 서명(self-signed)이라 `cert.senderId` 자체는 아무나
  // 주장할 수 있다. 그 상태에서 ekPub 을 실어 보내면 위 분기가 **무조건 세션을
  // 교체**하므로, 아무 계정이나 "나는 alice 다" 라고 적은 첫 봉투 하나로
  //   (1) Bob 화면에 Alice 발 메시지를 띄우고
  //   (2) Bob 의 진짜 Alice 세션을 파괴해 이후 진짜 Alice 메시지를 영구 복호 실패
  // 시킬 수 있었다.
  //
  // 방어의 핵심은 "세션 교체를 아무나 못 하게" 다. 기존 세션의 AD 앞 32B 가 바로
  // 그 세션을 만든 상대의 identity_pub 이므로 (computeAssociatedData =
  // sender_pub || bob_pub · normal-session-bootstrap.ts), **네트워크 없이 로컬
  // 비교만으로** 같은 주체인지 판정할 수 있다. 대부분의 트래픽은 여기서 끝난다.
  //
  // 키가 실제로 달라진 경우만 서버에 물어본다 — 상대가 앱을 재설치해 identity 를
  // 새로 만든 정상 회전과, 사칭을 구분하는 유일한 근거가 서버 등록 pub 이기
  // 때문이다. 조회 실패(네트워크 등)는 fail-closed 로 거부한다: 이 경로는 이미
  // "기존 세션과 다른 키가 세션을 갈아치우려는" 예외 상황이라, 확인 못 하면
  // 넘기지 않는 편이 맞다. 그 프레임만 NO-ACK 되고 서버가 재전송한다.
  if (session !== null && incomingEkPub !== null) {
    const knownSenderPub = session.associatedData.slice(0, 32);
    const certPub = unseal.cert.senderIdentityPub;
    const sameIdentity =
      certPub.length === knownSenderPub.length && certPub.every((b, i) => b === knownSenderPub[i]);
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
            `normal-message-ws: identity mismatch · sender=${senderId} · 기존 세션과 다른 키가 ` +
              `세션 재수립을 시도했고 서버 등록 키와도 일치하지 않는다 (사칭 또는 확인 불가) · 거부`,
          ),
          receiptId,
        );
        return null; // ⚠️ NO ackDelivery · 기존 세션은 그대로 살아 있다.
      }
      // 서버 등록 키와 일치 → 상대가 identity 를 정상 회전했다 (재설치 등).
      // 세션 교체를 허용한다. 사용자에게 안전번호 변경을 알리는 UX 는 후속 과제.
      // 그 사이 내가 옛 identity 로 봉인해 보낸 메시지는 상대가 못 연다 — 다시 보낸다
      // (지금 잡은 세션 구간이 풀린 뒤 새 세션으로 나간다).
      config.onPeerIdentityRotated?.(senderId);
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[normal-message-ws] identity rotated · sender=${senderId} · 서버 등록 키와 일치 · 세션 재수립 허용`,
        );
      }
    }
  }

  if (shouldRespondFresh) {
    try {
      if (inner.oneToOne === undefined) {
        throw new Error('normal-message-ws: first receive · inner envelope has no one_to_one');
      }
      if (incomingEkPub === null) {
        // session === null · 인데 · ek_pub · 없으면 · 상대가 · 재-init · 없이 · continuation
        // · 보냄 · 자기 · 세션 · 소실 · 케이스 · 상대가 · 알아채고 · reset · 해줘야 함.
        //
        // 그 "알아채는" 경로를 2026-08-16 에 만들었다 — 예전엔 없어서 이 상태가
        // 영구 단방향 불통이었다. 상대에게 세션 재수립을 요청한다(fire-and-forget).
        //
        // ⚠️ 단, **옛 세션의 잔재**면 요청하지 않는다 (2026-10-21 · `peer-frame-watermark`).
        // 이미 이 상대의 더 나중 프레임을 열었다면 그 프레임은 리셋 전에 봉인된 것이라 어떤
        // 세션으로도 못 연다 — 여기서 또 리셋하면 지금 돌고 있는 세션과 그 위로 오는 중인
        // 메시지까지 같이 죽는다.
        if (await isOlderThanOpened(config.currentUserId, axis, senderId, sentAt)) {
          console.warn(
            `[normal-message-ws] 옛 세션의 잔재 프레임 · 세션 리셋 안 함 · peer=${senderId} · receipt=${receiptId}`,
          );
        } else {
          config.onPeerSessionLost?.(senderId);
        }
        throw new Error(
          'normal-message-ws: first receive · one_to_one.ek_pub required for X3DH respond',
        );
      }
      const usedOtpId =
        inner.oneToOne.oneTimePrekeyId !== undefined ? inner.oneToOne.oneTimePrekeyId : null;

      const material = await config.respondPrekeyMaterial.loadRespondMaterial();
      let bobOtpPriv: Uint8Array | null = null;
      try {
        bobOtpPriv = await popOneTimePrekeyForRespond(config.prekeyStore, usedOtpId);
        // Alice 가 · DH4 없이 · 보냈으면 · popOneTimePrekeyForRespond 는 · null (id null),
        // Alice 가 · id 를 · 실었지만 · 서버가 · 이미 · 소진했다면 · null · fail-closed.
        if (usedOtpId !== null && bobOtpPriv === null) {
          throw new Error(
            `normal-message-ws: one_time_prekey id=${usedOtpId} not found in store (consumed?)`,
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
        session = respondResult.session; // 옛 · 세션 · 있었으면 · 덮어씀 · saveSession · 아래.
      } finally {
        // 재료 priv · zeroize (사본이므로 · 원본에 영향 없음).
        material.bobSignedPrekeyPriv.fill(0);
        if (bobOtpPriv !== null) {
          zeroize(bobOtpPriv);
        }
      }
    } catch (err) {
      config.onError?.(err as Error, receiptId);
      return null;
    }
  }

  // 4. envelopeCodec.decode · session non-null.
  //    · Keystore-safe · identityProvider.dh 로 · outer 를 열고, ratchet 은 · session 소비.
  const codec = new SignalEnvelopeCodec({
    identityProvider: config.identityProvider,
    senderId: config.currentUserId,
    recipientLookup: config.identityLookup,
    now: config.now,
  });

  if (session === null) {
    // 방어 · shouldRespondFresh · 브랜치 · 통과 후 · 반드시 · non-null · 이지만 · TS
    // 좁히기 · 위해 · guard.
    config.onError?.(
      new Error('normal-message-ws: session unexpectedly null after respond'),
      receiptId,
    );
    return null;
  }
  let decoded;
  try {
    // 바깥 봉투는 위(1단계)에서 이미 열었다 — 같은 바이트를 다시 열지 않는다
    // (신원키 DH 한 번 · Android StrongBox 왕복을 메시지마다 아낀다).
    decoded = await codec.decodeUnsealed(conversationId, unseal, session);
  } catch (err) {
    // 이미 쓴 메시지 번호 — 같은 메시지를 이미 열었거나(보내다 죽은 메시지의 자동 재전송이
    // 먼저 열림 · 재접속 재전송) 그 번호의 키가 이미 없어 **영영 못 연다**. NO-ACK 로 두면
    // 서버가 접속할 때마다 다시 보내 같은 실패를 7일 동안 반복했다(실기기 2026-10-21).
    // 확인하고 버린다 — 세션은 건드리지 않는다(아래 저장 단계를 타지 않는다).
    if (err instanceof Error && /already consumed/.test(err.message)) {
      console.warn(`[normal-message-ws] 이미 연 메시지 번호 · 확인 후 버림 · receipt=${receiptId}`);
      ackDelivery(receiptId);
      return null;
    }
    config.onError?.(err as Error, receiptId);
    return null;
  }

  // 메시지 먼저 저장 (위 "저장 순서" 참고). 실패하면 세션을 건드리지 않고 NO-ACK — 서버가
  // 다시 보내면 같은 세션으로 다시 연다.
  let delivered = false;
  if (!isSecretFrame && !shouldRespondFresh && !isSenderKeyDistribution(decoded.plaintext)) {
    try {
      await deliver(decoded.plaintext);
    } catch (err) {
      config.onError?.(err as Error, receiptId);
      return null;
    }
    delivered = true;
  }

  // 5. 세션 저장.
  //    Slice 10 · 위 · 라우팅에서 · 선택된 · sessionStore · 로 · 저장 (일관성).
  try {
    await sessionStore.saveSession(conversationId, decoded.sessionNext);
  } catch (err) {
    config.onError?.(err as Error, receiptId);
    return null;
  }
  noteFrameOpened(config.currentUserId, axis, senderId, sentAt);
  return { plaintext: decoded.plaintext, delivered };
}

/**
 * 서버로 · flat ack 발송 (`{delivery_receipt_id}`). 오프라인이면 소켓 내부에
 * 큐잉되어 다음 open 시 flush · 서버 rowcount 0 은 무해.
 */
/**
 * 낡은 K_author 재획득을 이미 한 번 시도한 영수증.
 *
 * 이 표식이 없으면 무한 루프가 된다: 죽은 암호문(작성자가 키를 폐기한 뒤에도
 * 서버 큐에 남아 있던 프레임)이 재전송될 때마다 **멀쩡한 현재 키를 버리고**
 * 모듈에 재획득을 때리고, 새 키로도 안 열리니 또 버리고 또 때린다. 실기기에서
 * 초당 3회 릴레이 왕복이 돌면서 모듈 AEAD counter 가 어긋나 AUTH_FAIL 이 났고,
 * 그 사이 상대의 정상 요청까지 timeout 으로 밀렸다 (2026-08-06).
 *
 * 영수증 단위라 메시지 하나당 기회가 정확히 한 번이다. 성공하면 지워지므로
 * 대화 수명 동안 키가 여러 번 돌아도 매번 한 번씩 기회가 있다.
 */
const staleKAuthorRetried = new Set<string>();

function hasRetriedStaleKAuthor(receiptId: string): boolean {
  return staleKAuthorRetried.has(receiptId);
}

function markStaleKAuthorRetried(receiptId: string): void {
  staleKAuthorRetried.add(receiptId);
}

function clearStaleKAuthorRetry(receiptId: string): void {
  staleKAuthorRetried.delete(receiptId);
}

/** 테스트 격리 · 로그아웃 시 누적 방지. */
export function resetStaleKAuthorRetryState(): void {
  staleKAuthorRetried.clear();
}

function ackDelivery(receiptId: string): void {
  normalMessageSocket.ack(receiptId);
}

/**
 * 1:1 프레임이 설 줄. 정상 1:1 은 한 줄, 비밀 1:1 은 작성자마다 한 줄이다.
 *
 * 비밀 1:1 을 나누는 이유: 저장 단계가 그 작성자의 K_author 를 기다리며 수십 초 걸릴 수
 * 있다(`normal-message-subscription` 의 재획득 backoff). 한 줄이면 그동안 다른 사람
 * 메시지까지 멈춘다. 작성자는 ct_double 겉면 헤더에 평문으로 있어 열지 않고도 안다.
 *
 * @returns null 이면 이 구독이 처리하지 않는 프레임 (그룹 축).
 */
export function inboundLaneOf(event: WsMessageDeliveryEvent): string | null {
  const cid = event.conversation_id ?? null;
  if (cid !== null && (cid.startsWith('g_') || cid.startsWith('sg_'))) return null;
  if (event.kind !== 'secret') return '1to1:normal';
  try {
    return secretInboundLane(peekCtDoubleHeader(base64ToBytes(event.envelope_base64)).authorId);
  } catch {
    return secretInboundLane(''); // 깨진 봉투 · processDelivery 가 onError 로 보고한다.
  }
}

/** 비밀 1:1 작성자 한 명의 줄 — K_author 도착 후 재처리도 같은 줄에 선다. */
export function secretInboundLane(authorId: string): string {
  return `1to1:secret:${authorId}`;
}

/**
 * `subscribeNormalMessages` · 전용 `/messages/subscribe` 소켓 구독 등록.
 *
 * @returns unsubscribe · 훅 언마운트 · logout 시 · 호출.
 */
export function subscribeNormalMessages(config: NormalMessageWsConfig): () => void {
  console.log('[normal-msg-sub] subscribing · userId:', config.currentUserId);
  normalMessageSocket.connect();
  const off = normalMessageSocket.onDelivery((frame) => {
    // 개발 빌드에서만 · 봉투 본문은 찍지 않는다 — 예전엔 프레임마다 봉투 전체(인라인 미디어는
    // 수 MB)를 JSON 으로 바꿔 릴리스에서도 로그로 보냈다. 안드로이드는 로그가 곧바로 logcat 으로
    // 나가 메시지가 몰릴 때 그만큼 느려졌다.
    if (__DEV__) {
      console.log(
        `[normal-msg-sub] frame received · receipt=${String(frame.delivery_receipt_id ?? 'null')} · kind=${String(frame.kind ?? '')}`,
      );
    }
    const parsed = wsMessageDeliveryEventSchema.safeParse(frame);
    if (!parsed.success) {
      console.warn('[normal-msg-sub] frame parse failed:', parsed.error.message);
      return;
    }
    const lane = inboundLaneOf(parsed.data);
    if (lane === null) return; // 그룹 프레임 · normal-group-ws 몫.
    // 도착 순서대로 하나씩 (`crypto-state-lock.ts`). 예전엔 프레임마다 따로 띄워서, 새
    // 상대가 연달아 보낸 첫 메시지와 두 번째가 순서가 뒤집혀 처리되면 두 번째가 "세션
    // 없음" 으로 실패하고 상대 세션 리셋까지 불렀다.
    void inInboundLane(lane, async () => {
      // 같은 봉투의 두 번째 사본 — 앞 사본이 이미 열고 ACK 했다 (`wasAcked` 주석).
      if (normalMessageSocket.wasAcked?.(parsed.data.delivery_receipt_id) === true) {
        normalMessageSocket.ack(parsed.data.delivery_receipt_id);
        return;
      }
      await processDelivery(config, parsed.data);
    }).catch((err) => {
      console.warn('[normal-msg-sub] processDelivery threw:', (err as Error).message);
    });
  });
  // 볼트가 열린 구독이면, 볼트를 기다리며 미뤄 둔 비밀 프레임을 지금 처리한다(`deferredUntilVault`).
  if (config.secretSessionStore != null && deferredUntilVault.size > 0) {
    const frames = drainDeferredUntilVault();
    console.warn(`[normal-msg-sub] 볼트 대기 프레임 재처리 · ${frames.length}건`);
    for (const event of frames) {
      const lane = inboundLaneOf(event);
      if (lane === null) continue;
      void inInboundLane(lane, async () => {
        if (normalMessageSocket.wasAcked?.(event.delivery_receipt_id) === true) return;
        await processDelivery(config, event);
      }).catch((err) => {
        console.warn('[normal-msg-sub] deferred processDelivery threw:', (err as Error).message);
      });
    }
  }
  return () => {
    console.log('[normal-msg-sub] unsubscribing · userId:', config.currentUserId);
    off();
  };
}

// ─── Testing surface ──────────────────────────────────────────────
/**
 * 테스트 전용 · `processDelivery` 를 · 프레임 하나 단위로 · 실행하는 helper.
 * subscription lifecycle 없이 · 순수 · handler 동작을 · 검증.
 */
export async function __processDeliveryForTest(
  config: NormalMessageWsConfig,
  event: WsMessageDeliveryEvent,
): Promise<void> {
  return processDelivery(config, event);
}

/** 테스트 · outbound wire → base64 encode helper (fixture 생성). */
export function encodeWireForFixture(wire: Uint8Array): string {
  return bytesToBase64(wire);
}
