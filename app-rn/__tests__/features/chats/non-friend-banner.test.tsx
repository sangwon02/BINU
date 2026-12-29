/**
 * 일반 1:1 방 상단 배너 (2026-10-27) — 친구가 아닌 사람 · 차단한 사람.
 *
 * 뷰(`NonFriendBannerView`)는 받은 상태만 그리고, 컨테이너(`NonFriendBanner`)는 관계 동작
 * (`useRelationActions`)에 상대 username 을 넘긴다. 어느 방에서 무엇을 그릴지는
 * `peer-chat-gate.test.ts`, 스레드 배선은 `normal-chat-thread.test.tsx` 가 본다.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  NonFriendBanner,
  NonFriendBannerView,
  type NonFriendBannerViewProps,
} from '@/features/chats/components/non-friend-banner';
import { NON_FRIEND_BANNER } from '@/features/chats/peer-chat-gate';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockActions = {
  follow: jest.fn(),
  block: jest.fn(),
  unblock: jest.fn(),
  isSubmitting: false,
  blocking: false,
  unblocking: false,
};
jest.mock('@/features/friends/use-relation-actions', () => ({
  useRelationActions: () => ({
    follow: (...args: unknown[]) => mockActions.follow(...args),
    unfollow: jest.fn(),
    block: (...args: unknown[]) => mockActions.block(...args),
    unblock: (...args: unknown[]) => mockActions.unblock(...args),
    following: false,
    unfollowing: false,
    blocking: mockActions.blocking,
    unblocking: mockActions.unblocking,
    isSubmitting: mockActions.isSubmitting,
  }),
}));

function props(over: Partial<NonFriendBannerViewProps> = {}): NonFriendBannerViewProps {
  return {
    kind: NON_FRIEND_BANNER.stranger,
    busy: false,
    blocking: false,
    unblocking: false,
    onAdd: jest.fn(),
    onBlock: jest.fn(),
    onUnblock: jest.fn(),
    ...over,
  };
}

beforeEach(() => {
  mockActions.follow.mockReset();
  mockActions.block.mockReset();
  mockActions.unblock.mockReset();
  mockActions.isSubmitting = false;
  mockActions.blocking = false;
  mockActions.unblocking = false;
});

afterEach(() => {
  cleanup();
});

describe('NonFriendBannerView', () => {
  it('친구 아님 — 한국어 문구와 차단 · 추가 버튼', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<NonFriendBannerView {...props()} />);
    expect(view.getByText('친구가 아닌 사용자예요')).toBeTruthy();
    expect(view.getByText('차단')).toBeTruthy();
    expect(view.getByText('추가')).toBeTruthy();
    expect(view.queryByTestId('non-friend-banner-unblock')).toBeNull();
  });

  it('차단함 — 한국어 문구와 차단 해제 버튼만', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(
      <NonFriendBannerView {...props({ kind: NON_FRIEND_BANNER.blocked })} />,
    );
    expect(view.getByText('차단한 사용자예요')).toBeTruthy();
    expect(view.getByText('차단 해제')).toBeTruthy();
    expect(view.queryByTestId('non-friend-banner-add')).toBeNull();
    expect(view.queryByTestId('non-friend-banner-block')).toBeNull();
  });

  it('영어 화면 문구', async () => {
    const view = await render(<NonFriendBannerView {...props()} />);
    expect(view.getByText('Not in your contacts')).toBeTruthy();
    expect(view.getByText('Add')).toBeTruthy();
    expect(view.getByText('Block')).toBeTruthy();
  });

  it('추가는 바로 부른다', async () => {
    const onAdd = jest.fn();
    const view = await render(<NonFriendBannerView {...props({ onAdd })} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-add'));
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('동작이 나가는 중이면 버튼이 잠긴다', async () => {
    const onAdd = jest.fn();
    const view = await render(<NonFriendBannerView {...props({ busy: true, onAdd })} />);
    expect(view.getByTestId('non-friend-banner-add').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(view.getByTestId('non-friend-banner-block').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-add'));
    });
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('차단 — 확인 창(프로필과 같은 문구)을 거치고, 끝나면 창이 닫힌다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const onBlock = jest.fn();
    const view = await render(<NonFriendBannerView {...props({ onBlock })} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-block'));
    });
    expect(onBlock).not.toHaveBeenCalled();
    expect(
      view.getByText(
        '차단할까요? 서로 추가가 모두 풀리고, 상대는 나를 찾거나 메시지를 보낼 수 없어요.',
      ),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByTestId('confirm-block-confirm'));
    });
    expect(onBlock).toHaveBeenCalledTimes(1);
    const done = onBlock.mock.calls[0][0] as () => void;
    await act(async () => {
      done();
    });
    expect(view.queryByTestId('confirm-block-dialog')).toBeNull();
  });

  it('차단 확인 창에서 취소하면 아무 일도 없다', async () => {
    const onBlock = jest.fn();
    const view = await render(<NonFriendBannerView {...props({ onBlock })} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-block'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('confirm-block-cancel'));
    });
    expect(onBlock).not.toHaveBeenCalled();
    expect(view.queryByTestId('confirm-block-dialog')).toBeNull();
  });

  it('차단 해제 — 확인 창을 거친다', async () => {
    const onUnblock = jest.fn();
    const view = await render(
      <NonFriendBannerView {...props({ kind: NON_FRIEND_BANNER.blocked, onUnblock })} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-unblock'));
    });
    expect(onUnblock).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(view.getByTestId('confirm-unblock-confirm'));
    });
    expect(onUnblock).toHaveBeenCalledTimes(1);
  });
});

describe('NonFriendBanner (컨테이너)', () => {
  it('추가 · 차단 · 차단 해제에 상대 username 을 넘긴다', async () => {
    const view = await render(
      <NonFriendBanner peerUsername="u0stranger01" kind={NON_FRIEND_BANNER.stranger} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-add'));
    });
    expect(mockActions.follow).toHaveBeenCalledWith('u0stranger01');

    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-block'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('confirm-block-confirm'));
    });
    expect(mockActions.block).toHaveBeenCalledWith(
      'u0stranger01',
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('동작이 나가는 중이면 추가를 다시 보내지 않는다', async () => {
    mockActions.isSubmitting = true;
    const view = await render(
      <NonFriendBanner peerUsername="u0stranger01" kind={NON_FRIEND_BANNER.stranger} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-add'));
    });
    expect(mockActions.follow).not.toHaveBeenCalled();
  });

  it('차단 해제도 상대 username 으로', async () => {
    const view = await render(
      <NonFriendBanner peerUsername="u0stranger01" kind={NON_FRIEND_BANNER.blocked} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('non-friend-banner-unblock'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('confirm-unblock-confirm'));
    });
    expect(mockActions.unblock).toHaveBeenCalledWith(
      'u0stranger01',
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });
});
