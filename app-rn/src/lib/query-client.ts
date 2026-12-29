import { focusManager, QueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';

/**
 * Single app-wide React Query client. Server state (conversations, friends,
 * messages) is fetched through query hooks per the skill conventions; global
 * client state lives in zustand instead of useState/useEffect.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Mobile networks are flaky; one retry mirrors the legacy repos' behavior
      // of a single re-attempt before surfacing an error to the UI.
      retry: 1,
      staleTime: 30_000,
      // 아래 focusManager 는 뒤에서 되풀이 조회를 멈추려고만 쓴다.
      refetchOnWindowFocus: false,
    },
  },
});

// 모듈을 확인하느라 앱이 뒤에서 깨어 있어도(2026-12-11) `refetchInterval` 은 쉰다.
AppState.addEventListener('change', (state) => focusManager.setFocused(state !== 'background'));
