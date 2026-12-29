import { useModuleStore } from '@/store/module-store';

import { BleModuleSession } from './ble/ble-module-session';
import { SoftwareModuleSession } from './software-module-session';
import type { ModuleSession } from './types';

/**
 * 레거시 모듈 세션 배선. 에뮬레이터용 목업 세션(`FakeModuleSession` · 공개 dev 키 · `useMockModule`)은
 * 운영 TestFlight 전에 삭제했다(2026-11-12) — 실제 크립토는 Option B 가 맡고, 이 세션은 옛 UI 가 보는
 * `useModuleStore` 를 잇는 브릿지뿐이다.
 */

let bleSession: BleModuleSession | null = null;
let bleBoundUser = '';
let softwareSession: SoftwareModuleSession | null = null;
let softwareBoundUser = '';

/**
 * ⚠️ DEV/TEST-ONLY BLE-free session (talks to the real server). Gated by
 * `isSoftwareModuleEnabled()` (requires __DEV__). Never active in a release build.
 */
export function getSoftwareModuleSession(currentUser: string): SoftwareModuleSession {
  // 소프트웨어 세션이 접수하는 순간 살아 있던 BLE 세션(스캔 재시도 루프 포함)을
  // 은퇴시킨다 — 안 그러면 둘이 같은 store 를 두고 싸우며 (ready↔error flapping)
  // BLE fail() 의 module_off 가 soft heartbeat 를 계속 덮어쓴다.
  if (bleSession !== null) {
    bleSession.disconnect();
    bleSession = null;
    bleBoundUser = '';
  }
  if (softwareSession === null || softwareBoundUser !== currentUser) {
    if (softwareSession !== null) softwareSession.disconnect();
    softwareSession = new SoftwareModuleSession({ store: useModuleStore, currentUser });
    softwareBoundUser = currentUser;
  }
  return softwareSession;
}

/**
 * The real BLE hardware session.
 *
 * Option B 이관 · 옛 K_A/K_B (Service UUID 12345678-...) BLE 스택은 새 nRF52840
 * 펌웨어 (Service UUID a1b2c3d4-...) 와 프로토콜 호환이 안 되어 "scan timed out"
 * 이 무한 반복된다. Phase 3 롤백 여지를 남기려 파일 자체는 삭제하지 않고
 * ("features/module/ble/*" 유지) 이 팩토리만 실제 세션 생성을 skip 한다. 결과
 * 는 스캔 스팸 완전 사라짐 · 옛 UI (settings 의 approveEnrollment 등) 는 어차피
 * BLE 스캔이 모듈을 찾지 못해 사용자가 도달할 수 없으므로 실 영향 없음. 향후
 * 롤백 시 아래 early return 을 걷어내면 원 로직 복원.
 */
export function getBleModuleSession(currentUser: string): BleModuleSession {
  // ⛔ Option B 이관 · 옛 BLE 세션 생성 금지. SoftwareModuleSession 을 · Ble
  // 시그니처로 노출 · 호출자 접점의 실사용 메서드 (getModulePublicKey · connect
  // · disconnect · unlockConversation) 는 두 클래스 모두 · ModuleSession 계약을
  // 만족하므로 안전. BLE 전용 API (approveEnrollment 등) 는 실제 스캔이
  // 성공해야만 호출되던 흐름이라 이관 후엔 dead path.
  //
  // Phase 3 롤백 절차: 아래 return 을 지우고 · 원 팩토리 로직 (module-scope
  // bleSession 캐시 · disconnect · new BleModuleSession) 을 · 복원.
  return getSoftwareModuleSession(currentUser) as unknown as BleModuleSession;
}

/**
 * The app-wide module session for the current user.
 *
 * Option B 이관 · 옛 K_A/K_B BLE 스택은 새 펌웨어와 호환 안 됨. 실 크립토
 * 흐름은 Option B (useSecretModuleBootstrap → K_seal vault → useSecretConversation)
 * 가 · 담당 · 이 세션은 옛 UI (모듈 상태 배지 · 오버레이 · 옛 SecretChatThread
 * 게이트 등) 가 참조하는 useModuleStore 를 · 스캔 없이 · ready 로 유지하는
 * 브릿지 역할만 한다. Software 세션은 discovering → ready 즉시 진입해 옛
 * 스캔 스팸 (`[ble] session torn down: Module not found (scan timed out)`) 을
 * 완전 제거. 롤백은 아래 early return 을 걷어내면 원 조건 분기 복원.
 */
export function getModuleSession(currentUser: string): ModuleSession {
  // Option B 이관 · Software 세션으로 통일. Phase 3 롤백 절차: 아래 return 을
  // 지우고 원래 분기 (isSoftwareModuleEnabled → Software, else → BLE) 를 · 복원.
  return getSoftwareModuleSession(currentUser);
}
