import { create } from 'zustand';

/**
 * 모델 받기 진행 — 안내 시트 · 설정 화면이 같은 값을 본다. 받는 일은 `assistantService.downloadModel` 이 한다.
 * 저장하지 않는다(앱을 다시 켜면 `ModelStore.state()` 로 다시 안다).
 */

export type ModelDownloadState =
  | { kind: 'idle' }
  | { kind: 'downloading'; received: number; total: number }
  | { kind: 'paused' }
  | { kind: 'ready' }
  /** `freeUp` — 저장 공간이 모자라 시작하지 않았다(더 비워야 할 바이트). */
  | { kind: 'error'; message: string; freeUp?: number };

export const useModelDownloadStore = create<{ state: ModelDownloadState }>(() => ({
  state: { kind: 'idle' },
}));

export function setModelDownload(state: ModelDownloadState): void {
  useModelDownloadStore.setState({ state });
}
