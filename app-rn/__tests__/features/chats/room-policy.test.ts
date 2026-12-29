/**
 * 방 정책 해석 — 설정 시트의 값이 스레드에서 어떤 의미가 되는가.
 *
 * ⚠️ 회귀 방어 1: 이 정책들은 레거시 스택 시절에 구현됐고, Signal 컷오버로 만들어진
 * 라이브 스레드 4종이 **아무도 읽지 않아** 값만 저장되고 화면에서는 아무 일도 일어나지
 * 않았다("보호받는다고 믿게 만드는" 상태).
 *
 * ⚠️ 회귀 방어 2 (2026-08-14): 그 다음 세대의 같은 병이 축 비대칭이었다. 정책이 서버
 * 자원이던 시절 훅은 `isGroupConversationId && !isSecretGroupId` 로 게이트를 쳤고,
 * P2-CD 에서 1:1 의 방 축이 사라지자 **1:1 과 비밀 그룹은 영원히 OFF** 가 됐다.
 * 화면은 배선돼 있는데 정책이 안 와서 안 걸리는, 똑같이 "믿게만 만드는" 상태였다.
 * 이제 소스가 로컬 스토어라 방 종류를 가리지 않는다 — 그걸 여기서 고정한다.
 */

import { renderHook } from '@testing-library/react-native';

import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { useRoomPolicy } from '@/features/chats/use-room-policy';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

// fail-safe 테스트가 hydrate 액션을 멈춰 세우므로, 매 테스트 시작에 원본을 되돌린다.
const realHydrate = useTapToRevealStore.getState().hydrate;

/** 스토어를 렌더 **전에** 세팅한다 — 마운트된 컴포넌트가 없어 act 가 필요 없다. */
function withStores(options: { reveal?: string[]; locked?: string[]; hydrated?: boolean }) {
  const enabled: Record<string, true> = {};
  for (const id of options.reveal ?? []) enabled[id] = true;
  const locked: Record<string, true> = {};
  for (const id of options.locked ?? []) locked[id] = true;
  useTapToRevealStore.setState({
    enabled,
    hydrated: options.hydrated ?? true,
    hydrate: realHydrate,
  });
  useRoomLockStore.setState({ locked, hydrated: true });
}

describe('useRoomPolicy', () => {
  it('아무 설정도 없으면 눌러서 보기·화면잠금이 꺼져 있다', async () => {
    withStores({});
    const { result } = await renderHook(() => useRoomPolicy('g_1'));
    expect(result.current).toEqual({
      disappearAfterSec: 0,
      readReceiptEnabled: true,
      tapToRevealEnabled: false,
      blockDownload: false,
      screenLockRequired: false,
    });
  });

  it('hydrate 전에도 켜지지 않는다 — 기본은 그냥 보기', async () => {
    // ⚠️ 2026-08-16 제품 결정으로 **뒤집힌** 동작이다.
    //
    // 예전엔 hydrate 전이면 무조건 켜진 것으로 봤다("가리는 건 되돌릴 수 있고 새는
    // 건 못 되돌린다"). 그런데 실제로는 **켠 적 없는 방까지 처음 열 때 전부 가려져**
    // 사용자가 "설정한 적 없는데 켜져 있다" 로 겪었다. 켜 둔 방이 한 프레임 새는
    // 위험보다, 안 켠 방이 항상 가려지는 쪽이 훨씬 자주 일어난다.
    //
    // 그 프레임 위험은 hydrate 시점을 앞당겨 줄인다 — 인증 셸이 로그인 직후 한 번
    // 부르므로(app/(app)/_layout.tsx) 어느 방이 열리기 전에 끝나 있다.
    withStores({ hydrated: false });
    // 훅이 마운트되며 스스로 hydrate 를 부르고 `await renderHook` 이 그 effect 를
    // flush 하므로, 액션 자체를 멈춰 세워야 "아직 안 읽힌" 구간을 볼 수 있다.
    useTapToRevealStore.setState({ hydrate: () => new Promise<void>(() => {}) });
    const { result } = await renderHook(() => useRoomPolicy('g_1'));
    expect(result.current.tapToRevealEnabled).toBe(false);
  });

  it('방을 나가면 그 방의 설정을 버린다 — 같은 id 로 다시 만들어도 안 물려받는다', () => {
    // 방 id 는 재사용된다: 일반 1:1 은 상대 username, 비밀 1:1 은 H(방장,상대).
    // 안 버리면 "켠 적 없는 새 방이 켜진 채로 열린다" 가 영속화된다.
    useTapToRevealStore.setState({ enabled: { room1: true, room2: true }, hydrated: true });
    useTapToRevealStore.getState().clearRoom('room1');
    expect(useTapToRevealStore.getState().enabled).toEqual({ room2: true });
  });

  it('눌러서 보기는 방 종류를 가리지 않는다 — 1:1 도 켜진다', async () => {
    // 옛 서버 축에서는 이 방 id 들이 전부 OFF 로 떨어졌다.
    for (const roomId of ['bob', 'sd_abc', 'g_abc', 'sg_abc']) {
      withStores({ reveal: [roomId] });
      const { result } = await renderHook(() => useRoomPolicy(roomId));
      expect(result.current.tapToRevealEnabled).toBe(true);
    }
  });

  it('눌러서 보기는 방별로 따로 걸린다', async () => {
    withStores({ reveal: ['g_1'] });
    const on = await renderHook(() => useRoomPolicy('g_1'));
    expect(on.result.current.tapToRevealEnabled).toBe(true);
    const off = await renderHook(() => useRoomPolicy('g_2'));
    expect(off.result.current.tapToRevealEnabled).toBe(false);
  });

  it('화면잠금은 방 비밀번호가 걸린 방에서 자동으로 켜진다', async () => {
    // 별도 토글이 아니다 — 잠근 방을 앱 전환기에 그대로 노출하면 잠근 의미가 반쪽이라
    // PIN 이 곧 화면잠금의 근거다.
    withStores({ locked: ['g_1'] });
    const on = await renderHook(() => useRoomPolicy('g_1'));
    expect(on.result.current.screenLockRequired).toBe(true);
    const off = await renderHook(() => useRoomPolicy('g_2'));
    expect(off.result.current.screenLockRequired).toBe(false);
  });

  it('방 설정에서 내린 항목은 기본값으로 고정된다', async () => {
    // 사라지는 메시지 기본 시간 · 읽음 알림 · 다운 금지는 방 설정에서 내렸다.
    // 펑은 컴포저 타이머(메시지 단위)가 유일한 경로가 된다.
    withStores({ reveal: ['g_1'], locked: ['g_1'] });
    const { result } = await renderHook(() => useRoomPolicy('g_1'));
    expect(result.current.disappearAfterSec).toBe(0);
    expect(result.current.readReceiptEnabled).toBe(true);
    expect(result.current.blockDownload).toBe(false);
  });
});
