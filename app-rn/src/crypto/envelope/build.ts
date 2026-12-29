/**
 * Envelope Builder · Signal 급 봉투 통합 API (Phase 1 · 2026-08-02)
 *
 * body 는 · 이미 · 봉인된 상태 · outer envelope 만 · 생성. 봉인 방식 · 변경 시
 * · 이 파일 · 아님 · 상위 codec/sealer · 변경. Sealed Sender (Phase 8) · 도입
 * 시 · sender · 완전 · undefined · 통일 · senderHint · null.
 *
 * SealedBody 브랜딩 · 상위 · sealer 만 · 발급 · 평문 · 실수 방지.
 */

export type SealedBody = Uint8Array & { readonly __brand: 'SealedBody' };

/**
 * `secret` (P2-CD Step 9 · 2026-08-03) · 비밀 1:1 라우팅 hint. 서버 방 개념 폐기
 * 이후 · conversation_id 는 그룹만 사용 · 비밀 1:1 은 이 kind 로 수신측 앱이
 * 정상/비밀 store 를 분기한다. 서버는 opaque · 여전히 봉투를 · 열지 않는다.
 */
export type EnvelopeKind = 'text' | 'signal' | 'author-key' | 'media-ref' | 'secret';

export interface EnvelopeInput {
  recipient: string;
  sender?: string; // Phase 8 · Sealed Sender 후 · undefined · 통일
  body: SealedBody;
  kind: EnvelopeKind;
  conversationId?: string;
  deliveryToken?: Uint8Array;
}

export interface Envelope {
  recipient: string;
  ciphertext: Uint8Array;
  senderHint: string | null;
  kind: EnvelopeKind;
  conversationId?: string;
  deliveryToken?: Uint8Array;
}

export function buildEnvelope(input: EnvelopeInput): Envelope {
  return {
    recipient: input.recipient,
    ciphertext: input.body,
    senderHint: input.sender ?? null,
    kind: input.kind,
    conversationId: input.conversationId,
    deliveryToken: input.deliveryToken,
  };
}

/** SealedBody 로 · 캐스트. codec/sealer 만 · 호출. */
export function markSealed(bytes: Uint8Array): SealedBody {
  return bytes as SealedBody;
}
