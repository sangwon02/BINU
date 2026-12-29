/**
 * 재생 중인 큰 동영상이 말풍선 재렌더로 다시 시작되지 않게 한다.
 *
 * 플레이어의 받기 · 복호 이펙트는 `refPayload` 객체에 묶여 있어서, 내용이 같아도 새 객체가
 * 오면 전송을 끊고 평문 임시 파일을 지운 뒤 처음부터 다시 한다. 호출부는 읽음 표시 · 새 메시지
 * 같은 재렌더마다 같은 메시지를 새 객체로 다시 파싱하므로, 뷰어가 객체를 붙들고 있어야 한다.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React, { useEffect } from 'react';
import { Text } from 'react-native';

import {
  LargeVideoBubble,
  LargeVideoViewerModal,
} from '@/features/chats/components/large-video-bubble';
import type { MediaRefPayload } from '@/features/media/media-envelope';

// 진짜 플레이어처럼 `[refPayload]` 이펙트를 돌려, 다시 시작한 횟수를 그대로 잰다.
const effectRuns: MediaRefPayload[] = [];

function FakePlayer({ refPayload }: { refPayload: MediaRefPayload }) {
  useEffect(() => {
    effectRuns.push(refPayload);
  }, [refPayload]);
  return <Text testID="fake-player">{refPayload.media_id}</Text>;
}

// jest 에서는 뷰어의 동적 import 가 항상 실패한다(--experimental-vm-modules 없음). 그래서
// 플레이어 상태(뷰어 트리에서 유일한 `useState(null)`)가 처음부터 채워진 채로 시작하게 한다.
// 이 전제가 깨지면 `fake-player` 를 못 찾아 바로 실패한다.
const realUseState = React.useState;

beforeEach(() => {
  effectRuns.length = 0;
  jest
    .spyOn(React, 'useState')
    .mockImplementation(((initial: unknown) =>
      initial === null ? [FakePlayer, jest.fn()] : realUseState(initial)) as typeof React.useState);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function makePayload(overrides: Partial<MediaRefPayload> = {}): MediaRefPayload {
  return {
    v: 2,
    kind: 'media_ref',
    media_id: 'media-a',
    file_key: 'key-a',
    name: '여행영상.mp4',
    mime: 'video/mp4',
    size: 200_000_000,
    chunk_size: 16_777_216,
    chunk_count: 12,
    ...overrides,
  } as MediaRefPayload;
}

const onClose = () => undefined;

describe('LargeVideoViewerModal · 플레이어에 넘기는 봉투', () => {
  async function openModal(payload: MediaRefPayload) {
    await render(<LargeVideoViewerModal payload={payload} onClose={onClose} />);
    expect(screen.getByTestId('fake-player')).toBeTruthy();
  }

  async function rerenderModal(payload: MediaRefPayload) {
    await screen.rerender(<LargeVideoViewerModal payload={payload} onClose={onClose} />);
  }

  it('내용이 같은 새 객체로 재렌더되면 처음 객체를 그대로 넘긴다', async () => {
    const first = makePayload();
    await openModal(first);

    await rerenderModal(makePayload());
    await rerenderModal(makePayload());

    expect(effectRuns).toHaveLength(1);
    expect(effectRuns[0]).toBe(first);
  });

  it('media_id 가 바뀌면 새 봉투로 넘어간다', async () => {
    await openModal(makePayload());

    const next = makePayload({ media_id: 'media-b' });
    await rerenderModal(next);

    expect(effectRuns).toHaveLength(2);
    expect(effectRuns[1]).toBe(next);
    expect(screen.getByText('media-b')).toBeTruthy();
  });

  it('file_key 가 바뀌면 새 봉투로 넘어간다', async () => {
    await openModal(makePayload());

    const next = makePayload({ file_key: 'key-b' });
    await rerenderModal(next);

    expect(effectRuns).toHaveLength(2);
    expect(effectRuns[1]).toBe(next);
  });

  it('바뀐 뒤에는 그 새 봉투를 붙들고 있는다', async () => {
    await openModal(makePayload());

    const next = makePayload({ media_id: 'media-b' });
    await rerenderModal(next);
    await rerenderModal(makePayload({ media_id: 'media-b' }));

    expect(effectRuns).toHaveLength(2);
    expect(effectRuns[1]).toBe(next);
  });
});

describe('LargeVideoBubble · 말풍선에서 연 뷰어', () => {
  it('열린 채 내용이 같은 새 객체가 오면 플레이어를 다시 시작하지 않는다', async () => {
    const first = makePayload();
    await render(<LargeVideoBubble payload={first} mine={false} />);
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(screen.getByTestId('fake-player')).toBeTruthy();

    await screen.rerender(<LargeVideoBubble payload={makePayload()} mine={false} />);

    expect(effectRuns).toHaveLength(1);
    expect(effectRuns[0]).toBe(first);
  });
});
