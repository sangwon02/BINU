/**
 * Option B · GroupSecretModuleClient · 팩토리 (Phase 2-E · 임시 스텁).
 *
 * 정본 · 참조 · `docs/PHASE2E_GROUP_KAUTHOR.md` § 5 (BLE opcodes 0x50-0x57).
 *
 * ## 왜 · 스텁 · 인가
 *
 * P2-E · Step 3 (앱) · Step 2 (서버) · 는 · 완료됐지만 · Step 4 (펌웨어 · per-group
 * K_author NVS · BLE opcodes) · 는 · 아직 · 미착수. 실제 · GKEK · 봉인 · GKEK ·
 * unwrap · 등은 · 모듈 · 펌웨어 · 없이는 · 불가능 · 하다.
 *
 * 그래서 · 이 · 파일 · 은 · 팩토리 · 시그니처 · 만 · 먼저 · 굳혀 두고 · 모든 · 호출
 * 은 · `SecretModuleRequestError('not_connected')` 로 · 던진다. 상위 · 스토어
 * (`group-kauthor-session-store.ts`) · 는 · 이 · factory · 를 · resolve · 하되 · 아직
 * · 실전 · 사용처가 · 없다 · 배선은 · 다음 · 세션에서 · 진짜 · 클라 · (또는 · SW
 * · fallback) · 을 · `bindGroupSecretModuleClient(client)` · 로 · 주입.
 *
 * ## 대응 · 순서
 *
 * 1. 이 · 세션 · 팩토리 + 스토어 · shape · 확정 · typecheck · 통과.
 * 2. 다음 · 세션 · JS · SW · fallback · (AES-GCM · GKEK · 파생) · 또는 · 실 · BLE
 *    · 클라 · 구현 · 후 · `bindGroupSecretModuleClient` · 배선.
 * 3. 상위 · P2-E · Step 3 · 파이프라인 · (use-normal-group · sg_ 접두 · 확장) · 연결.
 */

import { SecretModuleRequestError } from './types';
import type { GroupSecretModuleClient } from './group-kauthor-session-store';

let boundGroupClient: GroupSecretModuleClient | null = null;

/**
 * 미구현 · 스텁 · 모든 · 메서드 · 접근 · 시 · async · 함수 · 반환 · 후 · reject.
 *
 * Proxy · 로 · 감싸는 · 이유 · 인터페이스 · 시그니처 · 가 · 늘어나도 · getter · 가
 * · 통일 · 처리 · 하기 · 때문 · (신설 · 메서드마다 · 필드 · 추가 · 없이 · 자동 ·
 * 대응). 반환 · 함수 · 는 · 항상 · Promise.reject · 를 · 던져 · 상위 · try/catch ·
 * 흐름 · 이 · 정상 · 유지.
 */
const NOT_IMPLEMENTED_STUB: GroupSecretModuleClient = new Proxy({} as GroupSecretModuleClient, {
  get() {
    return async () => {
      throw new SecretModuleRequestError(
        'not_connected',
        'GroupSecretModuleClient not yet wired (P2-E firmware pending)',
      );
    };
  },
});

/**
 * 앱 · 전역 · GroupSecretModuleClient · 반환. `bindGroupSecretModuleClient` · 로 ·
 * 주입한 · 인스턴스가 · 있으면 · 그것을 · 반환 · 없으면 · 스텁.
 */
export function getGroupSecretModuleClient(): GroupSecretModuleClient {
  return boundGroupClient ?? NOT_IMPLEMENTED_STUB;
}

/**
 * 부트스트랩 · 훅 · 또는 · 테스트 · 에서 · 실제 · 클라 · (또는 · mock) · 을 · 주입.
 * `null` · 로 · 리셋하면 · 다시 · 스텁 · fallback.
 */
export function bindGroupSecretModuleClient(client: GroupSecretModuleClient | null): void {
  boundGroupClient = client;
}
