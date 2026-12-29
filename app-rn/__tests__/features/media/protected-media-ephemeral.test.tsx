/**
 * 일반 채팅 모듈 보호(2026-11-01) · 보호된 작성자의 미디어는 평문을 디스크 캐시에 남기지 않는다 — 비밀방과 같은
 * 임시 파일(뷰어 수명만큼 · 앱 시작 때 청소)로 받는다.
 */

import { render } from '@testing-library/react-native';

import { LargeVideoBubble } from '@/features/chats/components/large-video-bubble';
import { NormalMediaMessageBubble } from '@/features/chats/components/normal-media-message-bubble';
import { MediaAlbumViewer } from '@/features/media/media-preview-viewer';

jest.mock('expo-video', () => ({ useVideoPlayer: jest.fn(), VideoView: () => null }));
// expo-image 는 받은 소스를 네이티브 모양으로 바꿔 그린다 — 넘긴 props 를 그대로 보려고 단순한 View 로 바꾼다.
jest.mock('expo-image', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createElement } = require('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native') as typeof import('react-native');
  return { Image: (props: Record<string, unknown>) => createElement(View, props) };
});
jest.mock('react-native-pdf', () => () => null);
jest.mock('expo-file-system/legacy', () => ({ readAsStringAsync: jest.fn(), EncodingType: {} }));
jest.mock('@/features/media/normal-media-transfer', () => ({
  saveFileUriToGallery: jest.fn(async () => true),
}));
jest.mock('@/features/media/media-share', () => ({ shareMediaFileUri: jest.fn(async () => true) }));

const mockOptions: unknown[] = [];
const mockDownload: { state: string; localUri: string | null } = { state: 'idle', localUri: null };
jest.mock('@/features/chats/use-normal-media-download', () => ({
  useNormalMediaDownload: (_body: unknown, _id: unknown, options?: unknown) => {
    mockOptions.push(options);
    return {
      state: mockDownload.state,
      localUri: mockDownload.localUri,
      error: null,
      download: jest.fn(),
      cancelled: false,
      progressKey: null,
    };
  },
}));

const body = {
  contentType: 'image/jpeg',
  originalSize: 1024,
  attachmentId: 'att-1',
  digest: new Uint8Array(32),
  mediaKey: new Uint8Array(32),
  mediaNonce: new Uint8Array(12),
};

/** 흐린 미리보기(thumbhash)가 실린 사진. */
const withPreview = {
  ...body,
  thumbnail: {
    inlineBlob: new Uint8Array([1, 2, 3]),
    width: 4,
    height: 3,
    format: 'thumbhash' as const,
  },
};

beforeEach(() => {
  mockOptions.length = 0;
  mockDownload.state = 'idle';
  mockDownload.localUri = null;
});

it('보호된 작성자의 사진 말풍선은 임시 파일로 받는다 · 보통은 예전처럼 캐시', async () => {
  await render(<NormalMediaMessageBubble body={body} messageId={new Uint8Array(16)} ephemeral />);
  expect(mockOptions.at(-1)).toMatchObject({ secretRoom: true });
  mockOptions.length = 0;
  await render(<NormalMediaMessageBubble body={body} messageId={new Uint8Array(16)} />);
  expect((mockOptions.at(-1) as { secretRoom?: boolean }).secretRoom).toBeUndefined();
});

it('묶음 뷰어의 보호된 장도 임시 파일로 받는다', async () => {
  await render(
    <MediaAlbumViewer
      items={[{ body, messageId: new Uint8Array(16), ephemeral: true }]}
      startIndex={0}
      onClose={jest.fn()}
    />,
  );
  expect(
    mockOptions.some((o) => (o as { secretRoom?: boolean } | undefined)?.secretRoom === true),
  ).toBe(true);
});

describe('그린 그림도 디스크 캐시에 남기지 않는다 (2026-11-01)', () => {
  it('보호된 사진 말풍선 — 받기 전 흐린 미리보기도 캐시 없이 · placeholder 를 쓰지 않는다', async () => {
    const before = await render(
      <NormalMediaMessageBubble body={withPreview} messageId={new Uint8Array(16)} ephemeral />,
    );
    const thumb = before.getByTestId('normal-media-image-thumb');
    expect(thumb.props.cachePolicy).toBe('none');
    expect(thumb.props.placeholder).toBeUndefined();
    expect(thumb.props.source).toEqual({ thumbhash: expect.any(String) });
  });

  it('보호된 사진 말풍선 — 받은 사진도 캐시 없이', async () => {
    mockDownload.state = 'ready';
    mockDownload.localUri = 'file:///tmp/secret.jpg';
    const after = await render(
      <NormalMediaMessageBubble body={withPreview} messageId={new Uint8Array(16)} ephemeral />,
    );
    const full = after.getByTestId('normal-media-image-full');
    expect(full.props.cachePolicy).toBe('none');
    expect(full.props.placeholder).toBeUndefined();
    expect(full.props.source).toEqual({ uri: 'file:///tmp/secret.jpg' });
  });

  it('보통 사진은 예전 그대로 — 미리보기는 placeholder, 캐시는 기본', async () => {
    mockDownload.state = 'ready';
    mockDownload.localUri = 'file:///tmp/plain.jpg';
    const view = await render(
      <NormalMediaMessageBubble body={withPreview} messageId={new Uint8Array(16)} />,
    );
    const full = view.getByTestId('normal-media-image-full');
    expect(full.props.cachePolicy).toBeUndefined();
    expect(full.props.placeholder).toEqual({ thumbhash: expect.any(String) });
    expect(full.props.source).toEqual({ uri: 'file:///tmp/plain.jpg' });
  });

  it('묶음 뷰어의 보호된 장도 캐시 없이 그린다', async () => {
    mockDownload.state = 'ready';
    mockDownload.localUri = 'file:///tmp/secret.jpg';
    const view = await render(
      <MediaAlbumViewer
        items={[
          { body: withPreview, messageId: new Uint8Array(16), ephemeral: true },
          { body: withPreview, messageId: new Uint8Array(16) },
        ]}
        startIndex={0}
        onClose={jest.fn()}
      />,
    );
    const [protectedPage, plainPage] = view.getAllByTestId('media-preview-image');
    expect(protectedPage!.props.cachePolicy).toBe('none');
    expect(protectedPage!.props.placeholder).toBeUndefined();
    expect(plainPage!.props.cachePolicy).toBeUndefined();
  });

  it('한 장짜리 뷰어 — 보호된 사진은 캐시 없이', async () => {
    const { MediaPreviewViewer } = jest.requireActual('@/features/media/media-preview-viewer');
    const view = await render(
      <MediaPreviewViewer
        onClose={jest.fn()}
        contentType="image/jpeg"
        sizeBytes={1024}
        localUri="file:///tmp/secret.jpg"
        state="ready"
        error={null}
        onRetry={jest.fn()}
        preview={{ kind: 'thumbhash', thumbhash: 'AAAA' }}
        ephemeral
      />,
    );
    const image = view.getByTestId('media-preview-image');
    expect(image.props.cachePolicy).toBe('none');
    expect(image.props.placeholder).toBeUndefined();
  });
});

describe('대용량 동영상 포스터 (2026-11-01)', () => {
  const payload = {
    v: 1,
    kind: 'media_ref',
    type: 'video',
    mime: 'video/mp4',
    name: 'clip.mp4',
    size: 50_000_000,
    media_id: 'media-1',
    file_key: 'AAAA',
    chunk_size: 1024,
    chunk_count: 1,
    duration_ms: 14_000,
    preview: { thumb: 'AQID', width: 16, height: 9, format: 'thumbhash' as const },
  };

  it('보호된 작성자의 포스터는 캐시 없이 · placeholder 를 쓰지 않는다', async () => {
    const view = await render(
      <LargeVideoBubble payload={payload} mine={false} showPreview ephemeral />,
    );
    const poster = view.getByTestId('large-video-poster');
    expect(poster.props.cachePolicy).toBe('none');
    expect(poster.props.placeholder).toBeUndefined();
    expect(poster.props.source).toEqual({ thumbhash: expect.any(String) });
  });

  it('보통 동영상 포스터는 예전 그대로 placeholder', async () => {
    const view = await render(<LargeVideoBubble payload={payload} mine={false} showPreview />);
    const poster = view.getByTestId('large-video-poster');
    expect(poster.props.cachePolicy).toBeUndefined();
    expect(poster.props.placeholder).toEqual({ thumbhash: expect.any(String) });
    expect(poster.props.source).toBeNull();
  });
});
