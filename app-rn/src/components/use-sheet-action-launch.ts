import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/**
 * 바닥 시트에서 고른 동작을 **시트가 완전히 닫힌 뒤에** 실행한다.
 *
 * ## 왜 필요한가 — iOS 에서만 첨부가 통째로 죽던 이유 (2026-08)
 *
 * RN `Modal` 은 iOS 에서 진짜 `UIViewController` 를 present 한다. 시트를 닫자마자
 * 사진·동영상·문서 피커를 띄우면 이런 일이 벌어진다:
 *
 *   1. `onClose()` → 모달이 **해제 애니메이션 중**(`isBeingDismissed == true`).
 *   2. 같은 tick 에 피커가 뜬다. expo 모듈들은 붙일 자리를 `currentViewController()`
 *      로 찾는데, 이 함수는 `isBeingDismissed` 인 컨트롤러를 **건너뛰고** 루트를
 *      돌려준다(`expo-modules-core/ios/Utilities/Utilities.swift`).
 *   3. 그런데 그 루트는 아직 모달을 present 하고 있다. UIKit 은 "이미 present 중" 인
 *      컨트롤러의 present 요청을 **조용히 무시**한다 — 예외도 없고 promise 도 영영
 *      resolve 되지 않는다.
 *
 * 사용자에게는 "아이폰에서는 + 를 눌러 사진/동영상/파일을 골라도 아무 일도 안
 * 일어난다" 로만 보인다. 안드로이드는 모달이 Dialog 이고 피커가 Intent 라 이 경합이
 * 없어서, 증상이 iOS 에서만 났다.
 *
 * 같은 `currentViewController()` 를 쓰는 곳(= 전부 같은 증상):
 * `expo-image-picker`(사진·동영상) · `expo-document-picker`(문서) ·
 * `expo-contacts`(연락처). 두 번째 RN `Modal`(친구 고르기)도 같은 이유로 안 뜬다.
 *
 * ## 고치는 방법
 *
 * 동작을 큐에 담아 두고 `Modal` 의 `onDismiss` — iOS 전용이며 **해제 애니메이션
 * 완료 콜백**에서 발화한다(`RCTModalHostViewComponentView.mm`) — 에서 실행한다.
 * 그 시점엔 모달이 계층에서 빠져 있어 피커가 루트 위에 정상적으로 뜬다.
 * 안드로이드는 미룰 이유가 없으므로 그 자리에서 실행한다.
 */

/**
 * `onDismiss` 가 끝내 오지 않을 때의 안전망.
 *
 * 이 훅이 고치는 버그의 증상이 "눌러도 아무 일도 안 일어난다" 이므로, 큐에 담아 둔
 * 동작을 **잃어버리는** 실패 모드만은 없어야 한다(예: 시트를 감싼 화면이 해제 도중
 * 언마운트되어 이벤트 이미터가 사라지는 경우). 해제 애니메이션(≈300ms)보다 넉넉히
 * 길게 잡아, 안전망이 발동하더라도 위 경합에는 다시 걸리지 않는다.
 */
const DISMISS_FALLBACK_MS = 700;

export interface SheetActionLaunch {
  /** 시트 행의 `onPress` 에서 호출한다. 닫기는 지금, 동작은 닫힌 뒤에. */
  launch: (close: () => void, action: () => void) => void;
  /** 시트 `Modal` 의 `onDismiss` 에 그대로 연결한다. */
  onDismissed: () => void;
}

export function useSheetActionLaunch(): SheetActionLaunch {
  const pending = useRef<(() => void) | null>(null);
  const fallback = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runPending = useCallback(() => {
    if (fallback.current !== null) {
      clearTimeout(fallback.current);
      fallback.current = null;
    }
    const action = pending.current;
    pending.current = null;
    action?.();
  }, []);

  const launch = useCallback(
    (close: () => void, action: () => void) => {
      close();
      if (Platform.OS !== 'ios') {
        action();
        return;
      }
      pending.current = action;
      fallback.current = setTimeout(runPending, DISMISS_FALLBACK_MS);
    },
    [runPending],
  );

  useEffect(
    () => () => {
      if (fallback.current !== null) clearTimeout(fallback.current);
      pending.current = null;
    },
    [],
  );

  return { launch, onDismissed: runPending };
}
