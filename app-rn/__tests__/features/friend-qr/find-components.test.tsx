/**
 * QR 친구 추가 화면 부품 — Find 골격 · 내 QR 카드 · 스캐너.
 *
 * 지키는 것: testID, 모달이 떠 있을 때 버튼 막힘, 레이더 가운데 내 마스티콘, QR 의 size/padding
 * (4모듈 여백 · quietZone 0) 과 실린 URL, 스캔 중복 콜백 1회, 권한 거부 화면, 문구가 #167 언어
 * 설정을 따르는 것(테스트 기본 언어는 영어 — 한국어 문구는 언어를 바꿔 따로 본다).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Linking, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { FIND_MODE, FindView, type FindViewProps } from '@/features/friend-qr/components/find-view';
import { MyQrCard } from '@/features/friend-qr/components/my-qr-card';
import { QrScanner } from '@/features/friend-qr/components/qr-scanner';
import { buildFindUrl, moduleCount } from '@/features/friend-qr/qr-model';
import { useLanguageStore } from '@/features/i18n/language-store';
import { hapticSuccess } from '@/lib/haptics';

jest.mock('@/lib/haptics', () => ({ hapticSuccess: jest.fn() }));

const Insets = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
    {children}
  </SafeAreaInsetsContext.Provider>
);
const renderIn = (ui: React.ReactElement) => render(ui, { wrapper: Insets });

const mockQr: { props: Record<string, unknown> | null } = { props: null };
jest.mock('react-native-qrcode-svg', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native');
  return function MockQR(props: Record<string, unknown>) {
    mockQr.props = props;
    return ReactMod.createElement(RN.View, { testID: 'mock-qr' });
  };
});

const mockCamera: {
  permission: { granted: boolean; canAskAgain: boolean } | null;
  request: jest.Mock;
  refresh: jest.Mock;
  onScanned: ((e: unknown) => void) | null;
  active: boolean | undefined;
} = {
  permission: { granted: true, canAskAgain: true },
  request: jest.fn(),
  refresh: jest.fn(),
  onScanned: null,
  active: undefined,
};
jest.mock('expo-camera', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native');
  return {
    useCameraPermissions: () => [mockCamera.permission, mockCamera.request, mockCamera.refresh],
    CameraView: function MockCameraView(props: {
      onBarcodeScanned?: (e: unknown) => void;
      active?: boolean;
      testID?: string;
    }) {
      mockCamera.onScanned = props.onBarcodeScanned ?? null;
      mockCamera.active = props.active;
      return ReactMod.createElement(RN.View, { testID: props.testID });
    },
  };
});

function findProps(over: Partial<FindViewProps> = {}): FindViewProps {
  return {
    mode: FIND_MODE.radar,
    masticon: 'octopus',
    active: true,
    interactive: true,
    onToggleQr: jest.fn(),
    onOpenScanner: jest.fn(),
    onBack: jest.fn(),
    ...over,
  };
}

describe('FindView', () => {
  it('stands nearby people on the outer ring and sends a request on tap', async () => {
    const onNearbyPeerPress = jest.fn();
    const props = findProps({
      nearbyPeers: [
        { username: 'alice', name: '앨리스', masticon: 'pink', slot: 0, state: 'idle' },
        { username: 'bob', name: '밥', masticon: 'teal', slot: 3, state: 'sent' },
      ],
      nearbyNote: 'Tap a Masticon to send a friend request.',
      onNearbyPeerPress,
    });
    const view = await renderIn(<FindView {...props} />);
    expect(screen.getByText('앨리스')).toBeTruthy();
    expect(screen.getByTestId('find-nearby-note')).toBeTruthy();
    expect(screen.getByTestId('nearby-peer-status-bob').props.children).toBe('Requested');
    // 누를 수 있는 사람은 이름 아래 아무것도 없다.
    expect(screen.queryByTestId('nearby-peer-status-alice')).toBeNull();

    await fireEvent.press(screen.getByTestId('nearby-peer-alice'));
    expect(onNearbyPeerPress).toHaveBeenCalledWith('alice');
    // 이미 보낸 사람은 다시 눌러도 안 보낸다.
    await fireEvent.press(screen.getByTestId('nearby-peer-bob'));
    expect(onNearbyPeerPress).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('labels one-way · friend · blocked peers — only a friend is tappable (opens the profile · 2026-10-30)', async () => {
    const onNearbyPeerPress = jest.fn();
    const props = findProps({
      nearbyPeers: [
        { username: 'cara', name: 'Cara', masticon: 'pink', slot: 0, state: 'added' },
        { username: 'dan', name: 'Dan', masticon: 'teal', slot: 2, state: 'friend' },
        { username: 'eve', name: 'Eve', masticon: 'lime', slot: 4, state: 'blocked' },
      ],
      onNearbyPeerPress,
    });
    const view = await renderIn(<FindView {...props} />);
    expect(screen.getByTestId('nearby-peer-status-cara').props.children).toBe('Added');
    expect(screen.getByTestId('nearby-peer-status-dan').props.children).toBe('Friend');
    expect(screen.getByTestId('nearby-peer-status-eve').props.children).toBe('Blocked');
    expect(screen.getByTestId('nearby-peer-eve').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(screen.getByTestId('nearby-peer-dan').props.accessibilityState).toMatchObject({
      disabled: false,
    });
    for (const id of ['cara', 'dan', 'eve']) {
      await fireEvent.press(screen.getByTestId(`nearby-peer-${id}`));
    }
    // 추가됨 · 차단됨은 아무것도 안 하고, 친구는 프로필로 간다(누름이 위로 올라간다).
    expect(onNearbyPeerPress.mock.calls).toEqual([['dan']]);
    await view.unmount();
  });

  it('reads a public peer as an add and a private · unknown one as a friend request', async () => {
    const props = findProps({
      nearbyPeers: [
        {
          username: 'pub',
          name: 'Pub',
          masticon: 'pink',
          slot: 0,
          state: 'idle',
          needsApproval: false,
        },
        {
          username: 'priv',
          name: 'Priv',
          masticon: 'teal',
          slot: 2,
          state: 'idle',
          needsApproval: true,
        },
        { username: 'old', name: 'Old', masticon: 'lime', slot: 4, state: 'idle' },
        {
          username: 'busy',
          name: 'Busy',
          masticon: 'lime',
          slot: 6,
          state: 'sending',
          needsApproval: false,
        },
      ],
    });
    const view = await renderIn(<FindView {...props} />);
    expect(screen.getByLabelText('Add Pub')).toBeTruthy();
    expect(screen.getByLabelText('Send a friend request to Priv')).toBeTruthy();
    expect(screen.getByLabelText('Send a friend request to Old')).toBeTruthy();
    expect(screen.getByTestId('nearby-peer-status-busy').props.children).toBe('Adding…');
    await view.unmount();
  });

  it('shows my masticon in the radar and the two bottom actions with the back link', async () => {
    const props = findProps();
    const view = await renderIn(<FindView {...props} />);
    expect(screen.getByTestId('find-screen')).toBeTruthy();
    expect(screen.getByTestId('find-my-masticon')).toBeTruthy();
    expect(screen.getByText('Show My QR Code')).toBeTruthy();
    expect(screen.getByLabelText("Scan a friend's QR code")).toBeTruthy();

    await fireEvent.press(screen.getByTestId('find-show-qr'));
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByText('Back'));
    expect(props.onToggleQr).toHaveBeenCalledTimes(1);
    expect(props.onOpenScanner).toHaveBeenCalledTimes(1);
    expect(props.onBack).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('blocks the buttons while a modal is open', async () => {
    const props = findProps({ interactive: false });
    const view = await renderIn(<FindView {...props} />);
    await fireEvent.press(screen.getByTestId('find-show-qr'));
    await fireEvent.press(screen.getByTestId('find-scan'));
    expect(props.onToggleQr).not.toHaveBeenCalled();
    expect(props.onOpenScanner).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('swaps the radar for the QR slot and covers the screen with the scanner', async () => {
    const view = await renderIn(
      <FindView {...findProps({ mode: FIND_MODE.myQr })} qrSlot={<MockSlot id="qr" />} />,
    );
    expect(screen.getByTestId('slot-qr')).toBeTruthy();
    expect(screen.queryByTestId('find-my-masticon')).toBeNull();
    expect(screen.getByText('Hide QR Code')).toBeTruthy();

    await view.rerender(
      <FindView
        {...findProps({ mode: FIND_MODE.scanner })}
        scannerSlot={<MockSlot id="scanner" />}
      />,
    );
    expect(screen.getByTestId('slot-scanner')).toBeTruthy();
    await view.unmount();
  });
});

describe('MyQrCard', () => {
  it('carries my username link, sizes the body and puts the 4-module quiet zone on the parent', async () => {
    const url = buildFindUrl('u_jun');
    const modules = moduleCount(url);
    const view = await renderIn(<MyQrCard username="u_jun" handle="jun" masticon="lime" />);

    expect(mockQr.props).toMatchObject({ value: url, quietZone: 0, ecl: 'H' });
    const size = mockQr.props?.size as number;
    const padding = StyleSheet.flatten(screen.getByTestId('my-qr-quiet-zone').props.style).padding;
    expect(padding).toBeCloseTo((size / modules) * 4);
    expect(screen.getByText('@jun')).toBeTruthy();
    expect(screen.getByTestId('my-qr-masticon')).toBeTruthy();
    await view.unmount();
  });

  it('leaves out the handle line when there is no handle', async () => {
    const view = await renderIn(<MyQrCard username="u_jun" handle={null} masticon="lime" />);
    expect(screen.queryByText(/^@/)).toBeNull();
    await view.unmount();
  });
});

describe('QrScanner', () => {
  const VALID = buildFindUrl('u_hana');

  beforeEach(() => {
    mockCamera.permission = { granted: true, canAskAgain: true };
    mockCamera.onScanned = null;
    (hapticSuccess as jest.Mock).mockClear();
  });

  it('handles the first valid frame once and ignores repeats until unlocked', async () => {
    const onScan = jest.fn();
    const view = await renderIn(
      <QrScanner active locked={false} onScan={onScan} onClose={jest.fn()} />,
    );

    await act(async () => {
      mockCamera.onScanned?.({ data: VALID });
      mockCamera.onScanned?.({ data: VALID });
    });
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('u_hana');
    expect(hapticSuccess).toHaveBeenCalledTimes(1);

    // 부모가 처리 중(locked) → 끝남(unlocked). 그 뒤에만 다시 받는다.
    await view.rerender(<QrScanner active locked onScan={onScan} onClose={jest.fn()} />);
    await act(async () => mockCamera.onScanned?.({ data: VALID }));
    expect(onScan).toHaveBeenCalledTimes(1);
    await view.rerender(<QrScanner active locked={false} onScan={onScan} onClose={jest.fn()} />);
    await act(async () => mockCamera.onScanned?.({ data: VALID }));
    expect(onScan).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('does not lock on a QR that is not a BINU friend QR', async () => {
    const onScan = jest.fn();
    const view = await renderIn(
      <QrScanner active locked={false} onScan={onScan} onClose={jest.fn()} />,
    );
    expect(screen.getByText("Center your friend's QR code on the screen.")).toBeTruthy();
    await act(async () => mockCamera.onScanned?.({ data: 'https://example.com' }));
    expect(screen.getByText("This isn't a BINU friend QR code.")).toBeTruthy();
    await act(async () => mockCamera.onScanned?.({ data: VALID }));
    expect(onScan).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('stops the camera session when inactive', async () => {
    const view = await renderIn(
      <QrScanner active={false} locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(mockCamera.active).toBe(false);
    expect(mockCamera.onScanned).toBeNull();
    await view.unmount();
  });

  it('asks for permission first, then sends a denied user to Settings', async () => {
    mockCamera.permission = { granted: false, canAskAgain: true };
    const first = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(screen.getByText("Camera access is needed to scan a friend's QR code.")).toBeTruthy();
    expect(screen.getByText('Allow Camera')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('find-scanner-request-permission'));
    expect(mockCamera.request).toHaveBeenCalled();
    await first.unmount();

    mockCamera.permission = { granted: false, canAskAgain: false };
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const denied = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(screen.getByText('Open Settings')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('find-scanner-open-settings'));
    expect(openSettings).toHaveBeenCalled();
    await denied.unmount();
  });

  it('re-reads the permission when the screen comes back (Android Settings does not restart the app)', async () => {
    mockCamera.permission = { granted: false, canAskAgain: false };
    mockCamera.refresh.mockClear();
    const view = await renderIn(
      <QrScanner active={false} locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(mockCamera.refresh).not.toHaveBeenCalled();
    await view.rerender(<QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />);
    expect(mockCamera.refresh).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('Korean copy (#167 language setting)', () => {
  beforeEach(() => {
    useLanguageStore.setState({ language: 'ko' });
    mockCamera.permission = { granted: true, canAskAgain: true };
    mockCamera.onScanned = null;
  });
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('shows Find in Korean, keeping the Michroma title in English', async () => {
    const view = await renderIn(<FindView {...findProps()} />);
    expect(screen.getByText('Find')).toBeTruthy();
    expect(screen.getByText('주변 BINU 친구를 찾거나 QR로 추가하세요')).toBeTruthy();
    expect(screen.getByText('내 QR 보기')).toBeTruthy();
    expect(screen.getByLabelText('친구 QR 스캔')).toBeTruthy();
    expect(screen.getByText('뒤로가기')).toBeTruthy();

    await view.rerender(
      <FindView {...findProps({ mode: FIND_MODE.myQr })} qrSlot={<MockSlot id="qr" />} />,
    );
    expect(screen.getByText('QR 숨기기')).toBeTruthy();
    await view.unmount();
  });

  it('labels nearby peers with the search-chip words in Korean', async () => {
    const view = await renderIn(
      <FindView
        {...findProps({
          nearbyPeers: [
            { username: 'a', name: '가', masticon: 'pink', slot: 0, state: 'sent' },
            { username: 'b', name: '나', masticon: 'teal', slot: 2, state: 'added' },
            { username: 'c', name: '다', masticon: 'lime', slot: 4, state: 'blocked' },
            { username: 'd', name: '라', masticon: 'lime', slot: 6, state: 'idle' },
          ],
        })}
      />,
    );
    // 요청됨 — 아이디 검색 칩 · 프로필과 같은 말(#195 는 "요청함" 이었다).
    expect(screen.getByTestId('nearby-peer-status-a').props.children).toBe('요청됨');
    expect(screen.getByTestId('nearby-peer-status-b').props.children).toBe('추가됨');
    expect(screen.getByTestId('nearby-peer-status-c').props.children).toBe('차단됨');
    expect(screen.getByLabelText('라에게 친구 요청 보내기')).toBeTruthy();
    await view.unmount();
  });

  it('labels my QR card in Korean', async () => {
    const view = await renderIn(<MyQrCard username="u_jun" handle="jun" masticon="lime" />);
    expect(screen.getByLabelText('내 친구 QR 코드')).toBeTruthy();
    await view.unmount();
  });

  it('guides the scan in Korean', async () => {
    const view = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(screen.getByText('친구의 QR을 화면 가운데에 비춰 주세요')).toBeTruthy();
    expect(screen.getByLabelText('스캔 닫기')).toBeTruthy();
    await act(async () => mockCamera.onScanned?.({ data: 'https://example.com' }));
    expect(screen.getByText('BINU 친구 QR이 아니에요')).toBeTruthy();
    await view.unmount();
  });

  it('shows the camera permission screens in Korean', async () => {
    mockCamera.permission = null;
    const preparing = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(screen.getByText('카메라를 준비하는 중…')).toBeTruthy();
    await preparing.unmount();

    mockCamera.permission = { granted: false, canAskAgain: true };
    const ask = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(screen.getByText('친구 QR을 스캔하려면 카메라 권한이 필요해요.')).toBeTruthy();
    expect(screen.getByText('카메라 허용')).toBeTruthy();
    await ask.unmount();

    mockCamera.permission = { granted: false, canAskAgain: false };
    const denied = await renderIn(
      <QrScanner active locked={false} onScan={jest.fn()} onClose={jest.fn()} />,
    );
    expect(
      screen.getByText('카메라 권한이 꺼져 있어요. 설정에서 카메라를 허용해 주세요.'),
    ).toBeTruthy();
    expect(screen.getByText('설정 열기')).toBeTruthy();
    await denied.unmount();
  });
});

function MockSlot({ id }: { id: string }) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return <View testID={`slot-${id}`} />;
}
