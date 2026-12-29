/**
 * EnvelopeCodec · Phase 1 인터페이스 (PROTOCOL_SPEC § 14.3)
 *
 * 발송/수신 봉투 wire format 추상화.
 * Phase 1: SignalEnvelopeCodec (Protobuf · signal_normal_v1)
 * Phase 2 (별도 · 비밀 채팅용): SealedSignalEnvelopeCodec (envelope_B 층 추가)
 */

import type { SessionState, SenderChainState } from '../session-store/session-store';

export interface EncodeResult {
  /** wire bytes (Sealed Sender outer envelope · Protobuf 인코딩) */
  wire: Uint8Array;
  /** 진화된 세션 상태 (chain_key forward · DH ratchet 등) */
  sessionNext: SessionState;
  /**
   * 이번 · 봉투에 · 실제로 · 봉인된 · 16B messageId.
   * · 미디어 전송 시 · 미리 · 계산한 messageId (mediaSeal AD 에 · 사용) 가 · 그대로
   *   outer 봉투에도 · 실려 · 수신측 AD 재조립이 · 성립한다.
   * · 순수 텍스트는 · 이 값을 · 무시해도 · 무방 (기존 계약 · 후방호환).
   */
  messageId: Uint8Array;
}

export interface DecodeResult {
  /** unpadded plaintext */
  plaintext: Uint8Array;
  /** 진화된 세션 상태 */
  sessionNext: SessionState;
}

export interface EnvelopeCodec {
  /**
   * plaintext + 세션 상태 → wire bytes.
   * PROTOCOL_SPEC § 6.2 (Double Ratchet Send) · § 8 (Sealed Sender wrap).
   * Padding 자동 적용 (§ 2.4a · 160B 배수).
   */
  encode(
    conversationId: string,
    plaintext: Uint8Array,
    session: SessionState,
    /**
     * 옵션 · 이번 봉투에 · 사용할 · 16B messageId. 미제공 시 · codec 이 · 내부에서
     * randomBytes(16) 로 · 생성. 미디어 전송처럼 · 사전에 · 이 값을 · 미디어 AD 에
     * · 반영해야 하는 경로가 · caller-provided messageId 로 · 봉투와 · 미디어 seal 을
     * · 정합시킨다.
     */
    options?: { messageId?: Uint8Array },
  ): Promise<EncodeResult>;

  /**
   * wire bytes + 세션 상태 → plaintext.
   * PROTOCOL_SPEC § 6.3 (Double Ratchet Recv) · § 8 (Sealed Sender unwrap).
   * Unpadding 자동 적용 · InvalidPadding 시 fail-closed.
   */
  decode(conversationId: string, wire: Uint8Array, session: SessionState): Promise<DecodeResult>;
}

export interface GroupEnvelopeCodec {
  encodeGroup(
    groupId: string,
    plaintext: Uint8Array,
    state: SenderChainState,
  ): Promise<{ wire: Uint8Array; stateNext: SenderChainState }>;

  decodeGroup(
    groupId: string,
    senderId: string,
    wire: Uint8Array,
    state: SenderChainState,
  ): Promise<{ plaintext: Uint8Array; stateNext: SenderChainState }>;
}
