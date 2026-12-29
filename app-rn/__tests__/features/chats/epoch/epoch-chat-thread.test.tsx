import { act, fireEvent, render } from '@testing-library/react-native';

import { EpochChatThread } from '@/features/chats/epoch/epoch-chat-thread';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';
import { useAuthStore } from '@/store/auth-store';
import { useLanguageStore } from '@/features/i18n/language-store';
import { decodeMediaBodyText, isMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { chatSocket } from '@/api/ws/socket-client';
import { AppState, Alert } from 'react-native';

const mockPostSignal = jest.fn(async (..._args: unknown[]) => ({ delivered: true }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutateAsync: mockPostSignal }),
}));
jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: undefined }) }));
const mockFocused = jest.fn(() => true);
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (id: string) => (id === 'bob' ? 'Bob' : id),
}));
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));
jest.mock('@/features/friends/use-online-resolver', () => ({
  useOnlineResolver: () => () => false,
}));
jest.mock('@/features/chats/components/edge-swipe-back', () => ({
  EdgeSwipeBack: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/action-sheet', () => {
  const { Pressable, Text, View } = require('react-native') as typeof import('react-native');
  return {
    ActionSheet: (props: {
      visible: boolean;
      actions: { key: string; label: string; onPress: () => void }[];
      onClose: () => void;
    }) =>
      props.visible ? (
        <View>
          {props.actions.map((action) => (
            <Pressable
              key={action.key}
              testID={`settings-${action.key}`}
              onPress={() => {
                props.onClose();
                action.onPress();
              }}
            >
              <Text>{action.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null,
  };
});

const mockSendMedia = jest.fn();
jest.mock('@/features/chats/use-normal-media-send', () => ({
  useNormalMediaSend: () => ({
    sendMedia: mockSendMedia,
    uploading: false,
    readLastError: () => null,
  }),
}));
const mockPickImage = jest.fn();
jest.mock('@/features/media/normal-media-picker', () => ({
  pickNormalImages: async () => [{ uri: 'file:///photo.jpg' }],
  readPickedImage: (...args: unknown[]) => mockPickImage(...args),
  pickNormalVideo: jest.fn(),
  pickNormalDocument: jest.fn(),
}));
jest.mock('@/features/chats/components/attach-sheet', () => {
  const { Pressable, Text } = require('react-native') as typeof import('react-native');
  return {
    AttachSheet: (props: { visible: boolean; options: { key: string; onPress: () => void }[] }) =>
      props.visible ? (
        <Pressable testID="pick-photo" onPress={props.options[0]?.onPress}>
          <Text>Pick photo</Text>
        </Pressable>
      ) : null,
  };
});
const mockChat = {
  phase: 'open',
  messages: [] as {
    id: string;
    authorId: string;
    text: string | null;
    sentAtMs: number;
    pending?: boolean;
  }[],
  busy: false,
  loadingMessages: false,
  error: null,
  send: jest.fn(),
  setup: jest.fn(),
  unlock: jest.fn(),
  retry: jest.fn(),
  removeRoom: jest.fn(),
  lock: jest.fn(),
};
const mockUseChat = jest.fn((..._args: unknown[]) => mockChat);
jest.mock(
  '@/features/chats/epoch/use-epoch-conversation',
  () => ({ useEpochConversation: (...args: unknown[]) => mockUseChat(...args) }),
  { virtual: true },
);
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn() }),
  useFocusEffect: () => {},
  useIsFocused: () => mockFocused(),
}));
jest.mock('@/features/media/use-screen-capture-guard', () => ({
  useScreenCaptureGuard: jest.fn(),
}));
jest.mock('@/features/chats/components/composer-bar', () => {
  const { TextInput, Pressable, Text, View } =
    require('react-native') as typeof import('react-native');
  return {
    ComposerBar: (props: {
      value: string;
      onChangeText: (value: string) => void;
      onSend: () => void;
      onAttachPress: () => void;
    }) => (
      <View>
        <TextInput testID="draft" value={props.value} onChangeText={props.onChangeText} />
        <Pressable testID="send" onPress={props.onSend}>
          <Text>Send</Text>
        </Pressable>
        <Pressable testID="attach" onPress={props.onAttachPress}>
          <Text>Attach</Text>
        </Pressable>
      </View>
    ),
  };
});

const roomId = `se_${'ab'.repeat(16)}`;
it('shows a history loading indicator instead of an empty-room prompt', async () => {
  mockChat.loadingMessages = true;
  const screen = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(screen.getByTestId('epoch-chat-loading')).toBeTruthy();
  expect(screen.queryByTestId('epoch-chat-empty')).toBeNull();
});

it('explains locked peer history without locking the outgoing composer', async () => {
  mockChat.messages = [{ id: 'bob:history', authorId: 'bob', text: null, sentAtMs: 1 }];
  const screen = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(
    screen.getByText('상대방이 비밀방에 연결되면 잠긴 메시지를 다시 불러옵니다.'),
  ).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('draft'), 'own message');
  await fireEvent.press(screen.getByTestId('send'));
  expect(mockChat.send).toHaveBeenCalledWith('own message');
});

beforeEach(() => {
  jest.clearAllMocks();
  useLanguageStore.setState({ language: 'ko' });
  mockChat.phase = 'open';
  mockChat.messages = [];
  mockChat.busy = false;
  mockChat.loadingMessages = false;
  mockChat.error = null;
  mockFocused.mockReturnValue(true);
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
  useReadReceiptStore.setState({ cursors: {}, hydrated: true });
  mockChat.send.mockResolvedValue(undefined);
  mockChat.setup.mockResolvedValue(undefined);
  mockChat.unlock.mockResolvedValue(undefined);
  mockSendMedia.mockReset();
  mockPickImage.mockReset();
  useAuthStore.setState({ username: 'alice' });
  useSecretPeerConversationsStore.setState({
    hydrated: true,
    records: { [roomId]: { peer: 'bob', createdBy: 'alice', createdAt: 1 } },
  });
});

it('binds the stored peer instead of trusting an arbitrary deep link peer', async () => {
  await render(<EpochChatThread roomId={roomId} peerUserId="mallory" />);
  expect(mockUseChat).toHaveBeenCalledWith(roomId, 'bob');
});

it('keeps the draft when sending fails', async () => {
  mockChat.send.mockRejectedValue(new Error('offline'));
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.changeText(view.getByTestId('draft'), 'hello');
  await fireEvent.press(view.getByTestId('send'));
  expect(view.getByTestId('draft').props.value).toBe('hello');
  expect(view.getByText('처리하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.')).toBeTruthy();
});

it('clears a successfully sent draft', async () => {
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.changeText(view.getByTestId('draft'), 'hello');
  await fireEvent.press(view.getByTestId('send'));
  expect(mockChat.send).toHaveBeenCalledWith('hello');
  expect(view.getByTestId('draft').props.value).toBe('');
});

it('sends the file key inside the epoch message using the media upload message ID', async () => {
  const messageId = new Uint8Array(16).fill(9);
  const mediaKey = new Uint8Array(32).fill(5);
  mockPickImage.mockResolvedValue({
    bytes: new Uint8Array([1]),
    contentType: 'image/png',
    originalSize: 1,
  });
  mockSendMedia.mockResolvedValue({
    messageId,
    fileName: 'photo.png.binu',
    mediaBody: {
      attachmentId: 'attachment',
      contentType: 'application/vnd.binu.drm',
      originalSize: 100,
      digest: new Uint8Array(32).fill(1),
      mediaKey,
      mediaNonce: new Uint8Array(12).fill(2),
    },
  });
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.press(view.getByTestId('attach'));
  await fireEvent.press(view.getByTestId('pick-photo'));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mockChat.send).toHaveBeenCalledTimes(1);
  const [bodyText, sentId] = mockChat.send.mock.calls[0] as [string, Uint8Array];
  expect(isMediaBodyText(bodyText)).toBe(true);
  expect(decodeMediaBodyText(bodyText).filename).toBe('photo.png.binu');
  expect(sentId).toBe(messageId);
  expect(mediaKey).toEqual(new Uint8Array(32));
});

it('hides all message text immediately when the hook locks', async () => {
  mockChat.messages = [{ id: 'one', authorId: 'bob', text: 'private', sentAtMs: 1 }];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.getByText('private')).toBeTruthy();
  mockChat.phase = 'locked';
  await act(async () => {
    await view.rerender(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  });
  expect(view.queryByText('private')).toBeNull();
  expect(view.queryByTestId('draft')).toBeNull();
});

it('collects an immutable password and confirmation without storing the inputs', async () => {
  mockChat.phase = 'setup';
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.changeText(view.getByLabelText('방 비밀번호'), ' raw password ');
  await fireEvent.changeText(view.getByLabelText('방 비밀번호 확인'), ' raw password ');
  await fireEvent.press(view.getByLabelText('설정하고 입장'));
  expect(mockChat.setup).toHaveBeenCalledWith(' raw password ', ' raw password ');
  expect(view.getByLabelText('방 비밀번호').props.value).toBe('');
});

it('renders a locked placeholder for a message waiting for its author key', async () => {
  mockChat.messages = [{ id: 'one', authorId: 'bob', text: null, sentAtMs: 1 }];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.getByText('상대 모듈 연결과 열람 허용을 기다리는 중')).toBeTruthy();
});

it('uses the shared secret header, nickname and settings instead of destructive header buttons', async () => {
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.getByText('Bob')).toBeTruthy();
  expect(view.getByTestId('chat-header-secret')).toBeTruthy();
  expect(view.getByLabelText('채팅방 설정')).toBeTruthy();
  expect(view.queryByLabelText('방 삭제')).toBeNull();
  await fireEvent.press(view.getByLabelText('채팅방 설정'));
  await fireEvent.press(view.getByTestId('settings-lock'));
  expect(mockChat.lock).toHaveBeenCalledTimes(1);
});

it('shows 1 on every sent outgoing message and clears it on a peer read receipt', async () => {
  mockChat.messages = [
    { id: 'mine-1', authorId: 'alice', text: 'first', sentAtMs: 1000 },
    { id: 'mine-2', authorId: 'alice', text: 'second', sentAtMs: 2000 },
  ];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.getAllByLabelText('안읽음 1')).toHaveLength(2);
  await act(async () => useReadReceiptStore.getState().noteRead(roomId, 'bob', 2000));
  expect(view.queryByLabelText('안읽음 1')).toBeNull();
});

it('does not show an unread badge for a pending outgoing message', async () => {
  mockChat.messages = [
    { id: 'pending', authorId: 'alice', text: 'pending', sentAtMs: 1000, pending: true },
  ];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.queryByLabelText('안읽음 1')).toBeNull();
});

it('acknowledges revealed incoming messages using the room ID and actual peer', async () => {
  mockChat.messages = [{ id: 'incoming', authorId: 'bob', text: 'hello', sentAtMs: 1000 }];
  await render(<EpochChatThread roomId={roomId} peerUserId="mallory" />);
  expect(mockPostSignal).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'read_cursor',
      localMessageId: roomId,
      peerUserId: 'bob',
      payload: { up_to_ts: 1000, req: 1 },
    }),
  );
});

it.each(['locked', 'background', 'unfocused'])(
  'does not acknowledge messages when %s',
  async (mode) => {
    mockChat.messages = [{ id: 'incoming', authorId: 'bob', text: 'hello', sentAtMs: 1000 }];
    if (mode === 'locked') mockChat.phase = 'locked';
    if (mode === 'background')
      Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
    if (mode === 'unfocused') mockFocused.mockReturnValue(false);
    await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
    expect(mockPostSignal).not.toHaveBeenCalled();
    expect(useReadReceiptStore.getState().cursors[roomId]?.alice).toBeUndefined();
  },
);

it('keeps an outgoing message unread when the peer sends a reply but has not acknowledged it', async () => {
  mockChat.messages = [
    { id: 'mine', authorId: 'alice', text: 'hidden to peer', sentAtMs: 1000 },
    { id: 'reply', authorId: 'bob', text: 'reply', sentAtMs: 2000 },
  ];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.getByLabelText('안읽음 1')).toBeTruthy();
});

it('searches only unlocked messages and clears search when the room locks', async () => {
  mockChat.messages = [{ id: 'incoming', authorId: 'bob', text: 'private', sentAtMs: 1000 }];
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.press(view.getByTestId('chat-header-search'));
  await fireEvent.changeText(view.getByTestId('epoch-chat-search-input'), 'private');
  expect(view.getByTestId('epoch-chat-search-count').props.children).toBe('1/1');
  mockChat.phase = 'locked';
  await view.rerender(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  expect(view.queryByTestId('epoch-chat-search-input')).toBeNull();
  expect(view.queryByText('private')).toBeNull();
});

it('requires confirmation before deleting the local room', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<EpochChatThread roomId={roomId} peerUserId="bob" />);
  await fireEvent.press(view.getByLabelText('채팅방 설정'));
  await fireEvent.press(view.getByTestId('settings-delete'));
  expect(mockChat.removeRoom).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('비밀방 삭제', expect.any(String), expect.any(Array));
  alert.mockRestore();
});
