/**
 * 위로 올려 옛 쪽을 읽을 때 — 보이는 말풍선이 늘 때까지 이어 읽는다 (2026-10-31).
 *
 * 쪽은 줄 30개씩인데 수정본 · 댓글 줄은 흐름에서 빠진다. 한 쪽이 통째로 그런 줄이면 목록 길이가
 * 그대로라 목록이 끝에 닿았다는 신호를 다시 주지 않아, 위쪽 스켈레톤에 멈춰 더 못 올라갔다.
 */

import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import {
  OLDER_PAGE_BURST_MAX,
  loadOlderUntilVisible,
  visibleRowCount,
} from '@/features/chats/load-older-until-visible';

interface Row {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  timestamp: number;
}

const plain = (id: string, ts: number): Row => ({
  messageId: id,
  senderId: 'bob',
  bodyText: `글 ${id}`,
  timestamp: ts,
});
const comment = (id: string, ts: number): Row => ({
  messageId: id,
  senderId: 'me',
  bodyText: encodeCommentBodyText({ messageId: 'parent', senderId: 'bob' }, 'p', `댓글 ${id}`),
  timestamp: ts,
});

/** 쪽 목록을 위에서부터 하나씩 앞에 붙이는 가짜 저장소. */
function fakeStore(pages: Row[][], initial: Row[]) {
  let rows = initial;
  let next = 0;
  const loadPage = jest.fn(async () => {
    const page = pages[next];
    if (page === undefined) return 0;
    next += 1;
    rows = [...page, ...rows];
    return page.length;
  });
  return {
    loadPage,
    visibleCount: () => visibleRowCount(rows),
    hasOlder: () => next < pages.length,
  };
}

describe('loadOlderUntilVisible', () => {
  it('최근 쪽이 댓글 30개뿐이고 원래 메시지가 더 옛 쪽에 있으면 — 스크롤 없이 그 쪽까지 읽는다', async () => {
    const latest = Array.from({ length: 30 }, (_, i) => comment(`c${i}`, 100 + i));
    const commentsOnly = Array.from({ length: 30 }, (_, i) => comment(`d${i}`, 50 + i));
    const store = fakeStore([commentsOnly, [plain('parent', 1)]], latest);

    await loadOlderUntilVisible(store);

    expect(store.loadPage).toHaveBeenCalledTimes(2);
    expect(store.visibleCount()).toBe(1);
  });

  it('한 쪽만에 보이는 줄이 늘면 거기서 멈춘다', async () => {
    const store = fakeStore([[plain('a', 1)], [plain('b', 0)]], [plain('z', 9)]);
    await loadOlderUntilVisible(store);
    expect(store.loadPage).toHaveBeenCalledTimes(1);
  });

  it('더 읽을 쪽이 없으면 멈추고, 한 번에 최대 쪽 수를 넘지 않는다', async () => {
    const empty = fakeStore([], []);
    await loadOlderUntilVisible(empty);
    expect(empty.loadPage).toHaveBeenCalledTimes(1);

    const pages = Array.from({ length: 20 }, (_, p) => [comment(`p${p}`, p)]);
    const many = fakeStore(pages, []);
    await loadOlderUntilVisible(many);
    expect(many.loadPage).toHaveBeenCalledTimes(OLDER_PAGE_BURST_MAX);
  });

  it('보이는 줄 수 — 수정본은 원본에 접고 댓글은 뺀다', () => {
    const edit: Row = {
      messageId: 'e1',
      senderId: 'bob',
      bodyText: encodeEditBodyText({ messageId: 'a', senderId: 'bob' }, '글 a', '고침'),
      timestamp: 3,
    };
    expect(visibleRowCount([plain('a', 1), comment('c', 2), edit])).toBe(1);
  });
});
