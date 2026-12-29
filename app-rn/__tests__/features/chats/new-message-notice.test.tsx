import { act, renderHook } from '@testing-library/react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

import { newMessagePreview } from '@/features/chats/components/new-message-notice';
import { useNewMessageNotice } from '@/features/chats/use-new-message-notice';

interface Row {
  messageId: string;
  senderId: string;
  timestamp: number;
}

const scrollEvent = (y: number) =>
  ({ nativeEvent: { contentOffset: { y } } }) as NativeSyntheticEvent<NativeScrollEvent>;

const row = (messageId: string, senderId: string, timestamp: number): Row => ({
  messageId,
  senderId,
  timestamp,
});

async function setup(initial: Row | undefined) {
  const scrollToOffset = jest.fn();
  const listRef = { current: { scrollToOffset } };
  const view = await renderHook(
    ({ newest }: { newest: Row | undefined }) => useNewMessageNotice(listRef, newest, 'Me'),
    { initialProps: { newest: initial } },
  );
  await act(async () => {});
  return { scrollToOffset, view };
}

describe('useNewMessageNotice', () => {
  it('시각이 같은 메시지가 이어 와도 알림이 사라지지 않는다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'peer', 20) });
    const same = row('c', 'peer2', 20);
    await view.rerender({ newest: same });
    expect(view.result.current.message).toBe(same);
  });

  it('맨 아래로 내려간 뒤에는 끝 이벤트 없이도 다음 메시지를 알리지 않는다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'peer', 20) });
    await act(async () => view.result.current.goToLatest());
    await view.rerender({ newest: row('c', 'peer', 30) });
    expect(view.result.current.message).toBeNull();
  });

  it('위에서 읽는 중 상대 메시지가 오면 알리고, 읽던 자리는 그대로 둔다', async () => {
    const { scrollToOffset, view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    const incoming = row('b', 'peer', 20);
    await view.rerender({ newest: incoming });
    expect(view.result.current.message).toBe(incoming);
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('맨 아래를 보고 있으면 알리지 않는다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await view.rerender({ newest: row('b', 'peer', 20) });
    expect(view.result.current.message).toBeNull();
  });

  it('내가 보낸 메시지는 알리지 않는다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'me', 20) });
    expect(view.result.current.message).toBeNull();
  });

  it('알림을 누르면 맨 아래로 내려가고 알림이 사라진다', async () => {
    const { scrollToOffset, view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'peer', 20) });
    await act(async () => view.result.current.goToLatest());
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    expect(view.result.current.message).toBeNull();
  });

  it('직접 맨 아래 근처까지 내려가면 알림이 사라진다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'peer', 20) });
    await act(async () => view.result.current.onScroll(scrollEvent(40)));
    expect(view.result.current.message).toBeNull();
  });

  it('알리던 메시지가 지워지면 알림도 사라지고 옛 메시지를 새 메시지로 치지 않는다', async () => {
    const { view } = await setup(row('a', 'peer', 10));
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('b', 'peer', 20) });
    await view.rerender({ newest: row('a', 'peer', 10) });
    expect(view.result.current.message).toBeNull();
  });

  it('방에 들어와 목록이 차는 것은 도착이 아니다', async () => {
    const { view } = await setup(undefined);
    await act(async () => view.result.current.onScroll(scrollEvent(500)));
    await view.rerender({ newest: row('a', 'peer', 10) });
    expect(view.result.current.message).toBeNull();
  });
});

describe('newMessagePreview', () => {
  it('보여도 되는 글은 한 줄로 준다', () => {
    expect(newMessagePreview('안녕', false)).toBe('안녕');
  });

  it('가리는 방에서는 글을 내주지 않는다', () => {
    expect(newMessagePreview('비밀 내용', true)).toBe('');
  });

  it('글이 없으면 비운다', () => {
    expect(newMessagePreview(null, false)).toBe('');
  });
});
