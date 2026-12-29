/**
 * 차단한 사용자 화면 (2026-10-27) — `GET /blocks` 목록, 줄마다 "차단 해제"(확인 창을 거친다).
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import type { BlockedUser } from '@/api/schemas/friends';
import { useLanguageStore } from '@/features/i18n/language-store';
import {
  BlockedUsersView,
  type BlockedUsersViewProps,
} from '@/features/settings/blocked-users-screen';

const KIM: BlockedUser = {
  user_id: 'u_kim',
  username: 'u_kim',
  handle: 'kim',
  nickname: '김비누',
  profile_image_url: null,
  blocked_at: '2026-10-27T00:00:00Z',
};

function props(over: Partial<BlockedUsersViewProps> = {}): BlockedUsersViewProps {
  return {
    users: [KIM],
    isLoading: false,
    isError: false,
    unblocking: false,
    onUnblock: jest.fn(),
    onRetry: jest.fn(),
    onBack: jest.fn(),
    ...over,
  };
}

describe('BlockedUsersView', () => {
  it('차단한 사람의 이름 · @핸들을 그린다', async () => {
    const view = await render(<BlockedUsersView {...props()} />);
    try {
      expect(view.getByTestId('blocked-user-u_kim')).toBeTruthy();
      expect(view.getByText('김비누')).toBeTruthy();
      expect(view.getByText('@kim')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('차단 해제는 확인 창을 거친다 — 확인하면 username 으로 부르고, 끝나면 창이 닫힌다', async () => {
    const onUnblock = jest.fn((_username: string, onDone: () => void) => onDone());
    const view = await render(<BlockedUsersView {...props({ onUnblock })} />);
    try {
      await fireEvent.press(view.getByTestId('unblock-u_kim'));
      expect(onUnblock).not.toHaveBeenCalled();
      expect(view.getByTestId('confirm-unblock-dialog')).toBeTruthy();

      await fireEvent.press(view.getByTestId('confirm-unblock-confirm'));
      expect(onUnblock.mock.calls[0]?.[0]).toBe('u_kim');
      expect(view.queryByTestId('confirm-unblock-dialog')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('취소하면 닫기만 한다', async () => {
    const p = props();
    const view = await render(<BlockedUsersView {...p} />);
    try {
      await fireEvent.press(view.getByTestId('unblock-u_kim'));
      await fireEvent.press(view.getByTestId('confirm-unblock-cancel'));
      expect(p.onUnblock).not.toHaveBeenCalled();
      expect(view.queryByTestId('confirm-unblock-dialog')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('비었을 때 · 불러오는 중 · 실패(다시 시도)', async () => {
    const empty = await render(<BlockedUsersView {...props({ users: [] })} />);
    try {
      expect(empty.getByTestId('blocked-users-empty')).toBeTruthy();
    } finally {
      await empty.unmount();
    }
    const loading = await render(<BlockedUsersView {...props({ users: [], isLoading: true })} />);
    try {
      expect(loading.getByTestId('blocked-users-loading')).toBeTruthy();
    } finally {
      await loading.unmount();
    }
    const p = props({ users: [], isError: true });
    const failed = await render(<BlockedUsersView {...p} />);
    try {
      await fireEvent.press(failed.getByTestId('blocked-users-retry'));
      expect(p.onRetry).toHaveBeenCalledTimes(1);
    } finally {
      await failed.unmount();
    }
  });

  it('한국어 — 제목 · 버튼', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<BlockedUsersView {...props()} />);
    try {
      expect(view.getByText('차단한 사용자')).toBeTruthy();
      expect(view.getByText('차단 해제')).toBeTruthy();
    } finally {
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });
});
