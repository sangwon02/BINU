/**
 * 일반채팅 메시지 수정 (2026-10-30).
 *
 * ## 와이어 — 답장 봉투에 `edit: true` 를 더한다
 *
 * 수정본도 보통 메시지처럼 Signal 파이프라인으로 보낸다(오프라인 큐 · 그룹 fan-out 이 그대로
 * 따라오고, 새 본문이 서버에 평문으로 남지 않는다). 그런데 받는 앱은 복호된 평문을 **종류와
 * 상관없이** 말풍선으로 저장 · 표시한다(`normal-message-subscription` `decodedToRow`). 모르는
 * sentinel 을 새로 만들면 옛 앱 화면에 `␞EDIT␞{…}` 가 그대로 뜬다.
 *
 * 그래서 옛 앱도 아는 **답장 sentinel** 을 쓴다: 인용 = 원본(id · 작성자 · 스냅샷), 본문 = 새
 * 글, 그리고 옛 디코더가 무시하는 `edit: true`. 옛 앱에는 "원본을 인용한 답장 + 새 글" 로 보이고,
 * 이 앱은 그 줄을 숨기고 원본 말풍선의 글을 바꾼다(`foldMessageEdits`).
 *
 * ## 반영은 표시 단계에서 접는다
 *
 * 수정본 줄은 DB 에 보통 메시지로 남고, 스레드가 그릴 때 원본에 접는다 — 보낸 쪽 · 받은 쪽 ·
 * 다시 연 방 · 재설치 후 복원이 모두 같은 규칙으로 같은 결과가 된다. 원본 DB 를 고치지 않으니
 * 순서가 뒤섞여 와도(수정본이 원본보다 먼저 저장) 둘 다 있으면 같은 결과다.
 *
 * [보안] 수정본의 보낸 사람이 원본 작성자와 같을 때만 반영한다 — 남의 말을 바꾸는 줄은
 * 숨기기만 하고 아무것도 바꾸지 않는다.
 */

import { decodeCommentBodyText, isCommentBodyText } from './message-comment';
import { isMediaBodyText } from './normal-media-body-codec';
import {
  REPLY_SNIPPET_MAX,
  decodeReplyBodyText,
  encodeReplyBodyText,
  isReplyBodyText,
  type ReplyQuoteWire,
} from './normal-reply-body-codec';
import { isTtlBodyText, stripTtlBodyText } from './normal-ttl-body-codec';
import { parseBubblePayload } from './chat-card';
import { isStickerBody } from '@/features/stickers/sticker-body';
import { parseGameBody } from '@/features/games/game-body';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';

/** 수정본의 표식 — 답장 JSON 에 더하는 필드. 옛 디코더는 모르는 필드를 무시한다. */
const EDIT_FLAG = 'edit';

export interface EditWire {
  /** 고칠 원본 메시지 id. */
  targetId: string;
  /** 원본 작성자 — 수정본을 보낸 사람과 같아야 반영한다. */
  authorId: string;
  /** 새 본문(답장이었던 원본이면 인용은 그대로 두고 이 글만 바뀐다). */
  text: string;
}

/**
 * 원본 + 새 글 → 수정본 본문. `previousText` 는 옛 앱이 인용으로 보여 줄 지금 글이다.
 */
export function encodeEditBodyText(
  target: { messageId: string; senderId: string },
  previousText: string,
  text: string,
): string {
  const quote: ReplyQuoteWire = {
    messageId: target.messageId,
    senderId: target.senderId,
    snippet: previousText.slice(0, REPLY_SNIPPET_MAX),
  };
  const reply = encodeReplyBodyText(quote, text);
  // 답장 JSON 끝에 표식을 붙인다 — 답장 코덱의 모양(sentinel + JSON)은 그대로다.
  return `${reply.slice(0, -1)},"${EDIT_FLAG}":true}`;
}

/** 수정본이면 대상 · 새 글, 아니면 null(깨진 payload 도 null — 그때는 보통 답장으로 보인다). */
export function decodeEditBodyText(bodyText: string | null | undefined): EditWire | null {
  if (!bodyText || !isReplyBodyText(bodyText)) return null;
  const decoded = decodeReplyBodyText(bodyText);
  if (decoded === null) return null;
  try {
    const raw = JSON.parse(bodyText.slice(bodyText.indexOf('{'))) as Record<string, unknown>;
    if (raw[EDIT_FLAG] !== true) return null;
  } catch {
    return null;
  }
  return {
    targetId: decoded.quote.messageId,
    authorId: decoded.quote.senderId,
    text: decoded.text,
  };
}

export function isEditBodyText(bodyText: string | null | undefined): boolean {
  return decodeEditBodyText(bodyText) !== null;
}

/** 원본 본문에 새 글을 얹는다 — 답장이면 인용은 두고 글만, 아니면 통째로. */
function applyEditedText(bodyText: string, text: string): string {
  const reply = decodeReplyBodyText(bodyText);
  return reply === null ? text : encodeReplyBodyText(reply.quote, text);
}

/** 고칠 수 있는 본문인가 — 글(답장 포함)만. 미디어 · 스티커 · 카드 · 사라지는 메시지 · 댓글은 아니다. */
export function isEditableBodyText(bodyText: string | null | undefined): boolean {
  if (!bodyText) return false;
  if (
    isTtlBodyText(bodyText) ||
    isMediaBodyText(bodyText) ||
    isEditBodyText(bodyText) ||
    isCommentBodyText(bodyText)
  ) {
    return false;
  }
  const text = decodeReplyBodyText(bodyText)?.text ?? bodyText;
  if (isStickerBody(text)) return false;
  return parseBubblePayload(text).kind === 'plain';
}

/**
 * 복사할 글 — 메시지 메뉴의 '복사'(2026-11-09). 말풍선에 보이는 **글** 만 돌려준다: 사라지는 메시지 ·
 * 댓글 · 답장 봉투는 벗기고, 사진 · 영상 · 이모티콘 · 게임 · 카드처럼 글이 아닌 본문은 null(버튼 없음).
 */
export function copyableTextOf(bodyText: string | null | undefined): string | null {
  if (!bodyText) return null;
  let body = stripTtlBodyText(bodyText);
  const comment = decodeCommentBodyText(body);
  if (comment !== null) body = comment.text;
  if (isMediaBodyText(body) || isEditBodyText(body) || decodeMediaRefPayloadOrNull(body) !== null) {
    return null;
  }
  const text = decodeReplyBodyText(body)?.text ?? body;
  if (isStickerBody(text) || parseGameBody(text) !== null) return null;
  if (parseBubblePayload(text).kind !== 'plain') return null;
  return text.trim().length > 0 ? text : null;
}

/** 지금 보이는 글 — 수정 칸의 처음 값 · 옛 앱용 인용 스냅샷. */
export function editableTextOf(bodyText: string): string {
  return decodeReplyBodyText(bodyText)?.text ?? bodyText;
}

/**
 * 내 메시지를 '수정' 할 수 있나. 보내는 중 · 실패한 줄은 아직 상대에게 원본이 없을 수 있어
 * 막는다(실패는 다시 보내기로 고친다).
 */
export function canEditMessage(
  message: { senderId: string; bodyText: string | null; status: string },
  selfId: string,
): boolean {
  if (message.senderId.toLowerCase() !== selfId.toLowerCase()) return false;
  if (message.status === 'pending' || message.status === 'failed') return false;
  return isEditableBodyText(message.bodyText);
}

export interface FoldedEdits<T> {
  /** 수정본 줄을 뺀 목록 — 원본 줄은 마지막 수정본의 글로 바뀐다. */
  rows: T[];
  /** 글이 바뀐 원본 id — 말풍선에 '수정됨' 을 붙인다. */
  editedIds: ReadonlySet<string>;
  /** 글이 바뀐 원본 id → 반영한 수정본의 timestamp — 라임이가 고친 글을 이 시각의 말로 다시 본다. */
  editedAt: ReadonlyMap<string, number>;
}

const NO_EDITS: ReadonlySet<string> = new Set();
const NO_EDIT_TIMES: ReadonlyMap<string, number> = new Map();

/**
 * 수정본을 원본에 접는다. 입력 순서(오래된순 · 최신순 모두 된다)는 그대로 둔다 — 같은 원본의
 * 수정본이 여럿이면 timestamp 가 가장 늦은 것이 이긴다. 원본이 목록에 없으면(지워짐 · 아직 안
 * 읽은 옛 쪽) 수정본은 숨기기만 한다. 보내는 중인 내 수정본은 바로 반영하고(낙관적), 못 보낸
 * 수정본은 반영하지 않는다.
 */
export function foldMessageEdits<
  T extends {
    messageId: string;
    senderId: string;
    bodyText: string | null;
    timestamp: number;
    status?: string;
    /** 일반 1:1 모듈 보호(2026-11-01) — 잠긴 · 깨진 봉인 행의 겉 정보(`normal-sealed-present`). */
    lockedByAuthorId?: string;
    protectedAuthor?: true;
    sealedKind?: 'msg' | 'edit' | 'comment';
    sealedTargetId?: string;
    sealedBroken?: true;
  },
>(rows: readonly T[]): FoldedEdits<T> {
  const editRows = new Set<string>();
  // 대상 + 보낸 사람으로 묶는다 (2026-10-31). 대상만으로 묶으면 같은 방의 다른 사람이 "자기가
  // 작성자" 라고 적은 수정본을 더 늦은 시각으로 보내 진짜 작성자의 마지막 수정본 자리를 빼앗았다 —
  // 그 줄은 아래에서 작성자가 달라 버려지고, 진짜 수정까지 화면에서 사라졌다.
  // `locked` — 잠긴 봉인 수정본: 글은 모르지만 "고쳐졌다" 는 안다. 원본을 가리고 '수정됨' 을 단다.
  // `protected` — 보호된 작성자의 봉인 수정본(열렸든 잠겼든): 접힌 원본도 보호된 글로 다룬다 — 원본이
  // 평문으로 왔어도 그 위에 보이는 글은 보호된 수정 글이라, 인용 · 댓글 스냅샷에 복사되면 안 된다 (2026-11-01 검토).
  const latest = new Map<
    string,
    {
      text: string;
      at: number;
      by: string;
      locked?: true;
      protected?: true;
    }
  >();
  for (const row of rows) {
    const edit = decodeEditBodyText(row.bodyText);
    if (edit === null) {
      // 잠긴 · 깨진 봉인 수정본(본문을 못 연다) — 흐름에서 빼고, 잠긴 것만 '고쳐짐' 으로 친다.
      // 봉인 수정본의 작성자는 보낸 사람이다(봉투 작성자 = 보낸 사람이어야 열린다).
      if (row.sealedKind !== 'edit') continue;
      editRows.add(row.messageId);
      const target = row.sealedTargetId ?? '';
      if (row.sealedBroken === true || row.lockedByAuthorId === undefined || target === '')
        continue;
      if (row.status === 'failed') continue;
      const key = editKey(target, row.senderId);
      const prev = latest.get(key);
      if (prev === undefined || row.timestamp >= prev.at) {
        latest.set(key, {
          text: '',
          at: row.timestamp,
          by: row.senderId,
          locked: true,
          protected: true,
        });
      }
      continue;
    }
    editRows.add(row.messageId);
    if (row.senderId.toLowerCase() !== edit.authorId.toLowerCase()) continue;
    // 못 보낸 수정본은 반영하지 않는다 — 상대에게 가지 않은 글을 내 화면에만 보이면 안 된다.
    // 원본 글로 돌아가 있으니 다시 고치면 된다.
    if (row.status === 'failed') continue;
    const key = editKey(edit.targetId, row.senderId);
    const prev = latest.get(key);
    if (prev === undefined || row.timestamp >= prev.at) {
      latest.set(key, {
        text: edit.text,
        at: row.timestamp,
        by: row.senderId,
        ...(row.protectedAuthor === true && { protected: true as const }),
      });
    }
  }
  // 수정본이 하나도 없으면 같은 배열을 돌려준다 — 대부분의 방이 이 길이라 메모가 깨지지 않게.
  if (editRows.size === 0) {
    return { rows: rows as T[], editedIds: NO_EDITS, editedAt: NO_EDIT_TIMES };
  }
  const editedIds = new Set<string>();
  const editedAt = new Map<string, number>();
  const out: T[] = [];
  for (const row of rows) {
    if (editRows.has(row.messageId)) continue;
    const edit = latest.get(editKey(row.messageId, row.senderId));
    const sameAuthor = edit !== undefined && edit.by.toLowerCase() === row.senderId.toLowerCase();
    // 원본도 잠긴 봉인 메시지 — 본문을 못 열어 고칠 수 있는 글인지 모르지만, 같은 작성자의 수정본이 있으면
    // '수정됨' 은 단다(키가 오가도 표시가 깜빡이지 않게). 원본은 잠긴 채로 둔다.
    if (sameAuthor && row.lockedByAuthorId !== undefined && row.sealedKind === 'msg') {
      editedIds.add(row.messageId);
      out.push(row);
      continue;
    }
    if (
      edit !== undefined &&
      sameAuthor &&
      row.bodyText !== null &&
      isEditableBodyText(row.bodyText)
    ) {
      editedIds.add(row.messageId);
      editedAt.set(row.messageId, edit.at);
      // 가장 늦은 수정본이 잠겼다 — 옛 글을 보이지 않고 원본을 잠긴 모양으로 가린다('수정됨 🔒').
      const shown =
        edit.locked === true
          ? {
              ...row,
              bodyText: '',
              lockedByAuthorId: edit.by,
            }
          : { ...row, bodyText: applyEditedText(row.bodyText, edit.text) };
      out.push(edit.protected === true ? { ...shown, protectedAuthor: true } : shown);
      continue;
    }
    out.push(row);
  }
  return { rows: out, editedIds, editedAt };
}

/** 수정본 묶음 키 — 대상 원본 + 보낸 사람(아이디 대소문자 무시). */
function editKey(targetId: string, senderId: string): string {
  return `${targetId}|${senderId.toLowerCase()}`;
}

/**
 * 이 줄이 `authorId` 가 원본 `targetId` 를 고친 수정본인가 (2026-10-31) — 보낸 사람 · 적힌 작성자가
 * 모두 `authorId` 여야 한다(`foldMessageEdits` 가 반영하는 줄과 같은 조건). 원본을 지울 때 그
 * 수정본도 함께 지우는 데 쓴다 — 수정본은 원본을 인용한 답장이라, 남겨 두면 옛 앱 화면과 채팅 검색에
 * 지운 글이 그대로 남는다.
 */
export function isOwnEditOf(
  row: { senderId: string; bodyText: string | null },
  targetId: string,
  authorId: string,
): boolean {
  const edit = decodeEditBodyText(row.bodyText);
  if (edit === null || edit.targetId !== targetId) return false;
  const author = authorId.toLowerCase();
  return row.senderId.toLowerCase() === author && edit.authorId.toLowerCase() === author;
}

/**
 * SQLite `instr` 로 찾을 조각 — 수정본 본문 안의 `"messageId":"<대상>"`. 사용자 글은 JSON 문자열
 * 안이라(따옴표가 이스케이프된다) 이 조각을 만들 수 없다. SQL 은 후보만 좁히고 확정은
 * {@link isOwnEditOf} 가 한다.
 */
export function editTargetNeedle(targetId: string): string {
  return `"messageId":${JSON.stringify(targetId)}`;
}

/**
 * 채팅 목록 미리보기에 마지막 메시지의 수정본을 얹는다 (2026-10-31). `editRow` 는 그 메시지를
 * 작성자가 고친 가장 늦은 수정본(없으면 null) — 확인되지 않으면 원래 본문 그대로다. 예전엔 목록이
 * 수정본 줄만 건너뛰고 반영은 안 해서, 고친 뒤에도 목록에는 고치기 전 글이 보였다.
 */
export function editedPreviewBody(
  last: { messageId: string; senderId: string; bodyText: string | null },
  editRow: { senderId: string; bodyText: string | null } | null,
): string | null {
  if (editRow === null || last.bodyText === null) return last.bodyText;
  if (!isOwnEditOf(editRow, last.messageId, last.senderId)) return last.bodyText;
  if (!isEditableBodyText(last.bodyText)) return last.bodyText;
  const edit = decodeEditBodyText(editRow.bodyText);
  return edit === null ? last.bodyText : applyEditedText(last.bodyText, edit.text);
}

/**
 * SQLite 조건 — 수정본 줄**이다** (아래 {@link NOT_EDIT_ROW_SQL} 의 반대). `body_text` 를 감싸는
 * 쪽의 테이블 별칭 없이 쓴다 — 하위 쿼리 안에서는 가장 가까운 테이블의 열로 풀린다.
 */
export const EDIT_ROW_SQL = `COALESCE(body_text, '') LIKE char(30) || 'REPLY' || char(30) || '%,"edit":true}'`;

/**
 * SQLite 조건 — 수정본 줄이 **아니다**. 채팅 목록의 마지막 메시지 · 안읽음 수가 수정본을 세지
 * 않게 한다(`normal-message-db` · `normal-group-message-db`) — 세면 옛 메시지를 고칠 때마다 방이
 * 목록 맨 위로 오르고 상대 숫자가 오른다. 수정본은 답장 sentinel(U+001E REPLY U+001E)로 시작해
 * `,"edit":true}` 로 끝난다 — 사용자 글은 JSON 문자열 안이라(따옴표가 이스케이프된다) 이 꼬리를
 * 만들 수 없다. 본문 없는 미디어 줄(NULL)은 수정본이 아니다.
 */
export const NOT_EDIT_ROW_SQL = `NOT (${EDIT_ROW_SQL})`;
