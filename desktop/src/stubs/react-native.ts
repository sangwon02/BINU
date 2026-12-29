// PC 화면이 휴대폰 이모티콘 그림 코드를 그대로 쓴다 — 그중 react-native 를 부르는 곳은 veil-masticon 의
// 앱 상태 · 동작 줄이기 구독뿐이라 아무것도 안 하는 빈 구현으로 바꾼다.
const noSub = { remove: (): void => undefined };

export const AppState = {
  currentState: 'active' as string,
  addEventListener: (_type: string, _listener: (state: string) => void) => noSub,
};

export const AccessibilityInfo = {
  addEventListener: (_type: string, _listener: (on: boolean) => void) => noSub,
  isReduceMotionEnabled: async (): Promise<boolean> => false,
};
