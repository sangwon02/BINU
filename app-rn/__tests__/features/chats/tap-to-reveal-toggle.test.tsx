/**
 * '눌러서 보기' — 연 말풍선을 한 번 더 누르면 다시 가려진다.
 *
 * 예전에는 연 것이 쌓이기만 해서, 급히 가리려면 방을 나갔다 오는 수밖에 없었다.
 * 일반 방 둘에만 있는 "빈 곳 탭" 은 방 전체를 되돌리는 것이라 한 통만 도로 가릴
 * 수단이 아니다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */

import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { TapToReveal } from '@/features/chats/components/tap-to-reveal';
import { useTapToReveal } from '@/features/chats/use-tap-to-reveal';

describe('TapToReveal', () => {
  it('가려진 상태에서 누르면 열린다', async () => {
    const onReveal = jest.fn();
    const view = await render(
      <TapToReveal hidden onReveal={onReveal} mine={false}>
        <Text>비밀 내용</Text>
      </TapToReveal>,
    );

    fireEvent.press(view.getByTestId('tap-to-reveal'));
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it('열린 상태에서 누르면 다시 가려진다', async () => {
    const onHide = jest.fn();
    const view = await render(
      <TapToReveal hidden={false} onReveal={() => {}} onHide={onHide} mine={false}>
        <Text>비밀 내용</Text>
      </TapToReveal>,
    );

    // 내용은 보이고, 그 위에 다시 숨기기 래퍼가 있다.
    expect(view.getByText('비밀 내용')).toBeTruthy();
    fireEvent.press(view.getByTestId('tap-to-hide'));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('꽉 찬 말풍선(사진)은 모서리 버튼으로 다시 가린다', async () => {
    const onHide = jest.fn();
    const onOpen = jest.fn();
    const view = await render(
      <TapToReveal hidden={false} onReveal={() => {}} onHide={onHide} cornerHide mine={false}>
        <Pressable onPress={onOpen} testID="photo">
          <Text>사진</Text>
        </Pressable>
      </TapToReveal>,
    );

    // 사진을 누르면 뷰어가 열리고 가려지지 않는다.
    await fireEvent.press(view.getByTestId('photo'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onHide).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('tap-to-hide-corner'));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('연 말풍선을 길게 누르면 메뉴가 뜨고 가려지지 않는다', async () => {
    const onHide = jest.fn();
    const onLongPress = jest.fn();
    const view = await render(
      <TapToReveal
        hidden={false}
        onReveal={() => {}}
        onHide={onHide}
        onLongPressRevealed={onLongPress}
        mine={false}
      >
        <Text>연 글</Text>
      </TapToReveal>,
    );

    await fireEvent(view.getByTestId('tap-to-hide'), 'longPress');
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onHide).not.toHaveBeenCalled();
  });

  it('가려진 말풍선은 길게 눌러도 메뉴가 뜨지 않는다', async () => {
    const onLongPress = jest.fn();
    const view = await render(
      <TapToReveal hidden onReveal={() => {}} onLongPressRevealed={onLongPress} mine={false}>
        <Text>가린 글</Text>
      </TapToReveal>,
    );

    await fireEvent(view.getByTestId('tap-to-reveal'), 'longPress');
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('글 말풍선에는 모서리 버튼이 없다', async () => {
    const view = await render(
      <TapToReveal hidden={false} onReveal={() => {}} onHide={() => {}} mine={false}>
        <Text>글</Text>
      </TapToReveal>,
    );
    expect(view.queryByTestId('tap-to-hide-corner')).toBeNull();
  });

  it("'눌러서 보기' 가 꺼진 방에는 래퍼를 안 씌운다", async () => {
    // 기능이 꺼진 방의 모든 말풍선에 쓸데없는 터치 레이어가 생기면 안 된다.
    const view = await render(
      <TapToReveal hidden={false} onReveal={() => {}} mine={false}>
        <Text>평범한 내용</Text>
      </TapToReveal>,
    );

    expect(view.getByText('평범한 내용')).toBeTruthy();
    expect(view.queryByTestId('tap-to-hide')).toBeNull();
  });
});

describe('useTapToReveal', () => {
  it('열고 다시 가리는 왕복이 된다', async () => {
    const { result } = await renderHook(() => useTapToReveal(true));

    await act(async () => result.current.reveal('m1'));
    expect(result.current.revealedIds.m1).toBe(true);
    expect(result.current.backgroundClearActive).toBe(true);

    await act(async () => result.current.hide('m1'));
    expect(result.current.revealedIds.m1).toBeUndefined();
    expect(result.current.backgroundClearActive).toBe(false);
  });

  it('한 통만 가려도 나머지는 열린 채로 남는다', async () => {
    const { result } = await renderHook(() => useTapToReveal(true));

    await act(async () => result.current.reveal('m1'));
    await act(async () => result.current.reveal('m2'));
    await act(async () => result.current.hide('m1'));

    expect(result.current.revealedIds.m1).toBeUndefined();
    expect(result.current.revealedIds.m2).toBe(true);
  });

  it('안 열린 통을 가려도 상태 참조가 그대로다 — 헛 렌더가 안 난다', async () => {
    const { result } = await renderHook(() => useTapToReveal(true));

    await act(async () => result.current.reveal('m1'));
    const before = result.current.revealedIds;
    await act(async () => result.current.hide('없는-id'));

    expect(result.current.revealedIds).toBe(before);
  });

  it('기능이 꺼진 방에서는 배경 탭이 활성화되지 않는다', async () => {
    // 꺼진 방에서 빈 곳 탭이 responder 를 잡으면 스크롤 시작이 둔해진다.
    const { result } = await renderHook(() => useTapToReveal(false));

    await act(async () => result.current.reveal('m1'));
    expect(result.current.backgroundClearActive).toBe(false);
  });

  it('빈 곳 탭은 연 것을 전부 되돌린다', async () => {
    const { result } = await renderHook(() => useTapToReveal(true));

    await act(async () => result.current.reveal('m1'));
    await act(async () => result.current.reveal('m2'));
    await act(async () => result.current.clearAll());

    expect(Object.keys(result.current.revealedIds)).toHaveLength(0);
  });

  it('문서처럼 글자가 있는 말풍선은 버튼 자리를 비워 둔다', async () => {
    const box = async (cornerInset: boolean) => {
      const view = await render(
        <TapToReveal
          hidden={false}
          onReveal={jest.fn()}
          onHide={jest.fn()}
          cornerHide
          cornerInset={cornerInset}
          mine
        >
          <Text>계약서.hwp</Text>
        </TapToReveal>,
      );
      return StyleSheet.flatten(view.getByTestId('tap-to-hide').props.style) ?? {};
    };
    expect((await box(true)).paddingRight).toBe(36);
    expect((await box(false)).paddingRight).toBeUndefined();
  });
});
