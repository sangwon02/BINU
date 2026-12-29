/**
 * K_author · Background 30s · 자동 flush · WS revoke_kauthor 폴백.
 *
 * ## 왜 필요한가
 *
 * 정상 흐름 · Alice 자석 뗌 → 서버 · revoke_kauthor broadcast → Bob 즉시 flush ·
 * < 500ms · 이상적. 그러나 · WS · 놓치는 · 예외 · 있음:
 *   - Bob · 지하 · WiFi 없음 · WS · 서버 · 도달 못함
 *   - Bob 앱 · 백그라운드 · Android OS · WS · sleep · 죽음
 *   - 서버 · 일시 · 다운 · broadcast · 실패
 *
 * 이 경우 · Bob 폰 · K_author cache · 계속 · RAM · 상주 · Alice 자석 뗀 · 무관 ·
 * 앱 다시 열면 · 계속 · 볼 수 있음.
 *
 * ## 방어
 *
 * Bob 앱 · 백그라운드 30초 지나면 · 무조건 · `useKAuthorSessionStore.flushAll()`.
 * Bob · 앱 · 다시 · foreground · K_author · 없음 · 릴레이 재시도 · Alice 모듈 없으면
 * · 🔒. WS · 아무리 · 실패해도 · 최대 30초 · lock · 필연.
 *
 * ## 30초 · 왜
 *
 * Bob · 잠깐 · 다른 앱 (카톡 · 확인) · 5~10초 · 후 · 돌아옴 · 이 경우 · 안 발동 ·
 * UX 정상. 30초 이상 · 백그라운드 · 진짜 · 잊음 · flush · 안전.
 *
 * 정본 · 문서 · rule (`BINU_TEAM_OVERVIEW.md` § 2 특징 2):
 * > "상대 앱 RAM · K_author 캐시 · 앱 백그라운드 30초 이상 · flushAll 로 zeroize 필수"
 *
 * ## 사용
 *
 * `app/_layout.tsx` · useEffect · `initKAuthorBackgroundFlush()` · 한 번 호출.
 * cleanup · 함수 반환 · React unmount · 시 · 리스너 해제.
 */

import { AppState, type AppStateStatus } from 'react-native';
import { create } from 'zustand';

import { lockEpochSessions } from '@/features/chats/epoch/epoch-lifecycle';
import { hasEpochMediaPicker } from '@/features/chats/epoch/epoch-media-picker-lease';

import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { useGroupKAuthorWrapCacheStore } from './group-kauthor-wrap-cache';
import { useKAuthorSessionStore } from './k-author-session-store';

/** 백그라운드 진입 후 · flushAll · 발동 · 지연. */
const FLUSH_DELAY_MS = 30 * 1000;

/**
 * 뒤에서 비운 뒤 앱이 앞으로 온 횟수. 모듈이 붙은 채 뒤에 있으면(2026-12-11) 열어 둔 비밀방은 다시 열리지도
 * 모듈 상태가 바뀌지도 않는다 — 방이 이 값을 보고 키를 다시 얻는다.
 */
export const useKeyFlushReturns = create<{ count: number }>(() => ({ count: 0 }));

/**
 * AppState 리스너 · 등록 + timer 관리. 반환 · cleanup · 함수 · 리스너 해제 · timer clear.
 *
 * 리스너 · idempotent 아님 · 여러 번 · 호출 · 여러 리스너 · 등록 · 방지 · 위해
 * caller (react useEffect) · 반드시 · 반환 · cleanup · 실행 · React 관례 · 자연 · 정합.
 */
export function initKAuthorBackgroundFlush(): () => void {
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let flushed = false;

  const handleAppStateChange = (nextState: AppStateStatus): void => {
    if (nextState === 'background' || nextState === 'inactive') {
      // 새 비밀방은 바로 잠근다. 사진 고르기 화면이 떠 있을 때만 아래 30초까지 미룬다.
      if (!hasEpochMediaPicker()) lockEpochSessions();
      // 백그라운드 · 진입 · 30초 · 카운트 시작.
      if (flushTimer !== null) {
        clearInterval(flushTimer);
      }
      // 되풀이한다 — 앱이 뒤에서 깨어 있으면 비운 뒤에도 상대 키가 다시 들어올 수 있다.
      flushTimer = setInterval(() => {
        flushed = true;
        lockEpochSessions();
        useKAuthorSessionStore.getState().flushAll();
        // P2-E · 비밀 그룹 K_author cache 도 · 같은 30초 규율 · 함께 · zeroize.
        // 그룹 store 는 · (groupId, authorId) 축 · 별도 · Map · 1:1 flush 만으로는
        // · 커버 안 됨. 두 store · 동일 · 폴백 · 정합 · 유지.
        useGroupKAuthorSessionStore.getState().flushAll();
        // Alice 로컬 wrap 캐시도 · 함께 · wipe. Alice 앱 · 오래 백그라운드 · 30초
        // 이상 · module 상태 · 신뢰 못함 · foreground 복귀 시 · module 재-mint 로
        // · 새 wrap 재생성. 옛 wrap 재활용 방지.
        useGroupKAuthorWrapCacheStore.getState().flushAll();
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[K_author] BG 30s · flushAll · 1:1 + 그룹 · K_author cache + wrap cache · zeroize',
          );
        }
      }, FLUSH_DELAY_MS);
    } else if (nextState === 'active') {
      // Foreground 복귀 · 30초 안 · 돌아옴 · timer 취소 · flush 안 함.
      if (flushTimer !== null) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      if (flushed) {
        flushed = false;
        useKeyFlushReturns.setState((s) => ({ count: s.count + 1 }));
      }
      // 만약 · flushAll · 이미 · 실행됨 (30초 이상 · BG) · 다음 방 진입 시 ·
      // useSecretConversation useEffect · 자동 · acquireMyKAuthor + acquireRemoteKAuthor
      // · re-hydrate. 여기서 · 별도 · 액션 · 불필요.
    }
  };

  const subscription = AppState.addEventListener('change', handleAppStateChange);

  return (): void => {
    if (flushTimer !== null) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    subscription.remove();
  };
}
