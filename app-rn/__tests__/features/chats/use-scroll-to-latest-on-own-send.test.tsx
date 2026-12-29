import { act, renderHook } from '@testing-library/react-native';

import { useScrollToLatestOnOwnSend } from '@/features/chats/use-scroll-to-latest-on-own-send';

type Newest = { senderId: string; timestamp: number } | undefined;

async function setup(initial: Newest) {
  const scrollToOffset = jest.fn();
  const listRef = { current: { scrollToOffset } };
  const view = await renderHook(
    ({ newest }: { newest: Newest }) => useScrollToLatestOnOwnSend(listRef, newest, 'Me'),
    { initialProps: { newest: initial } },
  );
  await act(async () => {});
  return { scrollToOffset, view };
}

describe('useScrollToLatestOnOwnSend', () => {
  it('내가 보낸 새 메시지가 맨 끝에 오면 맨 아래로 내려간다', async () => {
    const { scrollToOffset, view } = await setup({ senderId: 'peer', timestamp: 10 });
    await view.rerender({ newest: { senderId: 'me', timestamp: 20 } });
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
  });

  it('상대가 보낸 메시지에는 읽던 자리를 지킨다', async () => {
    const { scrollToOffset, view } = await setup({ senderId: 'me', timestamp: 10 });
    await view.rerender({ newest: { senderId: 'peer', timestamp: 20 } });
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('방에 들어와 목록이 차는 것은 보내기가 아니다', async () => {
    const { scrollToOffset, view } = await setup(undefined);
    await view.rerender({ newest: { senderId: 'me', timestamp: 20 } });
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it('맨 끝 메시지가 지워져 내 옛 메시지가 드러나도 움직이지 않는다', async () => {
    const { scrollToOffset, view } = await setup({ senderId: 'peer', timestamp: 20 });
    await view.rerender({ newest: { senderId: 'me', timestamp: 10 } });
    expect(scrollToOffset).not.toHaveBeenCalled();
  });
});
