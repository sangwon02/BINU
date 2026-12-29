/**
 * MockIdentityKeyProvider · Phase 1 · dev · Jest 전용 (PROTOCOL_SPEC § 3)
 *
 * 순수 JS · in-memory · @noble Ed25519 백엔드.
 * ⚠️ 하드웨어 · Keystore/Keychain 보호 없음 · 프로덕션 사용 금지.
 *
 * 용도:
 *  - Jest 테스트 (native 모듈 없이 X3DH · Ratchet · Sender Keys 흐름 검증)
 *  - Expo Go / dev client (native module build 없이 UI 확인)
 *  - Storybook · 로컬 e2e
 *
 * 프로덕션은 `NativeIdentityKeyProvider` (Android Keystore · iOS Keychain) 를 사용.
 */

import type { IdentityKeyProvider } from './identity-key-provider';
import {
  ed25519GenerateKeyPair,
  ed25519PubFromPriv,
  ed25519Sign,
  ed25519PrivToX25519,
  x25519Dh,
  ED25519_KEY_LEN,
  X25519_KEY_LEN,
} from '../primitives';

/**
 * Mock provider · identity_priv 을 앱 프로세스 메모리에 · 평문 보관.
 * clear() 시 `.fill(0)` zeroize (T-APP-2 규율 · CLAUDE.md § 5).
 */
export class MockIdentityKeyProvider implements IdentityKeyProvider {
  private priv: Uint8Array | null = null;
  private pub: Uint8Array | null = null;

  private constructor() {}

  /**
   * 새 identity 키쌍 생성 · CSPRNG.
   */
  static async generate(): Promise<MockIdentityKeyProvider> {
    const provider = new MockIdentityKeyProvider();
    const { priv, pub } = ed25519GenerateKeyPair();
    provider.priv = new Uint8Array(priv);
    provider.pub = new Uint8Array(pub);
    return provider;
  }

  /**
   * 외부 priv 로 로드 (테스트 · 리스토어). pub 은 미제공 시 재계산.
   */
  static async fromExisting(priv: Uint8Array, pub?: Uint8Array): Promise<MockIdentityKeyProvider> {
    if (priv.length !== ED25519_KEY_LEN) {
      throw new Error(
        `MockIdentityKeyProvider.fromExisting: priv must be ${ED25519_KEY_LEN}B, got ${priv.length}`,
      );
    }
    const provider = new MockIdentityKeyProvider();
    provider.priv = new Uint8Array(priv);
    provider.pub = new Uint8Array(pub ?? ed25519PubFromPriv(priv));
    return provider;
  }

  async identityPub(): Promise<Uint8Array> {
    if (this.pub === null) {
      throw new Error('MockIdentityKeyProvider: cleared · identity_pub unavailable');
    }
    // 공개키는 zeroize 대상 아님 · 방어적 복사만.
    return new Uint8Array(this.pub);
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (this.priv === null) {
      throw new Error('MockIdentityKeyProvider: cleared · sign unavailable');
    }
    return ed25519Sign(this.priv, message);
  }

  async dh(peerPub: Uint8Array): Promise<Uint8Array> {
    if (this.priv === null) {
      throw new Error('MockIdentityKeyProvider: cleared · dh unavailable');
    }
    if (peerPub.length !== X25519_KEY_LEN) {
      throw new Error(
        `MockIdentityKeyProvider.dh: peerPub must be ${X25519_KEY_LEN}B, got ${peerPub.length}`,
      );
    }
    // Ed25519 priv → X25519 priv → DH · shared 만 반환.
    // ⚠️ 프로덕션은 native 층에서 변환 · 여기서만 xPriv 이 JS 로 노출됨.
    const xPriv = ed25519PrivToX25519(this.priv);
    try {
      return x25519Dh(xPriv, peerPub);
    } finally {
      xPriv.fill(0);
    }
  }

  async clear(): Promise<void> {
    if (this.priv !== null) {
      this.priv.fill(0);
      this.priv = null;
    }
    if (this.pub !== null) {
      // pub 은 민감 아님 · null 만.
      this.pub = null;
    }
  }
}
