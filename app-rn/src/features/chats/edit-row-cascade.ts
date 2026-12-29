/**
 * 원본을 지울 때 그 **수정본 줄**도 함께 지운다 (2026-10-31).
 *
 * 일반채팅 수정은 원본을 고치지 않고 수정본을 새 메시지로 보낸다(`message-edit.ts`) — 인용 = 고치기 전
 * 글, 본문 = 고친 글. 원본만 지우면 수정본 줄이 남는다:
 *   - 옛 앱은 그 줄을 "고치기 전 글을 인용한 답장" 으로 그대로 보여 준다 — '모두에게서 삭제' 를 해도
 *     고치기 전 글과 고친 글이 둘 다 남는다.
 *   - 이 앱도 그 줄을 숨기기만 하고 DB 에 두어, 채팅 검색에 지운 글이 걸린다.
 *
 * 그래서 원본 작성자가 그 원본을 고친 수정본 줄만 골라 지운다(`isOwnEditOf`). 남의 줄(댓글 · 다른
 * 사람의 수정본)은 건드리지 않는다. 화면에 올린 쪽만 보면 위로 밀려난 수정본을 놓쳐 DB 에서 찾는다
 * (`findEditRowIds`).
 *
 * 저장소는 `isGroup` 으로 고른다 — 안 넘기면 방 id 로(그룹 `g_` 이면 일반 그룹, 아니면 일반 1:1 ·
 * 키는 상대 username). 방 종류를 아는 스레드는 넘긴다. 비밀방은 수정본 줄을 만들지 않는다(K_author
 * 재봉인 수정).
 */

import { isGroupConversationId } from '@/crypto/group/group-identity';

import { InMemoryNormalGroupMessageDao, type NormalGroupMessage } from './normal-group-message-db';
import { useNormalGroupStore } from './normal-group-store-instance';
import { InMemoryNormalMessageDao, type NormalMessage } from './normal-message-db';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';

function devWarn(...args: unknown[]): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) console.warn(...args);
}

/** 원본 `targetId` 를 `authorId` 가 고친 수정본 줄 id. 저장소가 아직 안 열렸거나 실패하면 빈 배열. */
export async function findEditRowIds(
  roomId: string,
  targetId: string,
  authorId: string,
  isGroup: boolean = isGroupConversationId(roomId),
): Promise<string[]> {
  if (roomId === '' || targetId === '' || authorId === '') return [];
  try {
    if (isGroup) {
      const dao = useNormalGroupStore.getState().dao;
      return (await dao?.findEditRowIds?.(roomId, targetId, authorId)) ?? [];
    }
    const dao = useNormalSignalMessageStore.getState().dao;
    return (await dao?.findEditRowIds?.(roomId, targetId, authorId)) ?? [];
  } catch (err) {
    devWarn('[edit-cascade] lookup failed', err);
    return [];
  }
}

/**
 * 원본 `targetId` 를 `authorId` 가 고친 가장 늦은 수정본의 시각 — 없으면 null. 못 보낸 수정본은 빼고
 * (`foldMessageEdits` 와 같다) 봉인 수정본은 센다(봉투도 수정본 꼴이다). 목록 밖(옛 쪽) 원본이 고쳐졌는지 볼 때
 * 쓴다 — 목록은 원본이 없으면 수정본을 숨기기만 한다. 저장소가 아직 안 열렸거나 찾다 실패하면 던진다(안 고친 것으로
 * 치지 않게). `since`(원본의 시각)를 주면 그 뒤 줄만 본다 — 수정본은 원본보다 늦고, 옛 줄마다 방 전체를 훑지 않게.
 */
export async function latestEditAt(
  roomId: string,
  targetId: string,
  authorId: string,
  isGroup: boolean = isGroupConversationId(roomId),
  since?: number,
): Promise<number | null> {
  const rows: ({ timestamp: number; status: string } | null)[] = [];
  if (isGroup) {
    const dao = useNormalGroupStore.getState().dao;
    if (!dao?.findEditRowIds || !dao.loadMessage) throw new Error('edit lookup unavailable');
    for (const id of await dao.findEditRowIds(roomId, targetId, authorId, since))
      rows.push(await dao.loadMessage(roomId, id));
  } else {
    const dao = useNormalSignalMessageStore.getState().dao;
    if (!dao?.findEditRowIds || !dao.loadMessage) throw new Error('edit lookup unavailable');
    for (const id of await dao.findEditRowIds(roomId, targetId, authorId, since))
      rows.push(await dao.loadMessage(id));
  }
  let at: number | null = null;
  for (const r of rows) {
    if (r !== null && r.status !== 'failed') at = Math.max(at ?? r.timestamp, r.timestamp);
  }
  return at;
}

/**
 * 라임이가 지금 목록(최근 쪽)에 없는 옛 1:1 메시지를 읽는다 — 열린 약속 이야기의 앞 줄(`storedTexts`). 원본이 목록
 * 밖이면 목록이 수정본을 접지 못하므로 고친 시각(`latestEditAt`)을 같이 넘긴다. 저장소에 없으면 null(지워졌다 —
 * 라임이가 잊는다). 단 메모리 대체 저장소(암호 DB 를 못 열었다)에 없는 것은 지운 게 아니다 — 모른다(undefined).
 */
export async function loadDirectRowWithEdit(
  messageId: string,
): Promise<(NormalMessage & { editedAt?: number }) | null | undefined> {
  const dao = useNormalSignalMessageStore.getState().dao;
  const row = await dao?.loadMessage?.(messageId);
  if (row === null && dao instanceof InMemoryNormalMessageDao) return undefined;
  if (!row) return row;
  const editedAt = await latestEditAt(
    row.conversationId,
    messageId,
    row.senderId,
    false,
    row.timestamp,
  );
  return editedAt === null ? row : { ...row, editedAt };
}

/** 단톡의 {@link loadDirectRowWithEdit} — 방 저장소에서 같은 규칙. */
export async function loadGroupRowWithEdit(
  groupId: string,
  messageId: string,
): Promise<(NormalGroupMessage & { editedAt?: number }) | null | undefined> {
  const dao = useNormalGroupStore.getState().dao;
  const row = await dao?.loadMessage?.(groupId, messageId);
  if (row === null && dao instanceof InMemoryNormalGroupMessageDao) return undefined;
  if (!row) return row;
  const editedAt = await latestEditAt(groupId, messageId, row.senderId, true, row.timestamp);
  return editedAt === null ? row : { ...row, editedAt };
}

/** 그 수정본 줄들을 이 기기에서 지운다 — 지운 id 를 돌려준다(보낸 쪽은 이 id 로 삭제 신호를 보낸다). */
export async function deleteEditRows(
  roomId: string,
  targetId: string,
  authorId: string,
  isGroup: boolean = isGroupConversationId(roomId),
): Promise<string[]> {
  const ids = await findEditRowIds(roomId, targetId, authorId, isGroup);
  await deleteRowsLocally(roomId, ids, isGroup);
  return ids;
}

/** 이 기기에서만 지운다 — 없는 id 는 저장소가 그냥 넘긴다. */
export async function deleteRowsLocally(
  roomId: string,
  ids: readonly string[],
  isGroup: boolean = isGroupConversationId(roomId),
): Promise<void> {
  if (ids.length === 0) return;
  const store = isGroup ? useNormalGroupStore : useNormalSignalMessageStore;
  for (const id of ids) {
    try {
      await store.getState().deleteMessage(roomId, id);
    } catch (err) {
      devWarn('[edit-cascade] delete failed', err);
    }
  }
}
