import { useEffect, useMemo } from 'react';

import type { ChatRow } from './chats-model';
import type { LocalActivityLookup } from './chats-selectors';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';

/** `lastMessageAt` 만 있으면 되는 최소 모양 — 네 저장소의 summary 가 공유한다. */
interface ActivitySummary {
  lastMessageAt: number | null;
}

/**
 * 방 → 마지막으로 주고받은 시각(ms) 조회기를 만든다.
 *
 * ## 저장 키가 방마다 다르다
 *
 * 이 앱의 고질적인 함정이다 — 일반 1:1 **만** 방 id 가 아니라 상대 user_id 로
 * 저장된다(`use-normal-conversation` 의 `storageKey = peerUserId`).
 *
 *   | 방 종류        | 저장소                       | 키           |
 *   |---------------|-----------------------------|--------------|
 *   | 일반 1:1       | useNormalSignalMessageStore | peerUsername |
 *   | 비밀 1:1       | useSecretSignalMessageStore | roomId       |
 *   | 일반 단톡      | useNormalGroupStore         | roomId       |
 *   | 비밀 단톡      | useSecretGroupMessageStore  | roomId       |
 *
 * ⚠️ 단톡은 store 가 **둘**이다(P2-E 분리) — 비밀 단톡 메시지는 `useNormalGroupStore`
 * 가 아니라 `useSecretGroupMessageStore` 에 산다. 한쪽만 구독하면 비밀 단톡(sg_) 방은
 * 로컬 최근활동이 항상 miss 나서 목록이 안 올라온다.
 *
 * ⚠️ 두 맵을 **절대 합치지 않는다.** 하나로 합쳐 놓고 상대 키를 먼저 찾으면, 같은
 * 상대와의 비밀방이 일반방의 시각을 집어간다 — 그러면 상대가 같은 일반/비밀 두 방이
 * **한 덩어리로 같이 움직인다**. 두 방은 서로 다른 대화이므로 순서도 따로 가야 한다.
 */
export function buildLocalActivityLookup(input: {
  /** 일반 1:1 — `conversationId` 가 곧 상대 user_id. */
  normal: { conversationId: string; lastMessageAt: number | null }[];
  /** 비밀 1:1 — `conversationId` 가 방 id. */
  secret: { conversationId: string; lastMessageAt: number | null }[];
  /**
   * 일반·비밀 단톡 — `groupId` 가 방 id. 두 store 의 summary 를 이어 붙여 넘긴다
   * (방 id 는 전역 유일이라 충돌 없음 — 병합해도 서로의 시각을 집어갈 수 없다).
   */
  groups: ({ groupId: string } & ActivitySummary)[];
}): LocalActivityLookup {
  const normalByPeer = new Map<string, number>();
  const byRoomId = new Map<string, number>();
  const put = (map: Map<string, number>, key: string | null, at: number | null) => {
    if (key === null || key === '' || at === null) return;
    const prev = map.get(key);
    if (prev === undefined || at > prev) map.set(key, at);
  };
  for (const s of input.normal) put(normalByPeer, s.conversationId, s.lastMessageAt);
  for (const s of input.secret) put(byRoomId, s.conversationId, s.lastMessageAt);
  for (const s of input.groups) put(byRoomId, s.groupId, s.lastMessageAt);

  return (row: ChatRow) => {
    // 일반 1:1 만 상대 user_id 로 산다. 비밀 1:1(상대가 같아도 방이 여러 개) ·
    // 일반 단톡 · 비밀 단톡은 전부 방 id 다.
    const isNormalDirect = !row.isSecret && !row.isSecretGroup && !row.isGroup;
    if (!isNormalDirect) return byRoomId.get(row.id) ?? null;
    if (row.peerUsername === null) return null;
    return normalByPeer.get(row.peerUsername) ?? null;
  };
}

/**
 * 방별 "마지막으로 주고받은 시각" — 목록 정렬 기준.
 *
 * 서버 `last_message_at` 은 E2EE 스택에서 움직이지 않는다. `POST /messages/send`
 * 는 봉투를 그대로 중계할 뿐 방의 `last_message_ts` 를 건드리지 않는다(갱신하는
 * 유일한 경로 `_append_log→_update_room_last` 에 E2EE 발신은 도달하지 않는다).
 * 그래서 방금 보낸/받은 메시지가 목록 순서에 반영되지 않고, 오래된 방이 계속 위에
 * 남아 있었다.
 */
export function useLocalLastActivity(): LocalActivityLookup {
  const normalSummaries = useNormalSignalMessageStore((s) => s.conversationSummaries);
  const secretSummaries = useSecretSignalMessageStore((s) => s.conversationSummaries);
  const groupSummaries = useNormalGroupStore((s) => s.groupSummaries);
  const secretGroupSummaries = useSecretGroupMessageStore((s) => s.groupSummaries);

  // 부팅 직후 summary 맵은 비어 있다 — 이걸 불러 주는 곳이 앱 어디에도 없었다.
  // 그대로 두면 앱을 껐다 켠 직후에는 로컬 시각을 전혀 모르고, 방을 한 번씩 열기
  // 전까지 순서가 옛 서버 값으로 되돌아간다.
  //
  // ⚠️ 저장소(SQLCipher)가 열린 **뒤에** 부른다 (2026-10-21 · 아이폰17 재시작 실측).
  // 마운트 때 한 번만 부르면 저장소가 아직 여는 중일 때 `requireDao` 가 던지고 조용히
  // 끝난다 — 메시지는 다 저장돼 있는데 목록 미리보기가 "그룹이 생성되었습니다" 로
  // 돌아가고, 새 메시지가 오거나 방을 열기 전까지 그대로였다.
  const normalDao = useNormalSignalMessageStore((s) => s.dao);
  const secretDao = useSecretSignalMessageStore((s) => s.dao);
  const groupDao = useNormalGroupStore((s) => s.dao);
  const secretGroupDao = useSecretGroupMessageStore((s) => s.dao);
  useEffect(() => {
    if (normalDao !== null)
      void useNormalSignalMessageStore.getState().loadAllSummaries().catch(noop);
  }, [normalDao]);
  useEffect(() => {
    if (secretDao !== null)
      void useSecretSignalMessageStore.getState().loadAllSummaries().catch(noop);
  }, [secretDao]);
  useEffect(() => {
    if (groupDao !== null) void useNormalGroupStore.getState().loadAllSummaries().catch(noop);
  }, [groupDao]);
  useEffect(() => {
    if (secretGroupDao !== null) {
      void useSecretGroupMessageStore.getState().loadAllSummaries().catch(noop);
    }
  }, [secretGroupDao]);

  return useMemo(
    () =>
      buildLocalActivityLookup({
        normal: normalSummaries,
        secret: secretSummaries,
        groups: [...groupSummaries, ...secretGroupSummaries],
      }),
    [normalSummaries, secretSummaries, groupSummaries, secretGroupSummaries],
  );
}

function noop(): void {}
