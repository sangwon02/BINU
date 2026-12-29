import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

import { isMineNormal } from './normal-chat-model';

/** 맨 아래에서 이만큼 안쪽이면 새 메시지가 보이는 자리로 친다(pt). */
export const NEAR_LATEST_OFFSET = 80;

interface ScrollableList {
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
}

interface NewestMessage {
  messageId: string;
  senderId: string;
  timestamp: number;
}

export interface NewMessageNotice<T> {
  /** 입력창 위에 알릴 메시지 — 알릴 게 없으면 null. */
  message: T | null;
  /**
   * 목록 `onScroll` · `onMomentumScrollEnd` · `onScrollEndDrag` 에 이어 준다. 안드로이드는 쓰로틀에 걸린
   * 마지막 위치를 다시 보내지 않아서, 끝 이벤트까지 받아야 맨 아래에 닿은 것을 안다.
   */
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** 알림을 눌렀을 때 — 맨 아래로 내려간다. */
  goToLatest: () => void;
}

/**
 * 옛 메시지를 읽는 중에 상대 메시지가 오면 입력창 위에 알린다(2026-11-06). 일반 · 비밀 1:1 · 단톡
 * 4개 스레드가 같이 쓴다. `newest` 는 `displayData[0]` 이다(`inverted` 라 offset 0 이 맨 아래).
 *
 * 읽던 자리는 뺏지 않는다 — 내려가는 건 알림을 누르거나 직접 내려갈 때뿐이고, 맨 아래 근처에 닿으면
 * 알림이 사라진다. 내가 보내면 `useScrollToLatestOnOwnSend` 가 내리고, 그 메시지가 맨 끝이 되니
 * 알림도 없어진다.
 *
 * 메시지 자체가 아니라 id 만 쥔다 — 알리던 메시지가 지워지면(사라지는 메시지 · 삭제) 알림도 같이
 * 사라져야 하고, 지워진 글이 입력창 위에 남으면 안 된다. 새 메시지 판단은 시각이 뒤로 가지 않을 때만이다 —
 * 맨 끝 행이 지워져 옛 메시지가 드러나는 것과 방에 처음 들어와 목록이 차는 것은 도착이 아니다.
 */
export function useNewMessageNotice<T extends NewestMessage>(
  listRef: RefObject<ScrollableList | null>,
  newest: T | undefined,
  selfId: string,
): NewMessageNotice<T> {
  const [noticeId, setNoticeId] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const latestSeenRef = useRef<{ id: string; timestamp: number } | null>(null);
  const messageId = newest?.messageId;
  const senderId = newest?.senderId;
  const timestamp = newest?.timestamp;

  useEffect(() => {
    if (messageId === undefined || senderId === undefined || timestamp === undefined) return;
    const latestSeen = latestSeenRef.current;
    if (latestSeen !== null) {
      if (timestamp < latestSeen.timestamp) return;
      // 시각이 같아도 다른 메시지면 새 도착이다 — 단톡은 두 사람이 같은 시각을 받을 수 있다.
      if (timestamp === latestSeen.timestamp && messageId === latestSeen.id) return;
    }
    latestSeenRef.current = { id: messageId, timestamp };
    if (latestSeen === null || isMineNormal(senderId, selfId)) return;
    if (offsetRef.current > NEAR_LATEST_OFFSET) setNoticeId(messageId);
  }, [messageId, senderId, timestamp, selfId]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = e.nativeEvent.contentOffset.y;
    offsetRef.current = offset;
    if (offset <= NEAR_LATEST_OFFSET) setNoticeId(null);
  }, []);

  const goToLatest = useCallback(() => {
    setNoticeId(null);
    offsetRef.current = 0;
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [listRef]);

  const message = newest !== undefined && newest.messageId === noticeId ? newest : null;
  return { message, onScroll, goToLatest };
}
