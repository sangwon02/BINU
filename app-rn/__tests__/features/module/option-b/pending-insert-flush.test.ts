/**
 * K_author 가 도착하면 **DAO 안쪽 pending 큐도** 비워야 한다.
 *
 * ⚠️ 회귀 방어 (2026-08-16):
 * pending 큐가 둘이다. ct_double 을 못 연 프레임(ct-double-pending-store)과, Signal
 * 복호까지는 됐지만 K_author 가 없어 재봉인을 못 한 메시지(DAO 안쪽 큐)는 실패 지점이
 * 다르다. 그런데 `notifyKAuthorArrived` 는 앞의 큐만 비웠고, 게다가 그 큐가 비어 있으면
 * **곧바로 return** 해서 DAO 큐는 손도 못 댔다.
 *
 * DAO 큐를 비우는 `flushPendingForAuthor` 는 수신 catch 블록 안의 인라인 재시도가
 * 성공했을 때만 불렸다. 그 재시도(0·2·5초)가 실패하면 메시지는 RAM 큐에 남고, 그 뒤
 * K_author 가 relay 로 도착해도 아무도 꺼내지 않았다. "서버 재전송이 안전망" 이라고
 * 적혀 있었지만 서버는 WS 접속 순간에만 drain 하므로, 앱이 계속 켜져 있으면 그
 * 메시지는 영영 화면에 안 뜬다.
 */

import {
  clearCtDoubleReplayHandlers,
  notifyKAuthorArrived,
  registerPendingInsertFlusher,
} from '@/features/module/option-b/ct-double-pending-store';

const AUTHOR = 'bob';

beforeEach(() => {
  clearCtDoubleReplayHandlers();
});

afterEach(() => {
  clearCtDoubleReplayHandlers();
});

describe('notifyKAuthorArrived · DAO pending 큐', () => {
  it('ct_double 큐가 비어 있어도 DAO 큐를 비운다 — 예전엔 여기서 곧장 return 했다', async () => {
    const flushed: string[] = [];
    registerPendingInsertFlusher('oneToOne', async (authorId) => {
      flushed.push(authorId);
      return 1;
    });

    await notifyKAuthorArrived(AUTHOR);

    expect(flushed).toEqual([AUTHOR]);
  });

  it('1:1 과 그룹 flusher 를 모두 부른다', async () => {
    const calls: string[] = [];
    registerPendingInsertFlusher('oneToOne', async () => {
      calls.push('oneToOne');
      return 0;
    });
    registerPendingInsertFlusher('group', async () => {
      calls.push('group');
      return 0;
    });

    await notifyKAuthorArrived(AUTHOR);

    expect(calls).toEqual(['oneToOne', 'group']);
  });

  it('한쪽이 던져도 나머지는 돈다 — 한 방의 실패가 전체를 막지 않는다', async () => {
    const calls: string[] = [];
    registerPendingInsertFlusher('oneToOne', async () => {
      throw new Error('boom');
    });
    registerPendingInsertFlusher('group', async () => {
      calls.push('group');
      return 0;
    });

    await expect(notifyKAuthorArrived(AUTHOR)).resolves.not.toThrow();
    expect(calls).toEqual(['group']);
  });

  it('flusher 가 등록되지 않았으면 조용히 넘어간다', async () => {
    await expect(notifyKAuthorArrived(AUTHOR)).resolves.toBe(0);
  });
});
