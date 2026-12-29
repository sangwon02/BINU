import { Redirect, useLocalSearchParams } from 'expo-router';

import { CHATS_LIST_ROUTE, conversationOpenRoute } from '@/features/chats/entry-routes';

/**
 * Legacy `/gate/[conversationId]` — Option B 컷오버로 은퇴한 라우트의 Redirect 스텁.
 *
 * 앱 내부 배선은 전부 `/chat/[conversationId]?secret=1` (SecretModuleGate +
 * SecretE2eeChatThread/SecretE2eeGroupThread) 로 직행한다 — `entry-routes.ts`
 * `conversationOpenRoute` · `new-conversation.ts` `conversationRoute` 가 정본.
 * 하지만 expo-router 파일 라우트라 옛 딥링크/캐시된 알림으로는 여전히 도달할 수
 * 있는데, 예전 LockedRoomGateScreen 은 `SoftwareModuleSession.unlockConversation`
 * (레거시 wrapped_room_key 언랩) 을 강제해서 Option B(K_author 기반)에서는 100%
 * "내 방 키를 가져오지 못했습니다" 실패 화면에 갇혔다. 그래서 화면 대신 정본
 * 라우트로 즉시 교체(Redirect=replace)만 한다 — 모듈 언랩은 SecretModuleGate 가,
 * 방별 PIN 도 같은 게이트가 이어받으므로 잠금은 사라지지 않는다.
 *
 * 옛 `created=1` 파라미터는 소비자가 없어 버린다 (mock seed 경로 전용이었다).
 * Phase 3 롤백 절차는 `entry-routes.ts` `conversationOpenRoute` 주석 참고.
 */
export default function LegacyGateRedirect() {
  const { conversationId, peer } = useLocalSearchParams<{
    conversationId: string;
    peer?: string;
  }>();
  if (!conversationId) return <Redirect href={CHATS_LIST_ROUTE} />;
  return <Redirect href={conversationOpenRoute(conversationId, true, false, peer)} />;
}
