/**
 * 일반 채팅 모듈 보호(2026-11-01 · UI 방식) · 받는 쪽 — 저장된 보호 글을 **그릴 때** 풀어 보여 줄지 정한다.
 *
 * 저장소(SQLite · 화면 배열)에는 받은 원문(보호 표시 봉투)을 그대로 둔다. 그릴 때마다 지금 상태로 정한다 —
 * 보낸 사람의 모듈이 붙으면 그 자리에서 보이고, 떼면 그 자리에서 가려진다(다시 읽기 없이).
 *
 * ## 결과
 *
 * - 봉투가 아니다 → 그대로.
 * - 보여 줘도 된다(나 · 작성자 모듈이 붙어 있음) → 본문을 원래 형식(수정 · 댓글이면 원래 봉투)으로 바꾸고
 *   "보호된 작성자" 표시.
 * - 가린다 → 본문 비우고 `lockedByAuthorId` + 겉 정보(종류 · 대상) — 화면이 가려진 말풍선(`VeilBlock`)을 그린다.
 * - 깨졌다(보낸 사람이 봉투 작성자와 다름 · 형식 이상) → 본문 비우고 깨짐 표시.
 *
 * 겉 정보는 원시 값으로만 싣는다 — 행 단위 얕은 비교(`thread-row-memo`)가 그대로 먹게.
 */

import { editedPreviewBody } from './message-edit';
import type {
  NormalConversationSummary,
  NormalMessage as NormalMessageRow,
  SealedPreviewRow,
} from './normal-message-db';
import {
  isSealedBodyText,
  openNormalSealed,
  peekSealedRef,
  type SealedKind,
} from './normal-sealed-envelope';

/** 화면이 쓰는 보호 글 겉 정보 — 보호 글일 때만 있다. */
export interface PresentedSealedMeta {
  /** 보호된 작성자의 글(보이든 가려지든 깨졌든) — 인용 스냅샷 · 검색 · 미디어 캐시를 막는다. */
  protectedAuthor: true;
  sealedKind?: SealedKind;
  sealedTargetId?: string;
  sealedBroken?: true;
}

/** 그릴 수 있는 행 — 1:1 (`NormalMessage`) · 단톡 (`NormalGroupMessage`) 이 같이 쓴다. */
export interface PresentableRow {
  bodyText: string | null;
  senderId: string;
  lockedByAuthorId?: string;
}

export interface PresentedRow<T extends PresentableRow = NormalMessageRow> {
  row: T;
  meta: PresentedSealedMeta | null;
}

/** 그 작성자의 보호 글을 지금 보여 줘도 되나 — 나 자신이거나 작성자 모듈이 붙어 있을 때. */
export type NormalUnlockLookup = (authorId: string) => boolean;

/** 깨진 보호 글. 겉을 읽었으면 종류 · 대상을 함께 싣는다 — 깨진 수정본은 흐름에서 빼고, 깨진 댓글은 모은다. */
function brokenRow<T extends PresentableRow>(
  row: T,
  ref?: { kind: SealedKind; targetId: string },
): PresentedRow<T> {
  return {
    row: { ...row, bodyText: null },
    meta: {
      protectedAuthor: true,
      sealedBroken: true,
      ...(ref !== undefined && { sealedKind: ref.kind, sealedTargetId: ref.targetId }),
    },
  };
}

/** 행 하나를 그릴 모양으로. */
export function presentNormalRow<T extends PresentableRow>(
  row: T,
  unlocked: NormalUnlockLookup,
): PresentedRow<T> {
  const raw = row.bodyText;
  if (raw === null || raw.length === 0) return { row, meta: null };
  const opened = openNormalSealed(raw, { senderId: row.senderId });
  if (opened.kind === 'plain') return { row, meta: null };
  if (opened.kind === 'broken') {
    const ref = peekSealedRef(raw);
    return brokenRow(row, ref ?? undefined);
  }
  const meta: PresentedSealedMeta = {
    protectedAuthor: true,
    sealedKind: opened.sealed.kind,
    sealedTargetId: opened.sealed.targetId,
  };
  if (!unlocked(opened.sealed.authorId)) {
    return {
      row: { ...row, bodyText: null, lockedByAuthorId: opened.sealed.authorId },
      meta,
    };
  }
  return { row: { ...row, bodyText: opened.body }, meta };
}

/**
 * 채팅 목록 미리보기 — 보호된 마지막 메시지 · 수정본을 지금 상태로 푼다. 못 보이면(가림 · 깨짐) 원문을 그대로
 * 돌려줘 `listPreviewText` 가 '가려진 메시지' 로 그리게 한다. 마지막 수정본이 가려졌으면 원본이 보여도
 * 가림(옛 글을 보이지 않는다 · 대화 화면과 같은 규칙).
 */
export function presentSummaryPreview(
  summary: Pick<NormalConversationSummary, 'lastMessagePreview' | 'sealedPreview'>,
  unlocked: NormalUnlockLookup,
): string | null {
  const sealed = summary.sealedPreview;
  if (sealed === undefined) return summary.lastMessagePreview;
  const asRow = (r: SealedPreviewRow): NormalMessageRow => ({
    messageId: r.messageId,
    conversationId: '',
    senderId: r.senderId,
    recipientId: r.recipientId,
    bodyText: r.bodyText,
    timestamp: 0,
    status: 'delivered',
  });
  const last = presentNormalRow(asRow(sealed.last), unlocked);
  if (last.row.bodyText === null) return sealed.last.bodyText;
  if (sealed.edit === null) return last.row.bodyText;
  const edit = presentNormalRow(asRow(sealed.edit), unlocked);
  if (edit.row.lockedByAuthorId !== undefined) return sealed.edit.bodyText;
  if (edit.row.bodyText === null) return last.row.bodyText;
  return editedPreviewBody(
    {
      messageId: sealed.last.messageId,
      senderId: sealed.last.senderId,
      bodyText: last.row.bodyText,
    },
    { senderId: sealed.edit.senderId, bodyText: edit.row.bodyText },
  );
}

/** 본문이 보호 표시 봉투인가 — 목록 · 검색이 원문을 그대로 쓰지 않게. */
export { isSealedBodyText };
