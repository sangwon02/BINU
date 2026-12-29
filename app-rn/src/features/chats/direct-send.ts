/**
 * 1:1 메시지 한 통을 봉인해 보낸다 — 세션이 없으면 X3DH 로 새로 맺는다.
 *
 * `use-normal-conversation` 의 발신 경로에서 떼어 냈다 (2026-10-21). 화면 밖(키를 잃은 상대에게
 * 최근 메시지를 다시 보내기 · `direct-resend-on-session-reset`)에서도 **같은 줄 · 같은 열쇠 ·
 * 같은 봉인**으로 보내야 해서다. 상태 표시(보냄 · 실패)는 부르는 쪽이 한다.
 */

import { encodeCtDouble, SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { SessionStore } from '@/crypto/normal/session-store';

import { inSendLane, withPeerSession } from './crypto-state-lock';
import { PEER_KEYS_MISSING_SEND_ERROR } from './in-flight-sends';
import { encodeFirstEnvelope, initiateOutboundSession } from './normal-session-bootstrap';
import {
  fetchPrekeyBundle,
  sendMessage as apiSendMessage,
  type OutboundEnvelope,
} from './normal-message-api';
import { isSecretDirectRoomId } from './secret-direct-room-id';

export interface DirectSendDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  identityLookup: (userId: string) => Promise<Uint8Array | null>;
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  recipientPrivProvider?: () => Promise<Uint8Array>;
  getDeliveryToken?: (peerId: string) => Uint8Array | null;
  /** 비밀 1:1 이면 내 K_author (겉봉투). */
  getMyKAuthorBytes?: (conversationId: string) => Uint8Array | null;
  /** 비밀 1:1 이면 방 id — K_author 축 · `kind='secret'` 라우팅. */
  secretConversationId?: string;
  /**
   * 상대가 identity 를 갈아 옛 세션을 버렸을 때 (발송이 끝난 뒤 · 실패해도). 옛 identity 로 봉인한
   * 최근 메시지를 다시 보내는 자리다 (`resendAfterPeerIdentityRotated`).
   */
  onPeerIdentityRotated?: (peerUserId: string) => void;
}

/**
 * 이 세션이 **지금의 상대 identity** 로 맺어진 것인가.
 *
 * AD 는 X3DH 때 확정되는 64B 로 `개시자 pub || 응답자 pub` 이다. 그런데 내가 개시자면
 * 상대 pub 이 뒤 32B 고, 내가 응답자면 앞 32B 다 — **역할에 따라 자리가 바뀐다.**
 * 그래서 자리를 고정해 보지 않고 두 반쪽 중 하나와 맞는지로 판정한다.
 *
 * 길이가 예상과 다르면 **통과시킨다**(fail-open). 여기서 막아 봐야 멀쩡한 세션을
 * 버리게 될 뿐이고, 세션 버리기는 되돌릴 수 없다.
 */
export function sessionMatchesPeerIdentity(
  session: { associatedData: Uint8Array },
  peerIdentityPub: Uint8Array,
): boolean {
  const ad = session.associatedData;
  if (ad.length !== 64 || peerIdentityPub.length !== 32) return true;
  return (
    bytesEqual(ad.subarray(0, 32), peerIdentityPub) ||
    bytesEqual(ad.subarray(32, 64), peerIdentityPub)
  );
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function sealAndSendDirect(
  d: DirectSendDeps,
  peerUserId: string,
  plaintext: Uint8Array,
  opts: {
    externalMessageId?: Uint8Array;
    sendTs: number;
    /** 원격 알림 없이 (메시지 수정본 · `OutboundEnvelope.silent`). */
    silent?: boolean;
  },
): Promise<void> {
  const { externalMessageId, sendTs, silent } = opts;
  let peerIdentityRotated = false;
  await inSendLane(`1to1:${peerUserId}`, async () => {
    const toSend = await withPeerSession(d.sessionStore, peerUserId, async () => {
      // 1. 세션 조회. 세션 key 는 · **peerUserId** · receiver 도 · sender_id 로 · load 하므로
      //    양쪽 · 동일 · key 로 · Ratchet 세션 · 참조 · 정합.
      let session = await d.sessionStore.loadSession(peerUserId);
      // 다른 설치본이 쓰인 뒤라 상대는 이 세션을 이미 버렸을 수 있다 — 새로 맺는다.
      if (session?.reinitOnNextSend === true) session = null;

      // 1-a. **상대가 identity 를 갈았으면 세션을 버린다** (2026-08-16).
      //
      // 예전엔 로컬 세션이 있으면 상대 identity 를 다시 보지 않았다. 그런데 상대가
      // 재설치·로그아웃·크립토 재부팅을 하면 새 identity_pub 을 등록하고 자기 세션은
      // 사라진다. 그 상태에서 내가 옛 세션으로 계속 보내면 봉투에 ek_pub 이 안 실리고,
      // 상대는 세션이 없어 X3DH respond 를 못 해 **전부 버린다**
      // (`one_to_one.ek_pub required for X3DH respond`). 겉봉투(Sealed Sender)는 새
      // pub 으로 봉인돼 열리기 때문에 에러가 그 층이 아니라 X3DH 층에서 나고, 상대
      // 화면에는 아무것도 안 뜬다. 상대가 알려 줄 방법도 없어 영구 단방향 불통이 된다.
      //
      // 여기서 한 번 비교하면 그 루프가 끊긴다 — 발송 경로는 어차피 매번
      // `identityLookup` 을 하므로 추가 왕복이 없다.
      if (session !== null) {
        const currentPeerPub = await d.identityLookup(peerUserId).catch(() => null);
        if (currentPeerPub !== null && !sessionMatchesPeerIdentity(session, currentPeerPub)) {
          await d.sessionStore.deleteSession(peerUserId);
          session = null; // 아래 X3DH init 경로로 떨어진다.
          peerIdentityRotated = true;
        }
      }

      // 2. 없으면 · X3DH init · 첫 봉투는 · encodeFirstEnvelope (X3DH boot metadata 포함).
      //    · Sealed Sender 서명 · legacy priv provider 있으면 · 그 경로 · 없으면 · identityProvider.sign.
      let firstEnvelope: { wire: Uint8Array; sessionNext: typeof session } | null = null;
      if (session === null) {
        const bundle = await fetchPrekeyBundle(peerUserId);
        if (bundle === null) {
          // `GET /prekeys/{peer}` 가 404 — 상대가 서버에 E2EE 신원/프리키를 아직 안
          // 올렸다(서버 `normal_e2ee/prekeys.py` 의 identity/SPK 검사).
          //
          // ⚠️ 여기서 조용히 return 하면 이 파이프라인에서 **유일하게** 로그도 사유도
          // 안 남는 실패가 된다. 화면에는 'failed' 네 글자뿐이라 사용자는 원인을 못 알고
          // 무한히 재시도하고, 상위 `handleSend` 는 성공으로 로그를 남긴다(2026-08-19 실측).
          // 아래 catch 로 던져서 console.warn + error_message 저장을 한 경로로 통일한다.
          //
          // 이 문자열은 말풍선에 그대로 뜨므로 계정 아이디를 넣지 않는다 — peer id 는
          // catch 의 로그가 이미 찍는다.
          throw new Error(PEER_KEYS_MISSING_SEND_ERROR);
        }
        const bootResult = await initiateOutboundSession({
          bundle,
          identityProvider: d.identityProvider,
          identityPub: d.identityPub,
        });
        const recipientPub = await d.identityLookup(peerUserId);
        const peerIdentityPub = recipientPub ?? bundle.identityPub;
        if (d.senderIdentityPrivProvider !== undefined) {
          const senderPriv = await d.senderIdentityPrivProvider();
          try {
            const first = await encodeFirstEnvelope({
              session: bootResult.session,
              plaintext,
              ekPub: bootResult.ekPub,
              usedOneTimePrekeyId: bootResult.usedOneTimePrekeyId,
              senderId: d.currentUserId,
              senderIdentityPub: d.identityPub,
              senderIdentityPriv: senderPriv,
              recipientId: peerUserId,
              recipientIdentityPub: peerIdentityPub,
              timestamp: sendTs,
              ...(externalMessageId !== undefined && { messageId: externalMessageId }),
            });
            firstEnvelope = { wire: first.wire, sessionNext: first.sessionNext };
          } finally {
            senderPriv.fill(0);
          }
        } else {
          const first = await encodeFirstEnvelope({
            session: bootResult.session,
            plaintext,
            ekPub: bootResult.ekPub,
            usedOneTimePrekeyId: bootResult.usedOneTimePrekeyId,
            senderId: d.currentUserId,
            senderIdentityPub: d.identityPub,
            senderIdentityProvider: d.identityProvider,
            recipientId: peerUserId,
            recipientIdentityPub: peerIdentityPub,
            timestamp: sendTs,
            ...(externalMessageId !== undefined && { messageId: externalMessageId }),
          });
          firstEnvelope = { wire: first.wire, sessionNext: first.sessionNext };
        }
        session = bootResult.session;
      }

      // 3. envelope encode (첫 봉투가 있으면 그것을 · 없으면 · codec.encode).
      let wire: Uint8Array;
      let sessionNext: NonNullable<typeof session>;
      if (firstEnvelope !== null && firstEnvelope.sessionNext !== null) {
        wire = firstEnvelope.wire;
        sessionNext = firstEnvelope.sessionNext;
      } else {
        const codec = new SignalEnvelopeCodec({
          identityProvider: d.identityProvider,
          senderId: d.currentUserId,
          recipientLookup: d.identityLookup,
          // row 와 봉투의 timestamp 일치 (위 sendTs 주석 참조).
          now: () => sendTs,
          ...(d.senderIdentityPrivProvider !== undefined && {
            senderIdentityPrivProvider: d.senderIdentityPrivProvider,
          }),
          ...(d.recipientPrivProvider !== undefined && {
            recipientPrivProvider: d.recipientPrivProvider,
          }),
        });
        const enc = await codec.encode(
          peerUserId,
          plaintext,
          session,
          externalMessageId !== undefined ? { messageId: externalMessageId } : undefined,
        );
        wire = enc.wire;
        sessionNext = enc.sessionNext;
      }

      // 3.5 Phase D · Wire K_author 봉인 · 비밀 채팅 전용.
      //
      // Signal Sealed Sender wire 를 · Alice K_author 로 · 한 번 더 봉인.
      // 결과 · ct_double · Bob 은 · Alice K_author · 없이는 · Signal 복호를 · 시도조차 ·
      // 못 함 · Race window 구조적 폐쇄 (F5-recipient 방어).
      //
      // 스코프 · `getMyKAuthorBytes` · 주입된 경우만 (비밀 채팅). 정상 채팅은 unchanged.
      // 실패 조건 · K_author 캐시 miss (자석 뗌 · BG flush 후) · 재획득은 상위 (use-secret-
      // conversation) 가 담당. 여기서는 · throw · sendViaPipeline · catch · failed 처리.
      if (d.getMyKAuthorBytes !== undefined) {
        // K_author 축 = 이 대화의 id. 비밀 1:1 은 방 id 라 같은 상대의 두 방이
        // 서로 다른 키를 쓴다 (한 방을 폭파해도 다른 방은 멀쩡하다).
        const kAuthorAxis = d.secretConversationId ?? peerUserId;
        const kAuthorBytes = d.getMyKAuthorBytes(kAuthorAxis);
        if (kAuthorBytes === null) {
          throw new Error(
            `sendViaPipeline: getMyKAuthorBytes returned null · conv=${kAuthorAxis} · peer=${peerUserId} · K_author 캐시 miss (자석 상태 확인 필요)`,
          );
        }
        // 방장별 방 분리 — **방 id 를 봉투 헤더(AAD)에 싣는다** (ct_double v3).
        //
        // 서버는 비밀 1:1 을 peer 축으로만 라우팅하므로(`kind='secret'`), 받는 쪽이
        // 어느 방인지 아는 유일한 길이 이 헤더다. 상대 username 만으로는 방이 둘
        // (내가 방장 / 상대가 방장)이라 구분이 안 된다. AAD 라 중간에서 방만
        // 바꿔치기하면 GCM 태그에서 걸린다.
        //
        // 방 id 가 아닌 축(비밀 그룹 등)은 예전처럼 v2 로 낸다 — wire 무변화.
        const { ctDouble } = encodeCtDouble(
          kAuthorBytes,
          d.currentUserId,
          wire,
          isSecretDirectRoomId(kAuthorAxis) ? kAuthorAxis : null,
        );
        wire = ctDouble;
      }

      // 4. delivery token 조회 (있으면).
      const deliveryToken =
        d.getDeliveryToken !== undefined ? d.getDeliveryToken(peerUserId) : null;
      const outbound: OutboundEnvelope = { recipientId: peerUserId, wire };
      if (deliveryToken !== null) {
        outbound.deliveryToken = deliveryToken;
      }
      if (silent === true) outbound.silent = true;
      // P2-CD Step 9 (2026-08-03) · 비밀 1:1 라우팅 축 · conversation_id → message_kind.
      //
      // 옛 · Slice 9 · Option B · roomId · 를 · conversation_id · 슬롯에 · 실었으나 ·
      // Step 5 이후 · 슬롯 값이 · peerUserId · 로 통합됐고 · 서버 · MessageSendReq ·
      // schema · conversation_id · pattern · `^[rg]_[0-9a-f]{8,62}$` · 을 · 요구해 ·
      // peerUserId · (예 · "aaaa") · 는 · 422 Unprocessable Entity · 로 · 거절된다.
      // 서버 스키마 변경 · 없이 · peer 축 · 유지 · 위해 · conversation_id · 는 · 그룹
      // 전용으로 · 남기고 · 비밀 1:1 · 라우팅 · 은 · message_kind='secret' · 로 이관.
      // 수신측 · normal-message-ws.ts / normal-message-subscription.ts · 도 · kind
      // 기반 · 분기 · 로 · 함께 갱신.
      if (d.secretConversationId !== undefined) {
        outbound.kind = 'secret';
      }

      // 5~6. 저장 · POST /messages/send.
      // 서버는 · delivery_receipt_id 만 반환 · messageId 는 · 클라이언트가 · outer envelope 내부에 · 심어
      // 수신 측에서 · 복호 후 · 획득. 이 클라이언트에서는 · optimistic localId 를 · 그대로 사용.
      //
      // X3DH 첫 봉투만은 **보낸 뒤에** 저장하고, 보내기까지 이 구간 안에서 한다. 먼저
      // 저장했다가 보내기가 실패하면 다음 메시지가 ekPub 없는 이어지는 봉투로 나가
      // 상대가 세션을 못 세운다. 반대로 보낸 뒤 저장 전에 끊겨도 다음 메시지가 새 X3DH
      // 로 다시 시작하므로 번호가 겹치지 않는다. 대화당 한 번뿐이라 구간을 잠깐 더 잡는
      // 값은 작다 (전송에는 시간 제한이 있다 · `NORMAL_SEND_TIMEOUT_MS`).
      if (firstEnvelope !== null) {
        await apiSendMessage(outbound);
        await d.sessionStore.saveSession(peerUserId, sessionNext);
        return null;
      }
      await d.sessionStore.saveSession(peerUserId, sessionNext);
      return outbound;
    });
    if (toSend !== null) await apiSendMessage(toSend);
  }).finally(() => {
    // 줄 밖에서 알린다 — 다시 보내기도 같은 줄을 탄다.
    if (peerIdentityRotated) d.onPeerIdentityRotated?.(peerUserId);
  });
}
