/**
 * 같은 곳으로의 연속 이동을 한 번으로 접는다.
 *
 * ## 왜 필요한가
 *
 * 목록에서 방을 두 번 빠르게 누르면 `router.push` 가 두 번 나가 **화면이 두 겹** 쌓인다.
 * 겉보기엔 한 번 들어간 것 같지만 뒤로가기를 두 번 눌러야 목록으로 돌아온다. 방이면
 * 층마다 게이트가 있어 **비밀번호를 두 번 물어보고**, 설정처럼 탭이 있는 화면이면
 * 탭 줄까지 두 겹이 된다.
 *
 * 화면이 뜨는 데 시간이 걸리는 동안 사용자가 한 번 더 누르는 건 자연스러운 행동이라
 * "누르지 마세요" 로 해결할 문제가 아니다. 같은 대상이면 짧은 창 안의 재입력을 무시한다.
 *
 * 모듈 전역인 이유: 서로 다른 컴포넌트가 같은 곳으로 이동한다 — 목록 행과 미리보기
 * 시트의 [열기], 대화 탭 헤더와 친구 탭 헤더의 설정 버튼. 컴포넌트 안에 두면 그 둘
 * 사이의 중복은 못 막는다. `features/chats` 가 아니라 `lib` 에 있는 것도 같은 이유다.
 */

import { router, type Href } from 'expo-router';

/** 이 시간 안에 같은 대상으로 다시 이동하려 하면 무시한다. */
export const NAVIGATE_DEBOUNCE_MS = 800;

let lastKey = '';
let lastAt = 0;

/**
 * 이동해도 되는지. 허용하면 내부 상태를 갱신한다(= 부수효과 있음).
 *
 * 다른 대상이면 창과 무관하게 항상 허용한다 — 빠르게 다른 방으로 옮기는 건 막을 이유가
 * 없고, 막으면 "탭이 씹히는" 더 나쁜 경험이 된다.
 */
export function allowNavigate(key: string, now: number = Date.now()): boolean {
  if (key === lastKey && now - lastAt < NAVIGATE_DEBOUNCE_MS) return false;
  lastKey = key;
  lastAt = now;
  return true;
}

/**
 * 가드를 건 `router.push`. 경로 문자열이 그대로 가드 키라, 같은 화면을 가리키는
 * 버튼이 여러 곳에 있어도 서로의 중복까지 같이 막힌다.
 *
 * 경로에 파라미터가 섞이는 곳(방 열기처럼)은 키를 따로 골라야 해서 이 helper 대신
 * `allowNavigate` 를 직접 쓴다.
 */
export function pushOnce(route: Href & string): void {
  if (!allowNavigate(route)) return;
  router.push(route);
}

/** 테스트·로그아웃처럼 상태를 끊어야 할 때. */
export function resetNavigateGuard(): void {
  lastKey = '';
  lastAt = 0;
  lastPushKey = '';
  lastPushAt = 0;
}

// ── 앱 전역 가드 ─────────────────────────────────────────────────────────────
//
// `pushOnce`/`allowNavigate` 는 부르는 곳에서 **골라 써야** 해서, 안 쓴 버튼(프로필 ·
// 친구 추가 · 검색 · 그룹 정보 · 알림 탭 …)은 여전히 두 번 눌리면 두 겹 쌓였다.
// 호출부가 70곳이 넘어 하나씩 바꾸면 새로 생기는 곳에서 또 샌다. 그래서 `router`
// 자체의 push/navigate 를 한 번 감싼다 — `useRouter()` 도 **같은 객체**를 돌려주므로
// (expo-router `hooks/useRouter.js`) 한 곳에서 앱 전체가 막힌다.
//
// ⚠️ 상태를 `allowNavigate` 와 **따로** 둔다. 같은 변수를 쓰면 `pushOnce` 가 먼저
// 통과시킨 경로를 바로 뒤의 (감싼) push 가 "같은 대상 연속" 으로 보고 삼켜 버린다.
// replace/back/dismiss 는 감싸지 않는다 — 두 번 불려도 스택이 쌓이지 않는다.

let lastPushKey = '';
let lastPushAt = 0;
let installed = false;

/** href(문자열 또는 { pathname, params }) → 비교용 키. 같은 화면이면 같은 문자열. */
export function hrefKey(href: unknown): string {
  return typeof href === 'string' ? href : JSON.stringify(href);
}

/** 전역 가드의 판정. `allowNavigate` 와 같은 규칙, 다른 상태. */
export function allowPush(href: unknown, now: number = Date.now()): boolean {
  const key = hrefKey(href);
  if (key === lastPushKey && now - lastPushAt < NAVIGATE_DEBOUNCE_MS) return false;
  lastPushKey = key;
  lastPushAt = now;
  return true;
}

/**
 * `router.push` · `router.navigate` 에 가드를 씌운다. 루트 레이아웃에서 모듈 로드 때
 * 한 번 부른다. 여러 번 불려도 한 겹만 씌운다(Fast Refresh 로 레이아웃이 다시 평가될 때).
 */
export function installNavigateGuard(): void {
  if (installed) return;
  installed = true;
  const target = router as unknown as Record<'push' | 'navigate', (...args: unknown[]) => void>;
  for (const method of ['push', 'navigate'] as const) {
    const original = target[method];
    target[method] = (href: unknown, ...rest: unknown[]) => {
      if (!allowPush(href)) return;
      original(href, ...rest);
    };
  }
}
