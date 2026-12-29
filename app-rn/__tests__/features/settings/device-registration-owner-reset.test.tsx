/**
 * 기존 폰이 자기 모듈을 초기화한 뒤(설정 → 모듈 초기화 · S4 에서 0x73) 화면은 곧바로 연결을 놓는다.
 *
 * 초기화가 끝나면 모듈은 S3(미등록)다. 예전에는 화면이 판정을 owner 로 남겨 두어, 뒤로 가기 ·
 * 스와이프로 떠날 때 언마운트 정리가 "내 모듈 세션" 으로 보고 연결을 bootstrap 에 넘겼다.
 * bootstrap 은 ready 인 세션을 그대로 쓰다 NOT_BOUND 로 멈추고, 아무도 링크를 놓지 않아 모듈이
 * 광고하지 못했다 — 이 모듈을 넘겨받을 다른 폰이 찾지 못한다 (옛 펌웨어는 무기한, link guard 가
 * 있어도 0x73 뒤 15초 · docs/PHASE3_MODULE_BINDING_FSM.md § 4.4).
 */

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: jest.fn() }),
}));

const mockClient = {
  connectForEnrollment: jest.fn(async () => 0x01 /* unbound */),
  connectForOwnershipAction: jest.fn(async () => 0x00 /* owner */),
  buildOwnershipClaimRequest: jest.fn(),
  enrollOwner: jest.fn(async () => undefined),
  disconnect: jest.fn(),
};
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => mockClient,
}));
const mockAnchor: { value: Uint8Array | null } = { value: new Uint8Array(32).fill(1) };
jest.mock('@/features/module/option-b/module-identity-pub-store', () => ({
  getStoredTrustedIdentityPub: jest.fn(async () => mockAnchor.value),
}));
jest.mock('@/features/module/option-b/reset-code-store', () => ({
  getStoredResetCode: jest.fn(async () => null),
}));
const mockReset = jest.fn(async (_client: unknown, _code: string): Promise<void> => undefined);
jest.mock('@/features/module/option-b/module-reset', () => ({
  resetModuleAndCleanup: (client: unknown, code: string) => mockReset(client, code),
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

/* eslint-disable import/first */
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { DeviceRegistrationScreen } from '@/features/settings/device-registration-screen';
/* eslint-enable import/first */

// 첫 렌더가 화면 모듈을 처음 불러오는 테스트라 차가운 캐시에서는 5초를 넘길 수 있다.
jest.setTimeout(30_000);

beforeEach(() => {
  jest.clearAllMocks();
  mockAnchor.value = new Uint8Array(32).fill(1);
  mockClient.connectForOwnershipAction.mockResolvedValue(0x00);
  mockClient.connectForEnrollment.mockResolvedValue(0x01);
  mockReset.mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function lastFlowFlag(): unknown {
  const calls = mockModuleState.setEnrollmentFlowActive.mock.calls;
  return calls.length === 0 ? undefined : calls[calls.length - 1][0];
}

/** 앵커가 있는 폰 → 내 모듈(owner) → 초기화 코드 입력 화면. */
async function renderAskOldCode() {
  const view = await render(<DeviceRegistrationScreen />);
  await waitFor(() => expect(view.queryByTestId('device-registration-old-code')).not.toBeNull());
  return view;
}

async function resetWithCode(view: Awaited<ReturnType<typeof renderAskOldCode>>) {
  await fireEvent.changeText(view.getByTestId('device-registration-old-code'), 'abc123');
  await fireEvent.press(view.getByTestId('device-registration-reset-confirm'));
}

describe('기존 폰 초기화 · 성공 직후 연결을 놓는다', () => {
  it('초기화가 끝나면 곧바로 끊고, 화면을 떠날 때 bootstrap 에 돌려준다', async () => {
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await waitFor(() =>
      expect(view.queryByTestId('device-registration-register-again')).not.toBeNull(),
    );

    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
    // 화면이 떠 있는 동안은 등록 흐름이다 — bootstrap 은 아직 돌지 않는다.
    expect(mockModuleState.markDisconnected).not.toHaveBeenCalled();
    expect(lastFlowFlag()).toBe(true);

    await view.unmount();
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
    // 언마운트 정리도 끊는다 — 이미 놓았으므로 멱등이다.
    expect(mockClient.disconnect).toHaveBeenCalledTimes(2);
  });

  it('[다시 등록하기] → 번호 입력 → [설정으로 돌아가기] 로 나가도 bootstrap 에 돌려준다', async () => {
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await waitFor(() =>
      expect(view.queryByTestId('device-registration-register-again')).not.toBeNull(),
    );

    await fireEvent.press(view.getByTestId('device-registration-register-again'));
    await waitFor(() => expect(view.queryByTestId('device-registration-serial')).not.toBeNull());
    await fireEvent.press(view.getByTestId('device-registration-back'));
    expect(mockBack).toHaveBeenCalled();

    await view.unmount();
    expect(mockModuleState.markDisconnected).toHaveBeenCalled();
    expect(lastFlowFlag()).toBe(false);
  });

  it('[완료] 는 설정으로 돌아가며 bootstrap 에 돌려준다', async () => {
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await waitFor(() =>
      expect(view.queryByTestId('device-registration-reset-done')).not.toBeNull(),
    );

    await fireEvent.press(view.getByTestId('device-registration-reset-done'));
    expect(mockBack).toHaveBeenCalled();
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
  });
});

describe('초기화하지 않으면 주인 세션은 그대로', () => {
  it('초기화 전에 [취소] 하면 끊지 않고 주인 세션을 bootstrap 에 넘긴다', async () => {
    const view = await renderAskOldCode();
    await fireEvent.press(view.getByTestId('device-registration-reset-cancel'));
    expect(mockBack).toHaveBeenCalled();

    await view.unmount();
    expect(mockClient.disconnect).not.toHaveBeenCalled();
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
  });

  it('코드가 틀리면(reset_rejected) 연결을 유지한 채 다시 묻고, 떠나도 끊지 않는다', async () => {
    mockReset.mockRejectedValue(new SecretModuleRequestError('reset_rejected', 'wrong code'));
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await waitFor(() =>
      expect(view.queryByTestId('device-registration-old-code-error')).not.toBeNull(),
    );
    expect(view.queryByTestId('device-registration-reset-confirm')).not.toBeNull();
    expect(mockClient.disconnect).not.toHaveBeenCalled();

    await view.unmount();
    expect(mockClient.disconnect).not.toHaveBeenCalled();
  });
});

describe('초기화(0x73) 도중 화면을 떠나면', () => {
  // 0x73 은 수십 초 걸릴 수 있다. 그 사이 뒤로 가기 · 스와이프로 나가도, 흐름은 0x73 이 끝난 뒤
  // 결과에 맞게 끝나야 한다 — 언마운트가 owner 세션을 bootstrap 에 넘기면 0x73 뒤 아무도 S3 링크를
  // 놓지 않는다 (2026-11-15 리뷰).
  function deferredReset() {
    let settle: { resolve(): void; reject(e: unknown): void } = {
      resolve: () => undefined,
      reject: () => undefined,
    };
    mockReset.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          settle = { resolve, reject };
        }),
    );
    return () => settle;
  }

  it('초기화가 끝나면 그때 끊고 bootstrap 에 돌려준다 — 떠난 순간에는 흐름을 끝내지 않는다', async () => {
    const settle = deferredReset();
    const view = await renderAskOldCode();
    await resetWithCode(view);
    expect(mockReset).toHaveBeenCalledTimes(1);

    await view.unmount();
    // 0x73 이 아직 돈다 — 세션을 넘기지도, 플래그를 내리지도 않는다.
    expect(mockClient.disconnect).not.toHaveBeenCalled();
    expect(mockModuleState.markDisconnected).not.toHaveBeenCalled();
    expect(lastFlowFlag()).toBe(true);

    await act(async () => {
      settle().resolve();
    });
    expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
  });

  it('코드가 틀렸으면(reset_rejected) 모듈은 그대로 내 것 — 끊지 않고 bootstrap 에 넘긴다', async () => {
    const settle = deferredReset();
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await view.unmount();

    await act(async () => {
      settle().reject(new SecretModuleRequestError('reset_rejected', 'wrong code'));
    });
    expect(mockClient.disconnect).not.toHaveBeenCalled();
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
  });

  it('다른 실패(timeout 등)는 끊는다', async () => {
    const settle = deferredReset();
    const view = await renderAskOldCode();
    await resetWithCode(view);
    await view.unmount();

    await act(async () => {
      settle().reject(new SecretModuleRequestError('timeout', 'op=0x73'));
    });
    expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mockModuleState.markDisconnected).toHaveBeenCalledTimes(1);
    expect(lastFlowFlag()).toBe(false);
  });

  it('그새 새 화면이 열렸으면 옛 화면은 손대지 않는다', async () => {
    const settle = deferredReset();
    const first = await renderAskOldCode();
    await resetWithCode(first);
    await first.unmount();

    // 사용자가 설정 → 모듈 초기화를 다시 열었다.
    mockReset.mockImplementation(async () => undefined);
    const second = await renderAskOldCode();
    const disconnects = mockClient.disconnect.mock.calls.length;
    const marks = mockModuleState.markDisconnected.mock.calls.length;
    const flagCalls = mockModuleState.setEnrollmentFlowActive.mock.calls.length;

    await act(async () => {
      settle().resolve();
    });
    expect(mockClient.disconnect.mock.calls.length).toBe(disconnects);
    expect(mockModuleState.markDisconnected.mock.calls.length).toBe(marks);
    expect(mockModuleState.setEnrollmentFlowActive.mock.calls.length).toBe(flagCalls);
    expect(second.queryByTestId('device-registration-old-code')).not.toBeNull();
    await second.unmount();
  });
});

describe('폰 분실 흐름은 그대로', () => {
  it('남의 모듈(stranger)을 초기화하면 같은 세션에서 새 코드를 정한다 — 끊지 않는다', async () => {
    mockAnchor.value = null;
    mockClient.connectForEnrollment.mockResolvedValue(0x02 /* stranger */);
    const view = await render(<DeviceRegistrationScreen />);
    await waitFor(() => expect(view.queryByTestId('device-registration-serial')).not.toBeNull());
    await fireEvent.changeText(view.getByTestId('device-registration-serial'), 'DBUFWA');
    await fireEvent.press(view.getByTestId('device-registration-confirm'));
    await waitFor(() => expect(view.queryByTestId('device-registration-old-code')).not.toBeNull());
    const disconnectsBefore = mockClient.disconnect.mock.calls.length;

    await resetWithCode(view);
    await waitFor(() => expect(view.queryByTestId('device-registration-new-code')).not.toBeNull());
    expect(mockClient.disconnect.mock.calls.length).toBe(disconnectsBefore);
  });
});
