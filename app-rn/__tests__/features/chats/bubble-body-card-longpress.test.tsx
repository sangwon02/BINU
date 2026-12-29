/**
 * 카드 버블 롱프레스 forward — 2026-08 머지 감사 회귀 방어.
 *
 * 카드는 자체 Pressable 로 감싸이므로, `onLongPress` 를 forward 하지 않으면
 * 안쪽 Pressable 이 터치 responder 를 가져가 바깥 행 Pressable 의 롱프레스가
 * 영영 안 불린다 — 그 메시지 타입만 공감·삭제 액션시트를 못 연다
 * (large-video-bubble.tsx 주석에 명문화된 실패 모드).
 *
 * 머지 감사에서 비밀채팅 바로가기 카드만 이 forward 가 빠져 있었다
 * (friend·contact 카드는 forward 됨). 이 테스트는 카드 3종 전부에서
 * 롱프레스가 forward 되는 계약을 못박는다.
 *
 * BubbleBody 는 훅이 없는 순수 표시 컴포넌트라 QueryClientProvider 불필요.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  buildContactCardBody,
  buildFriendCardBody,
  buildSecretShortcutCardBody,
} from '@/features/chats/chat-card';
import { BubbleBody } from '@/features/chats/components/bubble-body';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

describe('카드 버블 · onLongPress forward', () => {
  it('비밀채팅 바로가기 카드 — 롱프레스가 forward 되고 탭 동작도 유지된다', async () => {
    const onLongPress = jest.fn();
    const onOpenSecretShortcut = jest.fn();
    const view = await render(
      <BubbleBody
        text={buildSecretShortcutCardBody()}
        mine={false}
        onOpenSecretShortcut={onOpenSecretShortcut}
        onLongPress={onLongPress}
      />,
    );

    const card = view.getByTestId('secret-shortcut-card');
    await fireEvent(card, 'longPress');
    expect(onLongPress).toHaveBeenCalledTimes(1);

    await fireEvent.press(card);
    expect(onOpenSecretShortcut).toHaveBeenCalledTimes(1);
    expect(onOpenSecretShortcut.mock.calls[0][0]).toMatchObject({ kind: 'secret_shortcut' });

    await view.unmount();
  });

  it('친구 카드 — 롱프레스가 forward 된다', async () => {
    const onLongPress = jest.fn();
    const view = await render(
      <BubbleBody
        text={buildFriendCardBody({ username: 'yuna' })}
        mine
        onLongPress={onLongPress}
      />,
    );

    await fireEvent(view.getByTestId('friend-card'), 'longPress');
    expect(onLongPress).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('연락처 카드 — 롱프레스가 forward 된다', async () => {
    const onLongPress = jest.fn();
    const view = await render(
      <BubbleBody
        text={buildContactCardBody('김비누', '010-1234-5678')}
        mine={false}
        onLongPress={onLongPress}
      />,
    );

    await fireEvent(view.getByTestId('contact-card'), 'longPress');
    expect(onLongPress).toHaveBeenCalledTimes(1);

    await view.unmount();
  });
});
