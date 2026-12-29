import { Redirect, Stack } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';

import { Toast } from '@/components/toast';
import { AuthLanguageToggle } from '@/features/auth/components/auth-language-toggle';
import { markAuthFlowSeen } from '@/features/module/option-b/use-arm-module-connect';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

/** Auth flow stack. Once authenticated (e.g. right after login), bounce to the app. */
export default function AuthLayout() {
  const status = useAuthStore((state) => state.status);
  // 온보딩 · 로그인을 거쳐 들어가는 탭은 모듈 연결을 5초 기다리지 않는다(`useArmModuleConnect`).
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) markAuthFlowSeen();
  }, [status]);
  if (status === AUTH_STATUS.authenticated) {
    return <Redirect href="/chats" />;
  }
  return (
    <View style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false }} />
      {/* 로그인 전에도 언어를 고를 수 있게 — 화면을 넘겨도 같은 자리에 있도록 스택 위에 하나만. */}
      <AuthLanguageToggle />
      <Toast />
    </View>
  );
}
