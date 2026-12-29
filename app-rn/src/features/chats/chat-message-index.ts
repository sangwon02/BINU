import type { RoomMessageIndex } from './chat-search-model';
import type { ChatRow } from './chats-model';
import { foldMessageEdits } from './message-edit';
import { isSealedBodyText, peekSealedRef, type SealedKind } from './normal-sealed-envelope';
import { loadPreviewSource, previewVisibility } from './use-chat-preview';

/**
 * 채팅 검색의 **내용 색인** — 스펙 "채팅 내용 기반 검색".
 *
 * 예전 검색은 방 제목과 **마지막 메시지 한 줄**만 봤다. 목업의 결과 행은 그 말이 실제로
 * 오간 메시지를 보여주므로, 로컬에 남아 있는 대화까지 훑어야 한다.
 *
 * ## 왜 미리 한 번에 읽어 두나
 *
 * 글자를 칠 때마다 방마다 DB 를 읽으면(방 수 × 키 입력) 입력이 끊긴다. 스펙이 "검색어
 * 입력 시 **실시간** 검색" 을 요구하므로, 화면에 들어올 때 한 번 읽어 메모리에 얹고
 * 그다음부터는 동기 필터로 훑는다.
 *
 * ## 무엇을 색인하지 않나 (fail-closed)
 *
 * 미리보기 시트와 **같은 판정**({@link previewVisibility})을 쓴다 — 비밀방과 비밀번호가
 * 걸린 방은 본문을 읽지 않는다. 그 방들은 모듈 게이트나 비밀번호를 통과해야 열람할 수
 * 있는데, 검색 결과로 본문이 새어 나오면 그 보호가 무의미해진다. (비밀방은 여전히
 * 제목·마지막 미리보기로는 걸린다 — 그 경로의 fail-closed 는 `matchConversations` 가
 * `moduleReady` 로 따로 지킨다.)
 *
 * 메모리 상한은 방당 {@link INDEX_LIMIT_PER_ROOM} 개다. 검색은 최근 대화를 찾는 일이고,
 * 방 전체를 통째로 올리면 대화가 긴 방 몇 개로 메모리가 튄다.
 *
 * ## 수정본은 접어서 넣는다 (2026-10-31)
 *
 * 일반채팅 수정은 수정본을 새 메시지로 보낸다(`message-edit.ts`) — 그 줄에는 고치기 전 글(인용)과
 * 고친 글이 함께 있다. 날것으로 넣으면 고치기 전 글이 계속 검색에 걸렸다. 방 화면과 같은 규칙으로
 * 원본에 접어 지금 글만 넣는다. 댓글은 그대로 둔다 — 실제로 오간 말이고, 결과에는
 * "댓글: …" 로 보인다(`listPreviewText`).
 */

/**
 * 봉인 행 → 본문 없는 잠긴 행(겉 정보만). 접기가 봉인 수정본 · 댓글을 알아보고, 가린 원본에 보호 표시를
 * 옮기게 한다. 봉투가 아니면 그대로.
 */
function sealedAsLocked<T extends { senderId: string; bodyText: string | null }>(
  m: T,
): T & {
  protectedAuthor?: true;
  lockedByAuthorId?: string;
  sealedKind?: SealedKind;
  sealedTargetId?: string;
  sealedBroken?: true;
} {
  if (!isSealedBodyText(m.bodyText)) return m;
  const ref = peekSealedRef(m.bodyText);
  if (ref === null || ref.authorId.toLowerCase() !== m.senderId.toLowerCase()) {
    return { ...m, bodyText: '', protectedAuthor: true, sealedBroken: true };
  }
  return {
    ...m,
    bodyText: '',
    protectedAuthor: true,
    lockedByAuthorId: ref.authorId,
    sealedKind: ref.kind,
    sealedTargetId: ref.targetId,
  };
}

/** 방당 색인할 최근 메시지 수. */
export const INDEX_LIMIT_PER_ROOM = 200;

export async function buildChatMessageIndex(
  rows: readonly ChatRow[],
  limitPerRoom: number = INDEX_LIMIT_PER_ROOM,
): Promise<RoomMessageIndex> {
  const index: Record<string, { bodyText: string }[]> = {};

  await Promise.all(
    rows.map(async (row) => {
      if (previewVisibility(row).hidden) return;
      try {
        // 봉인된 글(일반 1:1 모듈 보호 · 2026-11-01)은 열지 않고 잠긴 겉 정보로만 둔 채 접는다 — 봉인 수정본이
        // 평문 원본을 가리면 그 원본도 보호된 글이 되어 함께 빠진다(빼고 접으면 고치기 전 평문이 검색에
        // 남았다). 색인은 키를 지운 뒤에도 남으므로 보호된 글은 열린 글이어도 넣지 않는다.
        const messages = (await loadPreviewSource(row)).map(sealedAsLocked);
        // 자르기 전에 접는다 — 잘린 바깥의 원본을 고친 수정본도 숨겨야 한다.
        const recent = foldMessageEdits(messages)
          .rows.filter((m) => m.protectedAuthor !== true)
          .slice(-limitPerRoom);
        // 본문 없는 미디어 메시지는 훑을 글자가 없다 — 넣어 봐야 일치하지 않는다.
        const bodies = recent.flatMap((m) =>
          m.bodyText === null || m.bodyText === '' ? [] : [{ bodyText: m.bodyText }],
        );
        if (bodies.length > 0) index[row.id] = bodies;
      } catch {
        // 방 하나를 못 읽어도 검색은 돌아야 한다 — 그 방은 제목·미리보기로만 걸린다.
      }
    }),
  );

  return index;
}
