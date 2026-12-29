import { useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';

import { useConversationList } from '@/api/hooks/useConversations';
import { toConversationRow, withPeerDisplayTitle } from '@/features/chats/chats-model';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { CalendarScreen } from '@/features/schedule/calendar-screen';
import { useAuthStore } from '@/store/auth-store';

/**
 * Route: /calendar — 세 번째 탭. `?event=<일정 id>&at=<요청 시각>` 로 열면 그 일정의 날을 고른다(약속 전 알림 ·
 * 겹침 카드). `at` 이 달라야 같은 일정으로 다시 와도 다시 고른다.
 */
export default function CalendarTab() {
  const t = useT();
  const { event, at } = useLocalSearchParams<{ event?: string; at?: string }>();
  const username = useAuthStore((s) => s.username);
  const conversations = useConversationList();
  const openChatRoom = useOpenChatRoom();
  const resolveName = useUserDisplayName();

  // 일정은 일반 방에서만 넣는다 — 일반 1:1 은 상대 username, 단톡은 `g_…`. 이름은 대화 목록과 같게 —
  // 친구가 아닌 사람의 1:1 은 제목이 내부 아이디라 같은 리졸버로 닉네임을 찾는다(`withPeerDisplayTitle`).
  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const summary of conversations.list) {
      const row = withPeerDisplayTitle(toConversationRow(summary, username, t), resolveName);
      if (!row.isSecret && !row.isSecretGroup) map.set(row.id, row.title);
    }
    return map;
  }, [conversations.list, username, t, resolveName]);

  const roomTitle = useCallback((id: string) => titles.get(id) ?? null, [titles]);
  const onOpenRoom = useCallback(
    (id: string) => openChatRoom(conversationOpenRoute(id, false)),
    [openChatRoom],
  );

  return (
    <CalendarScreen
      roomTitle={roomTitle}
      onOpenRoom={onOpenRoom}
      focusEventId={event}
      focusRequest={at}
    />
  );
}
