/**
 * IdentityKeyProvider · Phase 1 인터페이스 (PROTOCOL_SPEC § 14.1)
 *
 * identity_priv (Ed25519) 관련 연산 추상화. 방 타입별 백엔드 스왑 지점.
 * Phase 1: KeystoreIdentityProvider (Android Keystore / iOS Keychain)
 * Phase 2 (별도 · 비밀 채팅용): ModuleIdentityProvider (nRF52840 · BLE)
 *
 * ⚠️ 이 인터페이스만 사용 · identity_priv 직접 접근 금지 (T-APP-2 zeroize 규율).
 */

export interface IdentityKeyProvider {
  /**
   * 등록된 identity 공개키 (Ed25519 · 32B).
   * 캐시 가능 · zeroize 대상 아님 (공개키).
   */
  identityPub(): Promise<Uint8Array>;

  /**
   * identity_priv 로 Ed25519 서명.
   * @param message 서명할 바이트 · signed_prekey 서명 · sender_cert 등
   * @returns 64B raw signature (r || s · DER 아님)
   */
  sign(message: Uint8Array): Promise<Uint8Array>;

  /**
   * identity_priv 로 X3DH DH 연산.
   * Ed25519 → X25519 변환 후 · `x25519(id_priv_x, peerPub)`.
   * @param peerPub 상대 32B X25519 pub
   * @returns 32B shared secret
   */
  dh(peerPub: Uint8Array): Promise<Uint8Array>;

  /**
   * 세션 리셋 · 앱 종료 · 백그라운드 진입 시 · 캐시 정리.
   */
  clear(): Promise<void>;
}
