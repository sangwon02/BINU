/**
 * MediaPreviewOverlay — 뷰어 모듈 동적 로드 · 캐시 회귀.
 *
 * 2026-07-29 실기기/에뮬에서 미리보기를 **두 번째로 열면** 앱이 통째로 죽었다:
 * `TypeError: Cannot read property 'onClose' of undefined` (FATAL EXCEPTION).
 *
 * 원인은 `useState(cachedViewer)`. React 는 초기값이 함수면 그것을 lazy initializer 로
 * 보고 **즉시 호출**하므로, 캐시에 컴포넌트가 들어 있는 두 번째 마운트에서
 * `MediaPreviewViewer()` 가 props 없이 불려 `undefined` 를 구조분해했다. 첫 번째
 * 열기는 캐시가 비어(null) 멀쩡하다 — 그래서 재현 조건이 "두 번째부터" 였다.
 *
 * ⚠️ 로더를 props 로 주입한다. jest 는 `--experimental-vm-modules` 없이 동적 import 를
 * 아예 못 돌려(항상 reject) 실제 `import()` 로는 성공 경로에 도달할 수 없다 — 이
 * 컴포넌트에 테스트가 하나도 없던 이유이자, 위 크래시가 릴리스까지 나간 이유다.
 */

import { render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';

const seen: Record<string, unknown>[] = [];

function StubViewer(props: Record<string, unknown>) {
  seen.push(props);
  return <Text testID="stub-viewer">viewer</Text>;
}

const loadStub = () =>
  Promise.resolve({ MediaPreviewViewer: StubViewer as never }) as ReturnType<
    NonNullable<React.ComponentProps<typeof MediaPreviewOverlay>['loadViewer']>
  >;

import { MediaAlbumOverlay, MediaPreviewOverlay } from '@/features/media/media-preview-overlay';

function overlayProps() {
  return {
    onClose: jest.fn(),
    contentType: 'application/pdf',
    sizeBytes: 1024,
    localUri: 'file:///cache/a.pdf',
    state: 'ready' as const,
    error: null,
    onRetry: jest.fn(),
  };
}

describe('MediaPreviewOverlay', () => {
  it('첫 열기 — 뷰어를 불러와 props 를 그대로 넘긴다', async () => {
    const props = overlayProps();
    const { getByTestId } = await render(
      <MediaPreviewOverlay visible loadViewer={loadStub} {...props} />,
    );

    await waitFor(() => expect(getByTestId('stub-viewer')).toBeTruthy());
    expect(seen.at(-1)?.onClose).toBe(props.onClose);
    // 오버레이가 소비하는 값들은 뷰어로 새지 않아야 한다.
    expect(seen.at(-1)).not.toHaveProperty('visible');
    expect(seen.at(-1)).not.toHaveProperty('loadViewer');
  });

  it('두 번째 열기 — 캐시된 뷰어로 마운트해도 죽지 않는다 (lazy initializer 회귀)', async () => {
    // 앞 케이스가 모듈 캐시를 이미 채웠다. 여기서 새로 마운트하는 것이 곧 재현 조건 —
    // 고치기 전에는 이 render 가 "Cannot read property 'onClose' of undefined" 로 죽었다.
    const props = overlayProps();
    const { getByTestId } = await render(
      <MediaPreviewOverlay visible loadViewer={loadStub} {...props} />,
    );

    // 캐시가 있으므로 첫 프레임부터 뷰어가 있어야 한다(로더를 다시 기다리지 않는다).
    expect(getByTestId('stub-viewer')).toBeTruthy();
    expect(seen.at(-1)?.onClose).toBe(props.onClose);
  });

  it('visible=false 면 아무것도 렌더하지 않는다', async () => {
    const props = overlayProps();
    const { queryByTestId } = await render(
      <MediaPreviewOverlay visible={false} loadViewer={loadStub} {...props} />,
    );
    expect(queryByTestId('stub-viewer')).toBeNull();
  });
});

describe('MediaAlbumOverlay', () => {
  it('불러온 묶음 뷰어에 장 목록 · 시작 장을 그대로 넘긴다', async () => {
    const albumSeen: Record<string, unknown>[] = [];
    function StubAlbum(props: Record<string, unknown>) {
      albumSeen.push(props);
      return <Text testID="stub-album">album</Text>;
    }
    const onClose = jest.fn();
    const items = [{ body: {}, messageId: new Uint8Array(16) }];
    const { getByTestId } = await render(
      <MediaAlbumOverlay
        visible
        loadViewer={() => Promise.resolve({ MediaAlbumViewer: StubAlbum as never })}
        items={items as never}
        startIndex={0}
        onClose={onClose}
      />,
    );
    await waitFor(() => expect(getByTestId('stub-album')).toBeTruthy());
    expect(albumSeen.at(-1)).toMatchObject({ items, startIndex: 0, onClose });
    expect(albumSeen.at(-1)).not.toHaveProperty('visible');
  });
});
