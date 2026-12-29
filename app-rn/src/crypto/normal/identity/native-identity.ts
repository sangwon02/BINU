/**
 * NativeIdentityKeyProvider · Phase 1 · 프로덕션 백엔드 (PROTOCOL_SPEC § 3)
 *
 * 커스텀 Expo Module `BinuIdentity` 를 통해 · identity_priv 을
 *   Android: Android Keystore (StrongBox 우선 · TrustZone fallback · API 33+ Ed25519)
 *   iOS:     iOS Keychain (kSecAttrAccessibleAfterFirstUnlock · software Ed25519)
 * 에 · **priv 이 절대 JS 로 나오지 않게** 저장한다.
 *
 * JS 층은 alias 만 알고 · 실제 서명 · DH 는 native 층 안에서 수행.
 * 반환값은 · base64 → Uint8Array 변환.
 *
 * ⚠️ native 모듈 미존재 시 (Expo Go · Jest · 미빌드 시) `isAvailable() === false`.
 * 그 경우 · `MockIdentityKeyProvider` 로 fallback (createKeystoreIdentityProvider 참조).
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import { fromBase64, toBase64 } from '@/crypto/encoding';

import type { IdentityKeyProvider } from './identity-key-provider';

/**
 * Native 모듈 API 계약 · 방향은 항상 base64 문자열 (JSI 를 통한 Uint8Array 직송 대신
 * · Kotlin/Swift 어느 쪽에서도 · 안전하게 String 으로만 왕복).
 */
export interface BinuIdentityNativeModule {
  /**
   * alias 에 identity 키쌍이 없으면 생성 · 있으면 그대로 · pub 반환.
   * 생성은 · Android Keystore/iOS Keychain 안에서 · priv 은 JS 로 나오지 않음.
   */
  ensureIdentityKey(alias: string): Promise<string>;

  /** alias 의 identity_pub · base64. 없으면 reject. */
  getIdentityPub(alias: string): Promise<string>;

  /** Native 층에서 · Ed25519 서명. 반환 · 64B raw sig · base64. */
  sign(alias: string, messageBase64: string): Promise<string>;

  /**
   * Native 층에서 · Ed25519 priv → X25519 priv 변환 후 · x25519(priv, peerPub).
   * 반환 · 32B shared · base64.
   */
  computeDh(alias: string, peerPubBase64: string): Promise<string>;

  /** alias 의 키쌍 · Keystore/Keychain 에서 삭제. */
  clearIdentity(alias: string): Promise<void>;
}

// Native 모듈 등록명 (Kotlin `Name("BinuIdentity")` · Swift `Name("BinuIdentity")` 와 일치).
const NATIVE_MODULE_NAME = 'BinuIdentity';

// 기본 alias · § 3.2 (Android) / § 3.2 (iOS) 규격.
export const DEFAULT_IDENTITY_ALIAS = 'binu.identity.ed25519.v1';

// 캐시 · requireOptionalNativeModule 은 매 호출 마다 module lookup (프로파일링 대비).
let cached: BinuIdentityNativeModule | null = null;
let lookupDone = false;

function loadNativeModule(): BinuIdentityNativeModule | null {
  if (lookupDone) return cached;
  lookupDone = true;
  try {
    cached = requireOptionalNativeModule<BinuIdentityNativeModule>(NATIVE_MODULE_NAME);
  } catch {
    // requireOptionalNativeModule 는 원칙적으로 · throw 안 함 · 방어적으로만.
    cached = null;
  }
  return cached;
}

/**
 * 테스트 훅 · Jest 에서 강제로 모듈 등록 상태를 조작. 프로덕션 호출 금지.
 * `__resetNativeCache()` 는 lookup 캐시를 리셋 · 다음 호출 시 재조회.
 */
export function __resetNativeCache(): void {
  cached = null;
  lookupDone = false;
}

/**
 * 테스트 훅 · 임의의 mock 을 native 층 자리에 주입 (Jest 전용).
 * `__setNativeModuleForTest(null)` 로 다시 없앨 수 있음.
 */
export function __setNativeModuleForTest(module: BinuIdentityNativeModule | null): void {
  cached = module;
  lookupDone = true;
}

export class NativeIdentityKeyProvider implements IdentityKeyProvider {
  private readonly alias: string;
  private ensured = false;

  constructor(alias: string = DEFAULT_IDENTITY_ALIAS) {
    this.alias = alias;
  }

  /** Native 모듈 로드 가능 여부 · JS 층에서 · Mock fallback 판단용. */
  static isAvailable(): boolean {
    return loadNativeModule() !== null;
  }

  private native(): BinuIdentityNativeModule {
    const m = loadNativeModule();
    if (m === null) {
      throw new Error(
        `NativeIdentityKeyProvider: native module '${NATIVE_MODULE_NAME}' unavailable. ` +
          'Ensure a development build (not Expo Go) with modules/binu-identity linked.',
      );
    }
    return m;
  }

  /**
   * 최초 진입 시 · Keystore/Keychain 에 alias 가 없으면 자동 생성.
   * 재호출 · idempotent.
   */
  async ensureKey(): Promise<Uint8Array> {
    const b64 = await this.native().ensureIdentityKey(this.alias);
    this.ensured = true;
    return fromBase64(b64);
  }

  async identityPub(): Promise<Uint8Array> {
    // 최초 호출 시 · 자동 ensure. 이후는 native 층에서 캐시.
    if (!this.ensured) {
      return this.ensureKey();
    }
    const b64 = await this.native().getIdentityPub(this.alias);
    return fromBase64(b64);
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    if (!this.ensured) await this.ensureKey();
    const sigB64 = await this.native().sign(this.alias, toBase64(message));
    return fromBase64(sigB64);
  }

  async dh(peerPub: Uint8Array): Promise<Uint8Array> {
    if (!this.ensured) await this.ensureKey();
    const sharedB64 = await this.native().computeDh(this.alias, toBase64(peerPub));
    return fromBase64(sharedB64);
  }

  async clear(): Promise<void> {
    // native 층 clear · alias 하위 키쌍 삭제. 이후 재사용 시 · 새 키 생성.
    try {
      await this.native().clearIdentity(this.alias);
    } finally {
      this.ensured = false;
    }
  }
}
