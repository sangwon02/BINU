import { useFocusEffect } from 'expo-router';
import { allowScreenCaptureAsync, preventScreenCaptureAsync } from 'expo-screen-capture';
import { useCallback } from 'react';

import { shouldPreventScreenCapture } from './screen-capture-guard';

/**
 * FLAG_SECURE parity hook (legacy SecureMediaViewerScreen): block screen capture
 * while the screen is focused and release it on blur. Shared by the secure media
 * viewer and the secret (E2EE) chat thread.
 *
 * Platform limit (docs/architecture mapping table): on Android FLAG_SECURE fully
 * PREVENTS capture; on iOS expo-screen-capture can only DETECT a screenshot after
 * the fact. The guard is enabled on both platforms; iOS coverage is best-effort
 * by design.
 *
 * `tag` pairs the prevent/allow calls so nested guards (e.g. opening the media
 * viewer from a secret room) don't clear each other.
 *
 * ⚠️ 2026-09-04 부터 이 훅은 **기본적으로 아무것도 막지 않는다.** 캡처 차단이 opt-in
 * 으로 뒤집혔기 때문이다({@link shouldPreventScreenCapture} 의 주석 참고 —
 * `EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE=1` 로 빌드해야 다시 막는다). 호출부는 그대로
 * 두는 게 맞다: 플래그 하나로 전부 되살아난다.
 */
export function useScreenCaptureGuard(tag: string, allowCaptureOverride?: boolean): void {
  useFocusEffect(
    useCallback(() => {
      if (!shouldPreventScreenCapture(allowCaptureOverride)) return undefined;
      void preventScreenCaptureAsync(tag);
      return () => {
        void allowScreenCaptureAsync(tag);
      };
    }, [tag, allowCaptureOverride]),
  );
}
