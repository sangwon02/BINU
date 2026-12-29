/**
 * NormalMediaMessageBubble · UI 컴포넌트 (§ 11 · § 11.5 thumbnail).
 *
 * 커버리지:
 *   1. 미리보기가 있는 작은 이미지 → 썸네일 렌더 + 원본 자동 다운로드(카톡식)
 *   2. 미리보기가 있는 **큰** 이미지 → 자동 다운로드 안 함 (탭해야 받는다)
 *   3. 미리보기 없는 이미지 → 예전처럼 mount 즉시 다운로드
 *   4. 이미지 tap → 전체 화면 뷰어가 열린다
 *   5. 동영상 → 문서 카드가 아니라 재생 카드 · 자동 다운로드 안 함
 *   6. previewOnly → 자동 다운로드 안 함 · 탭은 onPressOverride 로 넘어간다
 *   7. 문서 · tap → download + 앱 내부 뷰어
 *   8. 문서·음성 카드 글자색 — mine(라임 말풍선)이면 onLime 검정 계열, 아니면 흰/회색.
 *      흰색 하드코딩 시절 내 라임 말풍선 위 흰 글자(대비 ~1.4:1)로 안 보이던 회귀 고정.
 */

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

const mockDownloadNormalMedia = jest.fn();
const mockOverlay = jest.fn();

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(_dir: string, name: string) {
      this.uri = `file:///cache/${name}`;
    }
    delete = () => {};
    create = () => {};
    open = () => ({
      writeBytes: (_b: Uint8Array) => {},
      close: () => {},
    });
  }
  return {
    File: FileMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    Image: (props: { testID?: string; source?: unknown; accessibilityLabel?: string }) =>
      React.createElement(View, {
        testID: props.testID,
        accessibilityLabel: props.accessibilityLabel,
      }),
  };
});
jest.mock('expo-linking', () => ({
  openURL: jest.fn(),
}));
// 뷰어는 `expo-video` 를 정적으로 끌고 와서 jest 에서 import 만으로 죽는다. 실제
// 오버레이는 그래서 동적 import 를 쓰는데, 여기서는 "열렸는가" 만 보면 되므로
// 가벼운 스텁으로 갈아 끼운다.
jest.mock('@/features/media/media-preview-overlay', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    MediaPreviewOverlay: (props: { visible: boolean }) => {
      mockOverlay(props);
      return props.visible ? React.createElement(View, { testID: 'media-preview-overlay' }) : null;
    },
  };
});

// eslint-disable-next-line import/first
import { MEDIA_THUMBNAIL_FORMAT } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { NormalMediaMessageBubble } from '@/features/chats/components/normal-media-message-bubble';
// eslint-disable-next-line import/first
import { MEDIA_AUTO_DOWNLOAD_MAX_BYTES } from '@/features/media/media-preview-model';
// eslint-disable-next-line import/first
import { redesignColors } from '@/theme/redesign';
// eslint-disable-next-line import/first
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';

// 내 말풍선 · 상대 온라인 배지 색은 설정의 마스티콘을 따른다(2026-10-02). 이 파일의 색 단언은
// 라임 말풍선 기준이라 라임(기본값)으로 고정한다(문어=파랑은 흰 글자 — my-bubble-color.test).
beforeEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));
afterEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));

const messageId = new Uint8Array(16).fill(0xef);

function makeImageBody(withThumb: boolean, originalSize = 10_000) {
  return {
    contentType: 'image/jpeg',
    originalSize,
    attachmentId: 'srv-att-U',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
    ...(withThumb
      ? {
          thumbnail: {
            inlineBlob: new Uint8Array([0x21, 0x33, 0x88, 0x77, 0x11, 0x02]),
            width: 1200,
            height: 1600,
            format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
          },
        }
      : {}),
  };
}

function makeVideoBody() {
  return {
    contentType: 'video/mp4',
    originalSize: 12_000_000,
    attachmentId: 'srv-att-V',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
    thumbnail: {
      inlineBlob: new Uint8Array([0x21, 0x33, 0x88]),
      width: 1920,
      height: 1080,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
      durationMs: 14_000,
    },
  };
}

function makeDocBody() {
  return {
    contentType: 'application/pdf',
    originalSize: 12_345,
    attachmentId: 'srv-att-DOC',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
  };
}

beforeEach(() => {
  mockDownloadNormalMedia.mockReset();
  mockOverlay.mockReset();
});

describe('NormalMediaMessageBubble', () => {
  it('DRM 첨부는 파일 열기로 표시하고 자동 다운로드하지 않는다', async () => {
    const screen = await render(
      <NormalMediaMessageBubble
        body={{ ...makeDocBody(), contentType: 'application/vnd.binu.drm' }}
        messageId={messageId}
        filename="photo.png.binu"
      />,
    );
    expect(screen.getByRole('button', { name: 'Open file' })).toBeTruthy();
    expect(screen.getByText('Open file')).toBeTruthy();
    expect(screen.getByText('photo.png')).toBeTruthy();
    expect(screen.queryByText('photo.png.binu')).toBeNull();
    expect(screen.queryByText('DRM으로 열기')).toBeNull();
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
  });
  it.each([
    ['보고서.pdf.binu', '보고서.pdf'],
    ['photo.PNG.BINU', 'photo.PNG'],
    ['notes.binu.pdf.binu', 'notes.binu.pdf'],
    ['photo.png', 'photo.png'],
    [undefined, 'Protected file'],
  ])('DRM 표시 이름은 마지막 포장 확장자만 제거: %s', async (filename, label) => {
    const screen = await render(
      <NormalMediaMessageBubble
        body={{ ...makeDocBody(), contentType: 'application/vnd.binu.drm' }}
        messageId={messageId}
        {...(filename !== undefined && { filename })}
      />,
    );
    expect(screen.getByText(label)).toBeTruthy();
  });
  it('미리보기 있는 작은 사진 → 썸네일 렌더 + 원본 자동 수신', async () => {
    // 받는 동안 흐린 미리보기가 자리를 지켜야 한다 — 그걸 보려면 다운로드를
    // 끝내지 않고 붙잡아 둔다(즉시 resolve 하면 곧바로 원본으로 바뀐다).
    mockDownloadNormalMedia.mockReturnValueOnce(new Promise(() => {}));
    const body = makeImageBody(true);
    const { getByTestId } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} />,
    );
    expect(getByTestId('normal-media-image-thumb')).toBeTruthy();
    // 카톡처럼 결국 선명한 사진이 떠야 한다 — 흐린 미리보기는 그 사이를 메운다.
    await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalled());
  });

  it('미리보기 있는 큰 사진 → 자동 수신하지 않는다', async () => {
    const body = makeImageBody(true, MEDIA_AUTO_DOWNLOAD_MAX_BYTES + 1);
    const { getByTestId } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} />,
    );
    expect(getByTestId('normal-media-image-thumb')).toBeTruthy();
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
  });

  it('썸네일 없는 이미지 · autoDownload false 여도 · mount 시 · trigger', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2]),
      contentType: 'image/jpeg',
    });
    const body = makeImageBody(false);
    await render(<NormalMediaMessageBubble body={body} messageId={messageId} />);
    await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalled());
  });

  it('사진 tap → 전체 화면 뷰어가 열린다', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([9, 9]),
      contentType: 'image/jpeg',
    });
    const body = makeImageBody(true, MEDIA_AUTO_DOWNLOAD_MAX_BYTES + 1);
    const { getByTestId, queryByTestId } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} />,
    );
    expect(queryByTestId('media-preview-overlay')).toBeNull();
    await act(async () => {
      fireEvent.press(getByTestId('normal-media-bubble'));
    });
    expect(getByTestId('media-preview-overlay')).toBeTruthy();
    await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalled());
    await waitFor(() => expect(getByTestId('normal-media-image-full')).toBeTruthy());
    expect(mockOverlay).toHaveBeenCalledWith(expect.objectContaining({ allowSave: true }));
  });

  it('일반방의 다운 금지 정책이면 저장 버튼을 제공하지 않는다', async () => {
    const { getByTestId } = await render(
      <NormalMediaMessageBubble body={makeDocBody()} messageId={messageId} blockDownload />,
    );
    await act(async () => {
      fireEvent.press(getByTestId('normal-media-bubble'));
    });
    expect(mockOverlay).toHaveBeenCalledWith(expect.objectContaining({ allowSave: false }));
  });

  it('동영상 → 문서 카드가 아니라 재생 카드 · 자동 수신 안 함', async () => {
    const body = makeVideoBody();
    const { getByTestId, queryByTestId } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} filename="clip.mp4" />,
    );
    expect(getByTestId('normal-media-video-card')).toBeTruthy();
    expect(queryByTestId('normal-media-document-card')).toBeNull();
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
  });

  it('포스터가 없는 동영상 카드에 이모지를 그리지 않는다 — 재생 배지만 남는다', async () => {
    const { getByTestId, queryByText } = await render(
      <NormalMediaMessageBubble body={makeVideoBody()} messageId={messageId} filename="clip.mp4" />,
    );
    expect(getByTestId('normal-media-video-card')).toBeTruthy();
    expect(queryByText('🎬')).toBeNull();
  });

  it('previewOnly · 자동 수신 없음 · 탭은 onPressOverride 로', async () => {
    const onPress = jest.fn();
    const body = makeImageBody(true);
    const { getByTestId } = await render(
      <NormalMediaMessageBubble
        body={body}
        messageId={messageId}
        previewOnly
        onPressOverride={onPress}
      />,
    );
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(getByTestId('normal-media-bubble'));
    });
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
  });

  it('문서 · tap → download + 앱 내부 뷰어', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([5, 5, 5]),
      contentType: 'application/pdf',
    });
    const body = makeDocBody();
    const { getByTestId } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} />,
    );
    await act(async () => {
      fireEvent.press(getByTestId('normal-media-bubble'));
    });
    await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalled());
    // 다운로드가 완료되면 다시 탭하여 내부 뷰어를 연다.
    await act(async () => {
      fireEvent.press(getByTestId('normal-media-bubble'));
    });
    await waitFor(() => expect(getByTestId('media-preview-overlay')).toBeTruthy());
  });

  // 회귀 고정: 카드 글자색이 흰색 하드코딩이던 시절, 내(라임 #D8F859) 말풍선 안
  // 문서·음성 제목이 흰 글자(대비 ~1.4:1)로 사실상 안 보였다. mine 이면 라임 위
  // 검정 계열(onLimeHeadline/onLimeBody), 아니면 종전 흰/회색이어야 한다 —
  // `LargeVideoBubble` 의 onLime/onDark 와 동일 규칙.
  it('문서 카드 · mine → 라임 위 검정 계열, 기본(상대) → 흰/회색', async () => {
    const body = makeDocBody();
    const mineView = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} filename="계약서.pdf" mine />,
    );
    expect(StyleSheet.flatten(mineView.getByText('📄 계약서.pdf').props.style).color).toBe(
      redesignColors.onLimeHeadline,
    );
    expect(StyleSheet.flatten(mineView.getByText(/Tap to open/).props.style).color).toBe(
      redesignColors.onLimeBody,
    );

    const theirsView = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} filename="계약서.pdf" />,
    );
    expect(StyleSheet.flatten(theirsView.getByText('📄 계약서.pdf').props.style).color).toBe(
      '#FFFFFF',
    );
    expect(StyleSheet.flatten(theirsView.getByText(/Tap to open/).props.style).color).toBe(
      '#C5C6CB', // 디자인 시스템 Neutral 300 (옛 #A6A6A6),
    );
  });

  it('음성 카드 · mine → 라임 위 검정 계열', async () => {
    const body = {
      contentType: 'audio/m4a',
      originalSize: 4_321,
      attachmentId: 'srv-att-AUD',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    };
    const { getByText } = await render(
      <NormalMediaMessageBubble body={body} messageId={messageId} filename="voice.m4a" mine />,
    );
    expect(StyleSheet.flatten(getByText('▶ voice.m4a').props.style).color).toBe(
      redesignColors.onLimeHeadline,
    );
    expect(StyleSheet.flatten(getByText(/Tap to play/).props.style).color).toBe(
      redesignColors.onLimeBody,
    );
  });
});
