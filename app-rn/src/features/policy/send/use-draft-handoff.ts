import { useEffect, useLayoutEffect, useRef } from 'react';

import { finishDraftHandoff, takeDraftHandoff } from './draft-handoff';

/**
 * 비밀방 입력창 — 일반방에서 [비밀방으로] 넘긴 초안을 받는다. 채우기만 하고 보내지 않는다(보낼 곳을 눈으로
 * 확인하게). 쓰던 글이 있으면 줄을 바꿔 뒤에 붙인다. 받은 뒤에야 원래 방 초안을 지운다.
 */
export function useDraftHandoff(
  peerUserId: string,
  current: string,
  setText: (text: string) => void,
): void {
  const currentRef = useRef(current);
  const setTextRef = useRef(setText);
  useLayoutEffect(() => {
    currentRef.current = current;
    setTextRef.current = setText;
  });
  useEffect(() => {
    if (peerUserId === '') return;
    const h = takeDraftHandoff(peerUserId);
    if (h === null) return;
    const now = currentRef.current;
    setTextRef.current(now === '' ? h.text : `${now}\n${h.text}`);
    finishDraftHandoff(h);
  }, [peerUserId]);
}
