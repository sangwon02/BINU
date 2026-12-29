import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { AppState, Platform, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { sealSecretDrmFile } from '@/crypto/secret-drm-file';
import { useLanguageStore } from '@/features/i18n/language-store';
import { DrmViewerModal } from '@/features/media/drm-viewer-modal';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { useAuthStore } from '@/store/auth-store';

const mockOpen = jest.fn();
const mockClose = jest.fn();
const mockRead = jest.fn();
const mockPage = jest.fn();
const mockBegin = jest.fn();
const mockEnd = jest.fn();
const mockDisplay = jest.fn();
const mockPrevent = jest.fn();
const mockAllow = jest.fn();

jest.mock('expo-screen-capture', () => ({
  preventScreenCaptureAsync: (...args: unknown[]) => mockPrevent(...args),
  allowScreenCaptureAsync: (...args: unknown[]) => mockAllow(...args),
}));
jest.mock('@/features/media/drm-native-page', () => ({
  DrmNativePage: (props: object) => {
    const { View } = require('react-native');
    return <View {...props} />;
  },
  beginDrmPageSession: (...args: unknown[]) => mockBegin(...args),
  endDrmPageSession: (...args: unknown[]) => mockEnd(...args),
  displayDrmPage: (...args: unknown[]) => mockDisplay(...args),
}));
jest.mock('@/features/media/drm-client', () => ({
  openDrmViewer: (...args: unknown[]) => mockOpen(...args),
  closeDrmViewer: (...args: unknown[]) => mockClose(...args),
  renderDrmPage: (...args: unknown[]) => mockPage(...args),
}));
jest.mock('expo-file-system', () => ({
  File: class {
    exists = true;
    size = 48;
    bytes = () => mockRead();
  },
}));

const viewer = {
  viewer_id: 'v'.repeat(32),
  page_transport: 'native-encrypted-v1',
  pages: 2,
  expires: Date.now() / 1000 + 300,
  name: 'a.pdf',
};

beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  useAuthStore.setState({ token: 'session' });
  for (const mock of [
    mockOpen,
    mockClose,
    mockRead,
    mockPage,
    mockBegin,
    mockEnd,
    mockDisplay,
    mockPrevent,
    mockAllow,
  ])
    mock.mockReset();
  mockOpen.mockResolvedValue({ ...viewer, expires: Date.now() / 1000 + 300 });
  mockClose.mockResolvedValue(undefined);
  mockRead.mockImplementation(async () => new Uint8Array([66, 73, 78, 85, 0, 0, 0, 2]));
  mockPage.mockImplementation(async () => new Uint8Array([66, 73, 78, 85, 80, 71, 48, 49]));
  mockBegin.mockResolvedValue({ handle: 'native-key', publicKey: 'A'.repeat(87) });
  mockEnd.mockResolvedValue(undefined);
  mockDisplay.mockResolvedValue(undefined);
  mockPrevent.mockResolvedValue(undefined);
  mockAllow.mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

it('uses a native page surface and releases its key and screen guard', async () => {
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={jest.fn()} />);
  const nativePage = await screen.findByTestId('drm-native-page');
  expect(screen.queryByTestId('drm-webview')).toBeNull();
  expect(mockOpen.mock.calls[0][2]).toBe('A'.repeat(87));
  expect(mockPrevent).toHaveBeenCalledWith(expect.stringMatching(/^drm-native-viewer-/));
  fireEvent(nativePage, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  await waitFor(() =>
    expect(mockDisplay).toHaveBeenCalledWith('native-key', viewer.viewer_id, 1, expect.any(String)),
  );
  await screen.unmount();
  expect(mockEnd).toHaveBeenCalledWith('native-key');
  expect(mockAllow).toHaveBeenCalledWith(mockPrevent.mock.calls[0][0]);
  expect(mockClose).toHaveBeenCalledWith(viewer.viewer_id, 'session');
});

it('requests every page separately and passes ciphertext only to native', async () => {
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={jest.fn()} />);
  const nativePage = await screen.findByTestId('drm-native-page');
  fireEvent(nativePage, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  await waitFor(() => expect(mockDisplay).toHaveBeenCalledTimes(1));
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Next page' })));
  await waitFor(() => expect(mockDisplay).toHaveBeenCalledTimes(2));
  expect(mockPage.mock.calls.map((call) => call[1])).toEqual([1, 2]);
  expect(mockDisplay.mock.calls[1][3]).toBe('QklOVVBHMDE=');
  expect(mockRead).toHaveBeenCalledTimes(3); // launch and each page
  await screen.unmount();
});

it('unwraps secret K_author in RAM before each DRM upload', async () => {
  const context = { kind: 'direct' as const, conversationId: 'room', authorId: 'alice' };
  const messageId = new Uint8Array(16).fill(2);
  const authorKey = new Uint8Array(32).fill(9);
  const payload = new Uint8Array([66, 73, 78, 85, 0, 0, 0, 2]);
  useSecretModuleStore.setState({ phase: 'ready' });
  useSecretVaultStore.setState({ phase: 'open' });
  useKAuthorSessionStore.setState({
    cache: new Map([
      [
        'alice',
        new Map([['room', { authorId: 'alice', conversationId: 'room', bytes: authorKey }]]),
      ],
    ]),
  });
  const sealed = sealSecretDrmFile(authorKey, context, messageId, payload);
  mockRead.mockImplementation(async () => sealed.slice());
  const screen = await render(
    <DrmViewerModal
      localUri="file:///s.binu"
      secret={{ context, messageId }}
      onClose={jest.fn()}
    />,
  );
  const nativePage = await screen.findByTestId('drm-native-page');
  expect(mockOpen.mock.calls[0][0]).toEqual(new Uint8Array(8).fill(0));
  fireEvent(nativePage, 'layout', { nativeEvent: { layout: { width: 300, height: 300 } } });
  await waitFor(() => expect(mockPage).toHaveBeenCalled());
  expect(mockPage.mock.calls[0][2]).toEqual(new Uint8Array(8).fill(0));
  await screen.unmount();
});

it('closes when login changes', async () => {
  const onClose = jest.fn();
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={onClose} />);
  await screen.findByTestId('drm-native-page');
  await act(async () => useAuthStore.setState({ token: 'other-session' }));
  // iOS: 모달이 내려간 뒤(onDismiss, 없으면 상한 시간 뒤) 부모에게 알린다.
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  await screen.unmount();
});

it('keeps one modal and one screen guard while the file arrives', async () => {
  const onClose = jest.fn();
  const screen = await render(<DrmViewerModal localUri={null} onClose={onClose} />);
  await screen.findByText('Loading…');
  const modal = screen.getByTestId('drm-viewer-modal');
  expect(mockBegin).not.toHaveBeenCalled();
  await screen.rerender(<DrmViewerModal localUri="file:///a.binu" onClose={onClose} />);
  await screen.findByTestId('drm-native-page');
  // 받는 중 모달을 내리고 새 모달을 띄우는 교체가 없어야 한다 — 닫은 뒤 검은 화면이 남던 원인.
  expect(screen.getByTestId('drm-viewer-modal')).toBe(modal);
  expect(mockPrevent).toHaveBeenCalledTimes(1);
  expect(mockAllow).not.toHaveBeenCalled();
  await screen.unmount();
  expect(mockAllow).toHaveBeenCalledTimes(1);
});

it('hides the modal first and tells the parent once it is dismissed', async () => {
  const onClose = jest.fn();
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={onClose} />);
  await screen.findByTestId('drm-native-page');
  const { onDismiss } = screen.getByTestId('drm-viewer-modal').props;
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close viewer' })));
  expect(screen.queryByTestId('drm-viewer-modal')).toBeNull();
  expect(mockEnd).toHaveBeenCalledWith('native-key');
  expect(mockClose).toHaveBeenCalledWith(viewer.viewer_id, 'session');
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
  await screen.unmount();
  expect(mockAllow).toHaveBeenCalledTimes(1);
});

it('tells the parent right away on Android, which has no onDismiss', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const onClose = jest.fn();
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={onClose} />);
  await screen.findByTestId('drm-native-page');
  await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Close viewer' })));
  expect(onClose).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

it('does not upload a document if screenshot protection cannot be enabled', async () => {
  mockPrevent.mockRejectedValueOnce(new Error('FLAG_SECURE unavailable'));
  const screen = await render(<DrmViewerModal localUri="file:///a.binu" onClose={jest.fn()} />);
  await screen.findByText('FLAG_SECURE unavailable');
  expect(mockBegin).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockPage).not.toHaveBeenCalled();
  await screen.unmount();
});

// 회귀 (2026-10-14): 닫기 버튼이 상태바 밑으로 들어가 가려지고, 작은 글자라 누르기도
// 어려웠다. 모달 안의 네이티브 SafeAreaView 는 인셋을 0 으로 재므로 앱 창 기준 인셋을 직접
// 얹고, 닫기는 화면 **하단 중앙**에 앱의 보조 버튼 모양으로 둔다.
it('puts the close button at the bottom center, clear of the system bars and easy to tap', async () => {
  const insets = { top: 47, bottom: 34, left: 0, right: 0 };
  const screen = await render(
    <SafeAreaInsetsContext.Provider value={insets}>
      <DrmViewerModal localUri="file:///a.binu" onClose={jest.fn()} />
    </SafeAreaInsetsContext.Provider>,
  );
  await screen.findByTestId('drm-native-page');

  const bar = screen.getByTestId('drm-viewer-close-bar');
  const root = bar.parent;
  expect(StyleSheet.flatten(root?.props.style)).toMatchObject({
    paddingTop: 47,
    paddingBottom: 34,
  });
  // 화면 맨 아래(뷰어 내용 다음)에 있고, 가로 가운데 정렬이다.
  const rootChildren = root?.children ?? [];
  expect(rootChildren[rootChildren.length - 1]).toBe(bar);
  expect(StyleSheet.flatten(bar.props.style)).toMatchObject({ alignItems: 'center' });

  const close = screen.getByTestId('drm-viewer-close');
  const closeStyle = StyleSheet.flatten(close.props.style) as { height: number; minWidth: number };
  expect(closeStyle.height).toBeGreaterThanOrEqual(44);
  expect(closeStyle.minWidth).toBeGreaterThanOrEqual(44);
  expect(screen.getByRole('button', { name: 'Close viewer' })).toBeTruthy();
  expect(screen.getByText('Close')).toBeTruthy();
  await screen.unmount();
});

it('keeps the close button at the bottom while the file is still loading', async () => {
  const screen = await render(<DrmViewerModal localUri={null} onClose={jest.fn()} />);
  await screen.findByText('Loading…');

  const bar = screen.getByTestId('drm-viewer-close-bar');
  const rootChildren = bar.parent?.children ?? [];
  expect(rootChildren[rootChildren.length - 1]).toBe(bar);
  await screen.unmount();
});

it('keeps the Korean viewer copy in Korean mode', async () => {
  useLanguageStore.setState({ language: 'ko' });
  const screen = await render(<DrmViewerModal localUri={null} onClose={jest.fn()} />);
  await screen.findByText('불러오는 중…');
  expect(screen.getByRole('button', { name: '뷰어 닫기' })).toBeTruthy();
  expect(screen.getByText('닫기')).toBeTruthy();
  await screen.unmount();
});

/** 손가락을 dx 만큼 옆으로 끌었다 뗀다(음수 = 왼쪽 = 다음 장). */
function swipeAlbum(dx: number) {
  fireGestureHandler(getByGestureTestId('drm-album-swipe'), [
    { state: State.BEGAN, translationX: 0 },
    { state: State.ACTIVE, translationX: dx / 2 },
    { translationX: dx },
    { state: State.END, translationX: dx },
  ]);
}

it('steps through an album by swiping only — one modal, new session per photo', async () => {
  const onPrev = jest.fn();
  const onNext = jest.fn();
  const album = (index: number) => ({
    title: `사진 ${index + 1} / 3`,
    nav: { index, count: 3, onPrev, onNext },
  });
  const screen = await render(
    <DrmViewerModal localUri="file:///1.binu" onClose={jest.fn()} {...album(0)} />,
  );
  await screen.findByTestId('drm-native-page');
  // 버튼 없이 옆으로 밀어서만 넘긴다.
  expect(screen.queryByLabelText('다음 사진')).toBeNull();
  expect(screen.queryByLabelText('이전 사진')).toBeNull();
  expect(screen.getByTestId('drm-viewer-title').props.children).toBe('사진 1 / 3');

  await act(async () => swipeAlbum(300)); // 첫 장 — 이전으로 가지 않는다
  expect(onPrev).not.toHaveBeenCalled();
  await act(async () => swipeAlbum(-40)); // 살짝 밀다 놓으면 제자리
  expect(onNext).not.toHaveBeenCalled();
  await act(async () => swipeAlbum(-300)); // 왼쪽으로 밀기 → 다음 장
  expect(onNext).toHaveBeenCalledTimes(1);

  // 부모가 다음 장으로 바꿔 넣으면 같은 모달 · 같은 화면 보호로 새 열람을 연다.
  await screen.rerender(
    <DrmViewerModal localUri="file:///2.binu" onClose={jest.fn()} {...album(1)} />,
  );
  await waitFor(() => expect(mockOpen).toHaveBeenCalledTimes(2));
  expect(mockClose).toHaveBeenCalledWith(viewer.viewer_id, 'session');
  expect(screen.getByTestId('drm-viewer-title').props.children).toBe('사진 2 / 3');
  expect(screen.getAllByTestId('drm-viewer-modal')).toHaveLength(1);
  expect(mockPrevent).toHaveBeenCalledTimes(1);
});

it('photos get the same top bar as the normal viewer; documents keep the bottom close bar', async () => {
  const onClose = jest.fn();
  const photo = await render(
    <DrmViewerModal localUri="file:///p.binu" onClose={onClose} title="74.png" subtitle="사진" />,
  );
  await photo.findByTestId('drm-native-page');
  expect(photo.getByTestId('drm-viewer-title').props.children).toBe('74.png');
  expect(photo.queryByTestId('drm-viewer-close-bar')).toBeNull();
  // 위 ✕ 도 아래 [닫기] 와 같은 닫기 흐름 — 모달을 먼저 내리고 열람 세션을 닫는다.
  const { onDismiss } = photo.getByTestId('drm-viewer-modal').props;
  await act(async () => fireEvent.press(photo.getByTestId('drm-viewer-close')));
  expect(photo.queryByTestId('drm-viewer-modal')).toBeNull();
  expect(mockClose).toHaveBeenCalledWith(viewer.viewer_id, 'session');
  await act(async () => onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
  await photo.unmount();

  const document = await render(<DrmViewerModal localUri="file:///a.binu" onClose={jest.fn()} />);
  await document.findByTestId('drm-native-page');
  expect(document.queryByTestId('drm-viewer-title')).toBeNull();
  expect(document.getByTestId('drm-viewer-close-bar')).toBeTruthy();
});
