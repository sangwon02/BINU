import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Keyboard, PixelRatio, StyleSheet, Text, TextInput } from 'react-native';

import { ComposerBar } from '@/features/chats/components/composer-bar';

/**
 * 채팅방 푸터 — 2026-08 목업 `채팅 화면` 의 스펙 세 줄을 붙든다:
 *  - "입력 전: placeholder 표시, **전송 버튼은 비활성 상태**"
 *  - 구성: 첨부 · 입력창 · 타이머 · 전송
 *  - "메시지가 길어지면 입력창 높이 확장 및 내부 스크롤 적용 (**최대 5줄**)"
 *
 * 비활성이 **색만** 바뀌고 실제로는 눌리는 회귀를 특히 막는다 — 그러면 빈 메시지
 * 전송 시도가 계속 스레드로 내려간다.
 */

function props(over: Partial<React.ComponentProps<typeof ComposerBar>> = {}) {
  return {
    testIDPrefix: 'test',
    value: '',
    onChangeText: jest.fn(),
    onSend: jest.fn(),
    ...over,
  };
}

const barPad = (view: Awaited<ReturnType<typeof render>>) =>
  StyleSheet.flatten(view.getByTestId('test-bar').props.style).paddingVertical;
const inputHeight = (view: Awaited<ReturnType<typeof render>>, height: number) =>
  fireEvent(view.getByTestId('test-input'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 200, height } },
  });

describe('<ComposerBar />', () => {
  // jest 의 RN 은 글자 크기 배율이 2 다 — 실제 기본값 1 로 맞춘다.
  beforeEach(() => jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1));
  afterEach(() => jest.restoreAllMocks());

  it('장문을 보내 입력창이 비면 한 줄 높이로 돌아간다', async () => {
    const p = props({ value: '긴 글' });
    const view = await render(<ComposerBar {...p} />);
    const onePad = barPad(view);

    await inputHeight(view, 112);
    expect(barPad(view)).toBeGreaterThan(onePad);

    await view.rerender(<ComposerBar {...p} value="" />);
    expect(barPad(view)).toBe(onePad);
    // RN 은 글이 바뀐 레이아웃에서 이전 글로 높이를 재므로, 스타일을 바꿔 한 번 더 재게 한다.
    expect(StyleSheet.flatten(view.getByTestId('test-input').props.style).minHeight).toBe(1);

    // iOS 는 비우기 전 높이를 늦게 보낼 수 있다.
    await inputHeight(view, 112);
    expect(barPad(view)).toBe(onePad);

    await view.unmount();
  });

  it('입력 전에는 전송 버튼이 비활성이다 (색만이 아니라 실제로 잠긴다)', async () => {
    const p = props();
    const view = await render(<ComposerBar {...p} />);

    const send = view.getByTestId('test-send');
    expect(send.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(send);
    expect(p.onSend).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('공백만 친 것도 전송으로 치지 않는다', async () => {
    const p = props({ value: '   ' });
    const view = await render(<ComposerBar {...p} />);

    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('글자가 들어오면 눌린다', async () => {
    const p = props({ value: '안녕' });
    const view = await render(<ComposerBar {...p} />);

    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('전송 중에는 다시 눌리지 않는다', async () => {
    const p = props({ value: '안녕', sending: true });
    const view = await render(<ComposerBar {...p} />);

    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('입력창은 여러 줄이고 5줄에서 멈춰 안에서 스크롤한다', async () => {
    const view = await render(<ComposerBar {...props()} />);

    const input = view.getByTestId('test-input');
    expect(input.props.multiline).toBe(true);
    expect(input.props.scrollEnabled).toBe(true);
    // 한 줄 22 × 5줄 + 위아래 패딩 1×2 = 112. 그 위로는 늘지 않는다.
    expect(StyleSheet.flatten(input.props.style).maxHeight).toBe(112);

    await view.unmount();
  });

  it('두 줄이 되면 바 안쪽이 Figma 여러 줄 상태(14)로 넓어지고, 한 줄로 돌아오면 줄어든다', async () => {
    const view = await render(<ComposerBar {...props({ value: '두 줄' })} />);

    expect(barPad(view)).toBe(10);
    await inputHeight(view, 46);
    expect(barPad(view)).toBe(13);
    await inputHeight(view, 24);
    expect(barPad(view)).toBe(10);

    await view.unmount();
  });

  it('입력창 패딩은 줄 수와 상관없이 그대로다 — 재는 높이에 여백이 섞여 바가 안 내려오던 버그', async () => {
    const view = await render(<ComposerBar {...props({ value: '두 줄' })} />);
    const pad = () =>
      StyleSheet.flatten(view.getByTestId('test-input').props.style).paddingVertical;

    expect(pad()).toBe(1);
    await inputHeight(view, 46);
    expect(pad()).toBe(1);

    await view.unmount();
  });

  it('글자 크기를 키우면 한 줄을 두 줄로 잘못 읽지 않는다', async () => {
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(1.3);
    const view = await render(<ComposerBar {...props({ value: '한 줄' })} />);

    await inputHeight(view, 30.6);
    expect(barPad(view)).toBe(10);

    await view.unmount();
  });

  describe('입력창 높이 다시 재기', () => {
    const minHeight = (view: Awaited<ReturnType<typeof render>>) =>
      StyleSheet.flatten(view.getByTestId('test-input').props.style).minHeight;

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('글이 멈췄는데 입력창이 여러 줄 높이면 한 번 더 잰다', async () => {
      const p = props({ value: '글' });
      const view = await render(<ComposerBar {...p} />);
      await inputHeight(view, 46);
      await fireEvent.changeText(view.getByTestId('test-input'), '글자');
      await view.rerender(<ComposerBar {...p} value="글자" />);
      expect(minHeight(view)).toBeUndefined();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(minHeight(view)).toBe(1);

      await view.unmount();
    });

    it('한 줄이면 건드리지 않는다 — 한글 조합에 끼어들지 않는다', async () => {
      const p = props({ value: '글' });
      const view = await render(<ComposerBar {...p} />);
      await inputHeight(view, 24);
      const fontScale = jest.mocked(PixelRatio.getFontScale);
      await fireEvent.changeText(view.getByTestId('test-input'), '글자');
      await view.rerender(<ComposerBar {...p} value="글자" />);
      fontScale.mockClear();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(minHeight(view)).toBeUndefined();
      // 타이머 안에서 RN 을 읽지 않는다 — 화면을 안 지운 채 끝난 테스트에서 늦게 돌면 jest 가 통째로 죽는다.
      expect(fontScale).not.toHaveBeenCalled();

      await view.unmount();
    });
  });

  describe('글을 치면 옆 버튼이 접힌다', () => {
    const timer = <Text testID="test-timer">timer</Text>;
    const leading = <Text testID="test-leading">leading</Text>;
    const folded = (view: Awaited<ReturnType<typeof render>>, slot: string) =>
      view.getByTestId(`test-${slot}-slot`, { includeHiddenElements: true }).props.pointerEvents ===
      'none';
    const full = {
      timer,
      leading,
      onStickerPress: jest.fn(),
      onAttachPress: jest.fn(),
    };

    const keyboard: Record<string, () => void> = {};
    beforeEach(() => {
      jest.spyOn(Keyboard, 'addListener').mockImplementation(((
        event: string,
        listener: () => void,
      ) => {
        keyboard[event] = listener;
        return { remove: jest.fn() };
      }) as never);
    });
    const focus = async (view: Awaited<ReturnType<typeof render>>) => {
      await fireEvent(view.getByTestId('test-input'), 'focus');
      await act(async () => {
        keyboard.keyboardDidShow?.();
      });
    };

    it('글이 없으면 다 보이고, 치면 초대 · 이모티콘 · 타이머가 접히고 첨부 · 보내기는 남는다', async () => {
      const p = props(full);
      const view = await render(<ComposerBar {...p} />);
      await focus(view);
      expect(folded(view, 'leading')).toBe(false);
      expect(folded(view, 'sticker')).toBe(false);
      expect(folded(view, 'timer')).toBe(false);

      await view.rerender(<ComposerBar {...p} value="안" />);
      expect(folded(view, 'leading')).toBe(true);
      expect(folded(view, 'sticker')).toBe(true);
      expect(folded(view, 'timer')).toBe(true);
      expect(view.getByTestId('test-attach')).toBeTruthy();
      expect(view.getByTestId('test-send')).toBeTruthy();

      await view.rerender(<ComposerBar {...p} value="" />);
      expect(folded(view, 'sticker')).toBe(false);

      await view.unmount();
    });

    it('키보드를 내리면 다시 펼쳐져 다 쓴 글에 타이머를 고를 수 있다', async () => {
      const view = await render(<ComposerBar {...props({ ...full, value: '안' })} />);
      await focus(view);
      expect(folded(view, 'timer')).toBe(true);

      await fireEvent(view.getByTestId('test-input'), 'blur');
      expect(folded(view, 'timer')).toBe(false);

      await view.unmount();
    });

    it('안드로이드 뒤로 가기처럼 포커스는 남고 키보드만 내려가도 펼쳐진다', async () => {
      const view = await render(<ComposerBar {...props({ ...full, value: '안' })} />);
      await focus(view);
      expect(folded(view, 'timer')).toBe(true);

      await act(async () => {
        keyboard.keyboardDidHide?.();
      });
      expect(folded(view, 'timer')).toBe(false);

      await act(async () => {
        keyboard.keyboardDidShow?.();
      });
      expect(folded(view, 'timer')).toBe(true);

      await view.unmount();
    });

    it('외장 키보드처럼 화면 키보드가 없으면 포커스가 있어도 접지 않는다', async () => {
      const view = await render(<ComposerBar {...props({ ...full, value: '안' })} />);
      await fireEvent(view.getByTestId('test-input'), 'focus');
      expect(folded(view, 'timer')).toBe(false);

      await view.unmount();
    });

    it('입력창을 누른 곳에 포커스를 알린다', async () => {
      const onInputFocus = jest.fn();
      const view = await render(<ComposerBar {...props({ ...full, onInputFocus })} />);
      await focus(view);
      expect(onInputFocus).toHaveBeenCalledTimes(1);

      await view.unmount();
    });

    it('켜 둔 타이머는 접지 않는다', async () => {
      const view = await render(
        <ComposerBar {...props({ ...full, value: '안', timerActive: true })} />,
      );
      await focus(view);
      expect(folded(view, 'timer')).toBe(false);
      expect(folded(view, 'sticker')).toBe(true);

      await view.unmount();
    });

    it('이모티콘 판이 열려 있으면 닫을 버튼을 접지 않는다', async () => {
      const view = await render(
        <ComposerBar {...props({ ...full, value: '안', stickerOpen: true })} />,
      );
      await focus(view);
      expect(folded(view, 'sticker')).toBe(false);

      await view.unmount();
    });
  });

  it('목업 placeholder 를 쓴다', async () => {
    const view = await render(<ComposerBar {...props()} />);

    expect(view.getByPlaceholderText('Send Message...')).toBeTruthy();

    await view.unmount();
  });

  it('첨부·타이머는 넘긴 방에만 그린다', async () => {
    const bare = await render(<ComposerBar {...props()} />);
    expect(bare.queryByTestId('test-attach')).toBeNull();
    await bare.unmount();

    const full = await render(
      <ComposerBar
        {...props({ onAttachPress: jest.fn() })}
        timer={<Text testID="test-timer">timer</Text>}
      />,
    );
    expect(full.getByTestId('test-attach')).toBeTruthy();
    expect(full.getByTestId('test-timer')).toBeTruthy();
    await full.unmount();
  });

  it('막힌 방은 입력칸 대신 이유를 말한다', async () => {
    const view = await render(
      <ComposerBar {...props({ disabled: true, disabledLabel: '방장만 보낼 수 있어요.' })} />,
    );

    expect(view.getByTestId('test-disabled')).toBeTruthy();
    expect(view.getByText('방장만 보낼 수 있어요.')).toBeTruthy();
    expect(view.queryByTestId('test-input')).toBeNull();

    await view.unmount();
  });

  // 2026-09-29 목업 "Swipe → Reply 영역 노출 + 입력창 Focus".
  it('답장 대상(focusKey)이 생기면 입력창에 포커스를 준다', async () => {
    const focus = jest.spyOn(TextInput.prototype, 'focus');
    const p = props();
    const view = await render(<ComposerBar {...p} focusKey={null} />);
    expect(focus).not.toHaveBeenCalled();

    await view.rerender(<ComposerBar {...p} focusKey="m_1" />);
    expect(focus).toHaveBeenCalledTimes(1);

    // 다른 메시지로 바꿔 잡아도 다시 준다.
    await view.rerender(<ComposerBar {...p} focusKey="m_2" />);
    expect(focus).toHaveBeenCalledTimes(2);

    focus.mockRestore();
    await view.unmount();
  });
});
