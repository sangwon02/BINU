import { useCallback, useMemo, useState } from 'react';

/**
 * '눌러서 보기' 의 **연 것 목록** 상태 — 네 스레드가 함께 쓴다.
 *
 * ## 왜 훅으로 뽑았나
 *
 * 같은 `useState<Record<string, true>>({})` 와 그 갱신 로직이 스레드 넷에 복붙돼
 * 있었고, "빈 곳 탭으로 되돌리기" 는 그중 **둘에만** 배선돼 있었다. 이 저장소에서
 * 답장 · 타이머 · 눌러서 보기가 전부 같은 식으로 갈라진 이력이 있다. 한 벌로 둔다.
 *
 * ## 왜 방 정책을 인자로 받나
 *
 * `backgroundClearActive` 는 "지금 되돌릴 게 있는가" 인데, 기능이 꺼진 방에서는 연 것이
 * 쌓일 수 없으므로 항상 false 여야 한다. 호출부마다 `policy.tapToRevealEnabled &&` 를
 * 다시 쓰게 두면 그 한 조각이 또 갈라진다.
 */
export interface TapToRevealControls {
  /** 지금 열려 있는 messageId 집합. */
  revealedIds: Record<string, true>;
  /** 한 통을 연다. */
  reveal: (messageId: string) => void;
  /**
   * 연 한 통을 **다시 가린다**. 열어 둔 채로 두면 급히 가릴 방법이 방을 나가는 것뿐이라,
   * 같은 말풍선을 한 번 더 누르면 되돌아가게 한다.
   */
  hide: (messageId: string) => void;
  /** 이 방에서 연 것을 전부 되돌린다(빈 곳 탭). */
  clearAll: () => void;
  /** 되돌릴 게 있을 때만 true — 평소 스크롤·버블 탭에 간섭하지 않게 한다. */
  backgroundClearActive: boolean;
}

export function useTapToReveal(enabled: boolean): TapToRevealControls {
  const [revealedIds, setRevealedIds] = useState<Record<string, true>>({});

  const reveal = useCallback(
    (messageId: string) => setRevealedIds((prev) => ({ ...prev, [messageId]: true })),
    [],
  );

  const hide = useCallback(
    (messageId: string) =>
      setRevealedIds((prev) => {
        if (prev[messageId] !== true) return prev; // 참조를 유지해 헛 렌더를 막는다.
        const next = { ...prev };
        delete next[messageId];
        return next;
      }),
    [],
  );

  const clearAll = useCallback(() => setRevealedIds({}), []);

  const backgroundClearActive = useMemo(
    () => enabled && Object.keys(revealedIds).length > 0,
    [enabled, revealedIds],
  );

  return { revealedIds, reveal, hide, clearAll, backgroundClearActive };
}
