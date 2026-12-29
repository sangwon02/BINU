/**
 * 탭 셸(친구 · 채팅)이 이번 실행에서 한 번이라도 보였나 (2026-10-27).
 *
 * 앱이 꺼진 상태에서 링크로 화면이 바로 열리면 그 아래에는 (app) 레이아웃이 깔아 둔 탭이 있지만
 * 아직 한 번도 보이지 않았다. 앱을 쓰다가 연 경우와 스택 모양이 같아서, "링크로 막 켜졌나" 는
 * 이 표시로만 가린다 — QR 화면들의 ‹ 가 쓴다(`back-to-friends.ts`).
 */
let shown = false;

/** 탭 셸이 앞으로 나왔다 — `(tabs)/_layout.tsx` 가 포커스 때 부른다. */
export function markTabsShown(): void {
  shown = true;
}

export function haveTabsBeenShown(): boolean {
  return shown;
}

/** 테스트 전용 — 앱을 새로 켠 상태로. */
export function __resetTabsShownForTest(): void {
  shown = false;
}
