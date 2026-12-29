/**
 * 채팅 목록 탭 넘기기 — 목록을 **빠르게** 좌우로 쓸면 옆 탭으로 간다 (2026-10-17).
 *
 * 왼쪽으로 쓸면 All → General → Secret, 오른쪽으로 쓸면 반대. 끝에서 더 쓸어도 넘어가지
 * 않는다(돌아 감기 없음).
 *
 * ## 왜 "빠르게" 인가
 *
 * 목록 행은 이미 **왼쪽으로 밀면 Pin/Leave** 가 열린다(`SwipeableChatRow`). 같은 손짓을
 * 둘이 나눠 쓰므로 속도로 가른다 — 천천히 밀면 행 액션, 빠르게 쓸면 탭 전환. 판정은 손을
 * 뗀 순간의 속도로 한 번만 한다.
 *
 * 행 위에서 쓸면 행 제스처가 판정하고, 행이 없는 곳(탭 줄 · 아래 빈 칸 · 빈 목록)은 목록을
 * 감싼 제스처가 판정한다. 둘 다 같은 함수를 써야 어디서 쓸든 같은 감도로 넘어간다.
 */

export type TabFlingDirection = 'next' | 'prev';

/** 손을 뗄 때 가로 속도가 이보다 빨라야 탭 전환이다 (px/s). 이보다 느리면 행 액션. */
export const TAB_FLING_VELOCITY = 800;
/** 이보다 짧게 움직였으면 손가락 떨림으로 보고 넘기지 않는다 (px). */
export const TAB_FLING_MIN_DISTANCE = 40;

/**
 * 손을 뗀 순간의 움직임이 탭을 넘기는 "쓸기" 인지. 아니면 null.
 *
 * 제스처 콜백(UI 스레드)에서 바로 부르므로 worklet 이다.
 */
export function tabFlingDirection(
  translationX: number,
  velocityX: number,
  velocityY: number,
): TabFlingDirection | null {
  'worklet';
  if (Math.abs(velocityX) < TAB_FLING_VELOCITY) return null;
  if (Math.abs(translationX) < TAB_FLING_MIN_DISTANCE) return null;
  // 세로가 더 빠르면 스크롤하다 기운 손이다.
  if (Math.abs(velocityY) > Math.abs(velocityX)) return null;
  // 끝에 방향을 튼 손짓(밀었다가 되돌림)은 넘기지 않는다.
  if (Math.sign(translationX) !== Math.sign(velocityX)) return null;
  return velocityX < 0 ? 'next' : 'prev';
}

/** 지금 탭에서 한 칸 옆 탭. 끝이거나 지금 탭이 목록에 없으면 null. */
export function adjacentFilter<T>(
  order: readonly T[],
  current: T,
  direction: TabFlingDirection,
): T | null {
  const index = order.indexOf(current);
  if (index < 0) return null;
  return order[index + (direction === 'next' ? 1 : -1)] ?? null;
}
