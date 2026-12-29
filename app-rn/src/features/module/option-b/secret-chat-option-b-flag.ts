/**
 * Option B · Secret Chat · 배포 게이트 flag.
 *
 * 정본: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` §10 Phase 1 스코프.
 *
 * `secret === '1'` 파라미터 · 라우팅 시 · 이 flag 가:
 *   - `true`  → Option B (Signal 파이프라인 + K_seal 봉투 · 모듈 vault) 사용.
 *   - `false` → Legacy K_A/K_B (`SecretChatThread`) · 그대로 · 유지.
 *
 * 개발 · 실기기 검증 시 · `true` 로 전환 · 정본 시나리오 재현. Slice 7 (Real BLE)
 * · Slice 8 (실기기 종단 검증) 완료 시 · 정본 릴리스 · true 고정.
 */

/**
 * Phase 1 · 개발 편의 · Mock 클라이언트 · SQLCipher Vault opener 배선 상태에서만
 * · true 로 유효. Phase 1 릴리스 · Slice 7 완료 후 · Real BLE 실장 + 실기기 종단
 * 검증 완료 시 · 이 flag 를 · 유지 · 삭제 가능.
 */
export const SECRET_CHAT_OPTION_B_ENABLED = true as const;
