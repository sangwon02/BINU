/**
 * Option B · SecretModuleClient · 팩토리 — 언제나 실 BLE 클라이언트(`RealSecretModuleClient`).
 *
 * 2026-11-12 · 운영 TestFlight 전에 테스트용 목업(설정의 "모듈 없이 사용 (Mock)" 스위치 · 런타임
 * mock/real 전환 · in-memory Mock 클라이언트 연결)을 앱에서 걷어냈다. Mock 클라이언트 파일은 프로토콜
 * 단위 테스트의 대역으로만 남아 있고 앱 코드는 import 하지 않는다.
 *
 * WHY · 팩토리 · 로 · 감싸는 이유 · 부트스트랩 hook (`use-secret-module-bootstrap.ts`) 이 · 인자 없이
 * `getSecretModuleClient()` 를 · 호출 · 첫 호출 시 · 생성 · 이후 · 재사용. 테스트 reset 은
 * `__resetSecretModuleProvider`.
 */

import { useAuthStore } from '@/store/auth-store';

import { RealSecretModuleClient } from './real-secret-module-client';
import type { SecretModuleClient } from './secret-module-client';

let cachedClient: SecretModuleClient | null = null;

/** 앱 전역 · SecretModuleClient · 반환. 첫 호출 시 · 인스턴스 · 생성 · 캐시. */
export function getSecretModuleClient(): SecretModuleClient {
  if (cachedClient !== null) return cachedClient;

  // 미바인딩 모듈 자동 등록(§13.1)에 계정 해시가 필요하다 — **빈 username 이면 안 된다.** 빈 값으로
  // 등록하면 모듈에 빈 계정 해시가 박히고, 나중에 로그인해도 그 값은 바뀌지 않는다.
  const selfUserId = useAuthStore.getState().username.trim();
  if (selfUserId.length === 0) {
    throw new Error(
      'secret-module-provider: real 클라이언트를 빈 username 으로 만들 수 없다 · auth hydrate 이후에 호출할 것',
    );
  }
  cachedClient = new RealSecretModuleClient(selfUserId);
  return cachedClient;
}

/**
 * 테스트 · 개발 · 시나리오 재시작용 · 캐시 리셋. 프로덕션 · 앱 코드에서 · 호출
 * 하지 않음.
 */
export function __resetSecretModuleProvider(): void {
  cachedClient = null;
}

/**
 * 현재 클라이언트를 끊고 캐시를 비운다 (프로덕션 경로에서도 호출 가능).
 *
 * 설정 화면에서 "연결 해제" 를 누를 때 사용한다. 캐시만
 * 비우면 **이미 연결된 BLE 세션이 백그라운드에 살아남아** liveness 이벤트를 계속
 * 쏘므로, 반드시 먼저 disconnect 한다.
 *
 * 이 함수는 store 를 건드리지 않는다 — 호출부가 `useSecretModuleStore` 의 client 를
 * null 로 되돌리면 부트스트랩 훅이 클라이언트를 다시 주입한다.
 */
export function resetSecretModuleClient(): void {
  if (cachedClient !== null) {
    try {
      cachedClient.disconnect();
    } catch {
      // 이미 끊겼거나 어댑터가 꺼진 경우 — 캐시 비우는 게 목적이라 무시.
    }
  }
  cachedClient = null;
}
