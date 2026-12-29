/**
 * Select Contacts · 고른 칩 — 긴 이름 (2026-10-23 QA).
 *
 * "QA Long Name Tester" 가 고르는 목록에서는 "QA Long …" 으로, 단톡방 만들기의 칩에서는
 * "QA Long Name Te…" 로 잘리고, 옆의 `@qa_longname_1023` 은 다 보였다. 누구를 고르는지는
 * 이름으로 읽으므로 고르는 목록에서는 핸들이 먼저 줄고, 칩은 더 넓게 둔다. 친구 목록의 줄은
 * 스펙 D 그대로다(핸들은 줄이지 않는다).
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet, type TextStyle } from 'react-native';

import FriendPickerRoute from '@/app/(app)/friend-picker/[mode]';
import NewGroupRoute from '@/app/(app)/new-group';
import type { FriendSummary } from '@/api/schemas/friends';
import { HANDLE_MIN_WIDTH, PersonRow } from '@/features/friends/components/friend-row';

const mockParams: { current: Record<string, string> } = { current: {} };

jest.mock('expo-router', () => ({
  router: {
    back: jest.fn(),
    replace: jest.fn(),
    push: jest.fn(),
    dismissAll: jest.fn(),
    canDismiss: () => true,
  },
  useLocalSearchParams: () => mockParams.current,
  useFocusEffect: () => {},
}));
jest.mock('@/store/module-store', () => ({
  useModuleStore: (selector: (state: { status: string }) => unknown) =>
    selector({ status: 'ready' }),
}));
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriendList }),
  useSentFriendRequests: () => ({ data: [] }),
}));
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: undefined }),
}));
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ start: jest.fn(), isPending: false, isError: false }),
}));
jest.mock('@/api/hooks/useGroups', () => ({
  useCreateGroup: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));
jest.mock('@/features/chats/group-master-key-store', () => ({
  saveGroupMasterKey: jest.fn(async () => {}),
}));
jest.mock('@/features/chats/normal-group-lifecycle-client', () => ({
  createNormalGroup: jest.fn(async () => {}),
}));
jest.mock('@/crypto/group/group-identity', () => ({
  generateGroupIdentity: jest.fn(() => ({ groupId: 'g_test', masterKey: new Uint8Array(32) })),
}));
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(async () => new Uint8Array(32)),
}));

const LONG_NAME = 'QA Long Name Tester';

const mockFriendList: FriendSummary[] = [
  {
    user_id: 'u_long',
    username: 'qa_long',
    handle: 'qa_longname_1023',
    nickname: LONG_NAME,
    profile_image_url: null,
    is_favorite: false,
    is_online: true,
  },
];

function flat(node: { props: { style?: unknown } }): TextStyle {
  return StyleSheet.flatten(node.props.style as never) as TextStyle;
}

beforeEach(() => {
  mockParams.current = {};
});

describe('PersonRow · 이름과 핸들 한 줄', () => {
  it('기본(친구 목록 · 검색 · 내 카드)은 스펙 D 그대로 — 핸들은 안 줄고 이름만 준다', async () => {
    const view = await render(
      <PersonRow
        testID="row"
        name={LONG_NAME}
        handle="qa_longname_1023"
        online
        onPress={() => {}}
      />,
    );
    expect(flat(view.getByText('@qa_longname_1023')).flexShrink).toBe(0);
    expect(flat(view.getByText(LONG_NAME)).flexShrink).toBe(1);
    await view.unmount();
  });

  it('nameFirst — 핸들이 먼저(훨씬 크게) 줄고 최소 폭은 남는다. 이름도 끝내는 줄 수 있다', async () => {
    const view = await render(
      <PersonRow
        testID="row"
        name={LONG_NAME}
        handle="qa_longname_1023"
        online
        selected={false}
        nameFirst
        onPress={() => {}}
      />,
    );
    const handle = flat(view.getByText('@qa_longname_1023'));
    const name = flat(view.getByText(LONG_NAME));
    expect(handle.flexShrink).toBeGreaterThan((name.flexShrink ?? 0) * 100);
    expect(handle.minWidth).toBe(HANDLE_MIN_WIDTH);
    // 이름 혼자 줄보다 길면 이름도 말줄임이 돼야 한다(체크박스를 밀어내지 않게).
    expect(name.flexShrink).toBe(1);
    expect(view.getByText(LONG_NAME).props.numberOfLines).toBe(1);
    expect(view.getByText('@qa_longname_1023').props.numberOfLines).toBe(1);
    await view.unmount();
  });
});

describe('Select Contacts · 고르는 목록', () => {
  it('긴 이름이 핸들보다 먼저 잘리지 않는다', async () => {
    mockParams.current = { mode: 'normal' };
    const view = await render(<FriendPickerRoute />);
    expect(flat(view.getByText('@qa_longname_1023')).flexShrink).toBeGreaterThan(1);
    await view.unmount();
  });
});

describe('단톡방 만들기 · 고른 칩', () => {
  it('칩은 긴 이름이 들어갈 만큼 넓다(예전 120 → 200)', async () => {
    mockParams.current = { members: 'qa_long' };
    const view = await render(<NewGroupRoute />);
    const label = view.getByText(LONG_NAME);
    expect(flat(label).maxWidth).toBeGreaterThanOrEqual(200);
    expect(label.props.numberOfLines).toBe(1);
    await view.unmount();
  });
});
