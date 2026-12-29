import { useEffect } from 'react';

import { openCalendarTab } from '@/features/schedule/open-calendar-tab';

/**
 * Route: /schedule — 예전 “My Schedule” 목록. 캘린더 탭으로 합쳤다(2026-10-30).
 *
 * 위젯 · Live Activity 는 아직 `binu://schedule` 을 연다. `<Redirect>`(= replace)는 이 화면 자리에 탭 셸을
 * **새로** 만들어 스택이 [탭, 탭] 이 됐다 — 뒤로가기가 앱을 나가지 않고 옛 탭 셸로 떨어지고, 위젯을 누를
 * 때마다 한 겹씩 쌓였다. `openCalendarTab` 은 여기(탭 위 화면)서 `dismissTo` 로 아래에 깔린 탭 셸까지
 * 걷어낸 뒤 캘린더로 바꾼다 — (app) 레이아웃이 탭 셸을 늘 깔아 둔다(`initialRouteName`).
 */
export default function ScheduleRoute() {
  useEffect(() => {
    openCalendarTab();
  }, []);
  return null;
}
