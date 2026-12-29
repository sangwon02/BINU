import { useEffect } from 'react';

import { useSecretModuleStore } from './secret-module-store';

/** 탭 화면에 들어선 뒤 모듈 연결을 시작하기까지 기다리는 시간. */
export const MODULE_CONNECT_DELAY_MS = 5000;

/** 이번 실행에서 온보딩 · 로그인 화면을 거쳤다 — 다음 탭 진입은 기다리지 않고 바로 연결한다. */
let authFlowSeen = false;

/** 로그인 셸((auth))이 뜰 때 부른다. 저장된 세션으로 바로 탭에 들어오는 평소 실행은 안 거친다. */
export function markAuthFlowSeen(): void {
  authFlowSeen = true;
}

/**
 * 탭 화면(친구·채팅 목록)이 처음 뜬 지 5초 뒤에 모듈 연결을 허락한다 (2026-10-04).
 *
 * 로그인이 끝나자마자 BLE 에 붙으면 온보딩에서 넘어오는 동안 "연결됨" 시트와 진동이
 * 터진다 — 사용자 지시: "친구목록 넘어와지고 나서 한 5초 있다가". 탭 레이아웃에서 한 번
 * 부른다. 그 위로 다른 화면을 띄워도 탭 레이아웃은 살아 있으니 타이머는 계속 돈다.
 *
 * 2026-10-05 머지(3738c0b)에서 지워졌다가 2026-10-16 "앱 켜지는 중에 계속 진동" 제보로
 * 되살렸다 — 사용자 결정: "연결 자체를 앱이 켜진 뒤로 미뤄지는 게 맞아".
 */
export function useArmModuleConnect(): void {
  const armed = useSecretModuleStore((s) => s.connectArmed);
  useEffect(() => {
    if (armed) return undefined;
    // 온보딩 · 로그인을 막 마치고 들어왔으면 기다리지 않는다 (2026-11-10 사용자 지시: "온보딩
    // 끝나면 바로"). 평소 앱을 켤 때는 위 5초를 그대로 지킨다.
    if (authFlowSeen) {
      authFlowSeen = false;
      useSecretModuleStore.getState().setConnectArmed(true);
      return undefined;
    }
    const timer = setTimeout(() => {
      useSecretModuleStore.getState().setConnectArmed(true);
    }, MODULE_CONNECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [armed]);
}
