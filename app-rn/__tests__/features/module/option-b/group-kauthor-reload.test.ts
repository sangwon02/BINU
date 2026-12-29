/**
 * 그룹 K_author 가 돌아오면 **화면을 반드시 다시 그린다.**
 *
 * ## 무엇이 깨져 있었나 (2026-08-07 실기기)
 *
 * "모듈을 뗐다 붙였을 때 비밀 1:1 은 바로 보이는데, 비밀 그룹은 방을 나갔다
 * 다시 들어와야 보인다."
 *
 * 이 함수가 `flushed === 0` 이면 early return 했다. 그런데 **키를 다시 받은
 * 상황이 정확히 그 경우다** — 행은 이미 DB 에 있고 잠긴 채 그려져 있을 뿐이라
 * pending 큐에 새로 넣을 게 없다. 그래서 재렌더가 통째로 생략됐다.
 *
 * 1:1 의 짝인 `sweepRestore` 는 조건 없이 `loadConversation` 을 부른다. 두 축이
 * 같은 규율을 따라야 한다.
 */

const mockLoadedGroups: string[] = [];
const mockDao = {
  flushed: 0 as number | Error,
  calls: [] as { groupId: string; authorId: string }[],
};

jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: {
    getState: () => ({
      dao: {
        flushPendingForAuthor: (groupId: string, authorId: string) => {
          mockDao.calls.push({ groupId, authorId });
          if (mockDao.flushed instanceof Error) return Promise.reject(mockDao.flushed);
          return Promise.resolve(mockDao.flushed);
        },
      },
      loadGroup: (groupId: string) => {
        mockLoadedGroups.push(groupId);
        return Promise.resolve();
      },
    }),
  },
}));

import { flushGroupPendingAndReload } from '@/features/module/option-b/group-kauthor-ws-subscriber';

const GROUP = 'sg_abcdef12';
const AUTHOR = 'alice';

beforeEach(() => {
  mockLoadedGroups.length = 0;
  mockDao.calls.length = 0;
  mockDao.flushed = 0;
});

describe('그룹 K_author 도착 후 재-hydrate', () => {
  it('재삽입할 행이 없어도 다시 읽는다 — 잠긴 채 그려진 행이 풀려야 한다', async () => {
    mockDao.flushed = 0;

    await flushGroupPendingAndReload(GROUP, AUTHOR);

    expect(mockLoadedGroups).toEqual([GROUP]);
  });

  it('재삽입한 행이 있으면 당연히 다시 읽는다', async () => {
    mockDao.flushed = 3;

    await flushGroupPendingAndReload(GROUP, AUTHOR);

    expect(mockDao.calls).toEqual([{ groupId: GROUP, authorId: AUTHOR }]);
    expect(mockLoadedGroups).toEqual([GROUP]);
  });

  it('pending 재삽입이 실패해도 다시 읽는다 — 재렌더가 이 함수의 본체다', async () => {
    mockDao.flushed = new Error('db busy');

    await flushGroupPendingAndReload(GROUP, AUTHOR);

    expect(mockLoadedGroups).toEqual([GROUP]);
  });
});
