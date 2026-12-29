/**
 * 파일 모아보기 — 설정 시트 진입점과 모아보기 화면.
 *
 * 지켜야 할 것:
 *   1. 진입 줄은 스레드가 `onOpenFiles` 를 넘긴 방에서만 보이고, 누르면 시트를 닫고 연다.
 *      (레거시 스레드는 안 넘기므로 줄이 생기지 않는다.)
 *   2. 탭 · 보낸/받은 필터가 목록을 거른다.
 *   3. '눌러서 보기' 로 가린 메시지는 이름을 가리고, 누르면 펼친 뒤 연다.
 *   4. 비밀방 보호 파일은 작성자 키가 없으면 잠긴 줄로 그리고 열지 않는다.
 *   5. 파일을 열면 목록 대신 뷰어만 뜨고(모달 안 모달 금지), 뷰어를 닫으면 목록으로 돌아온다.
 *   6. 방의 화면 잠금(`screenLocked`)이면 앱이 뒤로 갈 때 목록도 가린다.
 */

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: async () => false,
}));

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: null, dataUpdatedAt: 0 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));

jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';
import { AppState, Platform, Text, type AppStateStatus } from 'react-native';

import { collectChatFiles } from '@/features/chats/chat-files-model';
import { ChatFilesModal } from '@/features/chats/components/chat-files-modal';
import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';
import {
  __resetKAuthorSessionStore,
  useKAuthorSessionStore,
} from '@/features/module/option-b/k-author-session-store';
import type { KAuthor } from '@/features/module/option-b/types';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const ME = 'alice';
const PEER = 'bob';
const TS = new Date(2026, 10, 5, 12, 0).getTime();

function hexId(n: number): string {
  return n.toString(16).padStart(32, '0');
}

function row(n: number, sender: string, contentType: string, filename: string) {
  return {
    messageId: hexId(n),
    senderId: sender,
    bodyText: encodeMediaBodyText(
      {
        contentType,
        originalSize: 4096,
        attachmentId: `att${n}`,
        digest: new Uint8Array(32).fill(9),
        mediaKey: new Uint8Array(32).fill(7),
        mediaNonce: new Uint8Array(12).fill(8),
      },
      { filename },
    ),
    timestamp: TS + n,
    status: 'sent',
  };
}

const ITEMS = collectChatFiles(
  [
    row(1, ME, 'image/jpeg', 'mine.jpg'),
    row(2, PEER, 'application/pdf', 'theirs.pdf'),
    row(3, PEER, SECRET_DRM_MIME, 'secret.docx.binu'),
  ],
  ME,
);

afterEach(() => {
  jest.restoreAllMocks();
  cleanup();
  mockPush.mockClear();
  __resetKAuthorSessionStore();
});

describe('채팅 설정 · 파일 모아보기 진입점', () => {
  it('onOpenFiles 를 넘긴 방에서만 보인다', async () => {
    const without = await render(
      <ConversationSettingsSheet roomId={PEER} isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );
    expect(without.queryByTestId('settings-files')).toBeNull();
    await without.unmount();

    const withFiles = await render(
      <ConversationSettingsSheet
        roomId={PEER}
        isSecretRoom={false}
        onOpenFiles={() => {}}
        onClose={() => {}}
      />,
      { wrapper },
    );
    expect(await withFiles.findByTestId('settings-files')).toBeTruthy();
    // 기존 진입점은 그대로다.
    expect(withFiles.queryByTestId('settings-people-profile')).not.toBeNull();
  });

  it('Android — 누르면 그 자리에서 시트를 닫고 모아보기를 연다 (비밀방도 같다)', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const order: string[] = [];
    const view = await render(
      <ConversationSettingsSheet
        roomId={'sd_'.padEnd(67, 'c')}
        isSecretRoom
        hasSecretKeyMeta={false}
        peerUserId={PEER}
        onOpenFiles={() => order.push('open')}
        onClose={() => order.push('close')}
      />,
      { wrapper },
    );
    await fireEvent.press(await view.findByTestId('settings-files'));
    expect(order).toEqual(['close', 'open']);
  });

  it('iOS — 시트 모달이 사라진 뒤에야 닫고 연다 (내려가는 중에 두 번째 모달을 띄우지 않는다)', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const order: string[] = [];
    const view = await render(
      <ConversationSettingsSheet
        roomId={PEER}
        isSecretRoom={false}
        onOpenFiles={() => order.push('open')}
        onClose={() => order.push('close')}
      />,
      { wrapper },
    );
    await fireEvent.press(await view.findByTestId('settings-files'));
    // 누른 순간에는 아직 아무것도 열지 않는다 — 시트가 먼저 내려간다.
    expect(order).toEqual([]);
    // 시트 Modal 의 onDismiss(테스트 렌더러에서는 오지 않으므로 훅의 안전망 타이머)가 지난 뒤.
    await waitFor(() => expect(order).toEqual(['close', 'open']), { timeout: 2000 });
  });
});

describe('ChatFilesModal', () => {
  it('탭과 보낸/받은 필터로 거른다', async () => {
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        onClose={() => {}}
      />,
    );
    expect(await view.findByText('mine.jpg')).toBeTruthy();
    expect(view.getByText('theirs.pdf')).toBeTruthy();

    await fireEvent.press(view.getByTestId('chat-files-tab-media'));
    expect(view.queryByText('theirs.pdf')).toBeNull();
    expect(view.getByText('mine.jpg')).toBeTruthy();

    await fireEvent.press(view.getByTestId('chat-files-tab-all'));
    await fireEvent.press(view.getByTestId('chat-files-owner-received'));
    expect(view.queryByText('mine.jpg')).toBeNull();
    expect(view.getByText('theirs.pdf')).toBeTruthy();

    await fireEvent.press(view.getByTestId('chat-files-owner-sent'));
    await fireEvent.press(view.getByTestId('chat-files-tab-file'));
    expect(view.getByTestId('chat-files-empty')).toBeTruthy();
  });

  it('빈 방이면 안내를 그리고, 옛 대화를 읽는 중이면 그 안내를 그린다', async () => {
    const empty = await render(
      <ChatFilesModal
        items={[]}
        loadingOlder={false}
        senderLabelOf={() => ''}
        onClose={() => {}}
      />,
    );
    expect(await empty.findByTestId('chat-files-empty')).toBeTruthy();
    await empty.unmount();
    const loading = await render(
      <ChatFilesModal items={[]} loadingOlder senderLabelOf={() => ''} onClose={() => {}} />,
    );
    expect(loading.getByTestId('chat-files-loading-older')).toBeTruthy();
    expect(loading.queryByTestId('chat-files-empty')).toBeNull();
  });

  it('가려 둔 메시지는 이름을 가리고, 누르면 펼친 뒤 뷰어를 연다', async () => {
    const onReveal = jest.fn();
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        isHidden={(id) => id === hexId(2)}
        onReveal={onReveal}
        renderViewer={(item) => <Text testID="viewer">{item.messageId}</Text>}
        onClose={() => {}}
      />,
    );
    await view.findByTestId(`chat-file-row-${hexId(2)}`);
    expect(view.queryByText('theirs.pdf')).toBeNull();
    await fireEvent.press(view.getByTestId(`chat-file-row-${hexId(2)}`));
    expect(onReveal).toHaveBeenCalledWith(hexId(2));
    expect(view.getByTestId('viewer').props.children).toBe(hexId(2));
  });

  it('Android — 뷰어가 뜨면 목록은 내려가고, 뷰어를 닫으면 목록으로 돌아온다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        renderViewer={(_item, close) => (
          <Text testID="viewer" onPress={close}>
            viewer
          </Text>
        )}
        onClose={() => {}}
      />,
    );
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));
    expect(view.queryByTestId('chat-files-modal')).toBeNull();
    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.getByTestId('chat-files-modal')).toBeTruthy();
  });

  it('iOS — 목록을 내리지 않고 뷰어를 목록 위에 겹쳐 띄우며, 닫으면 목록이 그대로 있다', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        renderViewer={(_item, close) => (
          <Text testID="viewer" onPress={close}>
            viewer
          </Text>
        )}
        onClose={() => {}}
      />,
    );
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));
    // 목록 모달이 내려가는 중에 뷰어 모달을 present 하면 iOS 가 버린다 — 목록은 남아 있어야 한다.
    expect(view.getByTestId('chat-files-modal')).toBeTruthy();
    expect(view.getByTestId('viewer')).toBeTruthy();
    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.queryByTestId('viewer')).toBeNull();
    expect(view.getByTestId('chat-files-modal')).toBeTruthy();
  });

  it('옛 대화를 한 번 읽고, 실패하면 안내와 [다시 시도] 를 그린다', async () => {
    const loadOlder = jest
      .fn<Promise<unknown>, []>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValue(new Promise(() => {}));
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder
        loadOlder={loadOlder}
        senderLabelOf={() => 'Bob'}
        onClose={() => {}}
      />,
    );
    expect(await view.findByTestId('chat-files-older-failed')).toBeTruthy();
    // 실패한 채 "불러오는 중" 이 남아 있지 않는다.
    expect(view.queryByTestId('chat-files-loading-older')).toBeNull();
    expect(loadOlder).toHaveBeenCalledTimes(1);

    await fireEvent.press(view.getByTestId('chat-files-older-retry'));
    expect(loadOlder).toHaveBeenCalledTimes(2);
    expect(view.getByTestId('chat-files-loading-older')).toBeTruthy();
    expect(view.queryByTestId('chat-files-older-failed')).toBeNull();
  });

  it('비밀방 보호 파일은 작성자 키가 없으면 잠긴 줄이고 열리지 않는다', async () => {
    const conversationId = 'sd_'.padEnd(67, 'd');
    const renderViewer = jest.fn(() => <Text testID="viewer">viewer</Text>);
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        secret={{ conversationId, axis: 'peer' }}
        renderViewer={renderViewer}
        onClose={() => {}}
      />,
    );
    expect(view.getByTestId('chat-files-secret-note')).toBeTruthy();
    expect(await view.findByTestId(`chat-file-drm-${hexId(3)}`)).toBeTruthy();
    expect(view.getByTestId(`chat-file-locked-${hexId(3)}`)).toBeTruthy();
    await fireEvent.press(view.getByTestId(`chat-file-row-${hexId(3)}`));
    expect(renderViewer).not.toHaveBeenCalled();
    // 보호 파일이 아닌 줄은 잠기지 않는다.
    expect(view.queryByTestId(`chat-file-locked-${hexId(2)}`)).toBeNull();
  });

  it('작성자 키가 있으면 비밀방 보호 파일도 열린다', async () => {
    const conversationId = 'sd_'.padEnd(67, 'e');
    const key = {
      conversationId,
      authorId: PEER,
      bytes: new Uint8Array(32),
    } as unknown as KAuthor;
    useKAuthorSessionStore.setState({ cache: new Map([[PEER, new Map([[conversationId, key]])]]) });
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        secret={{ conversationId, axis: 'peer' }}
        renderViewer={(item) => <Text testID="viewer">{item.messageId}</Text>}
        onClose={() => {}}
      />,
    );
    await view.findByTestId(`chat-file-row-${hexId(3)}`);
    expect(view.queryByTestId(`chat-file-locked-${hexId(3)}`)).toBeNull();
    await fireEvent.press(view.getByTestId(`chat-file-row-${hexId(3)}`));
    await waitFor(() => expect(view.getByTestId('viewer').props.children).toBe(hexId(3)));
  });
});

describe('ChatFilesModal · 방의 화면 잠금', () => {
  // 가림막은 앱 상태가 바뀔 때 덮는다 — 구독을 잡아 두고 앱이 뒤로 간 것처럼 부른다.
  let appStateHandlers: ((state: AppStateStatus) => void)[] = [];
  let restoreAppState = (): void => undefined;
  beforeEach(() => {
    appStateHandlers = [];
    const listen = jest.spyOn(AppState, 'addEventListener');
    // RN 의 jest 목은 이미 jest.fn 이라 복원하면 기본 구현까지 지워진다 — 원래 구현을 다시 꽂는다.
    const original = listen.getMockImplementation();
    restoreAppState = () => {
      listen.mockImplementation(original);
    };
    listen.mockImplementation((_type, handler) => {
      appStateHandlers.push(handler as (state: AppStateStatus) => void);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      };
    });
  });
  afterEach(() => {
    restoreAppState();
  });

  async function goBackground() {
    await act(async () => {
      for (const handler of [...appStateHandlers]) handler('background');
    });
  }

  it('잠긴 방이면 앱이 뒤로 갈 때 목록에 가림막이 서고, 누르면 목록이 그대로 다시 보인다', async () => {
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        screenLocked
        onClose={() => {}}
      />,
    );
    expect(await view.findByText('mine.jpg')).toBeTruthy();
    expect(view.queryByTestId('screen-lock-cover')).toBeNull();

    await goBackground();
    expect(view.getByTestId('screen-lock-cover')).toBeTruthy();

    await fireEvent.press(view.getByTestId('screen-lock-cover'));
    expect(view.queryByTestId('screen-lock-cover')).toBeNull();
    expect(view.getByText('mine.jpg')).toBeTruthy();
  });

  it('잠그지 않은 방이면 앱이 뒤로 가도 가리지 않는다', async () => {
    const view = await render(
      <ChatFilesModal
        items={ITEMS}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        onClose={() => {}}
      />,
    );
    expect(await view.findByText('mine.jpg')).toBeTruthy();

    await goBackground();
    expect(view.queryByTestId('screen-lock-cover')).toBeNull();
    expect(view.getByText('mine.jpg')).toBeTruthy();
  });

  function lockedWithViewer(items: typeof ITEMS, onClose: () => void, screenLocked = true) {
    return (
      <ChatFilesModal
        items={items}
        loadingOlder={false}
        senderLabelOf={() => 'Bob'}
        renderViewer={(_item, close) => (
          <Text testID="viewer" onPress={close}>
            viewer
          </Text>
        )}
        screenLocked={screenLocked}
        onClose={onClose}
      />
    );
  }

  it('Android — 뷰어를 연 채 앱을 벗어났다 돌아와 뷰어를 닫으면 목록을 드러내지 않고 함께 닫는다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onClose = jest.fn();
    const view = await render(lockedWithViewer(ITEMS, onClose));
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));

    await goBackground();
    expect(onClose).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.queryByTestId('chat-files-modal')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it('Android — 앱을 벗어난 뒤 그 메시지가 지워져 뷰어가 닫혀도 목록을 드러내지 않는다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onClose = jest.fn();
    const view = await render(lockedWithViewer(ITEMS, onClose));
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));
    await goBackground();

    await view.rerender(
      lockedWithViewer(
        ITEMS.filter((item) => item.messageId !== hexId(1)),
        onClose,
      ),
    );
    expect(view.queryByTestId('viewer')).toBeNull();
    expect(view.queryByTestId('chat-files-modal')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it('Android — 앱을 벗어나지 않았으면 뷰어를 닫아도 목록으로 돌아온다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onClose = jest.fn();
    const view = await render(lockedWithViewer(ITEMS, onClose));
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));

    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.getByTestId('chat-files-modal')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Android — 잠그지 않은 방은 앱을 벗어나도 뷰어를 닫으면 목록으로 돌아온다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onClose = jest.fn();
    const view = await render(lockedWithViewer(ITEMS, onClose, false));
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));
    await goBackground();

    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.getByTestId('chat-files-modal')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('iOS — 뷰어를 연 채 앱을 벗어나면 목록은 남기고 가림막으로 덮는다', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const onClose = jest.fn();
    const view = await render(lockedWithViewer(ITEMS, onClose));
    await fireEvent.press(await view.findByTestId(`chat-file-row-${hexId(1)}`));
    await goBackground();

    await fireEvent.press(view.getByTestId('viewer'));
    expect(view.getByTestId('screen-lock-cover')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
