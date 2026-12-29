import { foldMessageEdits } from './message-edit';
import { isCommentBodyText } from './message-comment';

/**
 * 위로 올려 옛 쪽을 읽을 때, **보이는 말풍선이 하나라도 늘 때까지** 이어 읽는다 (2026-10-31).
 *
 * 쪽은 줄 30개씩이다(`message-page`). 그런데 수정본 · 댓글 줄은 대화 흐름에서 빠진다
 * (`foldMessageEdits` · `foldComments`). 한 쪽이 통째로 그런 줄이면 읽어도 목록 길이가 그대로고,
 * 목록(VirtualizedList)은 길이가 같으면 끝에 닿았다는 신호(`onEndReached`)를 다시 주지 않는다 —
 * 댓글이 30개 넘게 몰린 방에서 위쪽 스켈레톤(또는 빈 방 화면)에 멈춰 더 못 올라갔다.
 *
 * 보이는 줄 수가 그대로면 바로 다음 쪽을 읽는다. 한 번에 최대 `maxPages` 쪽 — 그래도 안 늘면
 * 다음 스크롤에 맡긴다(목록 끝 스켈레톤은 남아 있다).
 */
export const OLDER_PAGE_BURST_MAX = 5;

export async function loadOlderUntilVisible(input: {
  /** 한 쪽 더 읽는다 — 붙인 줄 수(0 이면 더 없다). */
  loadPage: () => Promise<number>;
  /** 지금 보이는 말풍선 수({@link visibleRowCount}). */
  visibleCount: () => number;
  /** 아직 안 읽은 옛 쪽이 남았나. */
  hasOlder: () => boolean;
  maxPages?: number;
}): Promise<void> {
  const before = input.visibleCount();
  const maxPages = input.maxPages ?? OLDER_PAGE_BURST_MAX;
  for (let page = 0; page < maxPages; page += 1) {
    const added = await input.loadPage();
    if (added <= 0) return;
    if (input.visibleCount() > before) return;
    if (!input.hasOlder()) return;
  }
}

/** 대화 흐름에 보이는 줄 수 — 수정본은 원본에 접고 댓글은 뺀다(스레드와 같은 규칙). */
export function visibleRowCount(
  rows: readonly {
    messageId: string;
    senderId: string;
    bodyText: string | null;
    timestamp: number;
    status?: string;
  }[],
): number {
  return foldMessageEdits(rows).rows.filter((r) => !isCommentBodyText(r.bodyText)).length;
}
