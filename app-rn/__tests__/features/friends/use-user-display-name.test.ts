/**
 * `useUserDisplayName` — 방에 묶이지 않은 화면(채팅 목록 · 검색 결과의 방장 표시, 1:1 미리보기)의
 * 이름 (2026-10-27). 친구 캐시만 보던 곳이라 친구가 아닌 단톡 방장이 내부 아이디로 보였다.
 */

const mockFriends = {
  data: undefined as { username: string; nickname: string }[] | undefined,
};
const mockRequest = jest.fn(() => new Promise(() => {}));

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => mockFriends,
}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...(args as [])) },
}));

// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { useUserDisplayName } from '@/features/friends/use-display-name';
// eslint-disable-next-line import/first
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

const ME = 'ume0000000001';
const FRIEND = 'ufriend000001';
const STRANGER = 'uabcdefgh1234';

beforeEach(() => {
  mockFriends.data = [{ username: FRIEND, nickname: '친구' }];
  mockRequest.mockClear();
  useUserAvatarStore.getState().reset();
  useAuthStore.setState({ username: ME, nickname: '나' });
});

it('나 → 친구 캐시 순으로 찾는다', async () => {
  const { result } = await renderHook(() => useUserDisplayName());
  expect(result.current(ME)).toBe('나');
  expect(result.current(FRIEND)).toBe('친구');
  expect(mockRequest).not.toHaveBeenCalled();
});

it('친구가 아니면 앱 공용 저장소의 닉네임을 쓴다', async () => {
  useUserAvatarStore.getState().remember([{ username: STRANGER, nickname: '낯선이' }]);
  const { result } = await renderHook(() => useUserDisplayName());
  expect(result.current(STRANGER)).toBe('낯선이');
  expect(mockRequest).not.toHaveBeenCalled();
});

it('아무도 모르는 내부 아이디는 프로필을 한 번 묻고, 이름이 오면 다시 그린다', async () => {
  const { result } = await renderHook(() => useUserDisplayName());
  expect(result.current(STRANGER)).toBe(STRANGER);
  expect(mockRequest).toHaveBeenCalledWith(`/friends/${STRANGER}`, expect.anything());

  await act(async () => {
    useUserAvatarStore.getState().remember([{ username: STRANGER, nickname: '도착' }]);
  });
  expect(result.current(STRANGER)).toBe('도착');
});

it('친구 목록이 아직 안 왔으면 묻지 않는다 — 곧 친구 목록에서 찾힌다', async () => {
  mockFriends.data = undefined;
  const { result } = await renderHook(() => useUserDisplayName());
  expect(result.current(STRANGER)).toBe(STRANGER);
  expect(mockRequest).not.toHaveBeenCalled();
});
