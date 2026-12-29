import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { FlatList } from 'react-native';

import {
  findMatches,
  stepCursor,
  type SearchableMessage,
  type SearchMatch,
} from './chat-room-search-model';

/**
 * 방 안 검색 상태 — 일반 1:1 과 일반 그룹이 함께 쓴다.
 *
 * 두 스레드에 같은 상태 기계를 복붙하면 한쪽만 고쳐지는 날이 온다(이 코드베이스에서
 * 답장 · 타이머 · 눌러서 보기가 전부 그랬다). 훅 하나로 둔다.
 *
 * ## 축
 *
 * 스레드는 `inverted` FlatList 라 데이터가 **최신순**이다. 매치도 같은 축으로
 * 돌려받으므로 `matches[0]` 이 가장 최근 결과고, 커서는 거기서 시작한다 — 검색을
 * 열면 보통 방금 한 말을 찾는다.
 *
 *   ∧ 이전 = 더 오래된 = 커서 +1
 *   ∨ 다음 = 더 최근   = 커서 -1
 *
 * ## 왜 ref 를 안 들고 있나
 *
 * 스크롤은 {@link useScrollToSearchHit} 가 따로 맡는다. 이 훅이 FlatList ref 를
 * 들고 반환값에 실어 주면 React Compiler 가 **반환 객체 전체를 ref 취급**해서, 같이
 * 담긴 평범한 핸들러를 JSX 에 꽂는 것까지 "렌더 중 ref 접근" 으로 막는다. ref 는
 * 화면이 만들어 자기 FlatList 에 직접 꽂고, 스크롤 훅에 넘겨 준다.
 */
export interface RoomSearch {
  open: boolean;
  query: string;
  setQuery: (next: string) => void;
  matches: SearchMatch[];
  cursor: number;
  /** 지금 가리키는 메시지 id. 말풍선 하이라이트에 쓴다. */
  highlightedId: string | null;
  /** 지금 가리키는 데이터 index. 검색이 닫혀 있거나 결과가 없으면 null. */
  targetIndex: number | null;
  /**
   * 이동 요청 일련번호. `targetIndex` 가 같아도 이 값이 바뀌면 다시 스크롤한다 —
   * 결과가 하나뿐이거나 한 바퀴 돌아 제자리로 온 경우가 그렇다.
   */
  scrollNonce: number;
  openSearch: () => void;
  closeSearch: () => void;
  goPrev: () => void;
  goNext: () => void;
}

export function useRoomSearch(messages: SearchableMessage[]): RoomSearch {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // ⚠️ 커서를 **질의와 함께** 들고 있는다. 질의가 바뀔 때 effect 로 0 을 setState 하면
  // 렌더 → effect → 렌더가 한 번 더 돌고(cascading render), 그 한 프레임 동안 옛 커서가
  // 새 결과에 적용된다. 값에 질의를 묶으면 읽는 쪽에서 바로 걸러진다
  // (`room-pin-gate` 가 방 id 로 같은 일을 한다).
  // `nonce` 는 "몇 번째 이동 요청인가" 다. 커서 **값**만으로는 같은 자리를 다시
  // 요청했다는 걸 표현할 수 없어서(결과가 하나면 ∧/∨ 가 언제나 같은 값이다) 스크롤
  // effect 가 안 돈다 — 버튼은 활성인데 화면이 안 움직이는 게 그 증상이었다.
  const [cursorState, setCursorState] = useState<{ query: string; cursor: number; nonce: number }>({
    query: '',
    cursor: 0,
    nonce: 0,
  });

  const matches = useMemo(() => findMatches(messages, query), [messages, query]);
  const total = matches.length;

  // ⚠️ 범위는 **읽는 쪽에서** 다시 좁힌다. 질의가 그대로인데 결과가 줄어드는 경우
  // (펑 TTL 만료 · 삭제 · 상대의 전체삭제)를 setState 로 잡으려면 렌더 중에 상태를
  // 고쳐야 한다. 안 좁히면 `matches[cursor]` 가 undefined 라 하이라이트는 조용히
  // 사라지는데 검색 바에는 총계보다 큰 수(`5/3`)가 그대로 찍힌다.
  const rawCursor = cursorState.query === query ? cursorState.cursor : 0;
  const cursor = total > 0 ? Math.min(rawCursor, total - 1) : 0;

  const openSearch = useCallback(() => setOpen(true), []);

  const closeSearch = useCallback(() => {
    setOpen(false);
    // 질의를 남겨 두면 다음에 열었을 때 옛 결과가 먼저 깜빡인다.
    setQuery('');
    // nonce 는 단조 증가시킨다 — 0 으로 되돌리면 다음 세션의 첫 이동이 직전 값과
    // 같아져 effect 가 안 도는 창이 생긴다.
    setCursorState((prev) => ({ query: '', cursor: 0, nonce: prev.nonce + 1 }));
  }, []);

  const step = useCallback(
    (delta: number) =>
      setCursorState((prev) => {
        // 질의가 방금 바뀌었으면 저장된 커서는 옛 결과의 것이라 0 부터 센다.
        // 결과가 줄어든 경우도 여기서 같이 좁힌다(읽는 쪽 클램프와 같은 규율).
        const from = prev.query === query ? Math.min(prev.cursor, Math.max(total - 1, 0)) : 0;
        return { query, cursor: stepCursor(from, total, delta), nonce: prev.nonce + 1 };
      }),
    [query, total],
  );
  const goPrev = useCallback(() => step(1), [step]);
  const goNext = useCallback(() => step(-1), [step]);

  const target = open ? matches[cursor] : undefined;

  return {
    open,
    query,
    setQuery,
    matches,
    cursor,
    highlightedId: target?.messageId ?? null,
    targetIndex: target?.index ?? null,
    scrollNonce: cursorState.nonce,
    openSearch,
    closeSearch,
    goPrev,
    goNext,
  };
}

/** 말풍선 한 줄의 대략 높이. 가상화 실패 시 한 번 밀어 두는 용도라 정확할 필요는 없다. */
const ESTIMATED_ROW_HEIGHT = 72;

/**
 * 재시도 상한. 이 값이 없으면 방이 얼어붙는다 — 아래 "왜 상한이 필요한가" 참고.
 * 3 회면 목록이 한 화면씩 세 번 새로 그려질 시간이라 실무상 충분하다.
 */
const SCROLL_RETRY_LIMIT = 3;

interface ScrollToIndexFailInfo {
  index: number;
  /** RN 이 지금까지 측정한 평균 행 높이. 초기 실패에는 안 올 수 있다. */
  averageItemLength?: number;
  highestMeasuredFrameIndex?: number;
}

/**
 * 커서가 가리키는 메시지로 따라가는 스크롤 — ref 를 **받아서** 쓴다.
 *
 * ref 를 만드는 쪽은 화면이다(위 주석 참고). 여기서는 effect 안에서만 만지므로
 * 렌더 중 ref 접근이 아니다.
 *
 * `onScrollToIndexFailed` 를 함께 돌려준다 — FlatList 는 아직 그려지지 않은 셀로는
 * 바로 못 뛰는데(가상화), 그 실패를 삼키면 "눌렀는데 안 움직인다" 가 된다.
 *
 * ## 왜 재시도에 상한이 필요한가
 *
 * 두 스레드 모두 `getItemLayout` 을 주지 않는다. 그러면 RN 은 아직 측정하지 못한
 * 인덱스마다 이 콜백을 부르는데, 재시도가 **같은 오프셋**으로 다시 스크롤하면 새 셀이
 * 측정되지 않아 실패 조건이 스스로 바뀌지 않는다 — 실패 → rAF → 실패가 매 프레임
 * 영원히 돌면서 JS 스레드를 점유한다(방이 통째로 먹통이 된다). 그래서 (1) 오프셋을
 * 실측 평균으로 갱신하고 (2) 횟수를 세어 멈춘다. 멈춰도 대략 위치까지는 이미 갔다.
 */
export function useScrollToSearchHit<T>(
  listRef: RefObject<FlatList<T> | null>,
  targetIndex: number | null,
  scrollNonce: number,
): { onScrollToIndexFailed: (info: ScrollToIndexFailInfo) => void } {
  const retriesRef = useRef<{ index: number; count: number }>({ index: -1, count: 0 });

  const scrollTo = useCallback(
    (index: number) => {
      // viewPosition 0.5 = 화면 한가운데. 위쪽에 붙이면 찾은 말풍선이 상단바에 가린다.
      listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
    },
    [listRef],
  );

  useEffect(() => {
    if (targetIndex === null) return;
    // 새 이동 요청마다 재시도 예산을 새로 준다.
    retriesRef.current = { index: -1, count: 0 };
    scrollTo(targetIndex);
    // `scrollNonce` 는 같은 index 를 다시 요청했다는 신호다(결과 1개 · 한 바퀴 회전).
  }, [targetIndex, scrollNonce, scrollTo]);

  const onScrollToIndexFailed = useCallback(
    (info: ScrollToIndexFailInfo) => {
      const retries = retriesRef.current;
      if (retries.index !== info.index) {
        retries.index = info.index;
        retries.count = 0;
      }

      // 실측 평균이 오면 그걸 쓴다 — 상수 72 로만 밀면 행이 그보다 높은 방에서
      // 목표 인덱스가 계속 측정 범위 밖에 남는다.
      const rowHeight =
        typeof info.averageItemLength === 'number' && info.averageItemLength > 0
          ? info.averageItemLength
          : ESTIMATED_ROW_HEIGHT;
      listRef.current?.scrollToOffset({ offset: info.index * rowHeight, animated: false });

      if (retries.count >= SCROLL_RETRY_LIMIT) return;
      retries.count += 1;
      requestAnimationFrame(() => {
        // 한 프레임 사이에 목록이 줄어들 수 있다(펑 만료 · 삭제). 그러면
        // `scrollToIndex` 가 invariant 로 throw 하는데, rAF 콜백의 예외는 아무도
        // 잡지 않아 dev 레드박스 · release JS 예외가 된다.
        try {
          scrollTo(info.index);
        } catch {
          // 목표가 사라졌다 — 위에서 대략 위치까지는 갔으니 조용히 포기한다.
        }
      });
    },
    [listRef, scrollTo],
  );

  return { onScrollToIndexFailed };
}
