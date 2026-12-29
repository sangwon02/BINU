/**
 * `useChatSearch` · 최근 검색 기록과 방장 표시가 채팅 목록과 같은 규칙을 따르는지.
 *
 * - 모듈이 안 붙어 있으면 비밀방은 기록에서도 숨는다(목록에서 숨긴 방이 검색 기록으로 새면
 *   "모듈 없이는 표시도 진입도 불가" 규칙이 깨진다).
 * - 내가 방장이 아닌 단톡방의 방장 표시는 서버 난수 username 이 아니라 닉네임이다.
 */
import { act, renderHook } from '@testing-library/react-native';

import type { ConversationSummary } from '@/api/schemas/conversations';
import { chatRowKey, toConversationRow } from '@/features/chats/chats-model';
import { useChatSearch } from '@/features/chats/use-chat-search';
import { MODULE_STATUS } from '@/features/module/types';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';

const mockList: { current: ConversationSummary[] } = { current: [] };
const mockFriends: { current: { username: string; nickname: string }[] } = { current: [] };
const mockRecent: { current: string[] } = { current: [] };

jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: mockList.current,
    loading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriends.current }),
}));
jest.mock('@/features/chats/recent-chat-searches', () => ({
  loadRecentChatSearches: () => mockRecent.current,
  pushRecentChatSearch: (keys: string[], key: string) => [key, ...keys.filter((k) => k !== key)],
  saveRecentChatSearches: jest.fn(),
  clearRecentChatSearches: jest.fn(),
}));
jest.mock('@/features/chats/chat-message-index', () => ({
  buildChatMessageIndex: () => Promise.resolve({}),
}));
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));
const mockRequest = jest.fn(() => new Promise(() => {}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...(args as [])) },
}));

const secretRoom: ConversationSummary = {
  conversation_id: `sd_${'a'.repeat(64)}`,
  type: 'secret',
  title: '가람',
  participant_user_ids: ['me', 'uxe99po2s1p6x'],
  unread_count: 0,
  owner_username: 'me',
};
const groupRoom: ConversationSummary = {
  conversation_id: 'g_study',
  type: 'group',
  title: '스터디',
  participant_user_ids: ['me', 'uxe99po2s1p6x'],
  unread_count: 0,
  owner_username: 'uxe99po2s1p6x',
};
const keyOf = (s: ConversationSummary) => chatRowKey(toConversationRow(s, 'me'));

beforeEach(() => {
  useUserAvatarStore.setState({ known: {} });
  mockRequest.mockClear();
  useAuthStore.setState({ username: 'me' });
  mockList.current = [secretRoom, groupRoom];
  mockFriends.current = [{ username: 'uxe99po2s1p6x', nickname: '가람' }];
  mockRecent.current = [keyOf(secretRoom), keyOf(groupRoom)];
});

it('hides secret rooms from recent searches while the module is not attached', async () => {
  useModuleStore.setState({ status: MODULE_STATUS.off });
  const { result } = await renderHook(() => useChatSearch());
  expect(result.current.recent.map((r) => r.row.rowKey)).toEqual([keyOf(groupRoom)]);

  await act(async () => useModuleStore.setState({ status: MODULE_STATUS.ready }));
  expect(result.current.recent.map((r) => r.row.rowKey)).toEqual([
    keyOf(secretRoom),
    keyOf(groupRoom),
  ]);
});

it('labels the group owner with the friend nickname, not the server username', async () => {
  useModuleStore.setState({ status: MODULE_STATUS.ready });
  const { result } = await renderHook(() => useChatSearch());
  const group = result.current.recent.find((r) => r.row.rowKey === keyOf(groupRoom));
  expect(group?.row.ownerLabel).toBe('가람');
});

it('친구가 아닌 방장도 앱 공용 저장소의 닉네임으로 표시한다 (2026-10-27)', async () => {
  useModuleStore.setState({ status: MODULE_STATUS.ready });
  mockFriends.current = [];
  useUserAvatarStore.getState().remember([{ username: 'uxe99po2s1p6x', nickname: '다온' }]);
  const { result } = await renderHook(() => useChatSearch());
  const group = result.current.recent.find((r) => r.row.rowKey === keyOf(groupRoom));
  expect(group?.row.ownerLabel).toBe('다온');
});

it('아무도 모르는 방장은 프로필을 한 번 묻고, 받기 전에는 표시 이름을 비워 둔다', async () => {
  useModuleStore.setState({ status: MODULE_STATUS.ready });
  mockFriends.current = [];
  const { result } = await renderHook(() => useChatSearch());
  const group = result.current.recent.find((r) => r.row.rowKey === keyOf(groupRoom));
  expect(group?.row.ownerLabel).toBeNull();
  expect(mockRequest).toHaveBeenCalledWith('/friends/uxe99po2s1p6x', expect.anything());
});
