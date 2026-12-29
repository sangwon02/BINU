/**
 * 일반채팅 메시지 댓글 (2026-10-30) — 메시지를 꾹 눌러 '댓글' → 그 메시지 전용 댓글 화면.
 *
 * ## 와이어 — 답장 봉투에 `comment: true` 를 더한다 (`message-edit.ts` 와 같은 방식)
 *
 * 댓글도 보통 메시지처럼 Signal 파이프라인으로 보낸다(오프라인 큐 · 그룹 fan-out · 서버엔 평문 없음).
 * 받는 앱은 복호된 평문을 종류와 상관없이 말풍선으로 저장 · 표시하므로, 옛 앱도 아는 **답장 sentinel** 을
 * 쓴다: 인용 = 원래 메시지(id · 작성자 · 스냅샷), 본문 = 댓글, 그리고 옛 디코더가 무시하는 `comment: true`.
 * 옛 앱에는 "원래 메시지를 인용한 답장" 으로 보이고, 이 앱은 그 줄을 대화 흐름에서 빼 원래 메시지 아래
 * '댓글 N' 으로 모은다(`foldComments`).
 *
 * ## 대화 흐름에서만 뺀다
 *
 * 댓글은 새 메시지다 — 알림 · 안읽음 숫자 · 채팅 목록 미리보기는 보통 메시지처럼 잡는다(누가 댓글을
 * 달면 알아야 한다). 대화 흐름(말풍선 목록)에서만 빠지고, 원래 메시지의 '댓글 N' 을 누르면 모아 본다.
 * 원래 메시지가 아직 안 읽은 옛 쪽에 있으면 그 쪽을 읽을 때 숫자가 붙는다.
 */

import {
  REPLY_SNIPPET_MAX,
  decodeReplyBodyText,
  encodeReplyBodyText,
  isReplyBodyText,
  type ReplyQuoteWire,
} from './normal-reply-body-codec';
import { isTtlBodyText } from './normal-ttl-body-codec';

/** 댓글의 표식 — 답장 JSON 에 더하는 필드. 옛 디코더는 모르는 필드를 무시한다. */
const COMMENT_FLAG = 'comment';

export interface CommentWire {
  /** 댓글이 달린 원래 메시지 id. */
  parentId: string;
  /** 댓글 글. */
  text: string;
}

/** 원래 메시지 + 댓글 글 → 댓글 본문. `parentSnippet` 은 옛 앱이 인용으로 보여 줄 원래 글이다. */
export function encodeCommentBodyText(
  parent: { messageId: string; senderId: string },
  parentSnippet: string,
  text: string,
): string {
  const quote: ReplyQuoteWire = {
    messageId: parent.messageId,
    senderId: parent.senderId,
    snippet: parentSnippet.slice(0, REPLY_SNIPPET_MAX),
  };
  const reply = encodeReplyBodyText(quote, text);
  // 답장 JSON 끝에 표식을 붙인다 — 답장 코덱의 모양(sentinel + JSON)은 그대로다.
  return `${reply.slice(0, -1)},"${COMMENT_FLAG}":true}`;
}

/** 댓글이면 원래 메시지 · 글, 아니면 null(깨진 payload 도 null — 그때는 보통 답장으로 보인다). */
export function decodeCommentBodyText(bodyText: string | null | undefined): CommentWire | null {
  if (!bodyText || !isReplyBodyText(bodyText)) return null;
  const decoded = decodeReplyBodyText(bodyText);
  if (decoded === null) return null;
  try {
    const raw = JSON.parse(bodyText.slice(bodyText.indexOf('{'))) as Record<string, unknown>;
    if (raw[COMMENT_FLAG] !== true) return null;
  } catch {
    return null;
  }
  return { parentId: decoded.quote.messageId, text: decoded.text };
}

export function isCommentBodyText(bodyText: string | null | undefined): boolean {
  return decodeCommentBodyText(bodyText) !== null;
}

export interface FoldedComments<T> {
  /** 댓글 줄을 뺀 목록(입력 순서 그대로). */
  rows: T[];
  /** 원래 메시지 id → 그 메시지의 댓글들(입력 순서 그대로 · 오래된순으로 넘기면 오래된순). */
  commentsOf: ReadonlyMap<string, T[]>;
  /**
   * 원래 메시지가 없어 흐름에 남긴 댓글 id (`keepOrphans` · 2026-10-31). 이 줄의 인용에는 원래
   * 메시지의 글이 사본으로 들어 있다 — 그 메시지는 지워졌거나 사라졌으니, 화면은 인용 글 대신
   * '원본 메시지를 찾을 수 없어요' 를 보인다(`ReplyQuoteBlock` `missing`). DB 의 줄은 그대로 둔다.
   */
  orphanIds: ReadonlySet<string>;
}

const NO_COMMENTS: ReadonlyMap<string, never[]> = new Map();
const NO_ORPHANS: ReadonlySet<string> = new Set();

export interface FoldCommentsOptions {
  /**
   * 원래 메시지가 목록에 없는 댓글을 흐름에 **남긴다** (2026-10-31). 방을 끝까지 다 읽어 더 오래된
   * 쪽이 없을 때만 켠다 — 그때 없는 원래 메시지는 지워졌거나(모두에게 삭제 · 사라지는 메시지) 이
   * 기기에 온 적이 없다. 예전엔 그런 댓글도 흐름에서 빼서, 안읽음 숫자 · 알림 · 목록의 "댓글: …"
   * 미리보기는 남는데 방을 열면 아무것도 안 보였다. 남긴 댓글은 옛 앱처럼 답장 말풍선으로 보이되,
   * 인용 글(지운 원래 메시지의 사본)은 보이지 않는다(`orphanIds`).
   */
  keepOrphans?: boolean;
}

/**
 * 댓글 줄을 대화 흐름에서 빼 원래 메시지별로 모은다. 원래 메시지가 목록에 없으면(아직 안 읽은 옛 쪽)
 * 댓글 줄은 흐름에서 뺀다 — 원래 메시지가 나타나면 그 아래 숫자로 붙는다. 방을 다 읽었는데도 없으면
 * `keepOrphans` 로 흐름에 남긴다. 댓글에 단 댓글은 없다 (댓글은 흐름에 없어 누를 수 없다).
 */
/**
 * 댓글의 원래 메시지 id — 본문이 댓글 봉투면 그 안에서, 못 여는 봉인 댓글(잠김 · 깨짐 · 2026-11-01)이면
 * 겉 정보에서. 댓글이 아니면 null.
 */
function commentParentOf(row: {
  bodyText: string | null;
  sealedKind?: 'msg' | 'edit' | 'comment';
  sealedTargetId?: string;
}): string | null {
  const comment = decodeCommentBodyText(row.bodyText);
  if (comment !== null) return comment.parentId;
  if (row.sealedKind === 'comment' && (row.sealedTargetId ?? '') !== '') {
    return row.sealedTargetId as string;
  }
  return null;
}

export function foldComments<
  T extends {
    messageId: string;
    bodyText: string | null;
    sealedKind?: 'msg' | 'edit' | 'comment';
    sealedTargetId?: string;
  },
>(rows: readonly T[], options: FoldCommentsOptions = {}): FoldedComments<T> {
  let commentsOf: Map<string, T[]> | null = null;
  // 남길지 볼 때만 원래 메시지 후보(댓글이 아닌 줄)의 id 를 모은다.
  let known: Set<string> | null = null;
  let orphanIds: Set<string> | null = null;
  const out: T[] = [];
  for (const row of rows) {
    const parentId = commentParentOf(row);
    if (parentId === null) {
      out.push(row);
      continue;
    }
    if (options.keepOrphans === true) {
      known ??= new Set(rows.filter((r) => commentParentOf(r) === null).map((r) => r.messageId));
      if (!known.has(parentId)) {
        out.push(row);
        (orphanIds ??= new Set()).add(row.messageId);
        continue;
      }
    }
    commentsOf ??= new Map();
    const list = commentsOf.get(parentId);
    if (list) list.push(row);
    else commentsOf.set(parentId, [row]);
  }
  // 댓글이 하나도 없으면 같은 배열을 돌려준다 — 대부분의 방이 이 길이라 메모가 깨지지 않게.
  if (commentsOf === null && out.length === rows.length) {
    return { rows: rows as T[], commentsOf: NO_COMMENTS, orphanIds: orphanIds ?? NO_ORPHANS };
  }
  return { rows: out, commentsOf: commentsOf ?? NO_COMMENTS, orphanIds: orphanIds ?? NO_ORPHANS };
}

export interface CanCommentOptions {
  /**
   * 3초 뒤 사라지는 메시지다 — 부르는 쪽이 이 기기의 3초펑 예약으로 알려 준다(`isTtlMessage`).
   * 받은 3초펑은 타이머 껍질을 벗겨 저장해서 본문만 봐서는 모른다 (2026-10-31).
   */
  ttl?: boolean;
}

/**
 * '댓글' 을 달 수 있는 메시지인가 (2026-10-31). 보내는 중 · 실패한 내 메시지는 상대에게 아직 원래
 * 메시지가 없을 수 있고, 3초 뒤 사라지는 메시지는 곧 없어진다 — 그 아래 단 댓글은 원래 메시지 없이
 * 남아(안읽음 · 알림 · 목록 미리보기만 남는다) 아무 데서도 안 보였다. 그래서 메뉴에 '댓글' 을 세우지
 * 않는다. 원래 메시지가 사라져 흐름에 남은 댓글(`keepOrphans`)에도 단 댓글은 없다.
 *
 * 내가 보낸 3초펑은 본문에 껍질이 있어 여기서 걸리지만, 받은 3초펑은 껍질 없이 저장된다 —
 * `options.ttl` 로 받는다. 안 막으면 댓글 인용에 사라질 글이 사본으로 남는다.
 */
export function canCommentOn(
  message: { bodyText: string | null; status: string },
  options: CanCommentOptions = {},
): boolean {
  if (message.status === 'pending' || message.status === 'sending' || message.status === 'failed') {
    return false;
  }
  if (options.ttl === true) return false;
  if (message.bodyText === null) return true;
  return !isTtlBodyText(message.bodyText) && !isCommentBodyText(message.bodyText);
}

/**
 * 말풍선 하나가 대표하는 메시지들의 댓글 (2026-10-31) — 여러 장 사진 묶음은 대표 행(가장 최신 장)
 * 하나로 그리지만, 댓글은 사람이 꾹 누른 **그 장**에 달린다. 묶음의 모든 장에 달린 댓글을 모아 시각순으로
 * 돌려준다. 각 댓글의 원래 메시지 id 는 그대로 둔다 — 장이 더 오면 대표 행이 바뀌기 때문이다.
 */
export function commentsForIds<T extends { timestamp: number }>(
  commentsOf: ReadonlyMap<string, readonly T[]>,
  ids: readonly string[],
): T[] {
  if (ids.length === 1) return [...(commentsOf.get(ids[0] ?? '') ?? [])];
  const merged: T[] = [];
  for (const id of new Set(ids)) merged.push(...(commentsOf.get(id) ?? []));
  return merged.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * '댓글 N' 의 숫자 — 못 보낸 내 댓글은 세지 않는다 (2026-10-31 · 상대에게 가지 않은 글이다).
 * 못 보낸 것이 있으면 `failed` 로 알려 칩이 표시만 한다(누르면 댓글 화면에서 다시 보낸다).
 */
export function commentCountOf(comments: readonly { status: string }[]): {
  count: number;
  failed: boolean;
} {
  let count = 0;
  let failed = false;
  for (const c of comments) {
    if (c.status === 'failed') failed = true;
    else count += 1;
  }
  return { count, failed };
}
