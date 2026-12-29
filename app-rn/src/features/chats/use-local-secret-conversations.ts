/**
 * useLocalSecretConversations · P2-F · 로컬 파생 · 비밀 1:1 대화 목록.
 *
 * P2-CD 이후 · 서버 `/conversations` 는 · 방 개념 폐기 · 비밀 1:1 도 · 서버 응답에
 * 나타나지 않는다 (`normal_e2ee/messages` peer 축 라우팅 · 서버 · 방 · 저장 안 함).
 * 채팅 홈에 · 표시하려면 · 앱이 · 로컬에서 · 파생해야 · 한다:
 *   1. `useFriends` · 친구 목록.
 *   2. `useSecretSignalMessageStore.conversationSummaries` · 로컬 SQLCipher 이력
 *      (K_author 재봉인된 · secret_signal_messages · 테이블 요약).
 *   3. `useSecretPeerConversationsStore` · 방장 각자 생성 방 기록 (task #14) —
 *      **이력이 아직 없는** 방도 목록에 세운다.
 *   4. 세 소스를 **방(roomId) 축**으로 merge.
 *
 * ## 왜 방 축인가 (방장별 방 분리 · 6단계)
 *
 * 예전에는 정상 1:1 과 같은 `mergeFriendsAndSummaries` 를 재사용해 **peer 축**으로
 * 접었다. 방장별 방 분리 이후 같은 상대와 방이 둘이라 그 접기가 곧 **두 방을 한 줄로
 * 합치는 버그**가 된다 (하나는 목록에서 사라지고, 남은 줄의 방장 배지도 둘 중 하나만
 * 맞다). 그래서 이 파일은 그 재사용을 버리고 방 단위로 직접 만든다.
 *
 * 반환은 · `useLocalNormalConversations` 와 동일 shape · `type: 'secret'` 만 차이.
 * `useConversationList` 는 · 로컬 정상 · 로컬 비밀 · 두 개를 · 서버 응답과 · 병합.
 *
 * ⚠️ 이력 없는 친구 전원 노출은 여전히 안 한다 — 방 기록이 있는 peer 만 예외다.
 * "비밀채팅을 시작했다" 는 명시적 사건이 있어야 행이 생긴다.
 */

import { useMemo, useEffect } from 'react';

import { useFriends } from '@/api/hooks/useFriends';
import type { ConversationSummary } from '@/api/schemas/conversations';
import type { FriendSummary } from '@/api/schemas/friends';
import { useAuthStore } from '@/store/auth-store';

import type { NormalConversationSummary } from './normal-message-db';
import { isSecretDirectRoomId, secretDirectOwnerUserId } from './secret-direct-room-id';
import {
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
  type SecretPeerConversationRecord,
} from './secret-peer-conversations-store';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';
import type { UseLocalNormalConversationsResult } from './use-local-normal-conversations';

/**
 * 훅 본체 · `useLocalNormalConversations` 와 대칭 · 다른 점은 store · type 값 ·
 * 그리고 방 기록(union) + owner 채움.
 */
export function useLocalSecretConversations(): UseLocalNormalConversationsResult {
  const friendsQuery = useFriends();
  const friends = friendsQuery.data;
  const summaries = useSecretSignalMessageStore((s) => s.conversationSummaries);
  const dao = useSecretSignalMessageStore((s) => s.dao);
  const loadAllSummaries = useSecretSignalMessageStore((s) => s.loadAllSummaries);
  const currentUserId = useAuthStore((s) => s.username);
  const peerRecords = useSecretPeerConversationsStore((s) => s.records);

  useEffect(() => {
    if (dao === null) return;
    void loadAllSummaries().catch(() => {
      // best-effort · WS 첫 메시지 · 도착 시 · appendMessage 가 · 재계산.
    });
  }, [dao, loadAllSummaries]);

  useEffect(() => {
    // 방 기록은 SecureStore persist — 첫 마운트에서 한 번 hydrate 해 재시작 후에도
    // 이력 없는 방이 목록에 유지되게 한다 (pinned-conversations 와 같은 패턴).
    void useSecretPeerConversationsStore.getState().hydrate();
  }, []);

  useEffect(() => {
    // 메시지 이력이 생긴 방을 기록해 둔다 — 상대가 만든 방은 이게 있어야 목록에 남는다
    // (`SecretPeerConversationRecord.revealedAt`). 한 번만 기록된다.
    const store = useSecretPeerConversationsStore.getState();
    for (const summary of summaries) {
      if (summary.lastMessageAt === null) continue;
      const record = peerRecords[summary.conversationId];
      if (record !== undefined && record.revealedAt === undefined) {
        store.markRevealed(summary.conversationId);
      }
    }
  }, [summaries, peerRecords]);

  return useMemo(
    () => mergeSecretConversations(friends ?? [], summaries, peerRecords, currentUserId),
    [friends, summaries, peerRecords, currentUserId],
  );
}

// --- pure merge (unit-testable) ---------------------------------------------

/**
 * 순수 merge — **방(roomId) 단위**로 목록 행을 만든다. React 의존 없음 · 유닛 테스트 가능.
 *
 * 두 소스가 같은 축(방 id)이라 그대로 맞물린다:
 *   1. 이력 요약(`NormalConversationSummary`) — `conversationId` 가 방 id,
 *      `peerUserId` 가 그 방의 상대다 (DB v3 `peer_user_id` 컬럼).
 *   2. 방 기록(`SecretPeerConversationRecord`) — 키가 방 id, `peer` 가 상대다.
 *      이력이 아직 없는 방(개설 직후 · 시작 신호 수신)도 이 소스로 목록에 선다.
 *
 * ## 방장 판정 — **방 id 도출이 정본** (6단계)
 *
 * 방 id 는 `sd_` + sha256(방장|상대) 라 (방장, 상대) 쌍을 그 자체로 들고 있다. 그래서
 * `resolveSecretDirectOwner` 로 방 id 와 두 이름만 보고 방장을 도출한다 — 두 기기가
 * 같은 방 id 를 보면 반드시 같은 답을 내므로 배지가 어긋날 수 없다.
 *
 * 레코드의 `createdBy` 는 **보조**다. 도출이 안 되는 경우(옛 peer 축 id · self/peer
 * 미상)에만 쓴다. 예전엔 이 값이 유일한 소스라 통지 유실 → 추정 → 두 기기 반대 표시가
 * 났고, 그 문제를 없애려고 도입한 것이 결정적 방 id 다.
 *
 * 로그인 사용자를 모르면(빈 username) 방장을 알아도 null 로 눌러야 한다 — 뷰의 배지
 * 조건은 `ownerUsername` 유무뿐이고 mine/peer 는 `isOwnedByMe` 로 갈리는데, 그 판정
 * (`secretOwnerRole`)은 me 가 비면 null→false 다. 즉 owner 만 실으면 **내가 만든
 * 방인데 "👑 상대가 방장"** 이 그려진다.
 *
 * ## 같은 상대의 두 방이 **둘 다** 떠야 한다
 *
 * 그래서 peer 축 dedup 을 하지 않는다. 제목은 두 방이 똑같은 상대 닉네임이라 목록에서
 * 구분되는 유일한 단서가 방장 배지다 (`chats-model` 의 `isOwnedByMe`).
 * FlatList 키는 `chatRowKey` 가 `종류:conversation_id` 로 만드므로 방 id 가 다른 두
 * 행은 자연히 유일하다.
 */
export function mergeSecretConversations(
  friends: FriendSummary[],
  summaries: NormalConversationSummary[],
  records: Record<string, SecretPeerConversationRecord>,
  currentUserId: string,
): UseLocalNormalConversationsResult {
  const nicknameByUsername = new Map(friends.map((f) => [f.username, f.nickname]));

  /** 방장 = 방 id 도출(정본) · 안 되면 레코드(보조) · 그것도 없으면 null. */
  const ownerOf = (roomId: string, peerId: string): string | null => {
    if (currentUserId.length === 0) return null;
    const derived = secretDirectOwnerUserId(roomId, currentUserId, peerId);
    if (derived !== null && derived.length > 0) return derived;
    const createdBy = records[roomId]?.createdBy?.trim() ?? '';
    return createdBy.length > 0 ? createdBy : null;
  };

  const rows: UseLocalNormalConversationsResult['rows'] = [];
  const asConversationSummaries: ConversationSummary[] = [];
  const seen = new Set<string>();

  const push = (params: {
    roomId: string;
    peerId: string;
    lastMessageText: string | null;
    lastMessageAt: number | null;
    unreadCount: number;
    hasHistory: boolean;
  }): void => {
    const { roomId, peerId } = params;
    if (roomId.length === 0 || peerId.length === 0) return;
    // 자기 자신 방어 — merge 층들과 같은 규율.
    if (currentUserId.length > 0 && peerId === currentUserId) return;
    if (seen.has(roomId)) return;
    seen.add(roomId);

    const nickname = nicknameByUsername.get(peerId)?.trim() || peerId;
    rows.push({
      peerUserId: peerId,
      peerNickname: nickname,
      peerHandle: null,
      lastMessageText: params.lastMessageText,
      lastMessageAt: params.lastMessageAt,
      unreadCount: params.unreadCount,
      hasHistory: params.hasHistory,
    });
    asConversationSummaries.push({
      conversation_id: roomId,
      type: 'secret',
      title: nickname,
      // 목록의 상대 아바타·이름이 이 배열에서 나온다 (`toConversationRow` 의 others).
      participant_user_ids: currentUserId.length > 0 ? [currentUserId, peerId] : [peerId],
      last_message_preview: params.lastMessageText,
      last_message_at:
        params.lastMessageAt !== null && params.lastMessageAt > 0
          ? new Date(params.lastMessageAt).toISOString()
          : null,
      unread_count: params.unreadCount,
      receipt_status: null,
      lock_state: null,
      secret_visible: null,
      owner_username: ownerOf(roomId, peerId),
      notice: null,
      notice_set_at: null,
      notice_set_by: null,
      image_url: null,
      description: null,
      is_owner_only_post: null,
      max_members: null,
      my_role: null,
      member_count: null,
    });
  };

  // (1) 이력이 있는 방 — 최신순 정렬을 위해 먼저 넣는다.
  const withHistory = summaries.filter((s) => s.lastMessageAt !== null);
  withHistory.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
  for (const summary of withHistory) {
    // 상대는 DB 의 `peer_user_id` 축 · 없으면 방 기록에서 되짚는다 (방 id 는 해시라
    // 거기서 상대를 꺼낼 수 없다).
    // 방 id 모양(`sd_…`)이 상대 자리에 올라오면 그건 상대가 아니라 축 오염이다
    // (in-memory backend 가 `peerUserId = conversationId` 로 남긴 행). 버리고 방
    // 기록으로 되짚는다 — 아니면 목록·헤더에 방 id 가 이름으로 박힌다.
    const dbPeer = isSecretDirectRoomId(summary.peerUserId) ? '' : summary.peerUserId;
    const peerId = dbPeer || (records[summary.conversationId]?.peer ?? '');
    push({
      roomId: summary.conversationId,
      peerId,
      lastMessageText: summary.lastMessagePreview,
      lastMessageAt: summary.lastMessageAt,
      unreadCount: summary.unreadCount,
      hasHistory: true,
    });
  }

  // (2) 이력이 아직 없는 방 — 기록만으로 행을 세운다. 정렬 폴백은 만든 시각.
  //     (안 실으면 병합 정렬에서 항상 맨 끝으로 가라앉는다.)
  const recordEntries = Object.entries(records);
  recordEntries.sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));
  for (const [roomId, record] of recordEntries) {
    // 지운 방 표식은 행을 세우지 않는다 (2026-10-20) — 내가 지운 방이 새 메시지도 없이
    // 빈 행으로 되살아나면 안 된다. 상대가 지운 뒤에 새 메시지를 보내면 그 메시지가
    // 위 (1) 의 이력 행으로 세운다 (옛 이력은 지울 때 이미 없어졌다).
    if (isSecretRoomDeleted(record)) continue;
    // 상대가 만든 방은 첫 메시지가 오기 전까지 띄우지 않는다 (2026-10-14) — 상대가
    // 비밀채팅을 열기만 하면 내 목록에 빈 방이 먼저 생겼다. 키 교환(시작 신호 처리)은
    // 그대로 돌고 있어서, 첫 메시지가 오면 위 (1) 이 바로 세운다. 한 번이라도 이력이
    // 있었던 방(`revealedAt`)은 메시지가 다 사라져도 계속 보인다. 방장을 모르면 지금처럼
    // 띄운다.
    const owner = ownerOf(roomId, record.peer);
    const ownedByPeer = owner !== null && owner.toLowerCase() !== currentUserId.toLowerCase();
    if (ownedByPeer && record.revealedAt === undefined) continue;
    push({
      roomId,
      peerId: record.peer,
      lastMessageText: null,
      lastMessageAt:
        Number.isFinite(record.createdAt) && record.createdAt > 0 ? record.createdAt : null,
      unreadCount: 0,
      hasHistory: false,
    });
  }

  return { rows, asConversationSummaries, friendsLoading: false };
}
