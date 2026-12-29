/**
 * App-wide `NormalSafetyNumberStore` singleton · Phase 1 M9 · B4.
 *
 * 컴포넌트 · 훅은 · 이 singleton 을 · import 해서 · 사용. 테스트는 ·
 * `createNormalSafetyNumberStore()` 로 · 새 인스턴스를 · 만들어 · 격리.
 *
 * `crypto-store.reset()` 은 · identity 자체를 · 지우므로 · logout 시 · Safety
 * Number record 도 · 전부 · 지우는 것이 · 안전 (이전 identity 로 · 계산한 값이 ·
 * 남아있으면 · re-login 시 · 잘못된 · 변경 감지 유발). 상위 부트스트랩이 · 필요
 * 시 · records 를 · 순회하며 · `deleteRecord()` 를 · 호출한다.
 */

import { createNormalSafetyNumberStore } from './normal-safety-number-store';

/** 앱 전역 · zustand 인스턴스. `useNormalSafetyNumberStore.getState()` 로 접근. */
export const useNormalSafetyNumberStore = createNormalSafetyNumberStore();
