/**
 * 사진 묶음 넘기기 판정 — 일반방 뷰어와 비밀방 보호 뷰어가 같은 규칙으로 넘어가게 한 곳에 둔다.
 *
 * 손가락을 왼쪽으로 밀면 다음 장(오른쪽에 있던 장이 들어온다), 오른쪽으로 밀면 이전 장.
 * 화면 너비의 1/4 이상 끌었거나 빠르게 튕겼을 때만 넘어가고, 첫 장 앞 · 마지막 장 뒤로는
 * 넘어가지 않는다.
 */

/** 이만큼(화면 너비 비율) 끌면 넘어간다. */
const PAGE_DISTANCE_RATIO = 0.25;
/** 이보다 빠르게 튕기면 짧게 끌어도 넘어간다(px/s). */
const PAGE_FLING_VELOCITY = 600;

/** 손을 뗀 순간 몇 장 움직일지 — -1 이전 · 0 제자리 · +1 다음. */
export function albumPageStep(
  translationX: number,
  velocityX: number,
  width: number,
  index: number,
  count: number,
): -1 | 0 | 1 {
  'worklet';
  const far = width * PAGE_DISTANCE_RATIO;
  if ((translationX < -far || velocityX < -PAGE_FLING_VELOCITY) && index < count - 1) return 1;
  if ((translationX > far || velocityX > PAGE_FLING_VELOCITY) && index > 0) return -1;
  return 0;
}
