/**
 * 채팅 목록 탭 넘기기 판정 — 빠르게 쓸면 탭 전환, 천천히 밀면 아니다.
 *
 * 행은 같은 왼쪽 밀기로 Pin/Leave 를 연다. 그래서 속도로 가르고, 이 판정을 행과 목록이
 * 같이 쓴다.
 */

import {
  adjacentFilter,
  TAB_FLING_MIN_DISTANCE,
  TAB_FLING_VELOCITY,
  tabFlingDirection,
} from '@/features/chats/chat-list-swipe';

describe('tabFlingDirection', () => {
  it('왼쪽으로 빠르게 쓸면 다음 탭, 오른쪽이면 이전 탭', () => {
    expect(tabFlingDirection(-120, -1500, 0)).toBe('next');
    expect(tabFlingDirection(120, 1500, 0)).toBe('prev');
  });

  it('천천히 밀면 탭을 넘기지 않는다 (행 액션 몫)', () => {
    expect(tabFlingDirection(-120, -(TAB_FLING_VELOCITY - 1), 0)).toBeNull();
  });

  it('너무 짧은 튕김은 무시한다', () => {
    expect(tabFlingDirection(-(TAB_FLING_MIN_DISTANCE - 1), -2000, 0)).toBeNull();
  });

  it('세로가 더 빠르면 스크롤로 본다', () => {
    expect(tabFlingDirection(-120, -1000, 1500)).toBeNull();
  });

  it('밀었다가 반대로 튼 손짓은 넘기지 않는다', () => {
    expect(tabFlingDirection(-120, 1500, 0)).toBeNull();
  });
});

describe('adjacentFilter', () => {
  const order = ['all', 'normal', 'secret'] as const;

  it('한 칸 옆 탭을 준다', () => {
    expect(adjacentFilter(order, 'all', 'next')).toBe('normal');
    expect(adjacentFilter(order, 'secret', 'prev')).toBe('normal');
  });

  it('끝에서는 더 넘어가지 않는다 (돌아 감기 없음)', () => {
    expect(adjacentFilter(order, 'all', 'prev')).toBeNull();
    expect(adjacentFilter(order, 'secret', 'next')).toBeNull();
  });

  it('지금 탭이 목록에 없으면 아무 데도 안 간다', () => {
    expect(adjacentFilter(['all', 'normal'], 'secret', 'next')).toBeNull();
  });
});
