/**
 * 요청 모아보기 라우트 (2026-10-27) — 받은 줄 · 보낸 줄을 승인 대기 / 유효한 추가로 갈라 세 구역에
 * 넣는다. 보낸 쪽의 유효한 추가는 친구 탭에 있어 이 화면에 없다. 옛 서버(줄에 상태 없음 · 서버가
 * 한쪽 추가를 모름)면 예전 두 구역 그대로이고 취소 버튼이 없다.
 */
import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';

import FriendRequestsRoute from '@/app/(app)/friend-requests';
import { useAuthStore } from '@/store/auth-store';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));

let mockReceived: unknown[] = [];
let mockSent: unknown[] = [];
let mockCapable = false;
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
const mockReject = jest.fn();
jest.mock('@/api/hooks/useFriends', () => {
  const mutation = (fn: jest.Mock) => ({ mutate: fn, isPending: false });
  return {
    useFriendRequests: () => ({ data: mockReceived }),
    useSentFriendRequests: () => ({ data: mockSent }),
    useAcceptFriendRequest: () => mutation(jest.fn()),
    useRejectFriendRequest: () => mutation(mockReject),
    useFollow: () => mutation(mockFollow),
    useUnfollow: () => mutation(mockUnfollow),
    useBlockUser: () => mutation(jest.fn()),
    useUnblockUser: () => mutation(jest.fn()),
  };
});
jest.mock('@/features/friends/use-social-capability', () => ({
  useSocialCapability: () => mockCapable,
}));

function req(id: string, username: string, state?: 'pending' | 'following') {
  return {
    request_id: id,
    username,
    nickname: username,
    status: 'pending',
    ...(state !== undefined && { follow_state: state }),
  };
}

let account = 0;
beforeEach(() => {
  account += 1;
  useAuthStore.setState({ username: `u_route_${account}` });
  mockReceived = [];
  mockSent = [];
  mockCapable = false;
  for (const fn of [mockFollow, mockUnfollow, mockReject]) fn.mockClear();
  jest.mocked(router.push).mockClear();
});

describe('FriendRequestsRoute', () => {
  it('새 서버 — 세 구역으로 가르고, 보낸 쪽의 유효한 추가는 빠진다', async () => {
    mockCapable = true;
    mockReceived = [req('r1', 'carol', 'pending'), req('r2', 'dave', 'following')];
    mockSent = [req('s1', 'erin', 'pending'), req('s2', 'frank', 'following')];
    const view = await render(<FriendRequestsRoute />);
    try {
      expect(view.getByTestId('request-r1')).toBeTruthy();
      expect(view.getByTestId('follower-r2')).toBeTruthy();
      expect(view.getByTestId('sent-request-s1')).toBeTruthy();
      expect(view.queryByTestId('sent-request-s2')).toBeNull();

      await fireEvent.press(view.getByTestId('follow-back-r2'));
      expect(mockFollow).toHaveBeenCalledWith('dave', expect.anything());
      await fireEvent.press(view.getByTestId('remove-follower-r2'));
      expect(mockReject).toHaveBeenCalledWith({ requestId: 'r2' }, expect.anything());
      await fireEvent.press(view.getByTestId('cancel-sent-s1'));
      expect(mockUnfollow).toHaveBeenCalledWith('erin', expect.anything());

      await fireEvent.press(view.getByTestId('open-request-person-r1'));
      expect(router.push).toHaveBeenCalledWith('/friend/carol');
    } finally {
      await view.unmount();
    }
  });

  it('옛 서버 — 예전 두 구역 그대로(전부 요청), 취소 버튼 없이 Pending', async () => {
    mockReceived = [req('r1', 'carol'), req('r2', 'dave')];
    mockSent = [req('s1', 'erin')];
    const view = await render(<FriendRequestsRoute />);
    try {
      expect(view.getByTestId('request-r1')).toBeTruthy();
      expect(view.getByTestId('request-r2')).toBeTruthy();
      expect(view.queryByTestId('follower-r2')).toBeNull();
      expect(view.getByTestId('sent-request-s1')).toBeTruthy();
      expect(view.queryByTestId('cancel-sent-s1')).toBeNull();
      expect(view.getByText('Pending')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });
});
