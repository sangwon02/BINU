import { Tabs, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';

import { PillTabBar } from '@/features/chats/components/pill-tab-bar';
import { ContactRequestPrompt } from '@/features/friends/components/contact-request-prompt';
import { useArmModuleConnect } from '@/features/module/option-b/use-arm-module-connect';
import { markTabsShown } from '@/lib/tabs-shown';

// Land on Chats by default (legacy AppRoot start destination).
export const unstable_settings = { initialRouteName: 'chats' };

/** Three-tab shell with the custom Figma pill bar: Friends → Chats → Calendar. */
export default function TabsLayout() {
  // 모듈 연결은 이 화면에 들어선 지 5초 뒤부터 — 앱이 켜지는 중 "연결됨" 진동 방지.
  useArmModuleConnect();
  // 탭이 한 번이라도 보였다 — 링크로 막 켜진 앱과 쓰던 앱을 가린다(`tabs-shown.ts`).
  useFocusEffect(useCallback(() => markTabsShown(), []));
  return (
    <>
      {/* 보이지 않는 탭(친구 ↔ 채팅)은 다시 그리지 않는다 — 접속 표시 · 새 메시지마다 숨은 탭까지
          그리던 비용을 던다(2026-10-22). 탭을 바꾸면 그때 최신 상태로 그린다. */}
      {/* `initialRouteName` — 갈 탭을 정하지 않고 탭이 뜰 때의 첫 탭. 위젯 · 딥링크로 연 방 아래에
          (app) 레이아웃이 깔아 주는 탭이 그 경우다(2026-10-27). 없으면 선언 순서의 첫 탭(친구)으로
          떠서, 그 방에서 뒤로 가면 채팅 목록이 아니라 친구 탭에 내렸다. 위 `unstable_settings` 는
          링크 경로 계산용이라 여기에 닿지 않는다. */}
      <Tabs
        initialRouteName="chats"
        tabBar={(props) => <PillTabBar {...props} />}
        screenOptions={{ headerShown: false, freezeOnBlur: true }}
      >
        <Tabs.Screen name="friends" />
        <Tabs.Screen name="chats" />
        <Tabs.Screen name="calendar" />
      </Tabs>
      {/* 받은 친구 요청 — 어느 탭에 있어도 모달로 뜬다(2026-10-22 목업). 탭 셸 위에 채팅방이
          열려 있는 동안은 셸이 멈춰(freezeOnBlur) 안 뜨고, 탭으로 돌아오면 그때 뜬다 — 원래도
          채팅 · 친구 탭에서만 띄우는 규칙이다(`useContactRequestPrompt`). */}
      <ContactRequestPrompt />
    </>
  );
}
