/**
 * 동영상 · 파일 묶음 말풍선 · 보내기 확인 창.
 *
 * 지켜야 할 것:
 *   1. 일반방 — 동영상 묶음은 그리드(작은 영상은 칸 크기 카드 · 큰 영상은 포스터 타일), 파일 묶음은
 *      한 말풍선 안의 목록. 사진 칸만 묶음 뷰어로 넘겨 본다(동영상은 자기 뷰어).
 *   2. 비밀방 — 동영상 · 파일 묶음은 이름 줄 목록. 작은 첨부는 스레드의 한 개짜리 경로로, 큰 영상은
 *      전체 화면 플레이어로 연다.
 *   3. 확인 창 — [전송] 이면 true, [취소] · 바깥 탭이면 false. 문구는 종류 · 개수대로.
 */

jest.mock('@/features/chats/components/normal-media-message-bubble', () => {
  const { Pressable, Text } = require('react-native');
  return {
    NormalMediaMessageBubble: (props: {
      body: { contentType: string };
      filename?: string;
      frame?: { width: number };
      onPressOverride?: () => void;
    }) => (
      <Pressable
        testID={`bubble-${props.filename ?? props.body.contentType}`}
        onPress={props.onPressOverride}
      >
        <Text>
          {`${props.body.contentType}|frame=${props.frame !== undefined}|override=${
            props.onPressOverride !== undefined
          }`}
        </Text>
      </Pressable>
    ),
  };
});

jest.mock('@/features/chats/components/large-video-bubble', () => {
  const { Text, View } = require('react-native');
  return {
    formatSize: (n: number) => `${n}B`,
    VideoSkeletonTile: ({ testID }: { testID?: string }) => <View testID={testID} />,
    LargeVideoViewerModal: ({ payload }: { payload: { name: string } }) => (
      <Text testID="large-video-viewer" payload={payload}>
        {payload.name}
      </Text>
    ),
  };
});

jest.mock('@/features/media/media-preview-overlay', () => {
  const { Text } = require('react-native');
  return {
    MediaAlbumOverlay: ({ items, startIndex }: { items: unknown[]; startIndex: number }) => (
      <Text testID="album-overlay">{`${items.length}:${startIndex}`}</Text>
    ),
  };
});

import { cleanup, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

import { MediaAlbumGrid } from '@/features/chats/components/media-album-grid';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { useLanguageStore } from '@/features/i18n/language-store';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import { SecretBundleBubble } from '@/features/module/option-b/components/secret-bundle-bubble';

const { confirmAttachSend } = jest.requireActual<
  typeof import('@/features/chats/attach-send-confirm')
>('@/features/chats/attach-send-confirm');

beforeEach(() => useLanguageStore.setState({ language: 'ko' }));
afterEach(() => {
  jest.restoreAllMocks();
  cleanup();
});

function hexId(n: number): string {
  return n.toString(16).padStart(32, '0');
}

function media(n: number, contentType: string, filename?: string) {
  return {
    messageId: hexId(n),
    senderId: 'alice',
    bodyText: encodeMediaBodyText(
      {
        contentType,
        originalSize: 2048,
        attachmentId: `att${n}`,
        digest: new Uint8Array(32).fill(9),
        mediaKey: new Uint8Array(32).fill(7),
        mediaNonce: new Uint8Array(12).fill(8),
      },
      filename === undefined ? undefined : { filename },
    ),
  };
}

function large(n: number, name: string) {
  return {
    messageId: hexId(n),
    senderId: 'alice',
    bodyText: encodeMediaRefPayload({
      type: 'video',
      mime: 'video/mp4',
      name,
      size: 300_000_000,
      mediaId: `media${n}`,
      fileKey: new Uint8Array(32).fill(1),
      chunkSize: 1024,
      chunkCount: 3,
    }),
  };
}

describe('일반방 묶음 말풍선', () => {
  it('동영상 묶음은 그리드 — 작은 영상은 칸 크기 카드, 큰 영상은 타일, 동영상은 묶음 뷰어로 열지 않는다', async () => {
    const view = await render(
      <MediaAlbumGrid members={[media(1, 'video/mp4', 'a.mp4'), large(2, 'big.mp4')]} />,
    );
    expect(view.getByTestId('media-album-grid')).toBeTruthy();
    expect(view.queryByTestId('media-album-list')).toBeNull();
    expect(view.getByText('video/mp4|frame=true|override=false')).toBeTruthy();
    const tile = view.getByTestId(`media-album-large-video-${hexId(2)}`);
    await fireEvent.press(tile);
    expect(view.getByTestId('large-video-viewer').props.children).toBe('big.mp4');
  });

  it('사진 칸은 묶음 뷰어로 넘겨 보되, 동영상이 섞여도 사진끼리만 센다', async () => {
    const view = await render(
      <MediaAlbumGrid
        members={[
          media(1, 'image/png', 'a.png'),
          media(2, 'video/mp4', 'b.mp4'),
          media(3, 'image/jpeg', 'c.jpg'),
        ]}
      />,
    );
    await fireEvent.press(view.getByTestId('bubble-c.jpg'));
    // 사진 두 장 중 두 번째(동영상은 뷰어 목록에 없다).
    expect(view.getByTestId('album-overlay').props.children).toBe('2:1');
  });

  it('파일 묶음은 한 말풍선 안의 목록 — 카드 크기를 고정하지 않는다', async () => {
    const view = await render(
      <MediaAlbumGrid
        members={[media(1, 'application/pdf', 'a.pdf'), media(2, 'text/plain', 'b.txt')]}
        mine
      />,
    );
    expect(view.getByTestId('media-album-list')).toBeTruthy();
    expect(view.queryByTestId('media-album-grid')).toBeNull();
    expect(view.getByTestId(`media-album-list-row-${hexId(1)}`)).toBeTruthy();
    expect(view.getByTestId(`media-album-list-row-${hexId(2)}`)).toBeTruthy();
    expect(view.getByText('application/pdf|frame=false|override=false')).toBeTruthy();
  });

  it('실패한 파일은 그 줄에서 따로 다시 보낸다', async () => {
    const onRetryMember = jest.fn();
    const failed = { ...media(2, 'text/plain', 'b.txt'), status: 'failed' };
    const view = await render(
      <MediaAlbumGrid
        members={[media(1, 'application/pdf', 'a.pdf'), failed]}
        mine
        onRetryMember={onRetryMember}
      />,
    );
    await fireEvent.press(view.getByTestId(`media-album-retry-${hexId(2)}`));
    expect(onRetryMember).toHaveBeenCalledWith(hexId(2));
  });
});

describe('비밀방 묶음 말풍선', () => {
  it('이름 줄을 쌓고 — 작은 첨부는 스레드 경로로, 큰 영상은 플레이어로 연다', async () => {
    const onOpenMedia = jest.fn();
    const doc = media(1, SECRET_DRM_MIME, 'contract.pdf.binu');
    const view = await render(
      <SecretBundleBubble
        members={[doc, large(2, 'trip.mp4')]}
        onOpenMedia={onOpenMedia}
        textStyle={{}}
        metaColor="#999"
        testID="bundle"
      />,
    );
    expect(view.getByText('📄 contract.pdf')).toBeTruthy();
    expect(view.getByText('🎬 trip.mp4')).toBeTruthy();

    await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(1)}`));
    expect(onOpenMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        messageIdHex: hexId(1),
        senderId: 'alice',
        filename: 'contract.pdf.binu',
      }),
    );

    await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(2)}`));
    expect(view.getByTestId('large-video-viewer').props.children).toBe('trip.mp4');
  });

  it('꾹 누르면 대표 메시지가 아니라 누른 줄의 메시지를 넘긴다', async () => {
    const onLongPressMember = jest.fn();
    const first = media(1, SECRET_DRM_MIME, 'a.pdf.binu');
    const second = media(2, SECRET_DRM_MIME, 'b.pdf.binu');
    const view = await render(
      <SecretBundleBubble
        members={[first, second]}
        onOpenMedia={jest.fn()}
        onLongPressMember={onLongPressMember}
        textStyle={{}}
        metaColor="#999"
      />,
    );

    await fireEvent(view.getByTestId(`secret-bundle-row-${hexId(1)}`), 'longPress');
    expect(onLongPressMember).toHaveBeenCalledWith(first);
  });

  describe('열어 둔 큰 영상의 메시지가 바뀔 때', () => {
    const first = large(1, 'a.mp4');
    const second = large(2, 'b.mp4');
    const third = large(3, 'c.mp4');
    const bundle = (members: (typeof first)[]) => (
      <SecretBundleBubble
        members={members}
        onOpenMedia={jest.fn()}
        textStyle={{}}
        metaColor="#999"
      />
    );

    it('그 메시지가 지워지면 뷰어가 닫히고, 남은 줄은 그대로 열린다', async () => {
      const view = await render(bundle([first, second, third]));
      await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(2)}`));
      expect(view.getByTestId('large-video-viewer').props.children).toBe('b.mp4');

      await view.rerender(bundle([first, third]));
      expect(view.queryByTestId('large-video-viewer')).toBeNull();

      await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(3)}`));
      expect(view.getByTestId('large-video-viewer').props.children).toBe('c.mp4');
    });

    it('지워진 메시지가 목록에 다시 들어와도 저절로 열리지 않는다', async () => {
      const view = await render(bundle([first, second, third]));
      await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(2)}`));

      await view.rerender(bundle([first, third]));
      await view.rerender(bundle([first, second, third]));
      expect(view.queryByTestId('large-video-viewer')).toBeNull();
    });

    it('다른 줄이 지워져도 플레이어에 같은 payload 를 넘긴다 — 받기가 처음부터 다시 돌면 안 된다', async () => {
      const view = await render(bundle([first, second, third]));
      await fireEvent.press(view.getByTestId(`secret-bundle-row-${hexId(2)}`));
      const opened = view.getByTestId('large-video-viewer').props.payload;

      await view.rerender(bundle([second, third]));
      expect(view.getByTestId('large-video-viewer').props.payload).toBe(opened);
    });
  });
});

describe('보내기 확인 창', () => {
  type Button = { text?: string; onPress?: () => void };
  function capture() {
    const calls: { title: string; message: string; buttons: Button[]; onDismiss?: () => void }[] =
      [];
    jest.spyOn(Alert, 'alert').mockImplementation((title, message, buttons, options) => {
      calls.push({
        title,
        message: message ?? '',
        buttons: (buttons ?? []) as Button[],
        ...(options?.onDismiss && { onDismiss: options.onDismiss }),
      });
    });
    return calls;
  }

  it('[전송] 이면 true, 문구는 종류 · 개수대로', async () => {
    const calls = capture();
    const answer = confirmAttachSend('file')(3);
    expect(calls[0]?.title).toBe('전송');
    expect(calls[0]?.message).toBe('파일 3개를 전송하시겠습니까?');
    calls[0]?.buttons.find((b) => b.text === '전송')?.onPress?.();
    await expect(answer).resolves.toBe(true);
  });

  it('[취소] 면 false', async () => {
    const calls = capture();
    const answer = confirmAttachSend('photo')(2);
    expect(calls[0]?.message).toBe('사진 2장을 전송하시겠습니까?');
    calls[0]?.buttons.find((b) => b.text === '취소')?.onPress?.();
    await expect(answer).resolves.toBe(false);
  });

  it('바깥을 눌러 닫아도(Android) 보내지 않는다', async () => {
    const calls = capture();
    const answer = confirmAttachSend('video')(1);
    expect(calls[0]?.message).toBe('동영상 1개를 전송하시겠습니까?');
    calls[0]?.onDismiss?.();
    await expect(answer).resolves.toBe(false);
  });
});
