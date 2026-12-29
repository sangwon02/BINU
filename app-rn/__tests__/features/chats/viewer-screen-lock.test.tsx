/**
 * 뷰어(Modal)의 방 화면 잠금.
 *
 * 뷰어는 별도 창이라 스레드의 가림막이 닿지 않는다. 잠금 방에서 사진·동영상·문서를 연 채 앱을
 * 벗어나면 앱 전환기와 복귀 화면에 그대로 보였으므로, 창 안쪽에 가림막을 씌운다.
 */

const mockPrevent = jest.fn();

jest.mock('expo-screen-capture', () => ({
  preventScreenCaptureAsync: (...args: unknown[]) => mockPrevent(...args),
  allowScreenCaptureAsync: () => Promise.resolve(),
}));
jest.mock('@/features/media/drm-native-page', () => ({
  DrmNativePage: () => null,
  beginDrmPageSession: jest.fn(),
  endDrmPageSession: jest.fn(),
  displayDrmPage: jest.fn(),
}));
jest.mock('@/features/media/drm-client', () => ({
  openDrmViewer: jest.fn(),
  closeDrmViewer: jest.fn(),
  renderDrmPage: jest.fn(),
}));

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ComponentProps, ReactElement } from 'react';
import { AppState, Text, View, type AppStateStatus } from 'react-native';

import type { ChatMessage } from '@/features/chats/chat-room-model';
import { DocumentPreviewModal } from '@/features/chats/components/document-preview-modal';
import {
  LargeVideoBubble,
  LargeVideoViewerModal,
} from '@/features/chats/components/large-video-bubble';
import {
  ScreenLockCover,
  ViewerScreenLockCover,
} from '@/features/chats/components/screen-lock-cover';
import { useLanguageStore } from '@/features/i18n/language-store';
import { DrmViewerModal } from '@/features/media/drm-viewer-modal';
import { encodeMediaRefPayload, type MediaRefPayload } from '@/features/media/media-envelope';
import { MediaAlbumOverlay, MediaPreviewOverlay } from '@/features/media/media-preview-overlay';
import type { MediaAlbumViewerProps } from '@/features/media/media-preview-viewer';

const COVER = 'screen-lock-cover';

function StubViewer() {
  return <Text testID="stub-viewer">secret page</Text>;
}

const loadSingle = (() =>
  Promise.resolve({ MediaPreviewViewer: StubViewer })) as unknown as NonNullable<
  ComponentProps<typeof MediaPreviewOverlay>['loadViewer']
>;
const loadAlbum = (() =>
  Promise.resolve({ MediaAlbumViewer: StubViewer })) as unknown as NonNullable<
  ComponentProps<typeof MediaAlbumOverlay>['loadViewer']
>;

function previewProps(onClose = jest.fn()) {
  return {
    onClose,
    contentType: 'application/pdf',
    sizeBytes: 1024,
    localUri: 'file:///cache/a.pdf',
    state: 'ready' as const,
    error: null,
    onRetry: jest.fn(),
  };
}

const videoBody = encodeMediaRefPayload({
  type: 'video',
  mime: 'video/mp4',
  name: 'trip.mp4',
  size: 300_000_000,
  mediaId: 'media1',
  fileKey: new Uint8Array(32).fill(1),
  chunkSize: 1024,
  chunkCount: 3,
});
const videoPayload = JSON.parse(videoBody) as MediaRefPayload;

function locked(viewer: ReactElement, enabled = true) {
  return (
    <ScreenLockCover enabled={enabled}>
      <Text testID="thread">thread</Text>
      {viewer}
    </ScreenLockCover>
  );
}

let appStateHandlers: ((state: AppStateStatus) => void)[] = [];
let restoreAppState = (): void => undefined;

beforeEach(() => {
  useLanguageStore.setState({ language: 'en' });
  mockPrevent.mockReset();
  mockPrevent.mockResolvedValue(undefined);
  appStateHandlers = [];
  const listen = jest.spyOn(AppState, 'addEventListener');
  // RN 의 jest 목은 이미 jest.fn 이라 복원하면 기본 구현까지 지워진다 — 원래 구현을 다시 꽂는다.
  const original = listen.getMockImplementation();
  restoreAppState = () => {
    listen.mockImplementation(original);
  };
  listen.mockImplementation((_type, handler) => {
    appStateHandlers.push(handler as (state: AppStateStatus) => void);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((h) => h !== handler);
      },
    };
  });
});

afterEach(() => {
  restoreAppState();
});

async function goBackground() {
  await act(async () => {
    for (const handler of [...appStateHandlers]) handler('background');
  });
}

describe('ViewerScreenLockCover', () => {
  function viewerWindow() {
    return (
      <View testID="viewer-window">
        <ViewerScreenLockCover>
          <Text testID="viewer-body">page</Text>
        </ViewerScreenLockCover>
      </View>
    );
  }

  it('잠금 방 안이면 앱이 뒤로 갈 때 가림막이 서고, 누르면 걷힌다', async () => {
    await render(locked(viewerWindow()));
    expect(within(screen.getByTestId('viewer-window')).queryByTestId(COVER)).toBeNull();

    await goBackground();
    const inViewer = within(screen.getByTestId('viewer-window'));
    expect(inViewer.getByTestId(COVER)).toBeTruthy();
    expect(inViewer.getByTestId('viewer-body')).toBeTruthy();

    await fireEvent.press(inViewer.getByTestId(COVER));
    expect(within(screen.getByTestId('viewer-window')).queryByTestId(COVER)).toBeNull();
    // 뷰어 것만 걷힌다 — 닫고 나면 스레드는 여전히 가려져 있어야 한다.
    expect(screen.getAllByTestId(COVER)).toHaveLength(1);
  });

  it('가림막 밖이면 아무것도 하지 않는다', async () => {
    await render(viewerWindow());
    await goBackground();
    expect(screen.queryByTestId(COVER)).toBeNull();
    expect(appStateHandlers).toHaveLength(0);
  });

  it('방의 잠금이 꺼져 있으면 아무것도 하지 않는다', async () => {
    await render(locked(viewerWindow(), false));
    await goBackground();
    expect(screen.queryByTestId(COVER)).toBeNull();
  });
});

describe('실제 뷰어 Modal', () => {
  it('미리보기 — 창 안쪽을 가리고, 뷰어는 그대로 살아 있다', async () => {
    await render(
      locked(<MediaPreviewOverlay visible loadViewer={loadSingle} {...previewProps()} />),
    );
    await screen.findByTestId('stub-viewer');
    await goBackground();

    const modal = within(screen.getByTestId('media-preview-modal'));
    expect(modal.getByTestId(COVER)).toBeTruthy();
    expect(modal.getByTestId('stub-viewer')).toBeTruthy();

    await fireEvent.press(modal.getByTestId(COVER));
    expect(within(screen.getByTestId('media-preview-modal')).queryByTestId(COVER)).toBeNull();
    expect(screen.getByTestId('stub-viewer')).toBeTruthy();
  });

  it('미리보기 — 가려진 동안 뒤로가기는 지금처럼 뷰어를 닫는다', async () => {
    const onClose = jest.fn();
    await render(
      locked(<MediaPreviewOverlay visible loadViewer={loadSingle} {...previewProps(onClose)} />),
    );
    await screen.findByTestId('stub-viewer');
    await goBackground();

    await act(async () => screen.getByTestId('media-preview-modal').props.onRequestClose());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('미리보기 — 잠금 방 밖에서 열면 가리지 않는다', async () => {
    await render(<MediaPreviewOverlay visible loadViewer={loadSingle} {...previewProps()} />);
    await screen.findByTestId('stub-viewer');
    await goBackground();
    expect(screen.queryByTestId(COVER)).toBeNull();
  });

  it('사진 묶음 — 창 안쪽을 가린다', async () => {
    await render(
      locked(
        <MediaAlbumOverlay
          visible
          loadViewer={loadAlbum}
          {...({ onClose: jest.fn() } as unknown as MediaAlbumViewerProps)}
        />,
      ),
    );
    await screen.findByTestId('stub-viewer');
    await goBackground();
    expect(within(screen.getByTestId('media-album-modal')).getByTestId(COVER)).toBeTruthy();
  });

  it('보호 파일(DRM) — 내용이 뜬 상태는 앱을 벗어나면 뷰어가 스스로 닫힌다', async () => {
    await render(locked(<DrmViewerModal localUri={null} onClose={jest.fn()} />));
    await screen.findByTestId('drm-viewer-modal');
    await goBackground();
    expect(screen.queryByTestId('drm-viewer-modal')).toBeNull();
  });

  it('보호 파일(DRM) — 스스로 닫히지 않는 화면(캡처 차단 실패)은 창 안쪽을 가린다', async () => {
    mockPrevent.mockRejectedValue(new Error('no guard'));
    await render(locked(<DrmViewerModal localUri={null} title="a.pdf" onClose={jest.fn()} />));
    await screen.findByText('no guard');
    await goBackground();
    expect(within(screen.getByTestId('drm-viewer-modal')).getByTestId(COVER)).toBeTruthy();
  });

  it('큰 동영상 뷰어 — 창 안쪽을 가린다', async () => {
    await render(locked(<LargeVideoViewerModal payload={videoPayload} onClose={jest.fn()} />));
    await goBackground();
    // 뷰어 Modal 에 testID 가 없어 수로 본다 — 스레드 하나 + 뷰어 하나.
    expect(screen.getAllByTestId(COVER)).toHaveLength(2);
    expect(screen.getByTestId('large-video-viewer')).toBeTruthy();
  });

  it('큰 동영상 말풍선의 자체 뷰어 — 창 안쪽을 가린다', async () => {
    await render(locked(<LargeVideoBubble messageId="m1" payload={videoPayload} mine={false} />));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    await screen.findByTestId('large-video-viewer');
    await goBackground();
    expect(screen.getAllByTestId(COVER)).toHaveLength(2);
  });

  it('문서 미리보기 — 창 안쪽을 가린다', async () => {
    const message = { previewPages: [] } as unknown as ChatMessage;
    await render(locked(<DocumentPreviewModal message={message} onClose={jest.fn()} />));
    await screen.findByTestId('doc-preview-close');
    await goBackground();
    expect(screen.getAllByTestId(COVER)).toHaveLength(2);
  });
});
