/**
 * 로그아웃 정리에 **미디어 진행률 스토어**가 배선돼 있는가.
 *
 * 회귀 배경: `clearAll()` 은 스토어에 정의만 돼 있고 (주석은 "로그아웃·테스트 초기화"
 * 라고 선언하는데) 프로덕션 어디에서도 불리지 않았다. 엔트리 회수를 전부 컴포넌트
 * 언마운트에 의존했으므로,
 *   - 언마운트 이후 도착한 쓰기가 만든 주인 없는 엔트리와
 *   - 모듈 로컬 `cancelCallbacks` 에 남은 취소 클로저(AbortController + messageId 바이트)
 * 가 **계정이 바뀌어도 그대로 살아남았다.**
 *
 * ⚠️ `runSignOutCleanup` 은 소켓·SQLCipher·SecureStore 를 전부 건드리지만 각 단계가
 * `safe()` 로 감싸여 있어 jest 환경에서도 끝까지 완주한다(실패는 warn 만 남긴다).
 * 그래서 배선을 흉내내지 않고 **실제 함수를 그대로 돌려** 검증한다.
 */

import {
  MEDIA_PROGRESS_PHASE,
  mediaReceiveProgressKey,
  useMediaProgressStore,
} from '@/features/media/media-progress-store';
import { runSignOutCleanup } from '@/store/sign-out-cleanup';

jest.setTimeout(30_000);

describe('runSignOutCleanup · 미디어 진행률', () => {
  it('남아 있던 진행률 엔트리와 취소 콜백을 전부 비운다', async () => {
    const store = useMediaProgressStore.getState();
    const a = mediaReceiveProgressKey('a'.repeat(32));
    const b = mediaReceiveProgressKey('b'.repeat(32));
    const cancel = jest.fn();
    store.start(a, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.4 });
    store.registerCancel(a, cancel);
    store.start(b, MEDIA_PROGRESS_PHASE.decrypting, { ratio: null });

    await runSignOutCleanup();

    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
    // 콜백까지 버려졌는지 — 이전 계정의 AbortController/messageId 클로저가 남으면 안 된다.
    useMediaProgressStore.getState().cancel(a);
    expect(cancel).not.toHaveBeenCalled();
  });
});
