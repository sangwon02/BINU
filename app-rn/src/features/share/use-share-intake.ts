import { router, useNavigationContainerRef } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import type { FocusedRouteLike } from '@/features/chats/entry-routes';
import { translate } from '@/features/i18n/language-store';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import { addShareReceivedListener } from '../../../modules/binu-share-intake';

import { sameShareRoom, type ShareTarget } from './share-intake-model';
import { discardShareBatch, scanShares, useShareIntakeStore } from './share-intake-store';

/** 맨 위 화면이 공유 화면인가 — `navigationRef.getCurrentRoute()` 의 이름으로 본다. */
function isShareRoute(route: FocusedRouteLike | undefined): boolean {
  return route?.name === 'share';
}

/**
 * 공유 받은 사진을 찾아 방 고르기 화면을 여는 곳 — 로그인된 껍데기(`(app)/_layout`)에 한 번만 둔다.
 *
 * 로그인 전에 공유한 묶음은 네이티브 저장소에 남아 있다가, 로그인해 이 훅이 돌면 그때 뜬다.
 *
 * ## 화면이 하나만 뜨는 이유
 *
 * 아이폰 공유 시트는 `binu://share` 로 앱을 연다. 이 주소는 expo-router 가 스스로 `/share` 로
 * 처리해서, 앱이 떠 있으면 `(app)` 스택에 `pop: true` 를 단 NAVIGATE 가 나가고 꺼져 있으면 첫 화면이
 * [탭, share] 가 된다. 안드로이드는 주소 없이 이 훅만 연다. 그래서 두 길이 겹칠 수 있다.
 *
 * - 주소가 먼저면 맨 위가 이미 `share` 라 여기서 이동하지 않는다.
 * - 이 훅이 먼저면 뒤이어 온 주소의 NAVIGATE 는 같은 화면을 가리켜 새 화면을 쌓지 않는다. 스택 라우터는
 *   맨 위가 같은 이름이면(또는 `pop` 이 있으면 스택에 같은 이름이 있으면) 그 화면을 그대로 쓴다.
 *
 * 여는 일은 store 를 보는 아래 effect 하나만 한다. 스캔은 여러 곳에서 불려도 이동은 한 곳이다.
 *
 * ## 앱이 막 켜졌을 때
 *
 * 알림 탭(`useChatNotifications`)과 같은 방식이다. 현재 화면은 내비게이터가 준비됐을 때만 읽고,
 * `router` 호출은 expo-router 의 대기열을 지나 내비게이션 컨테이너의 effect 에서 실행된다.
 */
export function useShareIntake(): void {
  const active = useAuthStore(
    (s) => s.status === AUTH_STATUS.authenticated && s.username !== '' && !s.signingOut,
  );
  const navigationRef = useNavigationContainerRef();

  useEffect(() => {
    if (!active) return undefined;
    // 구독을 **먼저** 한다. 스캔이 도는 사이 복사가 끝난 묶음을 놓치지 않는다. 처음 켜질 때는 앱이
    // 이미 active 라 AppState 신호가 오지 않으므로 스캔을 직접 부른다.
    const received = addShareReceivedListener(() => void scanShares());
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void scanShares();
    });
    void scanShares();
    return () => {
      received.remove();
      appState.remove();
    };
  }, [active]);

  const offeredId = useShareIntakeStore((s) => (s.target === null ? (s.batch?.id ?? null) : null));
  useEffect(() => {
    if (!active || offeredId === null) return;
    const focused = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
    if (isShareRoute(focused)) return;
    router.navigate('/share');
  }, [active, offeredId, navigationRef]);
}

/**
 * 방 고르기 화면이 사라졌다 — 방을 고르지 않고 나갔으면(취소 · 뒤로 · 밀어서 닫기) 묶음을 버린다.
 * 안 버리면 앱을 켤 때마다 같은 사진을 또 묻는다.
 *
 * 로그아웃으로 끌려 나가는 중에는 건드리지 않는다. 로그아웃 정리가 전부 지운다.
 */
export function leaveSharePicker(batchId: string): void {
  const auth = useAuthStore.getState();
  if (auth.status !== AUTH_STATUS.authenticated || auth.signingOut) return;
  const { batch, target } = useShareIntakeStore.getState();
  if (batch?.id !== batchId || target !== null) return;
  void discardShareBatch(batchId);
}

/** 이 방으로 보내려고 기다리는 공유. 보내기 시작했거나 다른 방이면 null. */
export function pendingShareTarget(roomId: string): ShareTarget | null {
  const { target, claimed } = useShareIntakeStore.getState();
  if (claimed || target === null || !sameShareRoom(target, target.kind, roomId)) return null;
  return target;
}

/**
 * 방을 고른 뒤 전송이 시작되기 전에 나갔다 — 그 공유를 취소한다. 남겨 두면 나중에 그 방을 열 때
 * 안내 없이 사진이 나간다.
 *
 * `target` 은 그 화면이 기다리던 요청이다. store 의 요청이 그 객체 그대로일 때만 취소한다. 보내기
 * 시작했거나, 끝났거나, 새 공유로 방을 내려놓았거나, 다시 골랐으면 이미 다른 상태다.
 *
 * ⚠️ 알고 받아들인 한계: 비밀번호 화면 위에 다른 화면을 연 채 같은 방 알림을 누르면 방 화면이 새로
 * 만들어지면서 나간 것으로 본다. 안내가 뜨고 원본은 사진 앱에 남으니 다시 공유하면 된다. 의도 없이
 * 사진이 나가는 쪽보다 낫고, 화면 사이 인계를 만들 만큼 흔한 길이 아니다.
 */
export function leaveShareRoom(target: ShareTarget): void {
  const auth = useAuthStore.getState();
  if (auth.status !== AUTH_STATUS.authenticated || auth.signingOut) return;
  const state = useShareIntakeStore.getState();
  if (state.claimed || state.target !== target) return;
  useToastStore.getState().show(translate('Photo sharing canceled.', '사진 보내기를 취소했어요.'), {
    variant: TOAST_VARIANT.success,
  });
  void discardShareBatch(target.batchId);
}
