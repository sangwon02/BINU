/**
 * 앱 셸의 차단 목록 받아 두기 (2026-10-27) — 서버 목록을 받기 전에 이 계정의 저장분을 먼저 올린다.
 * 그래야 서버 목록이 오기 전에도 방의 차단 표시가 맞고, 그 뒤 차단 · 해제가 저장분에도 남는다.
 */
import { renderHook } from '@testing-library/react-native';

import {
  clearAllBlockedUsers,
  isBlockedUser,
  useBlockedUsersStore,
} from '@/features/friends/blocked-users-store';
import { useBlockedUsersSync } from '@/features/friends/use-blocked-users-sync';
import { useAuthStore } from '@/store/auth-store';

const mockUseBlocks = jest.fn();
jest.mock('@/api/hooks/useFriends', () => ({
  useBlocks: (options: unknown) => mockUseBlocks(options),
}));
jest.mock('@/features/friends/use-social-capability', () => ({
  useSocialCapability: () => true,
}));

beforeEach(() => {
  clearAllBlockedUsers();
  mockUseBlocks.mockReset();
});

it('이 계정의 저장분을 올리고, 서버 목록도 받는다', async () => {
  // 지난 실행에 저장해 둔 차단 목록.
  useBlockedUsersStore.getState().hydrate('u_sync_me');
  useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }]);
  useBlockedUsersStore.getState().reset();
  useAuthStore.setState({ username: 'u_sync_me' });

  await renderHook(() => useBlockedUsersSync());

  expect(useBlockedUsersStore.getState().account).toBe('u_sync_me');
  expect(isBlockedUser('u_a')).toBe(true);
  expect(mockUseBlocks).toHaveBeenCalledWith({ enabled: true });
});
