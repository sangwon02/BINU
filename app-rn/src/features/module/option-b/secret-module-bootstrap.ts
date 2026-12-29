/**
 * Option B · Secret Module Bootstrap 오케스트레이터.
 *
 * 정본 참조: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` §5 · §9 시나리오 2.
 *
 * ## 흐름 (앱 실행 · 세션 시작 · 1회)
 *
 * 1. Client · `connect()` · BLE 재연결 · 상호 인증 · ready.
 * 2. Client · `getKSeal()` · 32B K_seal · 앱 RAM 배급.
 * 3. K_seal · HKDF 로 · 4개 도메인 vault key 파생.
 * 4. `BootstrapResult` · 상위 (crypto-store · SQLCipher opener) 로 · 반환.
 * 5. Caller · SQLCipher open 후 · K_seal · vaultKeys · zeroize (내부 사본만 유지).
 *
 * ## Fail-closed
 *
 * - Client 미연결 · `SecretModuleRequestError('not_connected')` 상위 전파.
 * - K_seal 길이 오류 · 예외.
 * - 파생 실패 · 예외.
 * - 상위 (caller) 는 · try/catch 로 · UI 잠금 UX 로 · 전이.
 *
 * ## Retry 정책
 *
 * Bootstrap 은 · **idempotent** · 여러 번 호출 안전. 실패 시 · caller 재시도.
 * Client 자체는 · connect() idempotent 이므로 · 재요청 · 부담 미미.
 *
 * ## 왜 store 와 분리?
 *
 * 순수 오케스트레이션 로직 · store · React · SecureStore 등 · side-effect 미결합
 * · Jest 단위 테스트 · 결정성 확보. Store 층 (`secret-module-store.ts`) 이 · 이
 * · 오케스트레이터를 · 소비.
 */

import { zeroize } from '@/crypto/normal/primitives/zeroize';

import { deriveAllVaultKeys, zeroizeVaultKeys, type VaultKeys } from './k-seal-vault';
import type { SecretModuleClient } from './secret-module-client';
import type { KSeal } from './types';

/**
 * Bootstrap 성공 · 반환값. Caller (예 · crypto-store) 가 · SQLCipher DB open
 * 후 · `dispose()` 로 · 모든 · 임시 사본 zeroize.
 */
export interface BootstrapResult {
  /** 모듈에서 · 받은 · K_seal 사본. Caller 가 · 필요 시 · 추가 파생 · 이후 · dispose. */
  kSeal: KSeal;
  /** 4개 도메인 · SQLCipher DB 키 · 파생 사본. Caller 가 · open 후 · dispose. */
  vaultKeys: VaultKeys;
  /**
   * 모든 · 임시 사본 · zeroize. **반드시** · SQLCipher open 이 · 완료된 뒤 · 호출.
   * 호출 후 · 이 객체의 · kSeal · vaultKeys 는 · 모두 · 0 채워짐.
   */
  dispose(): void;
}

/**
 * 세션 시작 · 부트스트랩. Client 는 · caller 가 · 이미 · 생성했음 (실기기 실장
 * 시 · Real · Mock 을 · 상위에서 · 선택).
 *
 * @throws SecretModuleRequestError  Client 통신 실패 시 · 그대로 · 상위 전파.
 * @throws Error  K_seal 길이 오류 · HKDF 실패.
 */
export async function bootstrapSecretModule(client: SecretModuleClient): Promise<BootstrapResult> {
  console.log('[option-b] bootstrap · connect start');
  // 1. BLE 상호 인증 · ready 확보 · idempotent.
  try {
    await client.connect();
    console.log('[option-b] bootstrap · connect done · status=' + client.status());
  } catch (err) {
    console.warn('[option-b] bootstrap · connect FAILED', err);
    throw err;
  }

  console.log('[option-b] bootstrap · getKSeal start');
  // 2. K_seal 32B · 앱 RAM 배급.
  let kSeal;
  try {
    kSeal = await client.getKSeal();
    console.log('[option-b] bootstrap · getKSeal done · bytes=' + kSeal.bytes.length);
  } catch (err) {
    console.warn('[option-b] bootstrap · getKSeal FAILED', err);
    throw err;
  }

  try {
    // 3. HKDF 도메인 분리 · 4개 vault key 파생.
    const vaultKeys = deriveAllVaultKeys(kSeal.bytes);

    // 4. Caller 가 · SQLCipher open 후 · dispose 로 · 임시 사본 zeroize.
    return {
      kSeal,
      vaultKeys,
      dispose(): void {
        zeroize(kSeal.bytes);
        zeroizeVaultKeys(vaultKeys);
      },
    };
  } catch (err) {
    // 파생 실패 · K_seal 사본 · 즉시 · zeroize · 상위 전파.
    zeroize(kSeal.bytes);
    throw err;
  }
}
