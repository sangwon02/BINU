import { createContext, useContext } from 'react';

import type { MediaRefPayload } from '@/features/media/media-envelope';

/**
 * 스레드 단위로 큰 동영상 뷰어를 여는 통로.
 *
 * 말풍선이 뷰어 상태를 쥐면 묶음에 새 항목이 와서(대표 행 교체) 줄이 다시 마운트될 때 보던 영상이
 * 닫힌다. 그래서 뷰어는 스레드(`LargeVideoViewerHost`)가 쥐고, 말풍선은 여기로 열어 달라고만 한다.
 *
 * 호스트와 파일을 나눈 이유: 호스트는 `large-video-bubble` 의 모달을 쓰고, 그 말풍선이 이 훅을
 * 쓴다 — 한 파일에 두면 import 가 돈다.
 */
export type OpenLargeVideo = (messageId: string, payload: MediaRefPayload) => void;

export const LargeVideoViewerContext = createContext<OpenLargeVideo | null>(null);

/** 호스트의 여는 함수. 호스트 밖(방 미리보기 등)이면 null — 호출부는 자기 모달로 연다. */
export function useOpenLargeVideo(): OpenLargeVideo | null {
  return useContext(LargeVideoViewerContext);
}
