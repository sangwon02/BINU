import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { useFriends } from '@/api/hooks/useFriends';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useToastStore } from '@/components/toast';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import {
  toConversationRow,
  withPeerDisplayTitle,
  type ChatRow,
} from '@/features/chats/chats-model';
import {
  CHATS_FILTER,
  filterChatRows,
  isModuleBonded,
  sortChatRowsWithPins,
  unreadCountByFilter,
  visibleFilterChips,
  type ChatsFilter,
} from '@/features/chats/chats-selectors';
import { conversationOpenRoute, NEW_CONVERSATION_ROUTE } from '@/features/chats/entry-routes';
import { isEpochRoomId } from '@/features/chats/epoch/epoch-room-id';
import { deleteEpochConversation } from '@/features/chats/epoch/use-epoch-conversation';
import { leaveConversation } from '@/features/chats/leave-conversation';
import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';
import { ChatPreviewSheet } from '@/features/chats/components/chat-preview-sheet';
import { useChatPreview } from '@/features/chats/use-chat-preview';
import { usePreviewPeer } from '@/features/chats/use-preview-peer';
import { onlineConversationIds } from '@/features/chats/online-presence';
import { useLocalLastActivity } from '@/features/chats/use-local-last-activity';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useRoomDisplayName, useUserDisplayName } from '@/features/friends/use-display-name';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useT } from '@/features/i18n/language-store';
import { pushOnce } from '@/lib/navigate-once';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';
import { PokeRoomRows } from '@/features/poke/components/poke-room-rows';
import { QaBoardCard } from '@/features/qa-board/components/qa-board-card';

export default function ChatsTab() {
  const t = useT();
  const [filter, setFilter] = useState<ChatsFilter>(CHATS_FILTER.all);
  // RefreshControl 스피너는 사용자가 직접 당겼을 때만 — isRefetching 을 그대로
  // 쓰면 새 메시지마다 도는 백그라운드 invalidate/refetch 에도 상단에 흰
  // 스피너가 번쩍인다.
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const username = useAuthStore((state) => state.username);
  const moduleStatus = useModuleStore((state) => state.status);

  const conversations = useConversationList();
  const resolveAvatarUri = useAvatarResolver();
  // 상단 "요청 N건" 카드 — 0 하드코딩이라 요청이 와도 카드가 뜬 적이 없었다.
  // 이 쿼리는 friend-realtime-sync 가 friend.request.* 에 invalidate 하므로
  // 요청이 오는 즉시 갱신된다(별도 구독 불필요).
  // 행 아바타 온라인 점의 소스 — 친구 탭·프로필(QA#5)과 같은 `is_online` 축이다.
  // 이 쿼리는 friends 탭이 이미 캐시를 채워 두는 같은 키(['friends','list',null])라
  // 대부분 추가 왕복 없이 캐시를 공유한다. 점 계산은 순수 함수
  // (`onlineConversationIds`)에 있다 — 축 규칙과 이유는 그 파일 주석 참조.
  const friends = useFriends();
  const queryClient = useQueryClient();

  // 상단 고정 — 로컬 전용 취향이라 서버에 두지 않는다. 앱 재시작 후에도 유지되도록
  // 첫 마운트에서 SecureStore 에서 한 번 읽어 온다.
  const pinnedIds = usePinnedConversationsStore((s) => s.pinned);
  const togglePin = usePinnedConversationsStore((s) => s.toggle);
  useEffect(() => {
    void usePinnedConversationsStore.getState().hydrate();
    // 잠긴 방 인덱스 — 목록에서 자물쇠를 그리고 미리보기 가림 여부를 동기로 판정한다.
    void useRoomLockStore.getState().hydrate();
    // 눌러서 보기 인덱스. `useRoomPolicy` 도 스스로 부르지만, hydrate 전에는 본문을
    // 가리는 fail-safe 라 여기서 미리 읽어 두면 첫 방 진입에서 깜빡이지 않는다.
    void useTapToRevealStore.getState().hydrate();
  }, []);

  // 나가기 확인 — 목록 스와이프와 미리보기 시트가 같은 창 · 같은 경로를 탄다. 파괴적
  // 동작이라 반드시 확인을 받고, 비밀방은 로컬 메시지와 룸 키가 영구 삭제된다는 점을
  // 분명히 알린다. 2026-09-29 목업: 확인 **모달**(Cancel = 닫고 유지 · Leave = 목록에서
  // 제거) → 나간 뒤 토스트. 예전엔 한글 시스템 Alert 였다.
  const [leaveTarget, setLeaveTarget] = useState<ChatRow | null>(null);
  const leaveWithConfirm = useCallback((row: ChatRow) => setLeaveTarget(row), []);
  const confirmLeave = useCallback(() => {
    const row = leaveTarget;
    setLeaveTarget(null);
    if (row === null) return;
    if (isEpochRoomId(row.id)) {
      void deleteEpochConversation(row.id).catch(() => {
        Alert.alert(
          t('Could not delete the chat', '삭제하지 못했습니다'),
          t('Check your module and try again.', '모듈 연결을 확인한 뒤 다시 시도해 주세요.'),
        );
      });
      return;
    }
    const isSecretRoom = row.isSecret || row.isSecretGroup;
    leaveConversation({
      roomId: row.id,
      isSecret: isSecretRoom,
      username,
      // 일반 1:1 히스토리의 저장 키다 — 없으면 로컬 대화가 안 지워진다.
      ...(row.peerUsername !== null && { peerUserId: row.peerUsername }),
      queryClient,
    });
    useToastStore.getState().show(t('You left the chat.', '채팅방을 나갔어요.'));
  }, [leaveTarget, username, queryClient, t]);

  const lockedIds = useRoomLockStore((s) => s.locked);
  const preview = useChatPreview(username);
  const openChatRoom = useOpenChatRoom();
  // 시트 상단 고정 카드에 들어갈 상대 프로필(이름 · @핸들 · 상태메시지 · 사진 · 접속).
  const previewPeer = usePreviewPeer(preview.row);
  // 목록 순서 기준 — 서버 last_message_at 은 E2EE 경로에서 안 움직인다.
  const localActivityAt = useLocalLastActivity();

  // 서버(SoT) 우선, 없으면 로컬 캐시 — 방 화면과 **같은 훅**을 쓴다(폴백이 한 곳에만
  // 있으면 다른 화면이 오프라인에서 조용히 망가진다). 캐시 write-through 도 그 안에서
  // 하므로 이 화면이 갱신을 받은 적이 없어도 캐시가 찬다.
  // ⚠️ 메모한다. 이 화면은 WS 수신 · 쿼리 갱신 · 온라인 점 갱신마다 리렌더되는데,
  // 메모가 없으면 그때마다 전체 목록을 다시 매핑·정렬해 **새 배열**을 FlatList 에
  // 넘긴다(= 모든 행 리렌더). `conversations.list` 는 이제 안정 참조다.
  /**
   * username → 닉네임. 방장 배지가 난수 아이디(`uxe99po2s1p6x`)를 그대로 찍고 있던
   * 것을 고치기 위한 것이다 (2026-08-17). 순수 모델(`toConversationRow`)은 친구
   * 캐시에 접근할 수 없어 화면 층이 채운다.
   *
   * 친구 캐시만 보던 시절에는 친구가 아닌 방장이 여전히 난수로 보였다 — 이제 앱 공용 저장소 ·
   * 프로필 조회까지 본다(`useUserDisplayName` · 2026-10-27).
   */
  const resolveName = useUserDisplayName();
  // 미리보기 시트의 말풍선 이름 — 단톡이면 그 방 명부까지 본다(방 화면과 같은 리졸버).
  const previewRoomId =
    preview.row?.isGroup === true && !preview.row.isSecretGroup ? preview.row.id : '';
  const resolvePreviewName = useRoomDisplayName(previewRoomId);

  const rows = useMemo(
    () =>
      conversations.list.map((summary) => {
        // 1:1 제목이 상대 아이디 그대로면(친구가 아닌 사람이 먼저 보낸 방) 같은 리졸버로 닉네임을
        // 찾는다 (2026-10-27 · `withPeerDisplayTitle`). 미리보기 시트도 이 행을 받는다.
        const row = withPeerDisplayTitle(toConversationRow(summary, username, t), resolveName);
        // 방장이 나면 배지가 "내가 방장" 이라 이름을 안 쓴다. 남이면 닉네임을
        // 찾아 넣고, 친구가 아니라 못 찾으면 null 로 두어 뷰가 username 으로
        // 떨어지게 한다 (난수라도 아무것도 없는 것보다 낫다).
        const owner = row.ownerUsername;
        if (owner === null || row.isOwnedByMe) return row;
        const label = resolveName(owner);
        return { ...row, ownerLabel: label !== owner ? label : null };
      }),
    [conversations.list, username, resolveName, t],
  );

  // 온라인 점은 필터 이전의 전체 rows 축으로 계산한다 — 필터를 바꿔도 같은 방의
  // 점이 나타났다 사라졌다 하지 않는다(집합에 여분 id 가 있어도 뷰는 has 만 본다).
  const onlineIds = useMemo(() => onlineConversationIds(rows, friends.data), [rows, friends.data]);

  // 네트워크가 안 닿는 상태에서도 목록을 감추지 않는다: 저장된 목록을 그대로 띄우고
  // 위에 배너로 상태만 알린다.
  const offline = conversations.offline;

  const onManualRefresh = async () => {
    setManualRefreshing(true);
    try {
      // 친구 목록도 함께 — 온라인 점이 이 스냅샷에서 나오므로, 친구 탭과 똑같이
      // "당기면 접속 상태도 새로" 가 성립해야 한다.
      await Promise.all([conversations.refetch(), friends.refetch()]);
    } finally {
      setManualRefreshing(false);
    }
  };

  // Fall back to "전체" if the active chip is no longer offered (e.g. the secret
  // chip vanished when the module turned off).
  // `t` 는 언어가 바뀔 때만 바뀐다 — 칩 라벨이 표시 언어를 따라가도록 다시 계산한다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filterChips = useMemo(() => visibleFilterChips(moduleStatus), [moduleStatus, t]);
  const activeFilter = filterChips.some((chip) => chip.filter === filter)
    ? filter
    : CHATS_FILTER.all;

  const moduleReady = isModuleBonded(moduleStatus);
  // 탭 배지(All / General / Secret) 는 **필터 이전의 전체 행**에서 나온다 — 뷰가 받는
  // 배열은 이미 활성 필터로 걸러져 있어서 다른 탭의 합을 낼 수 없다. 로컬 추적분까지
  // 합치는 규칙(서버 값과의 max)은 행 배지와 같은 함수를 쓴다.
  const localUnread = useUnreadStore((s) => s.counts);
  const unreadByFilter = useMemo(
    () => unreadCountByFilter(rows, localUnread, { moduleReady }),
    [rows, localUnread, moduleReady],
  );
  // FlatList 에 넘기는 최종 배열 — 같은 이유로 메모한다 (위 `rows` 주석).
  const visibleRows = useMemo(
    () =>
      sortChatRowsWithPins(
        filterChatRows(rows, activeFilter, { moduleReady }),
        pinnedIds,
        localActivityAt,
      ),
    [rows, activeFilter, moduleReady, pinnedIds, localActivityAt],
  );

  return (
    <>
      <ChatsHomeView
        listHeader={
          <>
            {/* 열린 콕 채팅(2026-11-11) — 나가면 바로 사라지는 1회성 방이라 대화 목록 위에 따로. */}
            <PokeRoomRows />
            <QaBoardCard />
          </>
        }
        moduleBonded={moduleReady}
        rows={visibleRows}
        // 오프라인이면 스피너를 돌리지 않는다 — 연결이 없는데 도는 스피너는 곧
        // 돌아온다는 거짓말이다. 대신 아래 offline 카피가 상황을 말한다.
        loading={conversations.loading && !offline}
        isError={conversations.isError}
        onlineConversationIds={onlineIds}
        offline={offline}
        refreshing={manualRefreshing}
        onRefresh={() => void onManualRefresh()}
        onRetry={() => void conversations.refetch()}
        resolveAvatarUri={resolveAvatarUri}
        pinnedIds={pinnedIds}
        onTogglePin={togglePin}
        onLeave={leaveWithConfirm}
        filter={activeFilter}
        filterChips={filterChips}
        unreadByFilter={unreadByFilter}
        onFilterChange={setFilter}
        onOpenConversation={(row) => {
          // 연속 탭을 한 번으로 접는다 — 두 번 밀리면 화면이 두 겹 쌓여 뒤로가기도
          // 비밀번호 입력도 두 번 하게 된다. 가드 키는 rowKey — bare id 는 같은
          // 상대의 일반/비밀 1:1 이 공유해서, id 로 접으면 한 방을 열고 800ms 안에
          // 다른 방을 여는 정상 조작까지 씹혔다. 라우팅은 그대로 bare id 를 쓴다.
          //
          // 2026-10-21 · `useOpenChatRoom` 이 같은 키(일반/비밀을 가르는 방 키)로 접고, 늦게
          // 처리된 연타는 "이미 그 방이 맨 위" 로 한 번 더 막는다.
          openChatRoom(
            conversationOpenRoute(
              row.id,
              row.isSecret,
              row.isSecretGroup,
              row.peerUsername ?? undefined,
            ),
          );
        }}
        onOpenSearch={() => router.push('/search')}
        onOpenMenu={() => router.push(NEW_CONVERSATION_ROUTE)}
        onOpenSettings={() => pushOnce('/settings')}
        lockedIds={lockedIds}
        onPreview={preview.open}
      />
      <ChatPreviewSheet
        row={preview.row}
        state={preview.state}
        pinned={preview.row !== null && pinnedIds[preview.row.rowKey] !== undefined}
        peer={previewPeer}
        // 그룹 미리보기의 발신자 이름 — 목록 행이 쓰는 것과 **같은** 표(닉네임 우선)다.
        // 없으면 시트가 senderId(난수 username)를 그대로 찍는다.
        resolveSenderName={resolvePreviewName}
        resolveSenderAvatar={resolveAvatarUri}
        onClose={preview.close}
        onOpen={() => {
          const row = preview.row;
          preview.close();
          if (row) {
            openChatRoom(
              conversationOpenRoute(
                row.id,
                row.isSecret,
                row.isSecretGroup,
                row.peerUsername ?? undefined,
              ),
            );
          }
        }}
        // 스펙: Pin 을 고르면 목록 최상단으로 올라가고(핀 아이콘 표시), Unpin 이면
        // 고정이 풀려 최신 메시지 기준 자리로 돌아간다. 정렬은 `sortChatRowsWithPins`
        // 가 이미 그렇게 한다 — 여기서는 같은 축(rowKey)으로 토글만 한다.
        onTogglePin={() => {
          // rowKey 축 — 목록 스와이프의 onTogglePin(뷰가 rowKey 를 넘긴다)과 같은
          // 키여야 한 방을 두 경로에서 고정/해제해도 상태가 하나로 움직인다.
          if (preview.row) togglePin(preview.row.rowKey);
          preview.close();
        }}
      />
      <ConfirmDialog
        visible={leaveTarget !== null}
        title="Leave Chat"
        body={
          leaveTarget !== null && (leaveTarget.isSecret || leaveTarget.isSecretGroup)
            ? t(
                'You will leave this secret chat. Your room key and the messages on this device will be permanently deleted.',
                '비밀 채팅방에서 나갑니다. 방 키와 이 기기에 있는 메시지가 영구히 삭제돼요.',
              )
            : t(
                'You will leave this chat and it will be removed from your chat list.',
                '채팅방에서 나가고 채팅 목록에서도 사라져요.',
              )
        }
        confirmLabel={t('Leave', '나가기')}
        testIDPrefix="chat-leave"
        closeLabel={t('Close', '닫기')}
        onConfirm={confirmLeave}
        onDismiss={() => setLeaveTarget(null)}
      />
    </>
  );
}
