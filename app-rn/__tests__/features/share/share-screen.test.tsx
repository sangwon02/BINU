import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Alert, BackHandler } from 'react-native';

import { useToastStore } from '@/components/toast';
import { CHATS_LIST_ROUTE, conversationOpenRoute } from '@/features/chats/entry-routes';
import { useLanguageStore } from '@/features/i18n/language-store';
import { ShareScreen } from '@/features/share/components/share-screen';
import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';
import type { ConversationSummary } from '@/api/schemas/conversations';

import {
  deleteShareBatch,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

const mockOpenRoom = jest.fn();
let mockRooms: ConversationSummary[] = [];

jest.mock('../../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => []),
  deleteShareBatch: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => ({ remove: () => undefined })),
}));

let mockFocused = true;
let mockScreenOptions: { gestureEnabled?: boolean } = {};
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), dismissTo: jest.fn() },
  Stack: {
    Screen: ({ options }: { options: { gestureEnabled?: boolean } }) => {
      mockScreenOptions = options;
      return null;
    },
  },
  useFocusEffect: (effect: () => (() => void) | undefined) => {
    const { useEffect } = jest.requireActual('react');
    useEffect(() => (mockFocused ? effect() : undefined), [effect, mockFocused]);
  },
}));

jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native');
  return { Image: View };
});

jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({ list: mockRooms, loading: false }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({
  useOpenChatRoom: () => mockOpenRoom,
}));
jest.mock('@/features/chats/use-local-last-activity', () => ({
  useLocalLastActivity: () => () => null,
}));
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));
jest.mock('@/features/friends/use-display-name', () => ({
  useUserDisplayName: () => (name: string) => name,
}));

const list = listPendingShares as jest.Mock;
const remove = deleteShareBatch as jest.Mock;

function summary(id: string, type: string, title: string): ConversationSummary {
  return {
    conversation_id: id,
    type,
    title,
    participant_user_ids: ['me', id],
    unread_count: 0,
  } as unknown as ConversationSummary;
}

function batch(id: string, count = 2, skipped = 0): ShareBatch {
  return {
    id,
    createdAt: 1,
    skipped,
    photos: Array.from({ length: count }, (_, index) => ({
      uri: `file:///inbox/${id}/${index}.jpg`,
      fileName: `${index}.jpg`,
      mimeType: 'image/jpeg',
      fileSize: 1,
      width: 1,
      height: 1,
    })),
  };
}

async function renderScreen(): Promise<{ unmount(): Promise<void> | void }> {
  const view = await render(<ShareScreen />);
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  list.mockResolvedValue([]);
  useLanguageStore.setState({ language: 'ko' });
  useAuthStore.setState({ status: AUTH_STATUS.authenticated, username: 'me', signingOut: false });
  useShareIntakeStore.getState().reset();
  useToastStore.setState({ current: null });
  mockRooms = [
    summary('alice', 'normal', '앨리스'),
    summary('g_1', 'group', '가족'),
    summary('sd_1', 'secret', '비밀 1:1'),
    summary('sg_1', 'group', '비밀 단톡'),
  ];
});

describe('묶음이 없을 때', () => {
  it('확인해 보고 없으면 알리고 대화 목록으로 나간다', async () => {
    await renderScreen();
    expect(list).toHaveBeenCalled();
    expect(useToastStore.getState().current).toBe('보낼 사진이 없어요.');
    expect(router.dismissTo).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).toHaveBeenCalledWith(CHATS_LIST_ROUTE);
  });

  it('주소가 스캔보다 먼저 와도 묶음을 찾을 때까지 나가지 않는다', async () => {
    let release: (value: ShareBatch[]) => void = () => undefined;
    list.mockImplementationOnce(
      () =>
        new Promise<ShareBatch[]>((resolve) => {
          release = resolve;
        }),
    );
    await renderScreen();
    expect(screen.getByTestId('share-waiting')).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
    await act(async () => {
      release([batch('a')]);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('share-root')).toBeTruthy());
    expect(router.dismissTo).not.toHaveBeenCalled();
  });

  it('로그아웃으로 비워진 것이면 알리지 않는다', async () => {
    useAuthStore.setState({ signingOut: true });
    await renderScreen();
    expect(useToastStore.getState().current).toBeNull();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });

  it('다른 묶음을 보내는 중이면 나가지 않고 기다린다', async () => {
    const store = useShareIntakeStore.getState();
    store.offer([batch('a')]);
    store.choose({ batchId: 'a', roomId: 'alice', kind: SHARE_ROOM_KIND.direct });
    store.claim(SHARE_ROOM_KIND.direct, 'alice');
    list.mockResolvedValue([batch('a'), batch('b')]);
    await renderScreen();
    expect(screen.getByTestId('share-waiting')).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });
});

describe('방 고르기', () => {
  it('사진 수 · 미리보기 · 빠진 사진 안내를 보여 준다', async () => {
    list.mockResolvedValue([batch('a', 3, 2)]);
    await renderScreen();
    expect(screen.getByTestId('share-count').props.children).toBe('사진 3장');
    expect(screen.getByTestId('share-strip')).toBeTruthy();
    expect(screen.getByTestId('share-skipped').props.children).toBe(
      '사진 2장은 보낼 수 없어서 뺐어요.',
    );
  });

  it('빠진 사진이 없으면 안내도 없다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    expect(screen.queryByTestId('share-skipped')).toBeNull();
  });

  it('비밀방은 목록에 없다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    expect(screen.getByTestId('share-room-alice')).toBeTruthy();
    expect(screen.getByTestId('share-room-g_1')).toBeTruthy();
    expect(screen.queryByTestId('share-room-sd_1')).toBeNull();
    expect(screen.queryByTestId('share-room-sg_1')).toBeNull();
  });

  it('검색으로 좁힌다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.changeText(screen.getByTestId('share-search'), '가족');
    expect(screen.queryByTestId('share-room-alice')).toBeNull();
    expect(screen.getByTestId('share-room-g_1')).toBeTruthy();
  });

  it('검색 중 안드로이드 뒤로는 검색만 닫고, 고른 방과 사진은 그대로 둔다', async () => {
    const addListener = jest.spyOn(BackHandler, 'addEventListener');
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    expect(addListener).not.toHaveBeenCalled();

    await fireEvent(screen.getByTestId('share-search'), 'focus');
    await fireEvent.changeText(screen.getByTestId('share-search'), '가족');
    await fireEvent.press(screen.getByTestId('share-room-g_1'));
    expect(screen.queryByTestId('share-send')).toBeNull();

    const onBack = addListener.mock.calls[0]?.[1];
    let handled: boolean | null | undefined;
    await act(async () => {
      handled = onBack?.();
    });
    expect(handled).toBe(true);
    expect(screen.getByTestId('share-send').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('share-room-alice')).toBeTruthy();
    expect(screen.getByTestId('share-room-g_1').props.accessibilityState.checked).toBe(true);
    expect(router.back).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    addListener.mockRestore();
  });

  it('아이폰 가장자리 밀기는 검색 중에만 막는다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    expect(mockScreenOptions.gestureEnabled).toBe(true);
    await fireEvent(screen.getByTestId('share-search'), 'focus');
    expect(mockScreenOptions.gestureEnabled).toBe(false);
    await fireEvent.press(screen.getByTestId('share-search-back'));
    expect(mockScreenOptions.gestureEnabled).toBe(true);
  });

  it('검색 중 위에 다른 화면이 올라오면 뒤로를 가져가지 않는다', async () => {
    const release = jest.fn();
    const addListener = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockReturnValue({ remove: release });
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent(screen.getByTestId('share-search'), 'focus');
    expect(addListener).toHaveBeenCalledTimes(1);

    mockFocused = false;
    await fireEvent.changeText(screen.getByTestId('share-search'), '가족');
    expect(release).toHaveBeenCalledTimes(1);
    expect(addListener).toHaveBeenCalledTimes(1);
    mockFocused = true;
    addListener.mockRestore();
  });

  it('고르기 전에는 보내기가 눌리지 않고, 한 방만 고른다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.press(screen.getByTestId('share-send'));
    expect(mockOpenRoom).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('share-room-alice'));
    await fireEvent.press(screen.getByTestId('share-room-g_1'));
    expect(screen.getByTestId('share-room-alice').props.accessibilityState.checked).toBe(false);
    expect(screen.getByTestId('share-room-g_1').props.accessibilityState.checked).toBe(true);
  });

  it('1:1 을 고르면 종류와 함께 요청을 두고 방으로 간다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.press(screen.getByTestId('share-room-alice'));
    await fireEvent.press(screen.getByTestId('share-send'));
    expect(useShareIntakeStore.getState().target).toEqual({
      batchId: 'a',
      roomId: 'alice',
      kind: SHARE_ROOM_KIND.direct,
    });
    expect(mockOpenRoom).toHaveBeenCalledWith(conversationOpenRoute('alice', false));
  });

  it('단톡을 고르면 group 으로 든다', async () => {
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.press(screen.getByTestId('share-room-g_1'));
    await fireEvent.press(screen.getByTestId('share-send'));
    expect(useShareIntakeStore.getState().target?.kind).toBe(SHARE_ROOM_KIND.group);
    expect(mockOpenRoom).toHaveBeenCalledWith(conversationOpenRoute('g_1', false));
  });

  it('요청을 둘 수 없으면 알리고 방으로 가지 않는다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { choose } = useShareIntakeStore.getState();
    useShareIntakeStore.setState({ choose: () => false });
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.press(screen.getByTestId('share-room-alice'));
    await fireEvent.press(screen.getByTestId('share-send'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockOpenRoom).not.toHaveBeenCalled();
    alert.mockRestore();
    useShareIntakeStore.setState({ choose });
  });
});

describe('나가기', () => {
  it('취소하면 뒤로 가고 묶음을 지운다', async () => {
    list.mockResolvedValue([batch('a')]);
    const view = await renderScreen();
    await fireEvent.press(screen.getByTestId('share-cancel'));
    expect(router.back).toHaveBeenCalledTimes(1);
    // 실제로는 뒤로가기가 화면을 내려 cleanup 이 돈다.
    await view.unmount();
    expect(remove).toHaveBeenCalledWith('a');
  });

  it('돌아갈 화면이 없으면 대화 목록으로 간다', async () => {
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    list.mockResolvedValue([batch('a')]);
    await renderScreen();
    await fireEvent.press(screen.getByTestId('share-cancel'));
    expect(router.dismissTo).toHaveBeenCalledWith(CHATS_LIST_ROUTE);
  });

  it('뒤로 버튼 · 밀어서 닫기처럼 화면이 그냥 사라져도 묶음을 지운다', async () => {
    list.mockResolvedValue([batch('a')]);
    const view = await renderScreen();
    await view.unmount();
    expect(remove).toHaveBeenCalledWith('a');
  });

  it('방을 고르고 넘어간 것이면 지우지 않는다', async () => {
    list.mockResolvedValue([batch('a')]);
    const view = await renderScreen();
    await fireEvent.press(screen.getByTestId('share-room-alice'));
    await fireEvent.press(screen.getByTestId('share-send'));
    await view.unmount();
    expect(remove).not.toHaveBeenCalled();
  });

  it('로그아웃으로 사라지면 지우지 않는다', async () => {
    list.mockResolvedValue([batch('a')]);
    const view = await renderScreen();
    useAuthStore.setState({ signingOut: true });
    await view.unmount();
    expect(remove).not.toHaveBeenCalled();
  });
});
