import { useLocalSearchParams } from 'expo-router';

import { useConversations } from '@/api/hooks/useConversations';
import { SecureMediaViewerScreen } from '@/features/media/secure-media-viewer-screen';
import { parseMediaAccessStatusToken } from '@/features/media/secure-media-model';

/**
 * Route: /media/{messageId} — full-screen protected-media viewer. `conversationId`
 * locates the message frame (server-confirmed `access_status` + ciphertext) that
 * the viewer decrypts and gates on. The optional `status` param only seeds the
 * gate UI before the messages query resolves — it never unlocks bytes.
 *
 * P2-CD 이후 · 비밀 1:1 · 서버 방 없음 · save-request signal · peer 축 · 발신 ·
 * 필요. 대화 목록 캐시에서 · conversation_type · 조회 · 없으면 · 1:1 (peer 축)
 * 로 · 판정 (그룹은 · 반드시 · 목록에 · 잡히므로 · 없으면 · 1:1 · 이다).
 */
export default function MediaViewerRoute() {
  const { messageId, conversationId, status, secret } = useLocalSearchParams<{
    messageId: string;
    conversationId?: string;
    status?: string;
    secret?: string;
  }>();
  const conversations = useConversations();
  const summary = conversations.data?.find((c) => c.conversation_id === conversationId);
  // secret_group · 이 · 확인되면 · room 축 · 그 외 (secret 1:1 포함) · 는 · peer 축.
  const isPeerAxis = secret === '1' && (summary?.type ?? 'secret') !== 'secret_group';
  return (
    <SecureMediaViewerScreen
      messageId={messageId ?? ''}
      conversationId={conversationId ?? ''}
      initialStatus={parseMediaAccessStatusToken(status)}
      isSecretRoom={secret === '1'}
      isPeerAxis={isPeerAxis}
    />
  );
}
