/**
 * 일반방 사진 묶음 뷰어 — 옆으로 밀어 넘겨 본다(버튼 없음).
 *
 * 손가락을 왼쪽으로 밀면 다음 장, 오른쪽으로 밀면 이전 장. 첫 장 앞 · 마지막 장 뒤로는
 * 넘어가지 않는다. 파일은 지금 장과 양옆 장만 받는다.
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { MediaAlbumViewer } from '@/features/media/media-preview-viewer';

jest.mock('expo-video', () => ({ useVideoPlayer: jest.fn(), VideoView: () => null }));
jest.mock('react-native-pdf', () => () => null);
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: jest.fn(),
  EncodingType: {},
}));
const mockSaveToGallery = jest.fn(async (_uri: string) => true);
jest.mock('@/features/media/normal-media-transfer', () => ({
  saveFileUriToGallery: (uri: string) => mockSaveToGallery(uri),
}));
jest.mock('@/features/media/media-share', () => ({ shareMediaFileUri: jest.fn(async () => true) }));

// 장마다 다운로드 상태를 고를 수 있게 — messageId 첫 바이트가 장 번호다.
const mockDownload = jest.fn();
const mockReady = new Set<number>();
jest.mock('@/features/chats/use-normal-media-download', () => ({
  useNormalMediaDownload: (_body: unknown, messageId: Uint8Array) => {
    const n = messageId[0] as number;
    const ready = mockReady.has(n);
    return {
      state: ready ? 'ready' : 'idle',
      localUri: ready ? `file:///photo-${n}.jpg` : null,
      error: null,
      download: () => mockDownload(n),
      cancelled: false,
      progressKey: null,
    };
  },
}));

const items = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    body: {
      contentType: 'image/jpeg',
      originalSize: 1024,
      attachmentId: `att-${n}`,
      digest: new Uint8Array(32),
      mediaKey: new Uint8Array(32),
      mediaNonce: new Uint8Array(12),
    },
    messageId: new Uint8Array(16).fill(n),
  }));

/** 손가락을 dx 만큼 옆으로 끌었다 뗀다(음수 = 왼쪽). */
function drag(dx: number) {
  fireGestureHandler(getByGestureTestId('media-album-pager'), [
    { state: State.BEGAN, translationX: 0 },
    { state: State.ACTIVE, translationX: dx / 2 },
    { translationX: dx },
    { state: State.END, translationX: dx },
  ]);
}

beforeEach(() => {
  mockDownload.mockReset();
  mockSaveToGallery.mockClear();
  mockReady.clear();
});

it('opens at the tapped photo and swipes left/right between photos', async () => {
  const onIndex = jest.fn();
  const screen = await render(
    <MediaAlbumViewer
      items={items(3)}
      startIndex={1}
      onClose={jest.fn()}
      onIndexChange={onIndex}
    />,
  );
  // 상단에는 몇 번째 장인지 적지 않는다.
  expect(screen.getByTestId('media-album-title').props.children).toBe('Photo');
  expect(onIndex).toHaveBeenLastCalledWith(1);
  expect(screen.getAllByTestId('media-album-page')).toHaveLength(3);

  await act(async () => drag(-300)); // 왼쪽으로 밀기 → 다음 장
  expect(onIndex).toHaveBeenLastCalledWith(2);

  await act(async () => drag(-300)); // 마지막 장 — 더 넘어가지 않는다
  expect(onIndex).toHaveBeenLastCalledWith(2);

  await act(async () => drag(300)); // 오른쪽으로 밀기 → 이전 장
  expect(onIndex).toHaveBeenLastCalledWith(1);

  await act(async () => drag(-40)); // 살짝 밀다 놓으면 제자리
  expect(onIndex).toHaveBeenLastCalledWith(1);
});

it('downloads only the current photo and its neighbours', async () => {
  await render(<MediaAlbumViewer items={items(5)} startIndex={0} onClose={jest.fn()} />);
  expect([...new Set(mockDownload.mock.calls.map((call) => call[0]))].sort()).toEqual([0, 1]);
});

it('saves the photo currently on screen', async () => {
  mockReady.add(0).add(1);
  const screen = await render(
    <MediaAlbumViewer items={items(2)} startIndex={0} allowSave onClose={jest.fn()} />,
  );
  await act(async () => drag(-300));
  await act(async () => {
    fireEvent.press(screen.getByTestId('media-album-save'));
  });
  expect(mockSaveToGallery).toHaveBeenCalledWith('file:///photo-1.jpg');
});

it('has no save button when the room blocks downloads', async () => {
  const screen = await render(
    <MediaAlbumViewer items={items(2)} startIndex={0} onClose={jest.fn()} />,
  );
  expect(screen.queryByTestId('media-album-save')).toBeNull();
});

it('동영상 장에는 저장 버튼이 없다 — 보기만 한다 (2026-10-21)', async () => {
  mockReady.add(0);
  const videoItems = items(2).map((item, n) =>
    n === 0 ? { ...item, body: { ...item.body, contentType: 'video/mp4' } } : item,
  );
  const screen = await render(
    <MediaAlbumViewer items={videoItems} startIndex={0} allowSave onClose={jest.fn()} />,
  );
  expect(screen.queryByTestId('media-album-save')).toBeNull();
});

describe('방 전체 사진 넘기기', () => {
  const tail = (from: number) => items(8).slice(from);

  it('보는 동안 앞에 옛 사진이 붙어도 보던 장에 머문다', async () => {
    const onIndex = jest.fn();
    const screen = await render(
      <MediaAlbumViewer
        items={tail(3)}
        startIndex={0}
        onClose={jest.fn()}
        onIndexChange={onIndex}
      />,
    );
    expect(onIndex).toHaveBeenLastCalledWith(0);

    await screen.rerender(
      <MediaAlbumViewer
        items={items(8)}
        startIndex={0}
        onClose={jest.fn()}
        onIndexChange={onIndex}
      />,
    );
    expect(onIndex).toHaveBeenLastCalledWith(3);
    expect(onIndex).toHaveBeenLastCalledWith(3);

    await act(async () => drag(300)); // 오른쪽으로 밀기 → 전에 보낸 사진
    expect(onIndex).toHaveBeenLastCalledWith(2);
  });

  it('보던 장이 사라지면 그 자리의 장으로 옮긴다', async () => {
    const all = items(4);
    const onIndex = jest.fn();
    const screen = await render(
      <MediaAlbumViewer items={all} startIndex={2} onClose={jest.fn()} onIndexChange={onIndex} />,
    );
    await screen.rerender(
      <MediaAlbumViewer
        items={all.filter((_, n) => n !== 2)}
        startIndex={2}
        onClose={jest.fn()}
        onIndexChange={onIndex}
      />,
    );
    expect(onIndex).toHaveBeenLastCalledWith(2);
  });

  it('지금 장 양옆 두 장까지만 그린다', async () => {
    const screen = await render(
      <MediaAlbumViewer items={items(30)} startIndex={15} onClose={jest.fn()} />,
    );
    expect(screen.getAllByTestId('media-album-page')).toHaveLength(5);
  });
});

it('상단에는 지금 장을 보낸 사람을 적고, 넘기면 그 장의 사람으로 바뀐다', async () => {
  const named = items(2).map((item, n) => ({ ...item, senderName: n === 0 ? 'alice' : 'bob' }));
  const screen = await render(
    <MediaAlbumViewer items={named} startIndex={0} onClose={jest.fn()} />,
  );
  expect(screen.getByTestId('media-album-title').props.children).toBe('alice');
  await act(async () => drag(-300));
  expect(screen.getByTestId('media-album-title').props.children).toBe('bob');
});
