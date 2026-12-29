/**
 * 스레드 단위 큰 동영상 뷰어.
 *
 * 묶음에 새 항목이 오면 대표 행이 바뀌어 줄이 다시 마운트된다. 뷰어 상태가 줄 안에 있으면 보던 영상이
 * 닫히므로, 스레드(`LargeVideoViewerHost`)가 쥔다. 대신 메시지가 잠기거나 지워지면 예전처럼 닫혀야 한다.
 */

jest.mock('@/features/chats/components/normal-media-message-bubble', () => ({
  NormalMediaMessageBubble: () => null,
}));

jest.mock('@/features/media/media-preview-overlay', () => ({
  MediaAlbumOverlay: () => null,
}));

import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { memo, useRef, type ReactNode } from 'react';
import { Text } from 'react-native';

import { LargeVideoBubble } from '@/features/chats/components/large-video-bubble';
import { useOpenLargeVideo } from '@/features/chats/components/large-video-viewer-context';
import {
  canShowLargeVideo,
  LargeVideoViewerHost,
} from '@/features/chats/components/large-video-viewer-host';
import { MediaAlbumGrid } from '@/features/chats/components/media-album-grid';
import { useLanguageStore } from '@/features/i18n/language-store';
import { encodeMediaRefPayload, type MediaRefPayload } from '@/features/media/media-envelope';
import { SecretBundleBubble } from '@/features/module/option-b/components/secret-bundle-bubble';

function hexId(n: number): string {
  return n.toString(16).padStart(32, '0');
}

function largeBody(n: number, name: string): string {
  return encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name,
    size: 300_000_000,
    mediaId: `media${n}`,
    fileKey: new Uint8Array(32).fill(1),
    chunkSize: 1024,
    chunkCount: 3,
  });
}

function large(n: number, name: string) {
  return { messageId: hexId(n), senderId: 'alice', bodyText: largeBody(n, name) };
}

const payload: MediaRefPayload = JSON.parse(largeBody(1, 'trip.mp4'));

const showAlways = () => true;

function host(canShow: (messageId: string) => boolean, children: ReactNode) {
  return <LargeVideoViewerHost canShow={canShow}>{children}</LargeVideoViewerHost>;
}

function bubble(key = 'row-a') {
  return <LargeVideoBubble key={key} messageId="m1" payload={payload} mine={false} />;
}

const viewer = () => screen.queryByTestId('large-video-viewer');

beforeEach(() => {
  useLanguageStore.setState({ language: 'ko' });
  // jest 에서는 뷰어의 동적 import 가 늘 실패해 경고가 찍힌다(이 테스트의 관심사가 아니다).
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  cleanup();
});

describe('LargeVideoViewerHost', () => {
  it('호스트로 열면 뷰어가 뜨고 [닫기] 로 닫힌다', async () => {
    await render(host(showAlways, bubble()));
    expect(viewer()).toBeNull();

    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();

    await fireEvent.press(screen.getByTestId('large-video-close'));
    expect(viewer()).toBeNull();
  });

  it('줄이 다시 마운트되거나 사라져도 뷰어는 그대로다', async () => {
    await render(host(showAlways, bubble('row-a')));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));

    // 묶음의 대표 행이 바뀌면 key 가 바뀌어 다시 마운트된다.
    await screen.rerender(host(showAlways, bubble('row-b')));
    expect(viewer()).toBeTruthy();

    // 묶음 안으로 접혀 줄 자체가 사라져도(또는 스크롤로 밀려나도) 마찬가지다.
    await screen.rerender(host(showAlways, null));
    expect(viewer()).toBeTruthy();
    expect(screen.getAllByTestId('large-video-viewer')).toHaveLength(1);
  });

  it('canShow 가 false 가 되면 닫히고, 메시지가 돌아와도 저절로 열리지 않는다', async () => {
    await render(host(showAlways, bubble()));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();

    await screen.rerender(host(() => false, bubble()));
    expect(viewer()).toBeNull();

    await screen.rerender(host(showAlways, bubble()));
    expect(viewer()).toBeNull();

    // 사용자가 다시 누르면 열린다.
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();
  });

  it('canShow 가 다른 메시지를 막아도 보던 영상은 닫히지 않는다', async () => {
    await render(host((id) => id === 'm1', bubble()));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    await screen.rerender(host((id) => id === 'm1', bubble('row-b')));
    expect(viewer()).toBeTruthy();
  });

  it('여는 함수는 뷰어가 열려도 그대로라 메모된 줄이 다시 그려지지 않는다', async () => {
    const seen: unknown[] = [];
    let renders = 0;
    const Row = memo(function Row() {
      seen.push(useOpenLargeVideo());
      renders += 1;
      return <Text>row</Text>;
    });
    // 스레드가 다시 그려져도 `children` 이 같은 요소인 경우(호스트 상태만 바뀐 경우)를 본다.
    function Thread() {
      const children = useRef(
        <>
          <Row />
          <LargeVideoBubble messageId="m1" payload={payload} mine={false} />
        </>,
      );
      return host(showAlways, children.current);
    }
    await render(<Thread />);
    const before = renders;

    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();
    expect(renders).toBe(before);
    expect(seen.every((fn) => fn === seen[0])).toBe(true);
    expect(seen[0]).toEqual(expect.any(Function));
  });
});

describe('호스트가 없거나 messageId 가 없으면 자기 모달로 연다', () => {
  it('호스트 없이도 열리고 닫힌다', async () => {
    await render(bubble());
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();

    await fireEvent.press(screen.getByTestId('large-video-close'));
    expect(viewer()).toBeNull();
  });

  it('호스트가 없으면 줄과 함께 사라진다 — 고치기 전 동작이다', async () => {
    await render(bubble('row-a'));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();

    await screen.rerender(bubble('row-b'));
    expect(viewer()).toBeNull();
  });

  it('호스트 안이어도 messageId 를 안 넘긴 말풍선은 자기 모달을 쓴다', async () => {
    await render(host(() => false, <LargeVideoBubble payload={payload} mine={false} />));
    await fireEvent.press(screen.getByTestId('large-video-bubble'));
    expect(viewer()).toBeTruthy();
  });
});

describe('묶음 칸 · 줄도 호스트로 연다', () => {
  it('일반방 그리드의 큰 동영상 칸 — 묶음이 다시 잘려도 뷰어가 남는다', async () => {
    const [first, second, third] = [large(1, 'a.mp4'), large(2, 'b.mp4'), large(3, 'c.mp4')];
    await render(host(showAlways, <MediaAlbumGrid members={[first, second, third]} />));
    await fireEvent.press(screen.getByTestId(`media-album-large-video-${hexId(2)}`));
    expect(screen.getAllByTestId('large-video-viewer')).toHaveLength(1);

    // 다른 칸이 지워져 줄이 다시 잘려도.
    await screen.rerender(host(showAlways, <MediaAlbumGrid members={[second, third]} />));
    expect(viewer()).toBeTruthy();

    // 한 장만 남아 묶음이 풀려 그리드가 사라져도.
    await screen.rerender(host(showAlways, null));
    expect(viewer()).toBeTruthy();
  });

  it('비밀방 묶음의 큰 동영상 줄 — 말풍선이 사라져도 뷰어가 남는다', async () => {
    const bundle = (
      <SecretBundleBubble
        members={[large(1, 'a.mp4'), large(2, 'b.mp4')]}
        onOpenMedia={jest.fn()}
        textStyle={{}}
        metaColor="#999"
      />
    );
    await render(host(showAlways, bundle));
    await fireEvent.press(screen.getByTestId(`secret-bundle-row-${hexId(2)}`));
    expect(screen.getAllByTestId('large-video-viewer')).toHaveLength(1);

    await screen.rerender(host(showAlways, null));
    expect(viewer()).toBeTruthy();
  });
});

describe('canShowLargeVideo', () => {
  const ROOM_OFF = { enabled: false, revealedIds: {}, membersOf: new Map() };
  const message = (messageId: string) => ({ messageId });

  it('목록에 있고 읽을 수 있으면 보여 준다 — 접혀서 행에서 빠진 묶음 장도 전체 목록에 있으면 있는 것이다', () => {
    expect(canShowLargeVideo('a', [message('a'), message('b')], ROOM_OFF)).toBe(true);
  });

  it('없어졌거나 잠겼거나 깨진 메시지는 보여 주지 않는다', () => {
    expect(canShowLargeVideo('a', [message('b')], ROOM_OFF)).toBe(false);
    expect(canShowLargeVideo('a', [{ messageId: 'a', lockedByAuthorId: 'bob' }], ROOM_OFF)).toBe(
      false,
    );
    expect(canShowLargeVideo('a', [{ messageId: 'a', sealedBroken: true }], ROOM_OFF)).toBe(false);
  });

  describe('눌러서 보기', () => {
    const on = (
      revealedIds: Record<string, true>,
      membersOf: ReadonlyMap<string, { messageId: string }[]> = new Map(),
    ) => ({ enabled: true, revealedIds, membersOf });

    it('연 메시지만 보여 준다 — 다시 가려지면 닫힌다', () => {
      expect(canShowLargeVideo('a', [message('a')], on({ a: true }))).toBe(true);
      expect(canShowLargeVideo('a', [message('a')], on({}))).toBe(false);
    });

    it('묶음은 대표 행 id 로 열어도 다른 장이 열린 것으로 본다', () => {
      const members = new Map([['b', [message('a'), message('b')]]]);
      expect(canShowLargeVideo('a', [message('a'), message('b')], on({ b: true }, members))).toBe(
        true,
      );
      expect(canShowLargeVideo('a', [message('a'), message('b')], on({}, members))).toBe(false);
    });

    it('새 항목이 와 대표 행이 바뀌어도 연 장이 묶음에 남아 있으면 그대로다', () => {
      const members = new Map([['c', [message('a'), message('b'), message('c')]]]);
      const all = [message('a'), message('b'), message('c')];
      expect(canShowLargeVideo('a', all, on({ b: true }, members))).toBe(true);
    });
  });
});
