/**
 * `crypto/normal/identity` · 진입점 (PROTOCOL_SPEC § 3)
 *
 * 사용:
 *   import { createKeystoreIdentityProvider } from '@/crypto/normal/identity';
 *   const identity = await createKeystoreIdentityProvider();
 *   const pub = await identity.identityPub();
 *
 * 백엔드는 자동 선택:
 *   - Native (Android Keystore / iOS Keychain) 사용 가능 시 · NativeIdentityKeyProvider
 *   - 아니면 (Jest · Expo Go) · MockIdentityKeyProvider fallback
 */

export type { IdentityKeyProvider } from './identity-key-provider';
export {
  KeystoreIdentityProvider,
  createKeystoreIdentityProvider,
} from './keystore-identity-provider';
export { MockIdentityKeyProvider } from './mock-identity-provider';
export {
  NativeIdentityKeyProvider,
  DEFAULT_IDENTITY_ALIAS,
  __resetNativeCache,
  __setNativeModuleForTest,
} from './native-identity';
export type { BinuIdentityNativeModule } from './native-identity';
