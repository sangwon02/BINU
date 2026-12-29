import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';

import { ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { JUMP_FLASH_MS, useMessageJump } from '@/features/chats/use-message-jump';

jest.mock('@/features/chats/my-bubble-color', () => ({
  useMyBubbleColors: () => ({ background: '#000', headline: '#fff', body: '#fff' }),
}));

const messages = [{ messageId: 'm3' }, { messageId: 'm2' }, { messageId: 'm1' }];

describe('useMessageJump', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('원본으로 — index · 강조를 주고, 잠시 뒤 강조가 풀린다', async () => {
    const { result } = await renderHook(() => useMessageJump(messages));
    let ok = false;
    await act(async () => {
      ok = result.current.jumpTo('m1');
    });
    expect(ok).toBe(true);
    expect(result.current.targetIndex).toBe(2);
    expect(result.current.flashId).toBe('m1');
    await act(async () => {
      jest.advanceTimersByTime(JUMP_FLASH_MS + 10);
    });
    expect(result.current.flashId).toBeNull();
    expect(result.current.targetIndex).toBeNull();
  });

  it('같은 메시지를 다시 누르면 다시 스크롤한다(nonce 증가)', async () => {
    const { result } = await renderHook(() => useMessageJump(messages));
    await act(async () => {
      result.current.jumpTo('m2');
    });
    const first = result.current.nonce;
    await act(async () => {
      result.current.jumpTo('m2');
    });
    expect(result.current.nonce).toBe(first + 1);
  });

  it('불러온 목록에 없으면 false', async () => {
    const { result } = await renderHook(() => useMessageJump(messages));
    let ok = true;
    await act(async () => {
      ok = result.current.jumpTo('gone');
    });
    expect(ok).toBe(false);
    expect(result.current.targetIndex).toBeNull();
  });
});

describe('ReplyQuoteBlock · 누르면 원본으로', () => {
  const quote = { messageId: 'm1', senderId: 'minji', snippet: '내일 봐' };

  it('onPress 를 주면 원본 id 로 부른다', async () => {
    const onPress = jest.fn();
    await render(
      <ReplyQuoteBlock quote={quote} mine={false} authorLabel="민지" onPress={onPress} />,
    );
    await fireEvent.press(screen.getByTestId('reply-quote-block'));
    expect(onPress).toHaveBeenCalledWith('m1');
  });

  it('길게 누르면 말풍선 메뉴(onLongPress)로 넘긴다', async () => {
    const onLongPress = jest.fn();
    await render(
      <ReplyQuoteBlock
        quote={quote}
        mine={false}
        authorLabel="민지"
        onPress={jest.fn()}
        onLongPress={onLongPress}
      />,
    );
    await fireEvent(screen.getByTestId('reply-quote-block'), 'longPress');
    expect(onLongPress).toHaveBeenCalled();
  });
});
