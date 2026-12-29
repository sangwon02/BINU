/**
 * 버블 아바타 탭 → 그 사람 프로필.
 *
 * ⚠️ 회귀 방어: 기본 동작이 **컴포넌트 안에** 있어야 한다. 예전엔 `onPress` 를 안
 * 넘기면 그냥 안 눌리는 View 였고, 이 컴포넌트를 쓰는 라이브 스레드 4종(일반 1:1 ·
 * 일반 그룹 · 비밀 1:1 · 비밀 그룹)이 **한 곳도** 넘기지 않아서 아바타를 눌러도 아무
 * 일이 없었다. 친구 카드가 같은 이유로 기본 동작을 `bubble-body` 안에 뒀다
 * (`bubble-body-card-longpress.test.tsx` 주석 참고) — 화면마다 프롭을 꿰는 방식이
 * 그 누락을 만든다. 스레드에 프롭을 꿰는 것으로 되돌리면 이 테스트가 깨진다.
 *
 * ChatBubbleAvatar 는 훅이 없는 순수 표시 컴포넌트라 QueryClientProvider 불필요.
 */

import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';

import { ChatBubbleAvatar } from '@/features/chats/components/chat-bubble-avatar';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const pushMock = router.push as unknown as jest.Mock;

beforeEach(() => {
  pushMock.mockClear();
});

describe('ChatBubbleAvatar · 탭', () => {
  it('onPress 를 안 넘겨도 눌리고, 그 사람 프로필로 간다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="bob" senderLabel="Bob" />);

    await fireEvent.press(view.getByTestId('chat-avatar-bob'));

    expect(pushMock).toHaveBeenCalledWith({
      pathname: '/friend/[friendId]',
      params: { friendId: 'bob' },
    });
  });

  it('표시명이 아니라 **senderId(username)** 로 연다 — 닉네임으로 열면 없는 사람이 된다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="uu1fe8imdt0ks" senderLabel="테스트씨" />);

    await fireEvent.press(view.getByTestId('chat-avatar-uu1fe8imdt0ks'));

    expect(pushMock).toHaveBeenCalledWith({
      pathname: '/friend/[friendId]',
      params: { friendId: 'uu1fe8imdt0ks' },
    });
  });

  it('onPress 를 넘기면 그것만 부르고 이동하지 않는다', async () => {
    const onPress = jest.fn();
    const view = await render(<ChatBubbleAvatar senderId="bob" onPress={onPress} />);

    await fireEvent.press(view.getByTestId('chat-avatar-bob'));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('senderId 가 비면 누를 수 없다 — 빈 프로필 화면이 열리는 편이 더 나쁘다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="" />);

    await fireEvent.press(view.getByTestId('chat-avatar-'));

    expect(pushMock).not.toHaveBeenCalled();
  });

  it('hidden 이면 자리만 남기고 누를 것이 없다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="bob" hidden />);

    expect(view.queryByTestId('chat-avatar-bob')).toBeNull();
  });
});
