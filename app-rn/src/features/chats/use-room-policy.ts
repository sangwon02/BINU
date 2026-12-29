import { useEffect } from 'react';

import { useRoomLockStore } from './room-lock-store';
import { useTapToRevealStore } from './tap-to-reveal-store';

/**
 * 방 정책을 라이브 스레드가 쓰기 좋은 모양으로.
 *
 * ## 왜 로컬 축인가 (2026-08-14)
 *
 * 예전엔 서버 정책(`GET /conversations/{id}/policy`)이 정본이었다. 그런데 P2-CD 에서
 * 1:1 의 방 축을 폐기하면서 그 자원이 **일반 그룹에만** 남았고, 훅은
 * `isGroupConversationId(roomId) && !isSecretGroupId(roomId)` 로 게이트를 쳤다.
 * 결과는 비대칭이었다 — 화면 넷이 `hideBody` 와 `ScreenLockCover` 를 다 배선해 뒀는데
 * **1:1 과 비밀 그룹에서는 정책이 영원히 OFF** 라 아무 일도 일어나지 않았다.
 *
 * 남은 항목(눌러서 보기 · 화면잠금)은 둘 다 **내 화면을 내가 가리는** 설정이다. 상대와
 * 공유할 이유가 없어 서버에 둘 근거가 없고, 로컬로 내리면 방 종류에 따른 비대칭이
 * 통째로 사라진다. 그래서 소스를 로컬 스토어 둘로 갈아끼웠다:
 *
 *   - 눌러서 보기 → `tap-to-reveal-store`
 *   - 화면잠금    → `room-lock-store` (방 비밀번호가 걸렸는지)
 *
 * ## 사라진 항목들
 *
 * `사라지는 메시지 기본 시간` · `읽음 알림` · `다운 금지` 는 방 설정에서 내렸다. 값은
 * 기본값으로 고정된다 — 펑 메시지는 컴포저의 타이머(메시지 단위)가 유일한 경로가 되고,
 * 읽음은 항상 전달되며, 저장은 막지 않는다. 필드를 지우지 않고 상수로 남긴 건 이 값을
 * 읽는 스레드 넷과 미디어 모달의 배선을 건드리지 않기 위해서다.
 */
export interface RoomPolicy {
  /** 사라지는 메시지 기본 시간(초). 0 이면 끔. */
  disappearAfterSec: number;
  /** 읽음 커서를 상대에게 보낼지. */
  readReceiptEnabled: boolean;
  /** 본문을 가리고 탭해야 보이게 할지. */
  tapToRevealEnabled: boolean;
  /** 미디어 저장·다운로드를 막을지. */
  blockDownload: boolean;
  /** 방을 다시 볼 때 확인을 요구할지(백그라운드 복귀 시 가림). */
  screenLockRequired: boolean;
}

/**
 * 이 방의 읽음 커서를 상대에게 보내도 되는가 — 방 화면(`readReceiptEnabled`)과 방 밖의 앱 전역
 * 처리(`app-read-cursor-handler` 가 `req` 에 답할 때)가 같은 규칙을 보도록 한 곳에 둔다.
 * 지금은 위 "사라진 항목들" 대로 항상 보낸다.
 */
export function roomReadReceiptEnabled(_roomId: string): boolean {
  return true;
}

export function useRoomPolicy(roomId: string): RoomPolicy {
  // ⚠️ 이 훅이 hydrate 를 **스스로 보장한다**. 아래 fail-safe 가 "hydrate 전에는 가림"
  // 이라, 아무도 hydrate 를 부르지 않으면 본문이 영원히 가려진 채로 남는다. 채팅 탭도
  // 부팅 때 부르지만(`chats.tsx`), 딥링크로 방에 바로 들어오는 경로는 그곳을 거치지
  // 않는다. `use-read-receipts` 와 같은 방식.
  useEffect(() => {
    void useTapToRevealStore.getState().hydrate();
    void useRoomLockStore.getState().hydrate();
  }, []);

  const revealOn = useTapToRevealStore((s) => s.enabled[roomId] === true);
  // 화면잠금 = 이 방에 비밀번호가 걸려 있는가. 별도 토글을 두지 않는다 —
  // 잠근 방을 앱 전환기에서 그대로 보여 주면 잠근 의미가 반쪽이라, 비밀번호를 건
  // 방은 백그라운드 복귀 시 자동으로 가린다(`ScreenLockCover`).
  const locked = useRoomLockStore((s) => s.locked[roomId] === true);

  return {
    disappearAfterSec: 0,
    readReceiptEnabled: roomReadReceiptEnabled(roomId),
    // ⚠️ 기본은 **꺼짐(그냥 보기)** 이다 (2026-08-16 · 제품 결정).
    //
    // 예전엔 hydrate 전에는 무조건 켜진 것으로 봤다(`revealHydrated ? revealOn : true`).
    // "가리는 건 되돌릴 수 있고 새는 건 못 되돌린다" 는 fail-safe 였는데, 실제로는
    // **켠 적 없는 방까지 처음 열 때 전부 가려져** 사용자가 "설정한 적 없는데 켜져
    // 있다" 로 겪었다. 켜 둔 방이 한 프레임 새는 위험보다, 안 켠 방이 항상 가려지는
    // 쪽이 훨씬 자주 일어난다.
    //
    // 그 프레임 위험은 **hydrate 시점을 앞당겨** 줄인다 — 이제 인증 셸이 로그인
    // 직후 한 번 부르므로(app/(app)/_layout.tsx), 어느 방이 열리기 전에 끝나 있다.
    tapToRevealEnabled: revealOn,
    blockDownload: false,
    screenLockRequired: locked,
  };
}
