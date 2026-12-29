import { useEffect } from 'react';

import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import { registerChatKey } from './normal-key-manager';

/**
 * 일반채팅 E2E 디바이스 공개키(`chat_enc_public_key`)를 authed 세션당 1회 서버에
 * 게시한다. 상대가 이 키로 방키를 wrap 해 보낼 수 있어야 하므로, 비밀채팅 모듈과
 * 무관하게 로그인 직후 무조건 등록한다(모듈 없이 동작하는 일반채팅 E2E의 전제조건).
 *
 * `usePushTokenRegistration` 과 동일 규율 — authed 셸에서 마운트, 실패는 swallow +
 * 로그(등록 실패는 "그 상대가 아직 내게 방키를 못 보냄"으로 degrade, 앱을 안 막음).
 * `registerChatKey` 내부에서 `ensureChatKey`(키 생성/로드)를 먼저 수행한다.
 */
export function useChatKeyRegistration(): void {
  const status = useAuthStore((state) => state.status);
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return;
    void registerChatKey().catch((error: unknown) => {
      console.warn('[normal-key] chat key registration skipped:', error);
    });
  }, [status]);
}
