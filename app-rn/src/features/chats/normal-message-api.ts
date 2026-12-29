/**
 * Normal 1:1 messages REST client · Phase 1 M9 B2 (PROTOCOL_SPEC § 13.2).
 *
 * 서버 F2 엔드포인트 계약을 REST client 로 감싼다:
 *   POST /messages/send             · { recipient_id, envelope_base64, delivery_token? }
 *                                     · 응답 { status, delivery_receipt_id }
 *   POST /delivery_tokens/issue     · Bob 이 · Alice 에게 · 토큰 발급
 *   POST /delivery_tokens/revoke    · Bob 이 · 발급 토큰 회수
 *
 * 그 밖에 · X3DH 부트스트랩과 · 상대 identity_pub 조회를 위해:
 *   GET /prekeys/{user_id}          · § 13.1 계약 (prekey-api 로 delegation)
 *   GET /identity/{user_id}         · 상대 identity 공개키 조회
 *                                     · 응답 { user_id, identity_pub_base64 }
 *
 * 이 파일은 · 저수준 HTTP 만 책임 (snake_case wire ↔ camelCase interface 매핑).
 * X3DH 로직 · Ratchet 로직 · 세션 저장 · 모두 상위 layer 소관.
 *
 * Bearer 토큰은 · `apiClient` 가 · 자동 주입 (auth: true 기본).
 */

import { apiClient, ApiRequestError } from '@/api/client';
import type { EnvelopeKind, SealedBody } from '@/crypto/envelope';
import {
  base64ToBytes,
  bytesToBase64,
  parsePrekeyBundleResponse,
  type DecodedPrekeyBundle,
} from '@/crypto/normal/prekeys';
import type { PreKeyBundle as X3dhPreKeyBundle } from '@/crypto/normal/x3dh';
import { fetchPrekeyBundle as fetchRawPrekeyBundle } from '@/features/crypto/prekey-api';

/**
 * 봉투 전송 · 상대 키 조회의 시간 제한 (`RequestOptions.timeoutMs` 주석).
 *
 * 이 호출들은 상대와의 세션 구간(`crypto-state-lock.ts`) 안이나 발신 줄 안에서 돈다. 망이
 * 반쯤 끊겨 응답이 영영 안 오면 그 상대와의 송수신이 통째로 멈춘다. 끊고 실패로 돌려야
 * 사용자가 재시도할 수 있다.
 */
export const NORMAL_SEND_TIMEOUT_MS = 20_000;
export const NORMAL_LOOKUP_TIMEOUT_MS = 15_000;

/** 서버 REST 계약 (실 서버) · JSON snake_case. */
export const NORMAL_MESSAGE_ENDPOINTS = {
  messagesSend: '/messages/send',
  deliveryTokensIssue: '/delivery_tokens/issue',
  deliveryTokensRevoke: '/delivery_tokens/revoke',
  userIdentity: (userId: string) => `/identity/${encodeURIComponent(userId)}`,
  sessionResetRequest: '/messages/session_reset/request',
} as const;

/** X3DH 로 소비 가능한 형태 (`@/crypto/normal/x3dh` PreKeyBundle 과 shape 호환). */
export type NormalPreKeyBundle = X3dhPreKeyBundle;

/**
 * `GET /prekeys/{user_id}` — X3DH init 상대방 bundle.
 * `prekey-api` 를 · 통해 · wire 를 · fetch 하고 · X3DH 가 · 소비할 · byte-form 으로 변환.
 * 404 · 재고 소진 · 미등록 → null.
 */
export async function fetchPrekeyBundle(userId: string): Promise<NormalPreKeyBundle | null> {
  const wire = await fetchRawPrekeyBundle(userId);
  if (wire === null) return null;
  const decoded: DecodedPrekeyBundle = parsePrekeyBundleResponse(wire);
  return {
    userId: decoded.userId,
    identityPub: decoded.identityPub,
    signedPrekeyPub: decoded.signedPrekeyPub,
    signedPrekeySignature: decoded.signedPrekeySignature,
    signedPrekeyTimestamp: decoded.signedPrekeyTimestamp,
    oneTimePrekeyPub: decoded.oneTimePrekeyPub,
    oneTimePrekeyId: decoded.oneTimePrekeyId,
  };
}

/**
 * `GET /identity/{user_id}` — 상대 Ed25519 identity_pub 조회.
 * 첫 호출 후 · 상위 hook 이 · 로컬 캐시 (identity 는 · 회전 사건 시에만 · 무효화).
 * 404 는 · null.
 */
export async function fetchIdentityPub(userId: string): Promise<Uint8Array | null> {
  try {
    const resp = await apiClient.request<{ identity_pub_base64: string; user_id?: string }>(
      NORMAL_MESSAGE_ENDPOINTS.userIdentity(userId),
      { timeoutMs: NORMAL_LOOKUP_TIMEOUT_MS },
    );
    return base64ToBytes(resp.identity_pub_base64);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

/** POST /messages/send request payload · § 13.2. */
export interface OutboundEnvelope {
  /** 수신자 user_id (1:1 은 peer id · group 은 fan-out 대상 memberId). */
  recipientId: string;
  /**
   * Sealed Sender OuterEnvelope wire bytes (첫 바이트 = WIRE_VERSION_V1).
   *
   * Phase 1 · Envelope 스키마 재설계 (2026-08-02) · SealedBody 브랜딩 옵션.
   * 상위 codec/sealer 가 · `markSealed(...)` 로 · 캐스트한 값을 전달하면 ·
   * 이중 봉인 실수를 · TS 레벨에서 · 방어. 아직 · 배선 안 된 · 호출부는 ·
   * 기존 · `Uint8Array` · 그대로 · 사용 · Phase 2 · 상위 훅 · 정리 시 · 강화.
   */
  wire: Uint8Array | SealedBody;
  /** Bob 이 · Alice 에게 · 이미 · 발급한 delivery token (있으면). */
  deliveryToken?: Uint8Array;
  /**
   * Phase 1 M9 · Option B · roomId (예: "r_c9654c5b") · 옵셔널.
   *
   * P2-CD Step 9 (2026-08-03) · 이후 · 비밀 1:1 은 · 이 필드를 · 사용하지 않는다 ·
   * 서버 · MessageSendReq.conversation_id · pattern `^[rg]_[0-9a-f]{8,62}$` · 이 ·
   * peer username · 을 · 거부 · 그래서 · 비밀 1:1 · 은 · `kind='secret'` · 로 이관.
   * 정상 1:1 · 도 · 미전달. 그룹만 · 이 값을 · 계속 · 사용 (r_/g_ · 통과).
   */
  conversationId?: string;
  /**
   * Phase 1 · Envelope 스키마 재설계 (2026-08-02) · Sealed Sender (Phase 8) 자리.
   *
   * senderHint · UI/디버그 힌트만 · 서버 · 인증 로직 · 절대 · 사용 안 함.
   *   Phase 8 · Sealed Sender · 도입 시 · 항상 · undefined 로 · 통일 예정. 지금은
   *   상위 훅에서 · 지정하지 않으면 · `sender_hint=null` 로 · 서버 전송.
   * kind · 'text' | 'signal' | 'author-key' | 'media-ref' · 서버 opaque 라우팅 hint.
   *   미지정 시 · `null` · 서버 · 미분류 · Phase 2 · 상위 훅 · 분류 · 강화 예정.
   */
  senderHint?: string;
  kind?: EnvelopeKind;
  /**
   * 원격 알림(FCM)을 보내지 않는다 (2026-10-31) — 메시지 수정본만 켠다(`message-edit.ts`). 수정은 새
   * 메시지가 아닌데, 상대 폰이 잠겨 있으면 "새 메시지" 배너 · 소리 · 아이콘 숫자 · 편지가 한 번 더
   * 떴다. 큐 저장 · 실시간 전달은 그대로다. 옛 서버는 모르는 필드를 무시하고 예전처럼 알린다.
   *
   * `message_kind` 를 쓰지 않는 이유: 그 값은 받는 쪽에 `kind` 로 그대로 넘어가 라우팅에 쓰인다.
   */
  silent?: boolean;
}

/**
 * 화면이 보내기 훅(`sendMessage`)에 함께 넘기는 선택 (2026-10-31). 지금은 원격 알림 끄기 하나다 —
 * 메시지 수정본만 켠다(`OutboundEnvelope.silent`). 댓글은 새 말이라 알린다.
 */
export interface NormalSendOptions {
  silent?: boolean;
}

/** POST /messages/send 성공 응답. */
export interface SendMessageResult {
  /** 서버 · 발급 delivery_receipt_id · WS ack 시 사용. */
  deliveryReceiptId: string;
}

/**
 * `POST /messages/send` — Sealed Sender OuterEnvelope 전송.
 *
 * 서버는 · outer 만 · 저장 · sender 미인증 (§ 8) · delivery_token 유효성만 확인.
 * 400 · 봉투 규격 오류 → 재시도 안 함 (구조적 오류).
 * 403 · delivery_token 무효 → 상위에서 · fallback (sender_id 명시 발신)  · Phase 2 확장.
 * 5xx · 네트워크 오류 → 상위에서 · retry (message.status='failed' + retryable).
 */
export async function sendMessage(env: OutboundEnvelope): Promise<SendMessageResult> {
  // Phase 1 · Envelope 스키마 재설계 (2026-08-02) · sender_hint · message_kind ·
  // 새 · optional · 필드 · 서버 · pass-through. request body 를 · loose 하게 ·
  // 타입 지정 (Record<string, unknown>) 한 이유 · 서로 다른 · 타입 (string · null)
  // 을 · 한 · 객체에 · 담아야 · 하기 · 때문.
  const body: Record<string, unknown> = {
    recipient_id: env.recipientId,
    envelope_base64: bytesToBase64(env.wire),
  };
  if (env.deliveryToken !== undefined) {
    // delivery_token 은 서버 스키마상 문자열 (32B random 을 base64 로).
    body.delivery_token = bytesToBase64(env.deliveryToken);
  }
  if (env.conversationId !== undefined) {
    // 서버는 · opaque relay · roomId 를 · queue 에 · 그대로 저장 · WS drain/push 시 · 복원.
    body.conversation_id = env.conversationId;
  }
  // Phase 1 · Envelope 스키마 재설계 · 상위 훅에서 · 미지정 시 · null · 명시 ·
  // pass-through. 서버는 · 이 값을 · **인증 판단에 · 절대 사용하지 않으며** ·
  // Phase 8 Sealed Sender 도입 시 · senderHint 는 · 항상 · undefined 로 통일.
  body.sender_hint = env.senderHint ?? null;
  body.message_kind = env.kind ?? null;
  // 켰을 때만 싣는다 — 보통 메시지의 요청 본문은 예전과 같다.
  if (env.silent === true) body.silent = true;
  const resp = await apiClient.request<{ status?: string; delivery_receipt_id: string }>(
    NORMAL_MESSAGE_ENDPOINTS.messagesSend,
    { method: 'POST', body, timeoutMs: NORMAL_SEND_TIMEOUT_MS },
  );
  return {
    deliveryReceiptId: resp.delivery_receipt_id,
  };
}

/** POST /delivery_tokens/issue request payload · § 13.2 · § 8.5. */
export interface IssueDeliveryTokenInput {
  /** 이 토큰을 · 받을 · 상대 user_id (Bob 이 · Alice 에게 · 발급). */
  forUser: string;
}

/** 서버 발급 delivery token · 32B random opaque · base64. */
export interface DeliveryTokenIssued {
  token: Uint8Array;
}

/**
 * `POST /delivery_tokens/issue` — Bob 이 · Alice 에게 · delivery_token 발급.
 * 서버는 · 토큰 문자열만 · 발급 · 회수 시 · 무효화 (§ 8.5).
 */
export async function issueDeliveryToken(
  input: IssueDeliveryTokenInput,
): Promise<DeliveryTokenIssued> {
  const resp = await apiClient.request<{ token: string }>(
    NORMAL_MESSAGE_ENDPOINTS.deliveryTokensIssue,
    { method: 'POST', body: { for_user: input.forUser } },
  );
  return { token: base64ToBytes(resp.token) };
}

/**
 * `POST /delivery_tokens/revoke` — 발급 · 토큰 회수 (§ 8.5).
 * 회수 후 · Alice 는 · Sealed Sender 못 씀 → sender_id 공개 fallback (Phase 2).
 */
export async function revokeDeliveryToken(token: Uint8Array): Promise<void> {
  await apiClient.request(NORMAL_MESSAGE_ENDPOINTS.deliveryTokensRevoke, {
    method: 'POST',
    body: { token: bytesToBase64(token) },
  });
}

/**
 * `POST /messages/session_reset/request` — **1:1 세션 재수립 요청** (2026-08-16).
 *
 * 내 Signal 세션이 없는데 상대가 ek_pub 없는 continuation 봉투를 보냈다 = 상대는
 * 세션이 살아 있다고 믿는다. 이 상태는 스스로 낫지 않는다. 상대에게 알려 자기 세션을
 * 버리게 하면, 다음 발송이 X3DH init 을 타고 ek_pub 이 실려 복구된다.
 *
 * 그룹 축 `requestSenderKeyDist` 와 같은 모양이다. fire-and-forget — 서버는 상대가
 * 오프라인이어도 200 을 주고 signal 은 폐기된다. 다음 프레임에서 같은 판정이 다시
 * 나므로 재시도는 자연히 일어난다.
 */
export async function requestSessionReset(senderId: string): Promise<void> {
  await apiClient.request<unknown>(NORMAL_MESSAGE_ENDPOINTS.sessionResetRequest, {
    method: 'POST',
    body: { sender_id: senderId },
  });
}
