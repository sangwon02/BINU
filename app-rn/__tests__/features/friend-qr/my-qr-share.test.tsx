/**
 * 내 프로필의 내 QR — `My QR Code` 버튼 → /my-qr → 내 QR 카드 · `QR 공유`.
 *
 * 지키는 것: 내 프로필의 버튼(편집과 로그아웃 사이)이 /my-qr 로 간다, 화면은 Find 와 같은 내 QR
 * 카드(같은 URL · @핸들 · 마스티콘)를 그린다, `QR 공유` 는 캐시에 내 QR PNG 를 쓰고 그 파일을
 * image/png 로 공유 시트에 넘긴다, 공유를 못 하거나 실패하면 토스트로 알리고 다시 할 수 있다,
 * 공유 중 다시 누른 것은 무시한다, 돌아갈 화면이 없으면 친구 탭으로 간다.
 *
 * 문구는 #167 언어 설정을 따른다. 테스트 기본 언어는 영어이고, 한국어 문구는 맨 아래에서
 * 언어를 바꿔 본다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { writeAsStringAsync } from 'expo-file-system/legacy';
import { router } from 'expo-router';
import * as Sharing from 'expo-sharing';
import React from 'react';
import { processColor } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import MyQrRoute from '@/app/(app)/my-qr';
import ProfileRoute from '@/app/(app)/profile';
import { useToastStore } from '@/components/toast';
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { buildFindUrl } from '@/features/friend-qr/qr-model';
import { renderQrPng } from '@/features/friend-qr/qr-png';
import { MY_QR_IMAGE_NAME } from '@/features/friend-qr/share-my-qr';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { __resetTabsShownForTest, markTabsShown } from '@/lib/tabs-shown';

// (app) 스택 상태 — 콜드 스타트 링크면 바로 아래가 탭이다(`backToFriends`).
const mockStack: { value: { index: number; routes: { name: string }[] } | undefined } = {
  value: undefined,
};
jest.mock('expo-router', () => {
  const mockRouter = {
    back: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
    dismissTo: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useNavigation: () => ({ getState: () => mockStack.value }),
  };
});

jest.mock('@/api/hooks/useProfile', () => {
  const mutation = () => ({ isPending: false, mutateAsync: jest.fn() });
  return {
    useMe: () => ({
      isPending: false,
      isError: false,
      data: { username: 'u_jun', handle: 'jun', nickname: 'Jun', bio: '' },
    }),
    useChangeHandle: mutation,
    useChangeNickname: mutation,
    useChangeBio: mutation,
    useUploadProfileImage: mutation,
    useDeleteProfileImage: mutation,
  };
});

// 로그아웃 경로가 Firebase 메시징을 끌어온다 — 네이티브 모듈이 없는 jest 에서는 막는다.
jest.mock('@/features/notifications/push-registration', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: false })),
  launchImageLibraryAsync: jest.fn(),
  MediaTypeOptions: { Images: 'Images' },
}));

jest.mock('react-native-qrcode-svg', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native');
  return function MockQR(props: { value: string }) {
    return ReactMod.createElement(RN.Text, { testID: 'mock-qr' }, props.value);
  };
});

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  writeAsStringAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

const FILE_URI = `file:///cache/${MY_QR_IMAGE_NAME}`;
const mockWrite = jest.mocked(writeAsStringAsync);
const mockAvailable = jest.mocked(Sharing.isAvailableAsync);
const mockShare = jest.mocked(Sharing.shareAsync);

let queryClient: QueryClient;
function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>
  );
}
const renderMyQr = () => render(<MyQrRoute />, { wrapper: Wrapper });
const toastText = () => useToastStore.getState().current;

/** 렌더 트리의 SVG Path fill 들 — 카드 위 마스티콘 색을 본다(veil-masticon.test 와 같은 방법). */
function pathFills(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    node.forEach((child) => pathFills(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { type?: string; props?: { fill?: unknown }; children?: unknown };
  if (typed.type === 'RNSVGPath') out.push(typed.props?.fill);
  pathFills(typed.children, out);
  return out;
}

beforeEach(() => {
  queryClient = new QueryClient();
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  jest.mocked(router.replace).mockClear();
  jest.mocked(router.dismissTo).mockClear();
  jest.mocked(router.canGoBack).mockReturnValue(true);
  mockWrite.mockReset().mockResolvedValue(undefined);
  mockAvailable.mockReset().mockResolvedValue(true);
  mockShare.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useAuthStore.setState({ username: 'u_jun', nickname: 'Jun', handle: 'jun' });
  useToastStore.setState({ current: null });
  useVeilPatternStore.setState({ pattern: 'lime' });
});

afterEach(() => {
  jest.mocked(console.warn).mockRestore();
});

describe('My Profile — My QR Code button', () => {
  it('sits between Edit Profile and Sign Out and opens /my-qr', async () => {
    const view = await render(<ProfileRoute />, { wrapper: Wrapper });
    const ctas = screen
      .getAllByTestId(/^my-profile-(edit|my-qr|logout)$/)
      .map((node) => node.props.testID);
    expect(ctas).toEqual(['my-profile-edit', 'my-profile-my-qr', 'my-profile-logout']);
    expect(screen.getByText('My QR Code')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('my-profile-my-qr'));
    expect(router.push).toHaveBeenCalledWith('/my-qr');
    await view.unmount();
  });
});

describe('My QR screen', () => {
  it('shows my QR card — the same link, @handle and chosen masticon as Find', async () => {
    useVeilPatternStore.setState({ pattern: 'pink' });
    const view = await renderMyQr();
    expect(screen.getByText('My QR')).toBeTruthy();
    expect(screen.getByText('Show or share your QR code with friends.')).toBeTruthy();
    expect(screen.getByTestId('my-qr-card')).toBeTruthy();
    expect(screen.getByTestId('mock-qr').props.children).toBe('binu://find?u=u_jun');
    expect(screen.getByText('@jun')).toBeTruthy();
    expect(screen.getByTestId('my-qr-masticon')).toBeTruthy();
    // 화면의 SVG 는 카드 위 마스티콘 하나뿐이다(QR 은 mock) — 가림 무늬 설정에서 고른 색이다.
    expect(pathFills(view.toJSON())).toEqual([
      { type: 0, payload: processColor(MASTICON_COLOR.pink) },
    ]);
    expect(screen.getByText('Share QR Code')).toBeTruthy();
    expect(screen.getByTestId('my-qr-share')).toBeEnabled();
    await view.unmount();
  });

  it('writes my QR as a PNG to the cache and hands that file to the share sheet as image/png', async () => {
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));

    expect(mockWrite).toHaveBeenCalledTimes(1);
    const [uri, contents, options] = mockWrite.mock.calls[0];
    expect(uri).toBe(FILE_URI);
    expect(options).toEqual({ encoding: 'base64' });
    // 쓴 바이트가 곧 내 username 링크의 QR PNG 다(그림 자체는 qr-png.test 가 픽셀까지 본다).
    const bytes = Buffer.from(contents, 'base64');
    expect(Array.from(bytes.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(bytes.equals(Buffer.from(renderQrPng(buildFindUrl('u_jun'))))).toBe(true);

    expect(mockShare).toHaveBeenCalledWith(FILE_URI, {
      mimeType: 'image/png',
      UTI: 'public.png',
      dialogTitle: 'Share My QR Code',
    });
    expect(toastText()).toBeNull();
    await view.unmount();
  });

  it('tells the user when this device cannot share, without writing a file', async () => {
    mockAvailable.mockResolvedValue(false);
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(toastText()).toBe("Sharing isn't available on this device."));
    expect(useToastStore.getState().variant).toBe('error');
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockShare).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('tells the user when sharing fails and lets them try again', async () => {
    const error = new Error('Failed to share the file');
    mockShare.mockRejectedValueOnce(error);
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() =>
      expect(toastText()).toBe("Couldn't share the QR image. Please try again in a moment."),
    );
    expect(useToastStore.getState().variant).toBe('error');
    expect(console.warn).toHaveBeenCalledWith('[my-qr] share failed', error);

    // 실패 뒤에도 버튼이 막히지 않는다 — 다시 누르면 다시 공유한다.
    useToastStore.setState({ current: null });
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(2));
    expect(toastText()).toBeNull();
    await view.unmount();
  });

  it('tells the user when the image cannot be written', async () => {
    mockWrite.mockRejectedValueOnce(new Error('disk full'));
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() =>
      expect(toastText()).toBe("Couldn't share the QR image. Please try again in a moment."),
    );
    expect(mockShare).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('ignores another tap while the share sheet is still open', async () => {
    let close: () => void = () => undefined;
    mockShare.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          close = resolve;
        }),
    );
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));

    await fireEvent.press(screen.getByTestId('my-qr-share'));
    expect(mockAvailable).toHaveBeenCalledTimes(1);
    expect(mockShare).toHaveBeenCalledTimes(1);

    // 시트가 닫히면 다시 공유할 수 있다.
    await act(async () => close());
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(2));
    await view.unmount();
  });

  it('draws no card and blocks sharing while my username is unknown', async () => {
    useAuthStore.setState({ username: '' });
    const view = await renderMyQr();
    expect(screen.queryByTestId('my-qr-card')).toBeNull();
    expect(screen.getByTestId('my-qr-share')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    expect(mockAvailable).not.toHaveBeenCalled();
    expect(mockShare).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('goes back to the profile', async () => {
    const view = await renderMyQr();
    await fireEvent.press(screen.getByText('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('falls back to the friends tab when opened with nothing to go back to', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(false);
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-back'));
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/(app)/(tabs)/friends');
    await view.unmount();
  });

  it('앱이 꺼진 상태에서 링크로 열려 아래에 탭만 있으면 친구 탭으로 간다 (2026-10-27)', async () => {
    mockStack.value = { index: 1, routes: [{ name: '(tabs)' }, { name: 'my-qr' }] };
    try {
      const view = await renderMyQr();
      await fireEvent.press(screen.getByTestId('my-qr-back'));
      expect(router.dismissTo).toHaveBeenCalledWith('/(app)/(tabs)/friends');
      expect(router.back).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockStack.value = undefined;
    }
  });

  it('앱을 쓰다가 탭 위로 열렸으면 원래대로 앞 화면으로 돌아간다', async () => {
    mockStack.value = { index: 1, routes: [{ name: '(tabs)' }, { name: 'my-qr' }] };
    markTabsShown();
    try {
      const view = await renderMyQr();
      await fireEvent.press(screen.getByTestId('my-qr-back'));
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.dismissTo).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockStack.value = undefined;
      __resetTabsShownForTest();
    }
  });
});

describe('Korean copy (#167 language setting)', () => {
  beforeEach(() => {
    useLanguageStore.setState({ language: 'ko' });
  });
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('labels the profile button in Korean', async () => {
    const view = await render(<ProfileRoute />, { wrapper: Wrapper });
    expect(screen.getByText('내 QR')).toBeTruthy();
    await view.unmount();
  });

  it('shows the My QR screen in Korean, keeping the Michroma title in English', async () => {
    const view = await renderMyQr();
    expect(screen.getByText('My QR')).toBeTruthy();
    expect(screen.getByText('친구에게 내 QR을 보여주거나 공유하세요')).toBeTruthy();
    expect(screen.getByLabelText('내 친구 QR 코드')).toBeTruthy();
    expect(screen.getByText('QR 공유')).toBeTruthy();
    expect(screen.getByText('뒤로가기')).toBeTruthy();
    await view.unmount();
  });

  it('titles the share sheet in Korean', async () => {
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() =>
      expect(mockShare).toHaveBeenCalledWith(
        FILE_URI,
        expect.objectContaining({
          dialogTitle: '내 QR 공유',
        }),
      ),
    );
    await view.unmount();
  });

  it('explains an unavailable share sheet in Korean', async () => {
    mockAvailable.mockResolvedValue(false);
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() => expect(toastText()).toBe('이 기기에서는 QR 이미지를 공유할 수 없어요.'));
    await view.unmount();
  });

  it('explains a failed share in Korean', async () => {
    mockShare.mockRejectedValueOnce(new Error('Failed to share the file'));
    const view = await renderMyQr();
    await fireEvent.press(screen.getByTestId('my-qr-share'));
    await waitFor(() =>
      expect(toastText()).toBe('QR 이미지를 공유하지 못했어요. 잠시 후 다시 시도해 주세요.'),
    );
    await view.unmount();
  });
});
