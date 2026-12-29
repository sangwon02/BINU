/**
 * KeystoreIdentityProvider · Phase 1 파사드 (PROTOCOL_SPEC § 3 · § 5)
 *
 * Android: Android Keystore · StrongBox 우선 · TrustZone fallback (API 33+ 네이티브 Ed25519)
 * iOS:     iOS Keychain · software Ed25519 저장 · kSecAttrAccessibleAfterFirstUnlock
 *          (Secure Enclave 는 P-256 만 지원 · PROTOCOL_SPEC § 3.2 Open Question)
 *
 * 이 파일은 · 팩토리 (`createKeystoreIdentityProvider`) · 백엔드 선택:
 *  - 네이티브 모듈 `BinuIdentity` 존재 시 → `NativeIdentityKeyProvider`
 *  - 없으면 (Expo Go · Jest · 미빌드 개발용) → `MockIdentityKeyProvider`
 *
 * 기존 `KeystoreIdentityProvider` (in-memory · `_testLoad`) 는 · 레거시 테스트
 * 호환을 위해 · 그대로 유지.
 */

import type { IdentityKeyProvider } from './identity-key-provider';
import { MockIdentityKeyProvider } from './mock-identity-provider';
import { NativeIdentityKeyProvider } from './native-identity';
import { ed25519PubFromPriv, ed25519Sign, ed25519PrivToX25519, x25519Dh } from '../primitives';

/**
 * 앱 부팅 시 · 세션 스토어 등에서 · 이걸 호출해서 provider 를 얻는다.
 * 실기기 · 정식 빌드 → NativeIdentityKeyProvider (Keystore/Keychain)
 * Jest · Expo Go · 미빌드 dev → MockIdentityKeyProvider (fresh keypair)
 *
 * ⚠️ Fail-closed: 네이티브 모듈이 존재하는데 (`isAvailable() === true`) `ensureKey()`
 *    가 던지면 · 그대로 상위로 · throw 한다. 이전 버전은 이 경로에서 in-memory Mock
 *    으로 · 조용히 · downgrade 했으나 · 그 경우 유저가 매 재실행마다 새 identity_pub
 *    을 만들게 되어 · Signal-프로토콜 불변식 ("identity_pub 은 기기-고정") 을 깨고
 *    · 프로덕션 오류를 · 부트에서 · 감춰버림. 진짜 실패는 · 부트에서 · 유저에게 · 보여
 *    · 재설치 · 유도가 · 옳다.
 *
 *    Mock 은 오직 · (a) Jest (JEST_WORKER_ID 세팅) · (b) 네이티브 모듈 자체가 링크되지
 *    않은 dev 환경 (Expo Go · 미빌드) 두 조건에서만 사용된다.
 */
export async function createKeystoreIdentityProvider(): Promise<IdentityKeyProvider> {
  if (NativeIdentityKeyProvider.isAvailable()) {
    const provider = new NativeIdentityKeyProvider();
    // 최초 진입 시 · Keystore/Keychain 에 키가 없으면 자동 생성.
    // 실패 시 → 상위로 throw. Mock fallback 은 하지 않는다 (위 KDoc 참조).
    await provider.ensureKey();
    return provider;
  }
  // Native 미링크 경로 (Expo Go · Jest · 미빌드 dev). 정직히 로그하고 Mock 반환.
  const isJest = typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
  if (__DEV__ && !isJest) {
    console.warn(
      '[KeystoreIdentityProvider] Native module BinuIdentity unavailable · ' +
        'falling back to MockIdentityKeyProvider (in-memory · NOT hardware-backed).',
    );
  }
  return MockIdentityKeyProvider.generate();
}

/**
 * 레거시 in-memory · `_testLoad` 인터페이스 유지 · M1-M5 테스트 호환.
 * ⚠️ 프로덕션 사용 금지 · 팩토리 `createKeystoreIdentityProvider` 을 사용.
 */
export class KeystoreIdentityProvider implements IdentityKeyProvider {
  private privKey: Uint8Array | null = null;
  private pubKey: Uint8Array | null = null;

  async identityPub(): Promise<Uint8Array> {
    if (!this.pubKey) {
      throw new Error('KeystoreIdentityProvider: identity not loaded');
    }
    return this.pubKey;
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (!this.privKey) {
      throw new Error('KeystoreIdentityProvider: identity not loaded');
    }
    return ed25519Sign(this.privKey, message);
  }

  async dh(peerPub: Uint8Array): Promise<Uint8Array> {
    if (!this.privKey) {
      throw new Error('KeystoreIdentityProvider: identity not loaded');
    }
    const xPriv = ed25519PrivToX25519(this.privKey);
    try {
      return x25519Dh(xPriv, peerPub);
    } finally {
      xPriv.fill(0);
    }
  }

  async clear(): Promise<void> {
    if (this.privKey) {
      this.privKey.fill(0);
      this.privKey = null;
    }
    this.pubKey = null;
  }

  /**
   * ⚠️ TEST/DEV ONLY · 실장 시 native 백엔드로 대체.
   */
  async _testLoad(priv: Uint8Array, pub?: Uint8Array): Promise<void> {
    this.privKey = new Uint8Array(priv);
    this.pubKey = pub ? new Uint8Array(pub) : ed25519PubFromPriv(priv);
  }
}
