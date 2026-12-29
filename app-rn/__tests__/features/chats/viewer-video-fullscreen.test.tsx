/**
 * 화면잠금 방의 뷰어 동영상은 네이티브 전체화면을 끈다.
 *
 * 네이티브 전체화면은 뷰어 Modal 밖의 별도 화면이라 가림막이 닿지 않는다. 다른 방은 지금 그대로 둔다.
 */

jest.mock('expo-video', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createElement } = require('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native') as typeof import('react-native');
  return {
    useVideoPlayer: () => ({}),
    VideoView: (props: Record<string, unknown>) =>
      createElement(View, { testID: 'video-view', ...props }),
  };
});
jest.mock('react-native-pdf', () => () => null);
jest.mock('expo-file-system/legacy', () => ({ readAsStringAsync: jest.fn(), EncodingType: {} }));
jest.mock('@/features/media/normal-media-transfer', () => ({
  saveFileUriToGallery: jest.fn(async () => true),
}));
jest.mock('@/features/media/media-share', () => ({ shareMediaFileUri: jest.fn(async () => true) }));
jest.mock('@/features/media/large-media-transfer', () => ({
  ...jest.requireActual('@/features/media/large-media-transfer'),
  getMediaDownloadUrl: jest.fn(async () => 'https://blob.test/v'),
  ensureEncryptedBlob: jest.fn(async () => ({ uris: ['file:///cache/v.enc'] })),
  decryptFileToTemp: jest.fn(async () => ({ uri: 'file:///cache/v.mp4' })),
  deleteTempFile: jest.fn(async () => undefined),
}));

import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import {
  ScreenLockCover,
  ViewerScreenLockCover,
} from '@/features/chats/components/screen-lock-cover';
import { useLanguageStore } from '@/features/i18n/language-store';
import { encodeMediaRefPayload, type MediaRefPayload } from '@/features/media/media-envelope';
import { MediaPreviewViewer } from '@/features/media/media-preview-viewer';
import { LargeVideoContent } from '@/features/media/secure-media-viewer-screen';

const payload = JSON.parse(
  encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name: 'trip.mp4',
    size: 300_000_000,
    mediaId: 'media1',
    fileKey: new Uint8Array(32).fill(1),
    chunkSize: 1024,
    chunkCount: 3,
  }),
) as MediaRefPayload;

const inline = (
  <MediaPreviewViewer
    onClose={jest.fn()}
    contentType="video/mp4"
    sizeBytes={1024}
    localUri="file:///cache/a.mp4"
    state="ready"
    error={null}
    onRetry={jest.fn()}
  />
);
const large = <LargeVideoContent refPayload={payload} keyPresent />;

function room(viewer: ReactElement, screenLock: boolean) {
  return (
    <ScreenLockCover enabled={screenLock}>
      <ViewerScreenLockCover>{viewer}</ViewerScreenLockCover>
    </ScreenLockCover>
  );
}

beforeEach(() => {
  useLanguageStore.setState({ language: 'ko' });
});

describe.each([
  ['일반 미디어 뷰어', inline, 'media-preview-video'],
  ['큰 동영상 뷰어', large, 'video-view'],
] as const)('%s', (_name, viewer, testID) => {
  it('화면잠금 방에서는 전체화면을 끈다', async () => {
    await render(room(viewer, true));
    const video = await screen.findByTestId(testID);
    expect(video.props.fullscreenOptions).toEqual({ enable: false });
  });

  it('화면잠금이 아니면 지금처럼 전체화면을 그대로 둔다', async () => {
    await render(room(viewer, false));
    const video = await screen.findByTestId(testID);
    expect(video.props.fullscreenOptions).toBeUndefined();
  });
});
