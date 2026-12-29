import { useRouter } from 'expo-router';

import { ChatSearchView } from '@/features/chats/components/chat-search-view';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useChatSearch } from '@/features/chats/use-chat-search';

/**
 * `/search` — 채팅 검색. 스펙: "채팅 목록 상단 text-search Icon 선택 시 채팅 검색
 * 화면으로 이동".
 *
 * 화면은 {@link ChatSearchView}(순수 표시), 상태는 {@link useChatSearch} 가 든다 —
 * 친구 검색(`/friend-search`)과 같은 구성이다.
 *
 * 친구가 걸리면 프로필로, 방이 걸리면 그 방으로 간다. 비밀방은 `conversationOpenRoute`
 * 가 접두(sd_/sg_)를 보고 알맞은 경로를 만든다 — 여기서 갈래를 다시 짜면 안 된다
 * (`secret=1` 없이 열면 방 id 가 상대 id 로 취급돼 전송이 죽는다).
 */
export function ChatSearchScreen() {
  const router = useRouter();
  const openChatRoom = useOpenChatRoom();
  const search = useChatSearch();

  return (
    <ChatSearchView
      query={search.query}
      friendResults={search.friendResults}
      messageResults={search.messageResults}
      recent={search.recent}
      loading={search.loading}
      isError={search.isError}
      onQueryChange={search.setQuery}
      onBack={() => router.back()}
      // 방을 여는 것이 곧 "검색을 완료한 것" 이다 — 그 순간 기록 맨 앞으로 올린다.
      // 기록 행에서 눌러도 같은 경로라, 다시 연 방이 자연히 다시 맨 위로 간다.
      onOpenChat={(entry) => {
        search.recordOpen(entry.row.rowKey);
        // 검색 화면은 걷어낸다 — 방에서 뒤로가기하면 대화 목록으로 (2026-10-21).
        openChatRoom(
          conversationOpenRoute(
            entry.row.id,
            entry.row.isSecret,
            entry.row.isSecretGroup,
            entry.row.peerUsername ?? undefined,
          ),
        );
      }}
      onOpenFriend={(friendId) => router.push(`/friend/${friendId}`)}
      onClearRecent={search.clearRecent}
      onRetry={search.retry}
    />
  );
}
