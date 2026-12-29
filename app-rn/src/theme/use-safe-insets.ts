import { useContext } from 'react';
import { SafeAreaInsetsContext, type EdgeInsets } from 'react-native-safe-area-context';

const ZERO: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * safe-area 인셋 — 프로바이더가 없어도 던지지 않는다.
 *
 * `useSafeAreaInsets()` 는 위에 `<SafeAreaProvider>` 가 없으면 예외를 던지는데,
 * 화면 렌더 테스트들은 컴포넌트를 프로바이더 없이 바로 마운트한다. 실제 앱은
 * `src/app/_layout.tsx` 에서 감싸므로 기기에서는 항상 실제 값이 들어온다.
 *
 * 값을 **컨텍스트에서 직접** 읽는다는 점이 중요하다. RN `Modal` 안에서는
 * `<SafeAreaView>`(네이티브 뷰)가 자기 윈도우를 기준으로 재는 탓에 인셋이 0 으로
 * 잡혀 헤더가 상태바 밑으로 파고든다 — 컨텍스트 값은 앱 윈도우 기준이라 멀쩡하다.
 * 그래서 모달 안에서는 SafeAreaView 대신 이 값을 패딩으로 직접 얹는다.
 */
export function useSafeInsets(): EdgeInsets {
  return useContext(SafeAreaInsetsContext) ?? ZERO;
}
