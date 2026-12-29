import { act, render, waitFor } from '@testing-library/react-native';
import { AppState, Text } from 'react-native';

import { GroupEpochGate } from '@/features/chats/epoch/group-epoch-gate';
import { getGroupEpochChat } from '@/features/chats/epoch/use-epoch-conversation';

jest.mock('@/features/chats/use-group-info', () => ({
  useGroupInfo: () => ({ payload: { members: ['alice', 'bob'], epoch: 0 }, loading: false }),
}));
jest.mock('@/features/chats/epoch/use-epoch-conversation', () => ({
  getGroupEpochChat: jest.fn(),
}));
jest.mock('@/features/chats/epoch/group-epoch-pending', () => ({
  retryPendingGroupEpoch: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: { getState: () => ({ lockGroup: jest.fn() }) },
}));

it('re-locks the visible group gate after the epoch runtime locks in background', async () => {
  let onAppState: ((state: string) => void) | undefined;
  const appStateSpy = jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      onAppState = listener as (state: string) => void;
      return { remove: jest.fn() };
    });
  let opened = true;
  const epoch = {
    inspect: jest.fn().mockImplementation(async () => (opened ? 'open' : 'locked')),
    isOpen: jest.fn().mockImplementation(() => opened),
    updateMembership: jest.fn(),
    leave: jest.fn(),
  };
  jest.mocked(getGroupEpochChat).mockReturnValue(epoch as never);

  try {
    const screen = await render(
      <GroupEpochGate roomId="sg_test">
        <Text>secret group content</Text>
      </GroupEpochGate>,
    );
    await waitFor(() => expect(screen.getByText('secret group content')).toBeTruthy());

    opened = false;
    await act(async () => {
      onAppState?.('active');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByText('그룹 비밀번호 입력')).toBeTruthy());
    expect(screen.queryByText('secret group content')).toBeNull();
  } finally {
    appStateSpy.mockRestore();
    jest.mocked(getGroupEpochChat).mockReset();
  }
});
