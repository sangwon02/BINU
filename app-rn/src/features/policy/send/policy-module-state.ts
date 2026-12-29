import {
  useSecretModuleStore,
  type SecretModulePhase,
} from '@/features/module/option-b/secret-module-store';

/**
 * 안내 · SEND 카드가 고르는 모듈 상태 — 설계서 v1.8 9절 "카드와 모듈 상태".
 *
 * 등록(`moduleExpected === true`) 이면 연결(`phase === 'ready'`)인지 떨어졌는지로 나눈다. 확인 전(null) ·
 * 실패 · 미등록(false)은 모두 `none` — 대부분의 사용자는 모듈이 없으므로 모듈을 말하지 않는다.
 */
export const POLICY_MODULE_STATE = {
  connected: 'connected',
  detached: 'detached',
  none: 'none',
} as const;
export type PolicyModuleState = (typeof POLICY_MODULE_STATE)[keyof typeof POLICY_MODULE_STATE];

export function policyModuleState(input: {
  moduleExpected: boolean | null;
  phase: SecretModulePhase;
}): PolicyModuleState {
  if (input.moduleExpected !== true) return POLICY_MODULE_STATE.none;
  return input.phase === 'ready' ? POLICY_MODULE_STATE.connected : POLICY_MODULE_STATE.detached;
}

/** 시트가 열려 있는 동안 모듈을 붙여도 바로 [비밀방으로] 가 나타나게 구독한다. */
export function usePolicyModuleState(): PolicyModuleState {
  const moduleExpected = useSecretModuleStore((s) => s.moduleExpected);
  const phase = useSecretModuleStore((s) => s.phase);
  return policyModuleState({ moduleExpected, phase });
}
