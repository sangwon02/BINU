import { useEffect, useRef, type RefObject } from 'react';

import { isMineNormal } from './normal-chat-model';

interface ScrollableList {
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
}

interface NewestMessage {
  senderId: string;
  /** 정렬에 쓰는 시각(ms) — 이 값이 커져야 새 메시지다. */
  timestamp: number;
}

/**
 * 옛 메시지를 읽다가 보내도 내가 보낸 말풍선이 보이게 맨 아래로 내려간다(2026-11-06 · 위에 그대로
 * 머물러 보낸 글이 안 보였다). 일반 · 비밀 1:1 · 단톡 4개 스레드가 같이 쓴다.
 *
 * 입력창 누름이 아니라 **목록의 맨 끝 행**을 본다 — 글 · 이모티콘 · 사진 · 카드 · 게임 결과가 모두
 * 여기로 들어와 보내는 곳마다 부르지 않아도 된다. 목록은 `inverted` 라 offset 0 이 맨 아래고,
 * `newest` 는 `displayData[0]` 이다.
 *
 * 상대가 보낸 글에는 움직이지 않는다 — 읽던 자리를 뺏지 않는다. 맨 끝 행이 지워져(사라지는 메시지 ·
 * 내 쪽 삭제) 내 옛 메시지가 끝으로 드러나는 경우도 움직이지 않게, id 가 아니라 시각이 앞서갈 때만
 * 새 메시지로 친다. 방에 처음 들어와 목록이 차는 것도 보내기가 아니다.
 */
export function useScrollToLatestOnOwnSend(
  listRef: RefObject<ScrollableList | null>,
  newest: NewestMessage | undefined,
  selfId: string,
): void {
  const latestSeenRef = useRef<number | null>(null);
  const senderId = newest?.senderId;
  const timestamp = newest?.timestamp;

  useEffect(() => {
    if (senderId === undefined || timestamp === undefined) return;
    const latestSeen = latestSeenRef.current;
    if (latestSeen !== null && timestamp <= latestSeen) return;
    latestSeenRef.current = timestamp;
    if (latestSeen !== null && isMineNormal(senderId, selfId)) {
      listRef.current?.scrollToOffset({ offset: 0, animated: true });
    }
  }, [listRef, senderId, timestamp, selfId]);
}
