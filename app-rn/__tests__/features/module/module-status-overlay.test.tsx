import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Keyboard, StyleSheet } from 'react-native';

import { SHEET_OPEN_MS } from '@/components/use-sheet-entrance';
import {
  DETACHED_AUTO_CLOSE_MS,
  ModuleStatusOverlay,
} from '@/features/module/components/module-status-overlay';
import {
  CONNECT_SHEET_MIN_DWELL_MS,
  useConnectSheetStore,
} from '@/features/module/connect-sheet-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { MODULE_STATUS } from '@/features/module/types';
import { hapticLight, hapticSuccess } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';

jest.mock('@/lib/haptics', () => ({ hapticSuccess: jest.fn(), hapticLight: jest.fn() }));

// 메인 탭(채팅 목록)에 있는 것이 기본이다. 다른 화면 테스트만 바꾼다.
let mockPathname = '/chats';
jest.mock('expo-router', () => ({ usePathname: () => mockPathname }));

/** 해제 안내가 붙잡혀 있는 시간 — 올라오는 동안 + 0.5초 (QA 2026-10-17). */
const DETACHED_HOLD = SHEET_OPEN_MS + DETACHED_AUTO_CLOSE_MS;

/**
 * 2026-08 목업(`모듈 연결`) 바텀시트 + 2026-10 연결 단계 표시.
 *
 * 여기서 지키는 것은 **문구·버튼·닫힘** 이다. 색·여백은 목업 실측이라 값이
 * 바뀌어도 사용자가 다치지 않지만, "Confirm 을 눌러도 안 닫힌다" 는 곧바로 막다른
 * 길이 된다. 언제 무엇을 보여 줄지의 규칙은 `connect-sheet-store.test.ts` 가 지킨다.
 *
 * ⚠️ 회귀 방어 (2026-08-31): 연결 **시도**만으로는 시트가 뜨지 않는다. 예전에 있던
 * 'Loading Contacts...' 진행 시트는 연결 시도마다 떠서, BLE 가 불안정하면 사용자가
 * 아무것도 안 했는데 계속 튀어나왔다(제보: "시도때도 없이 나타남"). 진행 시트는
 * 클라이언트가 신뢰 모듈을 잡았다고 알릴 때만 뜬다.
 */

async function setStatus(status: (typeof MODULE_STATUS)[keyof typeof MODULE_STATUS]) {
  await act(async () => {
    useModuleStore.getState().setStatus(status);
  });
}

const sheet = () => useConnectSheetStore.getState();

beforeEach(() => {
  useModuleStore.getState().setStatus(MODULE_STATUS.off);
  useSecretModuleStore.setState({ enrollmentFlowActive: false });
  useAuthStore.setState({ signingOut: false });
  sheet().resetForSession();
  jest.mocked(hapticSuccess).mockClear();
  jest.mocked(hapticLight).mockClear();
  mockPathname = '/chats';
});

afterEach(() => {
  sheet().resetForSession();
  jest.useRealTimers();
});

describe('<ModuleStatusOverlay />', () => {
  it('첫 관찰에는 아무것도 띄우지 않는다', async () => {
    const view = await render(<ModuleStatusOverlay />);

    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  it('연결을 시도하는 것만으로는 아무 시트도 안 뜬다', async () => {
    const view = await render(<ModuleStatusOverlay />);

    await setStatus(MODULE_STATUS.discovering);
    await setStatus(MODULE_STATUS.connecting);
    await setStatus(MODULE_STATUS.authenticating);

    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  it('READY 가 되면 연결 완료 시트 — Confirm', async () => {
    const view = await render(<ModuleStatusOverlay />);
    await setStatus(MODULE_STATUS.discovering);
    await setStatus(MODULE_STATUS.ready);

    expect(screen.getByText('Security module connected')).toBeTruthy();
    expect(screen.getByText('You can now securely view your messages.')).toBeTruthy();
    expect(screen.getByText('Confirm')).toBeTruthy();
    expect(hapticSuccess).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  // 2026-11-02: 채팅 입력 중에 시트가 자동으로 올라오면 키보드와 겹쳤다 — 시트는 앱 화면 위의
  // 층이라 키보드가 그 위에 그려진다. 올라올 때 키보드를 내린다.
  it('시트가 올라오면 키보드를 내린다 — 시트가 없을 때는 건드리지 않는다', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    const view = await render(<ModuleStatusOverlay />);
    try {
      await setStatus(MODULE_STATUS.discovering);
      expect(dismiss).not.toHaveBeenCalled();

      await setStatus(MODULE_STATUS.ready);
      expect(screen.getByTestId('module-status-sheet')).toBeTruthy();
      expect(dismiss).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
      dismiss.mockRestore();
    }
  });

  it('연결이 실패로 끝나도 시트가 뜨지 않는다', async () => {
    const view = await render(<ModuleStatusOverlay />);

    await setStatus(MODULE_STATUS.connecting);
    await setStatus(MODULE_STATUS.error);

    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  // 사용자가 실제로 겪는 시나리오 — 붙었다가 끊기고 자동으로 다시 붙는 한 바퀴.
  it('끊겼다 다시 붙으면 같은 시트가 해제됨 → 연결됨으로 바뀐다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await setStatus(MODULE_STATUS.ready);
    await setStatus(MODULE_STATUS.off);

    // QA 2026-10-16 사용자 캡처: 끊기면 스피너 + "Loading Contacts..." + Cancel.
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    expect(screen.getByText('Please wait while we get things ready')).toBeTruthy();
    // 버튼 라벨은 앞 라벨(Confirm)이 빠진 뒤 바뀐다.
    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.getByText('Cancel')).toBeTruthy();

    // 자동 재연결이 도는 구간 — 단계 신호가 없으면 시트 내용이 바뀌지 않는다.
    await setStatus(MODULE_STATUS.discovering);
    await setStatus(MODULE_STATUS.connecting);
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();

    // 다시 붙어도 해제 안내가 제 0.5초를 채운 뒤에 연결됨으로 바뀐다.
    await setStatus(MODULE_STATUS.ready);
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(DETACHED_HOLD);
    });
    expect(screen.getByText('Security module connected')).toBeTruthy();

    await view.unmount();
  });

  // QA 2026-10-17 안드로이드 에뮬레이터 제보: mock 은 수십 ms 만에 다시 붙어서 해제 안내가
  // 곧바로 연결됨으로 덮여 한 번도 안 보였다. 해제 안내는 제 0.5초를 다 채운다.
  it('바로 다시 붙어도 해제 안내가 0.5초는 보인 뒤 연결됨으로 바뀐다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await setStatus(MODULE_STATUS.ready);
    await act(async () => {
      fireEvent.press(screen.getByTestId('module-status-sheet-action'));
    });
    await setStatus(MODULE_STATUS.off);
    await setStatus(MODULE_STATUS.connecting);
    await setStatus(MODULE_STATUS.ready);

    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(DETACHED_HOLD);
    });
    expect(screen.queryByText('Loading Contacts...')).toBeNull();
    expect(screen.getByText('Security module connected')).toBeTruthy();

    await view.unmount();
  });

  it('해제 안내는 다 올라오고 0.5초 뒤 스스로 내려간다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await setStatus(MODULE_STATUS.ready);
    await act(async () => {
      fireEvent.press(screen.getByTestId('module-status-sheet-action'));
    });
    await setStatus(MODULE_STATUS.off);
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    // 실기기: 끊긴 뒤 재연결 시도가 실패를 되풀이한다(READY 는 못 밟는다).
    await setStatus(MODULE_STATUS.connecting);
    await setStatus(MODULE_STATUS.off);
    await setStatus(MODULE_STATUS.connecting);

    await act(async () => {
      jest.advanceTimersByTime(DETACHED_HOLD - 1);
    });
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  it('자동으로 닫히지 않고, Confirm 을 누르면 닫힌다', async () => {
    const view = await render(<ModuleStatusOverlay />);
    await setStatus(MODULE_STATUS.ready);

    // 예전 시트는 2.5초 뒤 스스로 사라졌다. Confirm 이 생긴 뒤로는 눌러야만 닫힌다.
    jest.useFakeTimers();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    jest.useRealTimers();
    expect(screen.getByTestId('module-status-sheet')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('module-status-sheet-action'));
    });
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  it('신뢰 모듈을 잡으면 Connecting → Verifying → 연결됨을 한 시트에서 차례로 보여 준다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);

    await act(async () => {
      sheet().stage('linking');
      sheet().stage('verifying');
      sheet().succeeded();
    });
    expect(screen.getByText('Connecting to module')).toBeTruthy();
    expect(screen.getByText('Keep the module attached to your phone')).toBeTruthy();
    expect(screen.getByText('Hide')).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting);
    });
    expect(screen.getByText('Verifying security')).toBeTruthy();
    expect(screen.getByText('Mutual authentication with your module')).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying);
    });
    expect(screen.getByText('Security module connected')).toBeTruthy();
    // 버튼은 문구가 자리 잡은 뒤에 바뀐다.
    expect(screen.getByText('Hide')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(600);
    });
    expect(screen.getByText('Confirm')).toBeTruthy();
    expect(screen.queryByText('Hide')).toBeNull();

    // 브릿지의 READY 경계 — 시트는 그대로, 햅틱만.
    await setStatus(MODULE_STATUS.ready);
    expect(screen.getAllByTestId('module-status-sheet')).toHaveLength(1);
    expect(hapticSuccess).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('진행 중 Hide 를 누르면 닫히고, 다 붙어도 시트 없이 햅틱만 온다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await act(async () => {
      sheet().stage('linking');
    });

    await act(async () => {
      fireEvent.press(screen.getByTestId('module-status-sheet-action'));
    });
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await act(async () => {
      sheet().stage('verifying');
      sheet().succeeded();
      jest.advanceTimersByTime(5000);
    });
    await setStatus(MODULE_STATUS.ready);
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();
    expect(hapticSuccess).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('등록 화면에 들어가면 진행 시트를 거둔다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await act(async () => {
      sheet().stage('linking');
    });
    expect(screen.getByText('Connecting to module')).toBeTruthy();

    await act(async () => {
      useSecretModuleStore.getState().setEnrollmentFlowActive(true);
    });
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  it('높이가 고정된 자리 — 한 줄 제목에서 두 줄 제목으로 바뀌어도 자리 높이는 그대로다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    const slotHeights = () =>
      ['module-status-title-slot', 'module-status-body-slot'].map(
        (id) => StyleSheet.flatten(screen.getByTestId(id).props.style).height,
      );
    await act(async () => {
      sheet().stage('linking');
    });
    const before = slotHeights();
    expect(before.every((h) => typeof h === 'number' && h > 0)).toBe(true);

    // 단계마다 나눠 흘린다 — 한 번에 길게 흘리면 가짜 타이머(sinon)가 자기 콜백 안에서
    // 정리된 마크 인터벌을 다시 걸려다 넘어진다(실기기 타이머와 무관한 테스트 환경 문제).
    await act(async () => {
      sheet().stage('verifying');
      sheet().succeeded();
      jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting);
    });
    await act(async () => {
      jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying);
    });
    expect(screen.getByText('Security module connected')).toBeTruthy();
    expect(slotHeights()).toEqual(before);

    await view.unmount();
  });

  it('버튼 라벨은 앞 라벨이 빠진 뒤 바뀐다 — 해제 안내로 갈 때 Hide 와 Cancel 이 겹치지 않는다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await act(async () => {
      sheet().statusEdge('detached');
      sheet().stage('linking');
    });
    // 해제 안내가 제 시간을 채운 뒤 진행 단계로 이어진다.
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(DETACHED_HOLD);
    });
    expect(screen.getByText('Connecting to module')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText('Hide')).toBeTruthy();

    // 연결 실패 — 이어받았던 해제 안내로 돌아간다. 연결됨이 아니므로 기다리지 않고 바꾼다.
    await act(async () => {
      sheet().failed();
    });
    expect(screen.getByText('Loading Contacts...')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
    expect(screen.getByText('Hide')).toBeTruthy();
    expect(screen.queryByText('Cancel')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
    expect(screen.getByText('Cancel')).toBeTruthy();
    expect(screen.queryByText('Hide')).toBeNull();

    await view.unmount();
  });

  it('로그아웃이 시작되면 시트를 거두고, 늦게 온 신호로 다시 열지 않는다', async () => {
    jest.useFakeTimers();
    const view = await render(<ModuleStatusOverlay />);
    await act(async () => {
      sheet().stage('linking');
    });
    expect(screen.getByText('Connecting to module')).toBeTruthy();

    await act(async () => {
      useAuthStore.setState({ signingOut: true });
    });
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await act(async () => {
      sheet().stage('verifying');
      sheet().succeeded();
      sheet().statusEdge('detached');
    });
    await setStatus(MODULE_STATUS.ready);
    expect(screen.queryByTestId('module-status-sheet')).toBeNull();

    await view.unmount();
  });

  // 2026-11-10 사용자 지시: 자판을 쓰거나 프로필 수정 같은 다른 화면에 있으면 시트 대신 진동만 살짝.
  describe('다른 일을 하는 중이면 시트 없이 살짝 진동', () => {
    it('메인 탭 밖(프로필 수정)에서 붙으면 연결됨 시트 없이 가벼운 진동만', async () => {
      mockPathname = '/profile-edit';
      const view = await render(<ModuleStatusOverlay />);
      await setStatus(MODULE_STATUS.discovering);
      await setStatus(MODULE_STATUS.ready);

      expect(screen.queryByTestId('module-status-sheet')).toBeNull();
      expect(hapticLight).toHaveBeenCalledTimes(1);
      expect(hapticSuccess).not.toHaveBeenCalled();

      await view.unmount();
    });

    it('채팅 목록이어도 자판이 떠 있으면 시트 없이 가벼운 진동만', async () => {
      const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
      const view = await render(<ModuleStatusOverlay />);
      try {
        await setStatus(MODULE_STATUS.discovering);
        await setStatus(MODULE_STATUS.ready);

        expect(screen.queryByTestId('module-status-sheet')).toBeNull();
        expect(hapticLight).toHaveBeenCalledTimes(1);
        expect(hapticSuccess).not.toHaveBeenCalled();
      } finally {
        visible.mockRestore();
        await view.unmount();
      }
    });

    it('진행 시트도 띄우지 않고, 다 붙어도 시트 없이 가벼운 진동만', async () => {
      jest.useFakeTimers();
      mockPathname = '/settings';
      const view = await render(<ModuleStatusOverlay />);
      await act(async () => {
        sheet().stage('linking');
      });
      expect(screen.queryByTestId('module-status-sheet')).toBeNull();

      await act(async () => {
        sheet().stage('verifying');
        sheet().succeeded();
        jest.advanceTimersByTime(5000);
      });
      await setStatus(MODULE_STATUS.ready);
      expect(screen.queryByTestId('module-status-sheet')).toBeNull();
      expect(hapticLight).toHaveBeenCalledTimes(1);
      expect(hapticSuccess).not.toHaveBeenCalled();

      await view.unmount();
    });

    it('떨어져도 해제 안내를 띄우지 않는다', async () => {
      const view = await render(<ModuleStatusOverlay />);
      await setStatus(MODULE_STATUS.discovering);
      await setStatus(MODULE_STATUS.ready);
      await act(async () => {
        fireEvent.press(screen.getByTestId('module-status-sheet-action'));
      });
      mockPathname = '/chat/minjae';
      await view.rerender(<ModuleStatusOverlay />);
      await setStatus(MODULE_STATUS.off);

      expect(screen.queryByText('Loading Contacts...')).toBeNull();

      await view.unmount();
    });

    it('채팅 목록으로 돌아오면 다음 연결부터 다시 시트를 띄운다', async () => {
      mockPathname = '/profile-edit';
      const view = await render(<ModuleStatusOverlay />);
      await setStatus(MODULE_STATUS.discovering);
      await setStatus(MODULE_STATUS.ready);
      expect(screen.queryByTestId('module-status-sheet')).toBeNull();

      mockPathname = '/chats';
      await view.rerender(<ModuleStatusOverlay />);
      await setStatus(MODULE_STATUS.off);
      await setStatus(MODULE_STATUS.discovering);
      await setStatus(MODULE_STATUS.ready);
      expect(screen.getByTestId('module-status-sheet')).toBeTruthy();

      await view.unmount();
    });
  });
});
