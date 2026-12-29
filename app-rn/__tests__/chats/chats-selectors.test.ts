import {
  CHATS_TABS,
  isModuleBonded,
  resolveOverlayTransition,
} from '@/features/chats/chats-selectors';
import { MODULE_STATUS } from '@/features/module/types';

describe('chats module-gate selectors', () => {
  // `isSecretEntryVisible` 은 2026-08-23 에 사라졌다 — 목록 위 라임 [비밀채팅] 카드가
  // 헤더 방패로 대체되면서 호출부가 없어졌다(방패도 같은 조건 = isModuleBonded).
  it('bonded only when module is READY', () => {
    expect(isModuleBonded(MODULE_STATUS.ready)).toBe(true);
    expect(isModuleBonded(MODULE_STATUS.off)).toBe(false);
    expect(isModuleBonded(MODULE_STATUS.connecting)).toBe(false);
  });
});

describe('resolveOverlayTransition', () => {
  it('no transition on first observation (prev null)', () => {
    expect(resolveOverlayTransition(null, MODULE_STATUS.ready)).toBeNull();
  });

  it('READY → non-READY = detached', () => {
    expect(resolveOverlayTransition(MODULE_STATUS.ready, MODULE_STATUS.off)).toBe('detached');
  });

  it('non-READY → READY = attached', () => {
    expect(resolveOverlayTransition(MODULE_STATUS.off, MODULE_STATUS.ready)).toBe('attached');
  });

  it('no change between two non-ready states', () => {
    expect(
      resolveOverlayTransition(MODULE_STATUS.connecting, MODULE_STATUS.authenticating),
    ).toBeNull();
  });

  // ⚠️ 회귀 방어 (2026-08-31): 예전에는 정지 상태(off/error) → 연결 시도로 넘어갈 때
  // 'connecting'("Loading Contacts...") 시트를 띄웠다. 끊길 때마다 자동 재연결이
  // 돌기 때문에 BLE 가 불안정하면 사용자가 아무것도 안 했는데 시트가 계속 튀어나왔다
  // (제보: "시도때도 없이 나타남"). 이제 READY 를 넘나들 때만 시트가 있다.
  it('연결을 시작해도 시트를 띄우지 않는다 — 진행 중은 알릴 값이 없다', () => {
    expect(resolveOverlayTransition(MODULE_STATUS.off, MODULE_STATUS.discovering)).toBeNull();
    expect(resolveOverlayTransition(MODULE_STATUS.error, MODULE_STATUS.connecting)).toBeNull();
    expect(
      resolveOverlayTransition(MODULE_STATUS.connected, MODULE_STATUS.authenticating),
    ).toBeNull();
  });

  // 재연결이 반복돼도 사용자가 보는 것은 "빠졌다" 와 "붙었다" 두 사건뿐이다.
  it('끊겼다 붙는 한 바퀴에서 시트는 detached · attached 딱 둘', () => {
    const cycle = [
      MODULE_STATUS.ready,
      MODULE_STATUS.off,
      MODULE_STATUS.discovering,
      MODULE_STATUS.connecting,
      MODULE_STATUS.connected,
      MODULE_STATUS.authenticating,
      MODULE_STATUS.ready,
    ];
    const sheets = cycle
      .slice(1)
      .map((current, i) => resolveOverlayTransition(cycle[i], current))
      .filter(Boolean);

    expect(sheets).toEqual(['detached', 'attached']);
  });

  // 붙어 있다가 떨어져 재시도로 넘어간 것은 'detached' 다 — 사용자가 알아야 하는
  // 사실은 "재연결 중" 이 아니라 "모듈이 빠졌다" 이다.
  it('READY 에서 재시도로 떨어지면 detached', () => {
    expect(resolveOverlayTransition(MODULE_STATUS.ready, MODULE_STATUS.discovering)).toBe(
      'detached',
    );
  });

  it('승인 대기(awaitingEnrollment)도 시트를 띄우지 않는다', () => {
    expect(
      resolveOverlayTransition(MODULE_STATUS.off, MODULE_STATUS.awaitingEnrollment),
    ).toBeNull();
  });
});

describe('CHATS_TABS', () => {
  it('orders Friends (left) before Chats (right)', () => {
    expect(CHATS_TABS.map((t) => t.name)).toEqual(['friends', 'chats']);
  });
});
