import { act, renderHook } from '@testing-library/react-native';

import {
  useRoomPhotoViewer,
  type UseRoomPhotoViewerOptions,
} from '@/features/chats/use-room-photo-viewer';

const options = (over: Partial<UseRoomPhotoViewerOptions> = {}): UseRoomPhotoViewerOptions => ({
  ids: ['a', 'b', 'c', 'd', 'e'],
  hasOlder: true,
  loadOlder: jest.fn(),
  loadedCount: 5,
  ...over,
});

async function setup(initial: UseRoomPhotoViewerOptions) {
  return renderHook((props: UseRoomPhotoViewerOptions) => useRoomPhotoViewer(props), {
    initialProps: initial,
  });
}

it('방 목록에 있는 사진만 열고, 없으면 false 로 돌려준다', async () => {
  const { result } = await setup(options());
  await act(async () => {
    expect(result.current.tryOpen('zzz')).toBe(false);
  });
  expect(result.current.openId).toBeNull();
  await act(async () => {
    expect(result.current.tryOpen('d')).toBe(true);
  });
  expect(result.current.openId).toBe('d');
  expect(result.current.startIndex).toBe(3);
});

it('오래된 끝에 가까워지면 위 쪽을 읽고, 읽은 뒤에도 가까우면 이어 읽는다', async () => {
  const loadOlder = jest.fn();
  const initial = options({ loadOlder });
  const { result, rerender } = await setup(initial);
  await act(async () => {
    result.current.tryOpen('e');
    result.current.onIndexChange(4);
  });
  expect(loadOlder).not.toHaveBeenCalled();

  await act(async () => result.current.onIndexChange(2));
  expect(loadOlder).toHaveBeenCalledTimes(1);

  // 읽은 쪽에 사진이 없어 번호가 그대로여도 행이 늘었으니 다음 쪽을 부른다.
  await rerender({ ...initial, loadedCount: 35 });
  expect(loadOlder).toHaveBeenCalledTimes(2);

  await rerender({ ...initial, loadedCount: 60, hasOlder: false });
  expect(loadOlder).toHaveBeenCalledTimes(2);
});

it('닫혀 있으면 읽지 않고, 볼 사진이 다 사라지면 닫힌다', async () => {
  const loadOlder = jest.fn();
  const initial = options({ loadOlder });
  const { result, rerender } = await setup(initial);
  await act(async () => result.current.onIndexChange(0));
  expect(loadOlder).not.toHaveBeenCalled();

  await act(async () => {
    result.current.tryOpen('a');
  });
  await rerender({ ...initial, ids: [] });
  expect(result.current.openId).toBeNull();
});
