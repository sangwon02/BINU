/**
 * Phase 1 M9 · B2 — 일반 채팅 E2EE 배치 컷오버 플래그.
 *
 * B1(storage) + B2(pipeline · UI) 가 실기기에서 E2E 로 통과한 뒤에만 `true` 로
 * 뒤집는다. 그 전에는 기존 비암호화 일반 채팅 경로가 그대로 살아 있어야 하고,
 * `NORMAL_E2EE_ENABLED === false` 일 때 dispatch/tests 모두 새로 붙는 E2EE
 * 컴포넌트를 렌더링하지 않는다.
 *
 * • false (기본) — legacy `NormalChatThread` (평문 WS + REST) 그대로 사용.
 * • true — normal 대화를 새 `NormalE2eeChatThread` + 크립토 파이프라인으로 라우팅.
 *
 * 컴파일 타임 상수라 dispatch 는 dead-code 제거가 되고, 뒤집을 때 grep 지점이
 * 1곳으로 유지된다. 방향성만 관리하는 배치 컷오버 게이트라, 사용자별/방별 A/B
 * 는 다음 스프린트 오퍼레이션 계층에서 다룬다.
 */
export const NORMAL_E2EE_ENABLED = true as boolean;
