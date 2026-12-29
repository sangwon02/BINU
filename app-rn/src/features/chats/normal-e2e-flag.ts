/**
 * 일반채팅 E2E(1:1) 롤아웃 플래그 — **기본 ON**(2026-07-22 flag-day cutover 완료 후).
 *
 * 서버 Phase 8(일반방 ciphertext 릴레이 + 평문 fail-closed 거부)이 프로덕션에 배포된
 * 순간부터, 일반 1:1 은 반드시 E2E(ciphertext)로 보내야 한다 — 평문을 보내는 flag-off
 * 클라는 서버가 거부해 채팅이 깨진다. 그래서 cutover 이후엔 기본값을 ON 으로 두고,
 * 명시적으로 `EXPO_PUBLIC_NORMAL_E2E=false` 일 때만 (구서버 롤백 등 예외) 끈다.
 *
 * 그룹(group)은 이 플래그와 무관하게 아직 평문(Phase 6 전) — 디스패처가 1:1 에만 E2E
 * 스레드를 붙이고, 서버 릴레이도 {secret, normal} 만 대상이라 그룹은 양쪽 다 평문 유지.
 */
export function isNormalE2EEnabled(): boolean {
  return process.env.EXPO_PUBLIC_NORMAL_E2E !== 'false';
}
