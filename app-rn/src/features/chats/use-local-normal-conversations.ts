/**
 * useLocalNormalConversations · P2-F · 로컬 파생 · 정상 1:1 대화 목록.
 *
 * P2-CD 이후 서버 `/conversations` 는 그룹 (정상 + 비밀 그룹) 과 비밀 1:1 만 반환
 * 한다. 정상 1:1 은 서버 방 개념이 없어 서버 응답에 나타나지 않으므로 · 채팅 홈
 * 목록에 · 표시되게 하려면 · 앱이 · 로컬에서 · 파생해야 · 한다:
 *   1. `useFriends` · 친구 목록 조회 (서버 SoT · 서로 등록된 관계).
 *   2. `useNormalSignalMessageStore.conversationSummaries` · 로컬 SQLCipher 이력.
 *      appendMessage · 시 · 자동 · 재계산 · 반응적. WS 새 메시지 · 도착 즉시
 *      리스트 자동 갱신 (별도 invalidate 불필요).
 *   3. 두 소스를 · peerUserId (=friend.username) · 축으로 · merge.
 *
 * 반환 항목은 서버 `ConversationSummary` 와 · 같은 shape · 그대로 · 홈 UI 가
 * · 소비할 · 수 · 있도록 · 한다 (아바타 · 이름 · 프리뷰 · 시간 · unread 배지).
 * `conversation_id` · 는 · peer username · type · 은 · `'normal'`.
 *
 * ⚠️ 이력 없는 친구 · 표시 여부
 *   기본 · 이력이 · 하나라도 · 있는 친구만 · 노출한다 (`hasHistory=true`). 이력
 *   없는 친구는 · 친구 탭 · 프로필에서 · 진입 · 첫 메시지 · 왕복 후 · 목록에 ·
 *   자동 · 등장. 이력 없는 친구까지 · 목록에 · 채우면 · 친구 수 많은 유저는 ·
 *   목록이 · 항상 · 붐빈다 (Signal · Telegram · 동일 규율). `includeEmpty=true`
 *   옵션으로 · 필요 시 · 켤 수 · 있음.
 */

import { useMemo, useEffect } from 'react';

import { useFriends, useSentFriendRequests } from '@/api/hooks/useFriends';
import type { ConversationSummary } from '@/api/schemas/conversations';
import type { FriendSummary } from '@/api/schemas/friends';
import { mergeAddedPeople } from '@/features/friends/follow-model';
import { useAuthStore } from '@/store/auth-store';

import type { NormalConversationSummary } from './normal-message-db';
import { presentSummaryPreview } from './normal-sealed-present';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';

/**
 * DAO row · friend metadata · peer username · 3 요소 · merge 결과. UI 가 · 아바타
 * · 프리뷰 · unread 를 · 렌더할 수 있는 · 최소 · shape.
 *
 * ⚠️ `peerUserId` 는 · 정상 채팅의 · 저장 축이자 · 서버 라우팅 축 (=friend.username).
 * 서버 uuid 가 · 아니라 · handle 문자열 이므로 · 라우팅 시 · 그대로 · 넘길 수 있다.
 */
export interface LocalNormalConversationRow {
  peerUserId: string;
  peerNickname: string;
  peerHandle: string | null;
  lastMessageText: string | null;
  lastMessageAt: number | null;
  unreadCount: number;
  /** 로컬 SQLCipher · 대화 이력이 · 하나라도 · 있는가. 정렬/필터에 · 사용. */
  hasHistory: boolean;
  /** 일반 1:1 모듈 보호 — 미리보기가 보호된 작성자의 글(검색에서 뺀다). */
  protectedPreview?: true;
}

export interface UseLocalNormalConversationsOptions {
  /**
   * 이력 없는 친구도 · 목록에 · 포함할지. 기본 false. UI 가 "친구 · 전원 · 노출"
   * · 모드를 · 지원할 · 때 · 켠다.
   */
  includeEmpty?: boolean;
}

export interface UseLocalNormalConversationsResult {
  rows: LocalNormalConversationRow[];
  /** 홈 리스트 · 병합에 · 바로 · 넘길 수 · 있는 · ConversationSummary 배열. */
  asConversationSummaries: ConversationSummary[];
  /** 친구 목록 서버 fetch · 중 · 여부. rows 는 · 이력만으로도 · 채워질 수 · 있음. */
  friendsLoading: boolean;
}

/**
 * 훅 본체. friend list · store summaries · 를 · 병합하고 · ConversationSummary
 * 배열까지 · 함께 · 반환한다 (홈 리스트 · 병합에 · 그대로 · 사용).
 */
export function useLocalNormalConversations(
  options: UseLocalNormalConversationsOptions = {},
): UseLocalNormalConversationsResult {
  const { includeEmpty = false } = options;

  const friendsQuery = useFriends();
  const friends = friendsQuery.data;
  // 한쪽으로 추가한 사람(보낸 줄의 `following`, 2026-10-27)도 친구처럼 이름을 가져온다 — 친구
  // 탭에 같이 보이는 사람인데 대화 목록에서만 난수 아이디로 보이면 안 된다. 옛 서버면 보낸 줄이
  // 전부 요청이라 아무것도 더해지지 않는다.
  const sentRequests = useSentFriendRequests().data;
  const storedSummaries = useNormalSignalMessageStore((s) => s.conversationSummaries);
  const dao = useNormalSignalMessageStore((s) => s.dao);
  const loadAllSummaries = useNormalSignalMessageStore((s) => s.loadAllSummaries);
  const currentUserId = useAuthStore((s) => s.username);
  // 일반 1:1 모듈 보호(UI 방식) — 보호된 마지막 메시지는 내 글만 미리보기에 보여 주고, 남의 글은 늘 '가려진
  // 메시지'다(저장소에는 원문 그대로). 목록은 상대 모듈을 서버에 다시 묻지 않아서, 실시간 신호로 풀어 주면 확인이
  // 끝난 뒤에도 글이 남았다(2026-12-11).
  const summaries = useMemo(() => {
    if (!storedSummaries.some((s) => s.sealedPreview !== undefined)) return storedSummaries;
    const me = currentUserId.toLowerCase();
    const unlocked = (authorId: string): boolean => authorId.toLowerCase() === me;
    return storedSummaries.map((s) =>
      s.sealedPreview === undefined
        ? s
        : { ...s, lastMessagePreview: presentSummaryPreview(s, unlocked) },
    );
  }, [storedSummaries, currentUserId]);

  // DAO 가 · 바인딩된 · 직후 · 한 번 · summary hydrate. 이후 · append 는 · store
  // 가 · 자동 재계산 (`refreshSummaries`) 하므로 · 여기서 · 반복 호출은 · 불필요.
  // dao 참조가 · 바뀔 때 (재로그인 · rebind) · 만 · 재실행.
  useEffect(() => {
    if (dao === null) return;
    void loadAllSummaries().catch(() => {
      // best-effort — 실패해도 · WS 첫 메시지 · 도착 시 · appendMessage 가 · 재계산.
    });
  }, [dao, loadAllSummaries]);

  return useMemo(
    () =>
      mergeFriendsAndSummaries(
        mergeAddedPeople(friends ?? [], sentRequests),
        summaries,
        currentUserId,
        includeEmpty,
      ),
    [friends, sentRequests, summaries, currentUserId, includeEmpty],
  );
}

// --- pure merge (unit-testable) ---------------------------------------------

/**
 * 순수 · merge 함수. 훅 · 밖에서 · 유닛 테스트 · 가능 · React 의존 없음.
 *
 * 정렬 규율:
 *   - 이력 있는 방 · lastMessageAt DESC (없으면 · 뒤).
 *   - 이력 없는 방 (includeEmpty=true 일 때만 · 포함) · nickname · ASC.
 *   - 자기 자신 · 항목은 · 항상 · 제외 (친구 목록에 · 자기가 · 있을 리 없지만 방어).
 */
export function mergeFriendsAndSummaries(
  friends: FriendSummary[],
  summaries: NormalConversationSummary[],
  currentUserId: string,
  includeEmpty: boolean,
): UseLocalNormalConversationsResult {
  const summaryByPeer = new Map<string, NormalConversationSummary>();
  for (const s of summaries) {
    // ⚠️ 방어 · 자기 자신 · 축의 · 이력은 · 세지 않는다 (있으면 · 데이터 오염).
    if (currentUserId.length > 0 && s.peerUserId === currentUserId) continue;
    summaryByPeer.set(s.peerUserId, s);
  }

  const rows: LocalNormalConversationRow[] = [];
  const seenPeer = new Set<string>();

  for (const friend of friends) {
    // 자기 자신 · 방어.
    if (currentUserId.length > 0 && friend.username === currentUserId) continue;
    if (seenPeer.has(friend.username)) continue;
    seenPeer.add(friend.username);

    const summary = summaryByPeer.get(friend.username);
    const hasHistory = summary !== undefined && summary.lastMessageAt !== null;

    if (!hasHistory && !includeEmpty) continue;

    rows.push({
      peerUserId: friend.username,
      peerNickname: friend.nickname,
      peerHandle: friend.handle ?? null,
      lastMessageText: summary?.lastMessagePreview ?? null,
      lastMessageAt: summary?.lastMessageAt ?? null,
      unreadCount: summary?.unreadCount ?? 0,
      hasHistory,
      ...(summary?.sealedPreview !== undefined && { protectedPreview: true as const }),
    });
  }

  // 이력은 · 있는데 · 친구 목록에 · 없는 · peer · 도 · 포함한다 (친구 · 삭제 후 ·
  // 로컬 이력만 · 남은 · 케이스). username · 을 · 그대로 · nickname 대체.
  for (const summary of summaries) {
    if (currentUserId.length > 0 && summary.peerUserId === currentUserId) continue;
    if (seenPeer.has(summary.peerUserId)) continue;
    seenPeer.add(summary.peerUserId);
    if (summary.lastMessageAt === null) continue;
    rows.push({
      peerUserId: summary.peerUserId,
      peerNickname: summary.peerUserId,
      peerHandle: null,
      lastMessageText: summary.lastMessagePreview,
      lastMessageAt: summary.lastMessageAt,
      unreadCount: summary.unreadCount,
      hasHistory: true,
      ...(summary.sealedPreview !== undefined && { protectedPreview: true as const }),
    });
  }

  rows.sort((a, b) => {
    // 이력 있는 것 · 먼저 · lastMessageAt DESC.
    if (a.hasHistory !== b.hasHistory) return a.hasHistory ? -1 : 1;
    if (a.hasHistory && b.hasHistory) {
      const at = a.lastMessageAt ?? 0;
      const bt = b.lastMessageAt ?? 0;
      if (at !== bt) return bt - at;
    }
    // 동률 · 이력 없음 · nickname · ASC (한글 · 사전순).
    return a.peerNickname.localeCompare(b.peerNickname);
  });

  const asConversationSummaries = rows.map((row) => rowToConversationSummary(row, currentUserId));

  return {
    rows,
    asConversationSummaries,
    friendsLoading: false,
  };
}

/**
 * `LocalNormalConversationRow` · → · 서버 · `ConversationSummary` shape 로 · 변환.
 * 홈 리스트 · UI · (`toConversationRow`) · 가 · 서버 응답과 · 로컬 파생을 · 구별
 * 없이 · 같은 파이프라인으로 · 렌더한다.
 *
 * 결정 사항:
 *   - `conversation_id` = peerUserId · (=friend.username · 정상 채팅의 · 저장 축).
 *   - `type` = `'normal'` · toConversationRow · 가 · 그룹/비밀 분기.
 *   - `participant_user_ids` = [self, peer] · toConversationRow · 상대 표시명 · 추출용.
 *   - `title` = `peerNickname` · 레거시 패리티 (1:1 행 제목 = 상대 닉네임).
 *     비어 있으면 · toConversationRow 가 · participants · 로 · fallback.
 *   - `last_message_preview` · `last_message_at` · `unread_count` · 그대로.
 *   - `last_message_at` · number(ms) → ISO string · (chats-model formatTimeLabel 규약).
 */
function rowToConversationSummary(
  row: LocalNormalConversationRow,
  currentUserId: string,
): ConversationSummary {
  const participants: string[] = [];
  if (currentUserId.length > 0) participants.push(currentUserId);
  participants.push(row.peerUserId);
  return {
    conversation_id: row.peerUserId,
    type: 'normal',
    // 1:1 행 제목 = 상대 닉네임 (레거시 패리티 · 서버가 1:1 방을 더 이상 내려주지
    // 않으므로 여기서 안 채우면 목록 제목·아바타 이니셜이 raw username 으로 표시).
    // 닉네임이 비어 있으면 chats-model `title?.trim() || others.join(', ')` 가
    // participant(=peer username) 로 폴백한다.
    title: row.peerNickname,
    participant_user_ids: participants,
    last_message_preview: row.lastMessageText,
    ...(row.protectedPreview === true && { protected_preview: true }),
    last_message_at: row.lastMessageAt !== null ? new Date(row.lastMessageAt).toISOString() : null,
    unread_count: row.unreadCount,
    receipt_status: null,
    lock_state: null,
    secret_visible: null,
    owner_username: null,
    notice: null,
    notice_set_at: null,
    notice_set_by: null,
    image_url: null,
    description: null,
    is_owner_only_post: null,
    max_members: null,
    my_role: null,
    member_count: null,
  };
}
