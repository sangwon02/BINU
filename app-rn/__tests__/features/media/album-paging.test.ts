/**
 * 사진 묶음 넘기기 판정 — 일반방 · 비밀방 뷰어가 함께 쓰는 규칙.
 */

import { albumPageStep } from '@/features/media/album-paging';

const W = 400; // 화면 너비 — 1/4 = 100px

it.each([
  ['왼쪽으로 1/4 넘게 밀면 다음 장', -120, 0, 1, 1],
  ['오른쪽으로 1/4 넘게 밀면 이전 장', 120, 0, 1, -1],
  ['살짝 밀다 놓으면 제자리', -60, 0, 1, 0],
  ['짧아도 빠르게 튕기면 넘어간다', -30, -900, 1, 1],
  ['첫 장 앞으로는 안 간다', 300, 0, 0, 0],
  ['마지막 장 뒤로는 안 간다', -300, 0, 2, 0],
])('%s', (_label, dx, vx, index, step) => {
  expect(albumPageStep(dx, vx, W, index, 3)).toBe(step);
});
