import { useCallback, useEffect, useRef, useState } from 'react';

/** 가장 오래된 사진에서 이만큼 안쪽으로 오면 미리 위 쪽을 읽는다. */
const LOAD_OLDER_WITHIN = 2;

export interface UseRoomPhotoViewerOptions {
  /** 넘겨 볼 사진의 messageId(오래된 순). */
  ids: readonly string[];
  hasOlder: boolean;
  loadOlder: () => void;
  /** 읽어 둔 행 수 — 읽은 쪽에 사진이 없어도 이 값이 바뀌면 다음 쪽을 이어 읽는다. */
  loadedCount: number;
}

export interface RoomPhotoViewer {
  /** 열려 있으면 처음 누른 사진의 messageId. */
  openId: string | null;
  startIndex: number;
  /** 그 사진이 목록에 있으면 뷰어를 열고 true. 없으면 호출부가 원래 뷰어로 연다. */
  tryOpen: (messageId: string) => boolean;
  close: () => void;
  onIndexChange: (index: number) => void;
}

/**
 * 방 사진 뷰어의 열림 상태와 쪽 읽기. 방은 최근 쪽만 올려 두므로, 뷰어가 가장 오래된 끝에
 * 가까워지면 위 쪽을 읽어 넘길 사진을 늘린다.
 */
export function useRoomPhotoViewer({
  ids,
  hasOlder,
  loadOlder,
  loadedCount,
}: UseRoomPhotoViewerOptions): RoomPhotoViewer {
  const [openId, setOpenId] = useState<string | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  // 말풍선 줄이 다시 그려지지 않게 `tryOpen` 의 참조를 고정한다.
  const idsRef = useRef(ids);
  useEffect(() => {
    idsRef.current = ids;
  }, [ids]);

  // 볼 사진이 하나도 안 남았으면(모두 삭제 · 잠김) 빈 뷰어를 남기지 않는다.
  if (openId !== null && ids.length === 0) setOpenId(null);

  const tryOpen = useCallback((messageId: string): boolean => {
    if (!idsRef.current.includes(messageId)) return false;
    setOpenId(messageId);
    return true;
  }, []);
  const close = useCallback(() => {
    setOpenId(null);
    setIndex(null);
  }, []);

  const nearOldest = openId !== null && index !== null && index <= LOAD_OLDER_WITHIN;
  useEffect(() => {
    if (nearOldest && hasOlder) loadOlder();
  }, [nearOldest, hasOlder, loadOlder, loadedCount]);

  return {
    openId,
    startIndex: openId === null ? 0 : Math.max(ids.indexOf(openId), 0),
    tryOpen,
    close,
    onIndexChange: setIndex,
  };
}
