/**
 * useNormalMediaSend · state transitions during upload (§ 11.2).
 *
 * 커버리지:
 *   1. 초기 · uploading=false · error=null
 *   2. sendMedia · success · uploading 전이 · mediaBody 반환
 *   3. sendMedia · upload 실패 · error state · null 반환
 *   4. failure → 다음 성공 · error 리셋
 *   5. 단계 훅 배선 — onSealStart/onUploadStart 가 링 스토어에 실제로 닿는다
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockUploadNormalMedia = jest.fn();
const mockProtectDrmFile = jest.fn();
jest.mock('@/features/media/drm-client', () => ({
  protectDrmFile: (...args: unknown[]) => mockProtectDrmFile(...args),
}));

jest.mock('@/features/media/normal-media-upload', () => ({
  uploadNormalMedia: (...args: unknown[]) => mockUploadNormalMedia(...args),
}));

// eslint-disable-next-line import/first
import { useNormalMediaSend } from '@/features/chats/use-normal-media-send';
// eslint-disable-next-line import/first
import { mediaSendScope, useMediaProgressStore } from '@/features/media/media-progress-store';
// eslint-disable-next-line import/first
import type { PickedFile } from '@/features/media/normal-media-picker';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { openSecretDrmFile } from '@/crypto/secret-drm-file';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { ApiRequestError } from '@/api/client';
import { describeMediaSendFailure } from '@/features/media/media-failure-message';

const pickedImage: PickedFile = {
  bytes: new Uint8Array([1, 2, 3, 4]),
  contentType: 'image/jpeg',
  originalSize: 4,
};

const bodyStub = {
  contentType: 'image/jpeg',
  originalSize: 4,
  attachmentId: 'srv-att-A',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
};

beforeEach(() => {
  useMediaProgressStore.getState().clearAll();
  mockUploadNormalMedia.mockReset();
  mockProtectDrmFile.mockReset().mockImplementation(async () => ({
    bytes: new Uint8Array([66, 73, 78, 85]),
  }));
});

describe('useNormalMediaSend', () => {
  it.each(['image/jpeg', 'application/pdf', 'video/mp4'])(
    '%s 업로드 중 방을 다시 열어도 진행률과 첨부 잠금이 유지된다',
    async (contentType) => {
      const context = { kind: 'direct' as const, conversationId: 'room', authorId: 'alice' };
      useSecretModuleStore.setState({ phase: 'ready' });
      useSecretVaultStore.setState({ phase: 'open' });
      useKAuthorSessionStore.setState({
        cache: new Map([
          ['alice', new Map([['room', { ...context, bytes: new Uint8Array(32).fill(23) }]])],
        ]),
      });
      let finish = () => {};
      mockUploadNormalMedia.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return bodyStub;
      });
      const scope = mediaSendScope('alice', 'room', true);
      const first = await renderHook(() => useNormalMediaSend(['bob'], context, scope));
      let sending: ReturnType<typeof first.result.current.sendMedia> = Promise.resolve(null);
      await act(async () => {
        sending = first.result.current.sendMedia({ ...pickedImage, contentType });
      });
      const key = first.result.current.progressKey;
      expect(key).not.toBeNull();
      await first.unmount();
      const reopened = await renderHook(() => useNormalMediaSend(['bob'], context, scope));
      const otherRoom = await renderHook(() =>
        useNormalMediaSend(['bob'], undefined, mediaSendScope('alice', 'other-room', true)),
      );
      const normalRoom = await renderHook(() =>
        useNormalMediaSend(['bob'], undefined, mediaSendScope('alice', 'room')),
      );
      expect(reopened.result.current.uploading).toBe(true);
      expect(reopened.result.current.progressKey).toBe(key);
      expect(otherRoom.result.current.uploading).toBe(false);
      expect(normalRoom.result.current.uploading).toBe(false);
      await act(async () => {
        finish();
        expect(await sending).not.toBeNull();
      });
      expect(mockUploadNormalMedia).toHaveBeenCalledTimes(1);
      expect(reopened.result.current.uploading).toBe(false);
      expect(reopened.result.current.progressKey).toBeNull();
    },
  );

  it.each([false, true])(
    '파일 읽는 중 재진입한 표시도 완료·취소 때 정리한다 (취소=%s)',
    async (cancel) => {
      const scope = mediaSendScope('alice', 'room', true);
      const first = await renderHook(() => useNormalMediaSend([], undefined, scope));
      const send = first.result.current.sendMedia;
      const cancelPreflight = first.result.current.cancelPreflight;
      await act(async () => {
        first.result.current.beginPreflight({ label: 'video.mp4', bytesTotal: 4, isVideo: true });
      });
      const key = first.result.current.progressKey;
      await first.unmount();
      const reopened = await renderHook(() => useNormalMediaSend([], undefined, scope));
      expect(reopened.result.current.progressKey).toBe(key);
      expect(reopened.result.current.uploading).toBe(true);
      mockUploadNormalMedia.mockImplementationOnce(async () => {
        expect(reopened.result.current.progressKey).toBe(key);
        return bodyStub;
      });
      await act(async () => {
        if (cancel) cancelPreflight();
        else await send(pickedImage);
      });
      expect(reopened.result.current.uploading).toBe(false);
      expect(reopened.result.current.progressKey).toBeNull();
      expect(useMediaProgressStore.getState().byKey.size).toBe(0);
    },
  );

  it('방 밖에서 업로드가 실패하면 재진입 시 전송 중 표시가 남지 않는다', async () => {
    let fail = (_error: Error) => {};
    mockUploadNormalMedia.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const scope = mediaSendScope('alice', 'room');
    const first = await renderHook(() => useNormalMediaSend([], undefined, scope));
    let sending: ReturnType<typeof first.result.current.sendMedia> = Promise.resolve(null);
    await act(async () => {
      sending = first.result.current.sendMedia(pickedImage);
    });
    await first.unmount();
    await act(async () => {
      fail(new Error('network disconnected'));
      expect(await sending).toBeNull();
    });
    const reopened = await renderHook(() => useNormalMediaSend([], undefined, scope));
    expect(reopened.result.current.uploading).toBe(false);
    expect(reopened.result.current.progressKey).toBeNull();
  });

  it.each(['direct', 'group'] as const)(
    'wraps the actual %s upload in K_author encryption',
    async (kind) => {
      const context = { kind, conversationId: 'room', authorId: 'alice' };
      const bytes = new Uint8Array(32).fill(23);
      useSecretModuleStore.setState({ phase: 'ready' });
      useSecretVaultStore.setState({ phase: 'open' });
      useKAuthorSessionStore.setState({
        cache: new Map([
          ['alice', new Map([['room', { authorId: 'alice', conversationId: 'room', bytes }]])],
        ]),
      });
      useGroupKAuthorSessionStore.setState({
        cache: new Map([
          ['room', new Map([['alice', { groupId: 'room', authorId: 'alice', bytes }]])],
        ]),
      });
      mockUploadNormalMedia.mockImplementation(async (input) => {
        expect(input.contentType).toBe(SECRET_DRM_MIME);
        expect(openSecretDrmFile(bytes, context, input.messageId, input.fileBytes)).toEqual(
          new Uint8Array([66, 73, 78, 85]),
        );
        return bodyStub;
      });
      const { result } = await renderHook(() => useNormalMediaSend(['bob'], context));
      await act(async () => {
        expect(await result.current.sendMedia(pickedImage)).not.toBeNull();
      });
      expect(mockUploadNormalMedia).toHaveBeenCalledTimes(1);
      expect(mockProtectDrmFile.mock.calls[0]).toHaveLength(3); // no author key goes to DRM
    },
  );

  it('fails closed if K_author disappears during DRM processing', async () => {
    useSecretModuleStore.setState({ phase: 'ready' });
    useSecretVaultStore.setState({ phase: 'open' });
    useKAuthorSessionStore.setState({
      cache: new Map([
        [
          'alice',
          new Map([
            [
              'room',
              { authorId: 'alice', conversationId: 'room', bytes: new Uint8Array(32).fill(8) },
            ],
          ]),
        ],
      ]),
    });
    mockProtectDrmFile.mockImplementationOnce(async () => {
      useKAuthorSessionStore.setState({ cache: new Map() });
      return { bytes: new Uint8Array([66, 73, 78, 85]) };
    });
    const { result } = await renderHook(() =>
      useNormalMediaSend(['bob'], { kind: 'direct', conversationId: 'room', authorId: 'alice' }),
    );
    await act(async () => {
      expect(await result.current.sendMedia(pickedImage)).toBeNull();
    });
    expect(mockUploadNormalMedia).not.toHaveBeenCalled();
    expect(result.current.readLastError()?.message).toContain('K_author');
  });

  it('does not upload even the original to DRM when the module is locked', async () => {
    useSecretModuleStore.setState({ phase: 'idle' });
    const { result } = await renderHook(() =>
      useNormalMediaSend(['bob'], { kind: 'direct', conversationId: 'room', authorId: 'alice' }),
    );
    await act(async () => {
      expect(await result.current.sendMedia(pickedImage)).toBeNull();
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    expect(mockUploadNormalMedia).not.toHaveBeenCalled();
  });
  it('sends a normal image without DRM and preserves its thumbnail and filename', async () => {
    mockUploadNormalMedia.mockResolvedValue(bodyStub);
    const { result } = await renderHook(() => useNormalMediaSend(['bob', 'carol']));
    let name: string | undefined;
    await act(async () => {
      name = (
        await result.current.sendMedia({
          ...pickedImage,
          fileName: 'photo.jpg',
          thumbnail: { bytes: new Uint8Array([7]), width: 1, height: 1 },
        })
      )?.fileName;
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    const input = mockUploadNormalMedia.mock.calls[0][0];
    expect(input.contentType).toBe('image/jpeg');
    expect(input.thumbnail).toEqual(expect.objectContaining({ inlineBlob: new Uint8Array([7]) }));
    expect(input.fileBytes).toBe(pickedImage.bytes);
    expect(name).toBe('photo.jpg');
  });

  it('normal chat is unaffected by DRM server failure', async () => {
    mockProtectDrmFile.mockRejectedValueOnce(new Error('DRM unavailable'));
    mockUploadNormalMedia.mockResolvedValueOnce(bodyStub);
    const { result } = await renderHook(() => useNormalMediaSend(['bob']));
    await act(async () => {
      expect(await result.current.sendMedia(pickedImage)).not.toBeNull();
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    expect(mockUploadNormalMedia).toHaveBeenCalledTimes(1);
  });

  it('secret chat does not fall back to an unprotected upload when DRM fails', async () => {
    useSecretModuleStore.setState({ phase: 'ready' });
    useSecretVaultStore.setState({ phase: 'open' });
    useKAuthorSessionStore.setState({
      cache: new Map([
        [
          'alice',
          new Map([
            [
              'room',
              {
                authorId: 'alice',
                conversationId: 'room',
                bytes: new Uint8Array(32).fill(8),
              },
            ],
          ]),
        ],
      ]),
    });
    mockProtectDrmFile.mockRejectedValueOnce(new Error('DRM unavailable'));
    const { result } = await renderHook(() =>
      useNormalMediaSend(['bob'], { kind: 'direct', conversationId: 'room', authorId: 'alice' }),
    );
    await act(async () => {
      expect(await result.current.sendMedia(pickedImage)).toBeNull();
    });
    expect(mockUploadNormalMedia).not.toHaveBeenCalled();
    expect(result.current.readLastError()?.message).toBe('DRM unavailable');
  });

  // 2026-10-23 — 보호 파일 만들기가 시간 제한에 걸려도 다른 실패와 같은 길로 끝난다:
  // '암호화 중' 링과 첨부 잠금이 풀리고, 호출부가 띄울 사유가 남는다.
  it('releases the ring and the attach lock when DRM protection times out', async () => {
    const bytes = new Uint8Array(32).fill(8);
    useSecretModuleStore.setState({ phase: 'ready' });
    useSecretVaultStore.setState({ phase: 'open' });
    useKAuthorSessionStore.setState({
      cache: new Map([
        ['alice', new Map([['room', { authorId: 'alice', conversationId: 'room', bytes }]])],
      ]),
    });
    mockProtectDrmFile.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    const { result } = await renderHook(() =>
      useNormalMediaSend(['bob'], { kind: 'direct', conversationId: 'room', authorId: 'alice' }),
    );
    await act(async () => {
      expect(await result.current.sendMedia(pickedImage)).toBeNull();
    });
    expect(mockUploadNormalMedia).not.toHaveBeenCalled();
    expect(result.current.uploading).toBe(false);
    expect(result.current.progressKey).toBeNull();
    expect(
      [...useMediaProgressStore.getState().byKey.keys()].some((k) => k.startsWith('send:')),
    ).toBe(false);
    expect(describeMediaSendFailure(result.current.readLastError())).toBe(
      'Couldn’t reach the server. Please try again in a moment.',
    );
  });

  it('sends video through the existing E2EE media path without DRM', async () => {
    mockUploadNormalMedia.mockResolvedValueOnce(bodyStub);
    const { result } = await renderHook(() => useNormalMediaSend(['bob']));
    let sent: Awaited<ReturnType<typeof result.current.sendMedia>>;
    await act(async () => {
      sent = await result.current.sendMedia({
        ...pickedImage,
        contentType: 'video/mp4',
        fileName: 'a.mp4',
        thumbnail: { bytes: new Uint8Array([7]), width: 16, height: 9 },
      });
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    expect(mockUploadNormalMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        fileBytes: pickedImage.bytes,
        contentType: 'video/mp4',
        thumbnail: expect.objectContaining({ inlineBlob: new Uint8Array([7]) }),
      }),
      expect.anything(),
    );
    expect(sent!.fileName).toBe('a.mp4');
  });

  it('does not send a secret non-DRM file while the module is locked', async () => {
    useSecretModuleStore.setState({ phase: 'idle' });
    const { result } = await renderHook(() =>
      useNormalMediaSend(['bob'], { kind: 'direct', conversationId: 'room', authorId: 'alice' }),
    );
    await act(async () => {
      expect(
        await result.current.sendMedia({
          ...pickedImage,
          contentType: 'video/mp4',
          fileName: 'a.mp4',
        }),
      ).toBeNull();
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    expect(mockUploadNormalMedia).not.toHaveBeenCalled();
  });

  it('sends an unknown document encrypted as media, preserving its filename', async () => {
    mockUploadNormalMedia.mockResolvedValueOnce(bodyStub);
    const { result } = await renderHook(() => useNormalMediaSend(['bob']));
    let sent: Awaited<ReturnType<typeof result.current.sendMedia>>;
    await act(async () => {
      sent = await result.current.sendMedia({
        ...pickedImage,
        contentType: 'application/octet-stream',
        fileName: 'manual.hwp',
      });
    });
    expect(mockProtectDrmFile).not.toHaveBeenCalled();
    expect(mockUploadNormalMedia.mock.calls[0][0].contentType).toBe('application/octet-stream');
    expect(sent!.fileName).toBe('manual.hwp');
  });

  it('초기 state · uploading=false · error=null', async () => {
    const { result } = await renderHook(() => useNormalMediaSend());
    expect(result.current.uploading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('success · uploading 전이 · mediaBody 반환', async () => {
    let resolveUpload: (v: unknown) => void = () => {};
    const uploadPromise = new Promise((r) => {
      resolveUpload = r;
    });
    mockUploadNormalMedia.mockImplementationOnce(() => uploadPromise);
    const { result } = await renderHook(() => useNormalMediaSend());

    // Fire without awaiting so we can observe uploading=true mid-flight.
    let sendResult: unknown = null;
    let sendPromise: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sendPromise = result.current.sendMedia(pickedImage).then((r) => {
        sendResult = r;
        return r;
      });
    });
    // Now the internal setUploading(true) has flushed.
    await waitFor(() => expect(result.current.uploading).toBe(true));

    // Resolve · wait for the send to finish.
    await act(async () => {
      resolveUpload(bodyStub);
      await sendPromise;
    });

    expect(result.current.uploading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(sendResult).not.toBeNull();
    expect((sendResult as { mediaBody: unknown }).mediaBody).toBe(bodyStub);
  });

  it('failure · error state · null 반환', async () => {
    const err = new Error('boom');
    mockUploadNormalMedia.mockRejectedValueOnce(err);
    const { result } = await renderHook(() => useNormalMediaSend());
    let out: unknown = 'unset';
    await act(async () => {
      out = await result.current.sendMedia(pickedImage);
    });
    expect(out).toBeNull();
    expect(result.current.uploading).toBe(false);
    expect(result.current.error).toBe(err);
  });

  // 회귀: `onSealStart` 는 정의만 있고 **프로덕션 호출부가 넘긴 적이 없었다.**
  // 그래서 (1) `normal-media-upload` 의 "봉인 직전 한 프레임 양보" 가 죽은 코드였고
  // (2) '암호화 중' 라벨이 실제로는 upload_ticket 네트워크 왕복을 덮고 있었다.
  it('봉인·업로드 단계 훅이 실제로 링 스토어에 닿는다', async () => {
    /** 지금 살아 있는 전송 엔트리의 단계 — 링이 그 순간 무엇을 그리는지와 같다. */
    const livePhase = (): string => {
      for (const [k, entry] of useMediaProgressStore.getState().byKey) {
        if (k.startsWith('send:')) return entry.phase;
      }
      return 'none';
    };
    const phases: string[] = [];
    mockUploadNormalMedia.mockImplementationOnce(
      async (_input: unknown, hooks: { onSealStart?: () => void; onUploadStart?: () => void }) => {
        // 티켓 발급이 끝나고 봉인이 시작되는 지점.
        hooks.onSealStart?.();
        phases.push(livePhase());
        hooks.onUploadStart?.();
        phases.push(livePhase());
        return bodyStub;
      },
    );
    const { result } = await renderHook(() => useNormalMediaSend());
    await act(async () => {
      await result.current.sendMedia(pickedImage);
    });

    expect(mockUploadNormalMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        onSealStart: expect.any(Function),
        onUploadStart: expect.any(Function),
      }),
    );
    expect(phases).toEqual(['encrypting', 'uploading']);
    // 전송이 끝나면 링은 사라진다(성공이든 실패든 이 훅이 회수한다).
    expect(result.current.progressKey).toBeNull();
  });

  it('failure → 다음 성공 · error 리셋', async () => {
    mockUploadNormalMedia.mockRejectedValueOnce(new Error('once')).mockResolvedValueOnce(bodyStub);
    const { result } = await renderHook(() => useNormalMediaSend());
    await act(async () => {
      await result.current.sendMedia(pickedImage);
    });
    expect(result.current.error).not.toBeNull();
    await act(async () => {
      await result.current.sendMedia(pickedImage);
    });
    expect(result.current.error).toBeNull();
  });
});
