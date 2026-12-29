/**
 * Safety Number route · Phase 1 M9 · B4 (PROTOCOL_SPEC § 9.3).
 *
 * expo-router 파일 기반 라우팅 · `router.push('/safety-number/<peer_user_id>')`
 * 로 · 진입. peer 표시 이름은 · 현재 · 노출하지 않는다 (route 파라미터를 · 별도
 * 로 · 넘길 수도 있지만 · 단순성 · 최소권한 원칙에 따라 · null 로 · 넘겨 ·
 * 컴포넌트가 · conversationId 를 · 보여주도록 · 위임한다). 후속 슬라이스에서 ·
 * 친구/방 store 를 · 참조해 · 이름 lookup 을 · 도입한다.
 */

import { useLocalSearchParams } from 'expo-router';

import { SafetyNumberScreen } from '@/features/chats/components/safety-number-screen';

export default function SafetyNumberRoute() {
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  return <SafetyNumberScreen conversationId={conversationId ?? ''} peerDisplayName={null} />;
}
