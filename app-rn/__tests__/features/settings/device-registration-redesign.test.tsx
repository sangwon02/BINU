/**
 * 보안 모듈 등록 화면 · 2026-09-29 목업 순서.
 *
 *   Register Module(모듈 ID · Steps · Continue) → Finding module… →
 *   Set a reset code(Reset Code · Confirm Code · Confirm / Previous) → Module registered(Done)
 *
 * 모듈 연결 · 판정 · 등록 로직은 그대로다 — 여기서는 화면이 목업 순서대로 넘어가고, 버튼이
 * 입력이 유효할 때만 켜지는지를 지킨다.
 */

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: jest.fn() }),
}));

const mockClient = {
  connectForEnrollment: jest.fn(async () => 0x01 /* unbound */),
  connectForOwnershipAction: jest.fn(async () => 0x02),
  buildOwnershipClaimRequest: jest.fn(),
  enrollOwner: jest.fn(async () => undefined),
  disconnect: jest.fn(),
};
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => mockClient,
}));
jest.mock('@/features/module/option-b/module-identity-pub-store', () => ({
  getStoredTrustedIdentityPub: jest.fn(async () => null),
}));
jest.mock('@/features/module/option-b/reset-code-store', () => ({
  getStoredResetCode: jest.fn(async () => null),
}));
jest.mock('@/features/module/option-b/module-reset', () => ({
  resetModuleAndCleanup: jest.fn(async () => undefined),
  runModuleResetLocalCleanup: jest.fn(async () => undefined),
}));
jest.mock('@/lib/haptics', () => ({ hapticSuccess: jest.fn() }));

const mockModuleState = {
  errorKind: null,
  setEnrollmentFlowActive: jest.fn(),
  markDisconnected: jest.fn(),
};
jest.mock('@/features/module/option-b/secret-module-store', () => ({
  useSecretModuleStore: Object.assign(
    (selector: (s: typeof mockModuleState) => unknown) => selector(mockModuleState),
    { getState: () => mockModuleState },
  ),
}));

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Dimensions, Keyboard, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { getStoredTrustedIdentityPub } from '@/features/module/option-b/module-identity-pub-store';
import { runModuleResetLocalCleanup } from '@/features/module/option-b/module-reset';
import { getStoredResetCode } from '@/features/module/option-b/reset-code-store';
import { DeviceRegistrationScreen } from '@/features/settings/device-registration-screen';

beforeEach(() => {
  jest.clearAllMocks();
});

async function renderGuide() {
  const view = await render(<DeviceRegistrationScreen />);
  await waitFor(() => expect(view.queryByText('Register\nModule')).not.toBeNull());
  return view;
}

function isDisabled(node: { props: { accessibilityState?: { disabled?: boolean } } }) {
  return node.props.accessibilityState?.disabled === true;
}

describe('모듈 등록 · 목업 순서', () => {
  it('1단계: 모듈 ID 를 넣기 전에는 Continue 가 꺼져 있다', async () => {
    const view = await renderGuide();
    expect(view.getByText('Steps')).toBeTruthy();
    expect(isDisabled(view.getByTestId('device-registration-confirm'))).toBe(true);

    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    expect(isDisabled(view.getByTestId('device-registration-confirm'))).toBe(false);
    expect(view.getByText('Back to Settings')).toBeTruthy();
  });

  it('Continue → 찾기 → 리셋 코드 → 완료 순으로 넘어간다', async () => {
    const view = await renderGuide();
    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    await fireEvent.press(view.getByTestId('device-registration-confirm'));
    expect(mockClient.connectForEnrollment).toHaveBeenCalledWith('DBUFWA');

    await waitFor(() => expect(view.queryByText('Set a\nreset code')).not.toBeNull());
    // 두 칸이 채워지기 전에는 Confirm 이 꺼져 있다.
    expect(isDisabled(view.getByTestId('device-registration-code-confirm'))).toBe(true);
    await fireEvent.changeText(view.getByTestId('device-registration-new-code'), 'abc123');
    await fireEvent.changeText(view.getByTestId('device-registration-new-code-confirm'), 'abc123');
    expect(isDisabled(view.getByTestId('device-registration-code-confirm'))).toBe(false);

    await fireEvent.press(view.getByTestId('device-registration-code-confirm'));
    await waitFor(() => expect(view.queryByText('Module registered')).not.toBeNull());
    expect(mockClient.enrollOwner).toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('device-registration-done'));
    expect(mockBack).toHaveBeenCalled();
  });

  it('두 코드가 다르면 등록하지 않고 알린다', async () => {
    const view = await renderGuide();
    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    await fireEvent.press(view.getByTestId('device-registration-confirm'));
    await waitFor(() => expect(view.queryByText('Set a\nreset code')).not.toBeNull());
    await fireEvent.changeText(view.getByTestId('device-registration-new-code'), 'abc123');
    await fireEvent.changeText(view.getByTestId('device-registration-new-code-confirm'), 'abc124');
    await fireEvent.press(view.getByTestId('device-registration-code-confirm'));
    expect(view.getByTestId('device-registration-new-code-error').props.children).toBe(
      'Codes do not match.',
    );
    expect(mockClient.enrollOwner).not.toHaveBeenCalled();
  });

  it('Previous 는 연결을 끊고 모듈 ID 입력으로 돌아간다', async () => {
    const view = await renderGuide();
    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    await fireEvent.press(view.getByTestId('device-registration-confirm'));
    await waitFor(() => expect(view.queryByText('Set a\nreset code')).not.toBeNull());

    await fireEvent.press(view.getByText('Previous'));
    expect(mockClient.disconnect).toHaveBeenCalled();
    expect(view.queryByText('Register\nModule')).not.toBeNull();
  });
});

/**
 * 등록해 둔 모듈을 잃고 새 모듈을 붙였다 — 폰에는 옛 모듈의 앵커와 코드 사본이 남아 있고,
 * 새 모듈은 주인이 없다. 연결 · 정리 · 등록 순서는 그대로이고 여기서는 화면 안내만 지킨다.
 */
describe('모듈을 잃고 새 모듈을 등록할 때', () => {
  beforeEach(() => {
    jest.mocked(getStoredTrustedIdentityPub).mockResolvedValue(new Uint8Array([1, 2, 3]));
    jest
      .mocked(getStoredResetCode)
      .mockResolvedValue({ code: 'old123', moduleIdentityPubHex: '010203' });
    // 옛 모듈은 없다 — 주인 확인 연결이 실패하고 번호 입력으로 넘어간다.
    mockClient.connectForOwnershipAction.mockRejectedValue(new Error('timeout'));
    mockClient.buildOwnershipClaimRequest.mockResolvedValue({
      moduleIdentityPub: new Uint8Array([9, 9, 9]),
    });
  });

  afterEach(() => {
    jest.mocked(getStoredTrustedIdentityPub).mockResolvedValue(null);
    jest.mocked(getStoredResetCode).mockResolvedValue(null);
    mockClient.connectForOwnershipAction.mockResolvedValue(0x02);
    mockClient.buildOwnershipClaimRequest.mockReset();
  });

  async function toReplaceStep() {
    const view = await render(<DeviceRegistrationScreen />);
    await waitFor(() => expect(view.queryByText('Reset\nModule')).not.toBeNull());
    // 초기화만이 아니라 새 모듈 등록도 이 화면에서 한다고 알린다.
    expect(
      view.getByText('Enter the ID of the module to reset,\nor of a new module to register.'),
    ).toBeTruthy();
    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    await fireEvent.press(view.getByTestId('device-registration-confirm'));
    await waitFor(() => expect(view.queryByText('Replace\nModule')).not.toBeNull());
    await fireEvent.changeText(view.getByTestId('device-registration-replace-code'), 'old123');
    await fireEvent.press(view.getByTestId('device-registration-replace-confirm'));
    await waitFor(() => expect(view.queryByText('Set a new\nreset code')).not.toBeNull());
    return view;
  }

  it('등록된 모듈을 찾는 동안 무엇을 기다리는지 알린다', async () => {
    mockClient.connectForOwnershipAction.mockReturnValue(new Promise<number>(() => {}));
    const view = await render(<DeviceRegistrationScreen />);
    await waitFor(() =>
      expect(view.queryByText(/Looking for the module registered to this phone/)).not.toBeNull(),
    );
    await view.unmount();
  });

  it('교체 확인 → 예전 정보 정리 → 새 코드 → 완료 순으로 넘어가고, 완료 화면에는 완료만 있다', async () => {
    const view = await toReplaceStep();
    await fireEvent.changeText(view.getByTestId('device-registration-new-code'), 'new456');
    await fireEvent.changeText(view.getByTestId('device-registration-new-code-confirm'), 'new456');
    await fireEvent.press(view.getByTestId('device-registration-code-confirm'));
    await waitFor(() => expect(view.queryByText('Module registered')).not.toBeNull());

    // 폰 쪽 정리는 등록보다 먼저 — 뒤에 하면 새로 박은 앵커를 지운다.
    const cleanupOrder = jest.mocked(runModuleResetLocalCleanup).mock.invocationCallOrder[0];
    const enrollOrder = mockClient.enrollOwner.mock.invocationCallOrder[0];
    expect(cleanupOrder).toBeLessThan(enrollOrder);
    // 새 모듈에 붙은 뒤로는 끊지 않는다 — 끊으면 보류해 둔 앵커가 사라져 등록이 안 된다.
    // (한 번의 disconnect 는 진입 때 옛 모듈을 못 찾고 번호 입력으로 넘어가며 생긴 것.)
    expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mockClient.disconnect.mock.invocationCallOrder[0]).toBeLessThan(
      mockClient.connectForEnrollment.mock.invocationCallOrder[0],
    );
    expect(view.queryByText('Cancel')).toBeNull();
  });

  it('예전 정보를 지운 뒤 이전으로 돌아가면 초기화가 아니라 등록 화면이다', async () => {
    const view = await toReplaceStep();
    await fireEvent.press(view.getByText('Previous'));
    expect(view.queryByText('Register\nModule')).not.toBeNull();
    expect(view.queryByText('Reset\nModule')).toBeNull();
    expect(view.queryByText('Saved Reset Code')).toBeNull();
  });
});

describe('자판이 올라온 동안', () => {
  /**
   * 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은
   * 방식). 한 이벤트에 여럿이 붙어도 모두 부른다.
   */
  function captureKeyboardListeners() {
    const handlers: Record<string, ((event: unknown) => void)[]> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event: unknown) => void,
    ) => {
      (handlers[event] ??= []).push(cb);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    const emit = (names: string[], event: unknown) =>
      act(async () => {
        for (const name of names) for (const cb of handlers[name] ?? []) cb(event);
      });
    return {
      spy,
      show: (height: number) =>
        emit(['keyboardWillShow', 'keyboardDidShow'], {
          endCoordinates: { screenY: Dimensions.get('screen').height - height, height },
        }),
      hide: () => emit(['keyboardWillHide', 'keyboardDidHide'], undefined),
    };
  }

  async function layout(view: Awaited<ReturnType<typeof render>>, testID: string, box: object) {
    await fireEvent(view.getByTestId(testID), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 353, height: 0, ...box } },
    });
  }

  const marginBottom = (view: Awaited<ReturnType<typeof render>>) =>
    StyleSheet.flatten(view.getByTestId('device-registration-scroll').props.style).marginBottom;

  it('코드 확인 칸에 포커스가 있으면 자판이 버튼 묶음을 넘어 가린 만큼 스크롤 영역을 줄이고 그 칸을 끌어올린다', async () => {
    const keyboard = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
        <DeviceRegistrationScreen />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      await waitFor(() => expect(view.queryByText('Register\nModule')).not.toBeNull());
      await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
      await fireEvent.press(view.getByTestId('device-registration-confirm'));
      await waitFor(() => expect(view.queryByText('Set a\nreset code')).not.toBeNull());

      await layout(view, 'device-registration-footer', { height: 120 });
      await layout(view, 'device-registration-scroll', { height: 560 });
      // 확인 칸 묶음(라벨 · 칸 · 오류)의 바닥은 본문 기준 430 — 자판 윗변(560+120+34−336 = 378)
      // 아래라 자판에 깔린다.
      await layout(view, 'device-registration-new-code-confirm-group', { y: 330, height: 100 });
      // 자판이 닫혀 있으면 화면은 그대로다.
      expect(marginBottom(view)).toBe(0);

      await fireEvent(view.getByTestId('device-registration-new-code-confirm'), 'focus');
      await keyboard.show(336);
      // 자판 336 − 하단 안전영역 34 − 버튼 묶음 120 = 182 만큼 스크롤 영역이 자판 밑에 깔렸다.
      expect(marginBottom(view)).toBe(336 - 34 - 120);

      // 줄어든 스크롤 영역(560 − 182)이 다시 재지면 칸 바닥 + 여유 24 가 영역 안에 들어오게 내린다.
      scrollTo.mockClear();
      await layout(view, 'device-registration-scroll', { height: 560 - 182 });
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 430 + 24 - (560 - 182), animated: true });

      await keyboard.hide();
      expect(marginBottom(view)).toBe(0);
    } finally {
      await view.unmount();
      keyboard.spy.mockRestore();
      scrollTo.mockRestore();
    }
  });

  it('자판이 버튼 묶음보다 낮으면 스크롤 영역을 줄이지 않는다', async () => {
    const keyboard = captureKeyboardListeners();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
        <DeviceRegistrationScreen />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      await waitFor(() => expect(view.queryByText('Register\nModule')).not.toBeNull());
      await layout(view, 'device-registration-footer', { height: 120 });
      await fireEvent(view.getByTestId('device-registration-serial'), 'focus');
      await keyboard.show(140);
      expect(marginBottom(view)).toBe(0);
    } finally {
      await view.unmount();
      keyboard.spy.mockRestore();
    }
  });
});
