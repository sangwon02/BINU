import { act, render } from '@testing-library/react-native';
import React from 'react';

import { DRM_MIME, SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import {
  SecretMediaModal,
  type SecretMediaModalProps,
} from '@/features/module/option-b/components/secret-media-modal';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';

const mockDownloadHook = jest.fn();
jest.mock('@/features/chats/use-normal-media-download', () => ({
  useNormalMediaDownload: (...args: unknown[]) => mockDownloadHook(...args),
}));
jest.mock('@/api/hooks/useMessages', () => ({ usePostSignal: () => ({ mutate: jest.fn() }) }));
jest.mock('@/features/chats/use-room-policy', () => ({
  useRoomPolicy: () => ({ blockDownload: false }),
}));
jest.mock('@/features/media/media-preview-overlay', () => ({ MediaPreviewOverlay: () => null }));
jest.mock('@/features/media/drm-viewer-modal', () => ({
  DrmViewerModal: () =>
    require('react').createElement(require('react-native').View, { testID: 'protected-viewer' }),
}));

const props: SecretMediaModalProps = {
  body: {
    contentType: DRM_MIME,
    originalSize: 48,
    attachmentId: 'attachment',
    digest: new Uint8Array(32),
    mediaKey: new Uint8Array(32),
    mediaNonce: new Uint8Array(12),
  },
  messageIdBytes: new Uint8Array(16),
  messageIdHex: '01'.repeat(16),
  senderId: 'bob',
  conversationId: 'room',
  selfId: 'alice',
  signalAxis: 'peer',
  onClose: jest.fn(),
  accessAllowed: true,
};
beforeEach(() => {
  useKAuthorSessionStore.setState({ cache: new Map() });
  useGroupKAuthorSessionStore.setState({ cache: new Map() });
  useSecretModuleStore.setState({ phase: 'ready' });
  useSecretVaultStore.setState({ phase: 'open' });
  mockDownloadHook.mockReset().mockReturnValue({
    state: 'done',
    localUri: 'file:///a.binu',
    error: null,
    download: jest.fn(),
  });
});
it.each(['peer', 'room'] as const)(
  'closes a %s file viewer immediately when its K_author cache is flushed',
  async (signalAxis) => {
    const bytes = new Uint8Array(32).fill(6);
    useKAuthorSessionStore.setState({
      cache: new Map([
        ['bob', new Map([['room', { authorId: 'bob', conversationId: 'room', bytes }]])],
      ]),
    });
    useGroupKAuthorSessionStore.setState({
      cache: new Map([['room', new Map([['bob', { authorId: 'bob', groupId: 'room', bytes }]])]]),
    });
    const onClose = jest.fn();
    const screen = await render(
      <SecretMediaModal
        {...props}
        body={{ ...props.body, contentType: SECRET_DRM_MIME }}
        signalAxis={signalAxis}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('protected-viewer')).toBeTruthy();
    await act(async () => {
      useKAuthorSessionStore.setState({ cache: new Map() });
      useGroupKAuthorSessionStore.setState({ cache: new Map() });
    });
    expect(screen.queryByTestId('protected-viewer')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  },
);
it.each(['peer', 'room'] as const)(
  'opens DRM for an accessible secret %s message and closes on module loss',
  async (signalAxis) => {
    const onClose = jest.fn();
    const screen = await render(
      <SecretMediaModal {...props} signalAxis={signalAxis} onClose={onClose} />,
    );
    expect(screen.getByTestId('protected-viewer')).toBeTruthy();
    await act(async () => {
      useSecretModuleStore.setState({ phase: 'idle' });
    });
    expect(screen.queryByTestId('protected-viewer')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  },
);
it('does not even mount the download hook for an inaccessible message', async () => {
  const onClose = jest.fn();
  const screen = await render(
    <SecretMediaModal {...props} accessAllowed={false} onClose={onClose} />,
  );
  expect(screen.queryByTestId('protected-viewer')).toBeNull();
  expect(mockDownloadHook).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});
it('closes when author-key access is removed while viewing', async () => {
  const onClose = jest.fn();
  const screen = await render(<SecretMediaModal {...props} onClose={onClose} />);
  await screen.rerender(<SecretMediaModal {...props} accessAllowed={false} onClose={onClose} />);
  expect(screen.queryByTestId('protected-viewer')).toBeNull();
  expect(onClose).toHaveBeenCalled();
});

it('does not download a non-DRM secret video after the module is detached', async () => {
  useSecretModuleStore.setState({ phase: 'idle' });
  const onClose = jest.fn();
  await render(
    <SecretMediaModal
      {...props}
      body={{ ...props.body, contentType: 'video/mp4' }}
      onClose={onClose}
    />,
  );
  expect(mockDownloadHook).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});
