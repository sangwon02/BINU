import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { SendingVideoBubble } from '@/features/chats/components/large-video-bubble';
import { INLINE_MEDIA_MAX_BYTES } from '@/crypto/normal/media/media';

const MIB = 1024 * 1024;
const progress = { phase: 'uploading' as const, ratio: 0.4 };

async function tileOf(size: number, inlineMaxBytes?: number) {
  const view = await render(
    <SendingVideoBubble
      progress={progress}
      name="clip.mp4"
      size={size}
      {...(inlineMaxBytes !== undefined && { inlineMaxBytes })}
    />,
  );
  return StyleSheet.flatten(view.getByTestId('video-skeleton-tile').props.style);
}

describe('보내는 중 카드 — 다 보낸 뒤의 말풍선과 같은 크기', () => {
  it('일반 방의 작은 영상은 정사각 카드다', async () => {
    const tile = await tileOf(MIB);
    expect(tile.height).toBe(tile.width);
  });

  it('일반 방에서 8MiB 를 넘으면 큰 영상 타일이다', async () => {
    const tile = await tileOf(20 * MIB);
    expect(tile.height).not.toBe(tile.width);
  });

  it('비밀 1:1 은 48MiB 까지 한 덩어리로 보내므로 정사각 카드다', async () => {
    const tile = await tileOf(20 * MIB, INLINE_MEDIA_MAX_BYTES);
    expect(tile.height).toBe(tile.width);
  });
});
