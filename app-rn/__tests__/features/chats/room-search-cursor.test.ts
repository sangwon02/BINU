/**
 * 방 안 검색 커서·스크롤 배선.
 *
 * 순수 모델(`chat-room-search-model`)은 chat-room-search.test.tsx 가 덮는다. 여기서
 * 고정하는 건 **훅이 그 모델을 어떻게 쓰는가** 다 — 커서 값만으로는 표현할 수 없는
 * 두 가지(같은 자리 재요청 · 결과가 줄어든 경우)가 실제로 버그였기 때문이다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 `render`/`renderHook`/`act` 이 전부 **비동기**다.
 * await 를 빼면 result 가 undefined 로 온다(conversation-list-stability.test.tsx 와 같은 규율).
 */

import { act, renderHook } from '@testing-library/react-native';
import { createRef } from 'react';
import type { FlatList } from 'react-native';

import type { SearchableMessage } from '@/features/chats/chat-room-search-model';
import { useRoomSearch, useScrollToSearchHit } from '@/features/chats/use-room-search';

function msg(messageId: string, bodyText: string | null): SearchableMessage {
  return { messageId, bodyText };
}

describe('useRoomSearch — 커서', () => {
  it('결과가 하나여도 이동을 누르면 scrollNonce 가 올라간다', async () => {
    // 커서 값은 언제나 0 이라 값만 보면 "아무 일도 안 일어남" 과 구분되지 않는다.
    // 그러면 스크롤 effect 가 안 돌아 버튼이 죽은 것처럼 보인다.
    const messages = [msg('m1', '회의 자료'), msg('m2', '고마워')];
    const { result } = await renderHook(() => useRoomSearch(messages));

    await act(async () => result.current.openSearch());
    await act(async () => result.current.setQuery('회의'));
    expect(result.current.matches).toHaveLength(1);

    const before = result.current.scrollNonce;
    await act(async () => result.current.goNext());

    expect(result.current.cursor).toBe(0);
    expect(result.current.targetIndex).toBe(0);
    expect(result.current.scrollNonce).toBeGreaterThan(before);
  });

  it('한 바퀴 돌아 같은 커서로 와도 nonce 가 올라간다', async () => {
    const messages = [msg('m1', '회의 A'), msg('m2', '회의 B')];
    const { result } = await renderHook(() => useRoomSearch(messages));
    await act(async () => result.current.openSearch());
    await act(async () => result.current.setQuery('회의'));

    const start = result.current.scrollNonce;
    await act(async () => result.current.goPrev());
    await act(async () => result.current.goPrev());

    expect(result.current.cursor).toBe(0); // 두 칸 = 한 바퀴
    expect(result.current.scrollNonce).toBe(start + 2);
  });

  it('결과가 줄면 커서를 총계 안으로 좁힌다 — `5/3` 이 찍히지 않는다', async () => {
    const many = [
      msg('m1', '회의 1'),
      msg('m2', '회의 2'),
      msg('m3', '회의 3'),
      msg('m4', '회의 4'),
      msg('m5', '회의 5'),
    ];
    const { result, rerender } = await renderHook(
      ({ messages }: { messages: SearchableMessage[] }) => useRoomSearch(messages),
      { initialProps: { messages: many } },
    );

    await act(async () => result.current.openSearch());
    await act(async () => result.current.setQuery('회의'));
    for (let i = 0; i < 4; i++) {
      await act(async () => result.current.goPrev());
    }
    expect(result.current.cursor).toBe(4); // 5/5

    // 펑 TTL 만료로 두 통이 사라진다 — 질의는 그대로다.
    await act(async () => rerender({ messages: many.slice(0, 3) }));

    expect(result.current.matches).toHaveLength(3);
    expect(result.current.cursor).toBe(2); // 3/3 — 총계를 넘지 않는다
    expect(result.current.targetIndex).toBe(2);
    expect(result.current.highlightedId).toBe('m3'); // 하이라이트가 사라지지 않는다
  });

  it('결과가 0 이 되면 커서는 0 이고 대상이 없다', async () => {
    const { result, rerender } = await renderHook(
      ({ messages }: { messages: SearchableMessage[] }) => useRoomSearch(messages),
      { initialProps: { messages: [msg('m1', '회의')] } },
    );
    await act(async () => result.current.openSearch());
    await act(async () => result.current.setQuery('회의'));

    await act(async () => rerender({ messages: [] }));

    expect(result.current.cursor).toBe(0);
    expect(result.current.targetIndex).toBeNull();
    expect(result.current.highlightedId).toBeNull();
  });
});

describe('useScrollToSearchHit — 실패 재시도', () => {
  const originalRaf = global.requestAnimationFrame;
  let pending: (() => void)[] = [];

  beforeEach(() => {
    pending = [];
    // rAF 를 손으로 돌린다 — 재시도가 몇 번 예약되는지 세기 위해서다.
    global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      pending.push(() => cb(0));
      return 0 as unknown as number;
    }) as typeof global.requestAnimationFrame;
  });

  afterEach(() => {
    global.requestAnimationFrame = originalRaf;
  });

  async function setup() {
    const scrollToIndex = jest.fn();
    const scrollToOffset = jest.fn();
    const ref = createRef<FlatList<unknown>>();
    (ref as { current: unknown }).current = { scrollToIndex, scrollToOffset };
    const { result } = await renderHook(() => useScrollToSearchHit(ref, null, 0));
    return { result, scrollToIndex, scrollToOffset };
  }

  function drain() {
    const queued = pending;
    pending = [];
    for (const run of queued) run();
  }

  it('같은 인덱스로 무한히 재시도하지 않는다', async () => {
    // 상한이 없으면 실패 → rAF → 실패가 매 프레임 영원히 돌아 방이 얼어붙는다.
    // (고치기 전에는 아래 재시도가 실패 횟수만큼 20 번 걸렸다.)
    const { result, scrollToIndex, scrollToOffset } = await setup();

    for (let i = 0; i < 20; i++) {
      await act(async () => result.current.onScrollToIndexFailed({ index: 400 }));
      drain();
    }

    expect(scrollToIndex).toHaveBeenCalledTimes(3); // SCROLL_RETRY_LIMIT
    // 재시도는 멈추지만 "대략 위치로 밀기" 자체는 매번 한다.
    expect(scrollToOffset).toHaveBeenCalledTimes(20);
    expect(pending).toHaveLength(0);
  });

  it('목표가 바뀌면 재시도 예산을 새로 준다', async () => {
    // 상한이 인덱스별로 안 리셋되면 한 번 소진한 뒤 영영 재시도를 못 한다.
    const { result, scrollToIndex } = await setup();

    for (let i = 0; i < 5; i++) {
      await act(async () => result.current.onScrollToIndexFailed({ index: 400 }));
      drain();
    }
    expect(scrollToIndex).toHaveBeenCalledTimes(3);

    await act(async () => result.current.onScrollToIndexFailed({ index: 12 }));
    drain();
    expect(scrollToIndex).toHaveBeenCalledTimes(4);
  });

  it('실측 평균 행 높이가 오면 그 값으로 민다', async () => {
    // 상수 72 로만 밀면 행이 더 높은 방에서 목표가 계속 측정 범위 밖에 남는다.
    const { result, scrollToOffset } = await setup();

    await act(async () =>
      result.current.onScrollToIndexFailed({ index: 10, averageItemLength: 150 }),
    );

    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 1500, animated: false });
  });

  it('평균이 없으면 상수 높이로 민다', async () => {
    const { result, scrollToOffset } = await setup();

    await act(async () => result.current.onScrollToIndexFailed({ index: 10 }));

    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 720, animated: false });
  });

  it('재시도 사이에 목록이 줄어 scrollToIndex 가 던져도 삼킨다', async () => {
    // rAF 콜백의 예외는 아무도 잡지 않아 dev 레드박스 · release JS 예외가 된다.
    const { result, scrollToIndex } = await setup();
    scrollToIndex.mockImplementation(() => {
      throw new Error('scrollToIndex out of range: requested index 400 is out of 0 to 2');
    });

    await act(async () => result.current.onScrollToIndexFailed({ index: 400 }));
    expect(() => drain()).not.toThrow();
    expect(scrollToIndex).toHaveBeenCalled();
  });
});
