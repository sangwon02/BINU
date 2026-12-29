/**
 * 회귀: 목록 롱프레스 미리보기가 **항상 비어 있었다.**
 *
 * 예전 구현은 방 종류를 가리지 않고
 * `useNormalSignalMessageStore.loadConversation(row.id)` 하나만 불렀다. 그런데
 * 미리보기가 실제로 보이는 두 경우 모두 그 호출로는 아무것도 못 읽는다:
 *   - 일반 1:1 — 저장소는 맞지만 키가 방 id 가 아니라 **상대 user_id** 다.
 *   - 일반 단톡 — 메시지가 아예 다른 저장소(`useNormalGroupStore`)에 산다.
 * (비밀방·잠긴 방은 `previewVisibility` 가 먼저 가려서 여기까지 오지 않는다.)
 */

const mockLoadConversation = jest.fn(async (..._args: unknown[]) => []);
const mockLoadGroup = jest.fn(async (..._args: unknown[]) => []);

jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  useNormalSignalMessageStore: {
    getState: () => ({ loadConversation: (...a: unknown[]) => mockLoadConversation(...a) }),
  },
}));
jest.mock('@/features/chats/normal-group-store-instance', () => ({
  useNormalGroupStore: {
    getState: () => ({ loadGroup: (...a: unknown[]) => mockLoadGroup(...a) }),
  },
}));

import type { ChatRow } from '@/features/chats/chats-model';
import { loadPreviewSource } from '@/features/chats/use-chat-preview';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    id: 'r_1',
    title: 'bob',
    preview: '',
    timeLabel: '',
    lastMessageAt: null,
    unreadCount: 0,
    isGroup: false,
    isSecret: false,
    isSecretGroup: false,
    memberCount: null,
    peerUsername: 'bob',
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  } as ChatRow;
}

beforeEach(() => {
  mockLoadConversation.mockClear();
  mockLoadGroup.mockClear();
});

it('일반 1:1 은 상대 user_id 로 읽는다 (방 id 가 아니다)', async () => {
  await loadPreviewSource(row({ id: 'r_1', peerUsername: 'bob' }));

  expect(mockLoadConversation).toHaveBeenCalledWith('bob');
  expect(mockLoadConversation).not.toHaveBeenCalledWith('r_1');
  expect(mockLoadGroup).not.toHaveBeenCalled();
});

it('일반 단톡은 그룹 저장소를 방 id 로 읽는다', async () => {
  await loadPreviewSource(row({ id: 'g_1', isGroup: true, peerUsername: null }));

  expect(mockLoadGroup).toHaveBeenCalledWith('g_1');
  expect(mockLoadConversation).not.toHaveBeenCalled();
});

it('상대를 모르는 1:1 은 방 id 로 폴백한다 (엉뚱한 키로 읽지 않는다)', async () => {
  await loadPreviewSource(row({ id: 'r_9', peerUsername: null }));

  expect(mockLoadConversation).toHaveBeenCalledWith('r_9');
});
