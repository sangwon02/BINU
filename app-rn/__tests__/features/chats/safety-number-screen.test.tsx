/**
 * SafetyNumberScreen · Phase 1 M9 · B4 — 렌더 · 조작 검증.
 *
 * hook 을 mock 해서 · 60자리 · QR · 확인 표시 · 스캐너 wiring 만 · 확인한다.
 *
 * 조작:
 *   1. 60자리 · 5자리 × 12 블록 · 2행 × 6열 렌더.
 *   2. QR 코드가 · hook 이 준 · qrPayload 값을 · 갖는다.
 *   3. "확인 표시" 버튼 → hook.markVerified 호출.
 *   4. 스캐너: expected 와 일치 → onMatch 호출 · 미일치 → Alert.
 *   5. changed 감지 → 경고 배너 렌더.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import type { UseNormalSafetyNumberResult } from '@/features/chats/use-normal-safety-number';

// ── QRCode mock: value prop 을 · 그대로 · Text 로 · 노출 → 검증 편의.
jest.mock('react-native-qrcode-svg', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const RN = require('react-native');
  return function MockQR(props: { value: string; size?: number }) {
    return ReactMod.createElement(RN.Text, { testID: 'safety-number-qr-value' }, props.value);
  };
});

// ── expo-camera mock · scanner 테스트에서 사용.
// jest.mock factory 는 · `mock` 접두어 변수만 · out-of-scope 참조 허용 → 명명 규칙 따름.
const mockCameraSpy: {
  permissionState: { granted: boolean } | null;
  requestPermission: jest.Mock;
  onScannedRef: ((e: { data: string }) => void) | null;
} = {
  permissionState: { granted: true },
  requestPermission: jest.fn(async () => ({ granted: true })),
  onScannedRef: null,
};
jest.mock('expo-camera', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const RN = require('react-native');
  return {
    useCameraPermissions: () => [mockCameraSpy.permissionState, mockCameraSpy.requestPermission],
    CameraView: function MockCameraView(props: {
      onBarcodeScanned?: (e: { data: string }) => void;
      testID?: string;
    }) {
      mockCameraSpy.onScannedRef = props.onBarcodeScanned ?? null;
      return ReactMod.createElement(RN.View, { testID: props.testID });
    },
  };
});

// ── hook mock.
const mockHookState: {
  result: UseNormalSafetyNumberResult;
} = {
  result: {
    safetyNumber: '11111 22222 33333 44444 55555 66666 77777 88888 99999 10101 12121 13131',
    qrPayload: 'QR_PAYLOAD_BASE64',
    isVerified: false,
    isChanged: false,
    lastVerifiedAt: null,
    status: 'ready',
    error: null,
    markVerified: jest.fn(async () => undefined),
    refresh: jest.fn(async () => undefined),
  },
};
jest.mock('@/features/chats/use-normal-safety-number', () => ({
  useNormalSafetyNumber: (_conversationId: string) => mockHookState.result,
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SafetyNumberScreen } = require('@/features/chats/components/safety-number-screen');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SafetyNumberScanner } = require('@/features/chats/components/safety-number-scanner');

const CONVERSATION_ID = 'peer_alpha';

beforeEach(() => {
  mockHookState.result = {
    safetyNumber: '11111 22222 33333 44444 55555 66666 77777 88888 99999 10101 12121 13131',
    qrPayload: 'QR_PAYLOAD_BASE64',
    isVerified: false,
    isChanged: false,
    lastVerifiedAt: null,
    status: 'ready',
    error: null,
    markVerified: jest.fn(async () => undefined),
    refresh: jest.fn(async () => undefined),
  };
  mockCameraSpy.permissionState = { granted: true };
  mockCameraSpy.requestPermission.mockClear();
  mockCameraSpy.onScannedRef = null;
});

afterEach(() => {
  cleanup();
});

describe('SafetyNumberScreen', () => {
  it('renders 60 digits as 12 blocks · 2 rows of 6', async () => {
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    // 2 rows.
    expect(view.queryByTestId('safety-number-row-0')).not.toBeNull();
    expect(view.queryByTestId('safety-number-row-1')).not.toBeNull();
    expect(view.queryByTestId('safety-number-row-2')).toBeNull();
    // 6 blocks per row.
    for (let bi = 0; bi < 6; bi += 1) {
      expect(view.queryByTestId(`safety-number-block-0-${bi}`)).not.toBeNull();
      expect(view.queryByTestId(`safety-number-block-1-${bi}`)).not.toBeNull();
    }
    // Content sanity — first + last block match hook value.
    expect(view.getByTestId('safety-number-block-0-0').props.children).toBe('11111');
    expect(view.getByTestId('safety-number-block-1-5').props.children).toBe('13131');
  });

  it('renders the QR code with the hook qrPayload value', async () => {
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    expect(view.getByTestId('safety-number-qr-value').props.children).toBe('QR_PAYLOAD_BASE64');
  });

  it('calls hook.markVerified when the verify button is pressed', async () => {
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('safety-number-verify-btn'));
    });
    expect(mockHookState.result.markVerified).toHaveBeenCalled();
  });

  it('renders the changed banner when isChanged=true', async () => {
    mockHookState.result = { ...mockHookState.result, isChanged: true };
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    expect(view.queryByTestId('safety-number-changed-banner')).not.toBeNull();
  });

  it('shows a verified meta line after markVerified when isVerified=true', async () => {
    mockHookState.result = {
      ...mockHookState.result,
      isVerified: true,
      lastVerifiedAt: Date.UTC(2026, 5, 24, 10, 30),
    };
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    expect(view.queryByTestId('safety-number-verified-meta')).not.toBeNull();
  });

  it('shows loading state when status=loading', async () => {
    mockHookState.result = {
      ...mockHookState.result,
      status: 'loading',
      safetyNumber: null,
      qrPayload: null,
    };
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    expect(view.queryByTestId('safety-number-loading')).not.toBeNull();
    expect(view.queryByTestId('safety-number-grid')).toBeNull();
  });

  it('renders the error block with a retry button when status=error', async () => {
    mockHookState.result = {
      ...mockHookState.result,
      status: 'error',
      error: 'no identity',
      safetyNumber: null,
      qrPayload: null,
    };
    const view = await render(
      <SafetyNumberScreen conversationId={CONVERSATION_ID} peerDisplayName={null} />,
    );
    expect(view.getByTestId('safety-number-error').props.children).toBe('no identity');
    await act(async () => {
      fireEvent.press(view.getByTestId('safety-number-retry'));
    });
    expect(mockHookState.result.refresh).toHaveBeenCalled();
  });
});

describe('SafetyNumberScanner', () => {
  const alertSpy = jest
    .spyOn(require('react-native').Alert, 'alert')
    .mockImplementation(() => undefined);

  afterEach(() => {
    alertSpy.mockClear();
  });

  it('calls onMatch when scanned QR equals expectedQrPayload', async () => {
    const onMatch = jest.fn();
    const onCancel = jest.fn();
    await render(
      <SafetyNumberScanner expectedQrPayload="EXPECTED" onMatch={onMatch} onCancel={onCancel} />,
    );
    // Drive the mocked CameraView callback.
    await act(async () => {
      mockCameraSpy.onScannedRef?.({ data: 'EXPECTED' });
    });
    expect(onMatch).toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does NOT call onMatch and shows an alert on a mismatching QR', async () => {
    const onMatch = jest.fn();
    const onCancel = jest.fn();
    await render(
      <SafetyNumberScanner expectedQrPayload="EXPECTED" onMatch={onMatch} onCancel={onCancel} />,
    );
    await act(async () => {
      mockCameraSpy.onScannedRef?.({ data: 'ATTACKER' });
    });
    expect(onMatch).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalled();
  });

  it('ignores repeat scans once a first result is captured', async () => {
    const onMatch = jest.fn();
    await render(
      <SafetyNumberScanner
        expectedQrPayload="EXPECTED"
        onMatch={onMatch}
        onCancel={() => undefined}
      />,
    );
    await act(async () => {
      mockCameraSpy.onScannedRef?.({ data: 'EXPECTED' });
    });
    await act(async () => {
      mockCameraSpy.onScannedRef?.({ data: 'EXPECTED' });
    });
    expect(onMatch).toHaveBeenCalledTimes(1);
  });

  it('renders a permission-request prompt when permission is not granted', async () => {
    mockCameraSpy.permissionState = { granted: false };
    const view = await render(
      <SafetyNumberScanner
        expectedQrPayload="EXPECTED"
        onMatch={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(view.queryByTestId('safety-number-scanner-request-permission')).not.toBeNull();
  });
});
