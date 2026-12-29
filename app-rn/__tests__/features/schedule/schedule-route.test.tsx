/**
 * 옛 `/schedule` 라우트 — 위젯 · Live Activity 가 아직 `binu://schedule` 을 연다(2026-11-03 리뷰).
 *
 * `<Redirect>`(= replace)는 이 화면 자리에 탭 셸을 새로 만들어 [탭, 탭] 이 됐다 — 뒤로가기가 옛 탭 셸로
 * 떨어지고 위젯을 누를 때마다 한 겹씩 쌓였다. 아래에 깔린 탭 셸로 걷어내야(dismissTo) 한다.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import ScheduleRoute from '@/app/(app)/schedule';

const mockRouter = { navigate: jest.fn(), dismissTo: jest.fn(), replace: jest.fn() };

// 공장은 import 때 돈다 — `mockRouter` 는 그 뒤에 만들어지므로 부를 때 읽는다.
jest.mock('expo-router', () => ({
  router: {
    navigate: (...a: unknown[]) => mockRouter.navigate(...a),
    dismissTo: (...a: unknown[]) => mockRouter.dismissTo(...a),
    replace: (...a: unknown[]) => mockRouter.replace(...a),
    push: () => {},
  },
  useNavigationContainerRef: () => ({
    isReady: () => true,
    getCurrentRoute: () => ({ name: 'schedule' }),
  }),
}));

it('캘린더 탭으로 갈 때 탭 셸을 새로 만들지 않고 아래 셸로 걷어낸다', async () => {
  const view = await render(<ScheduleRoute />);
  expect(mockRouter.dismissTo).toHaveBeenCalledTimes(1);
  expect(mockRouter.dismissTo).toHaveBeenCalledWith('/calendar');
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockRouter.navigate).not.toHaveBeenCalled();
  await view.unmount();
});
