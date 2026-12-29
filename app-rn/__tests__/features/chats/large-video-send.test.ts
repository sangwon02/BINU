/**
 * 큰 동영상 — 청크 암호화 → 블롭 업로드 → **참조 한 줄**을 텍스트로 전송.
 *
 * 여기서 고정하는 것:
 *   1. 진행률이 암호화 → 업로드 순서로 실제로 흐른다(사용자에게 보여 줄 값).
 *   2. 보낼 본문은 파일 바이트가 아니라 작은 `media_ref` 봉투다 — E2EE 배관을 그대로 탄다.
 *   3. 실패해도 암호문 임시 파일은 지운다(원본 크기 사본이 캐시에 남지 않게).
 */

const mockCalls: string[] = [];
let mockEncryptProgress: ((f: number) => void) | null = null;
let mockUploadProgress: ((f: number) => void) | null = null;
let mockUploadFails = false;
let mockEncryptWait: Promise<void> | null = null;
let mockUploadWait: Promise<void> | null = null;

jest.mock('@/features/media/large-media-transfer', () => ({
  encryptFileToTemp: async (
    _uri: string,
    _size: number,
    _key: Uint8Array,
    onProgress?: (f: number) => void,
  ) => {
    mockCalls.push('encrypt');
    mockEncryptProgress = onProgress ?? null;
    onProgress?.(0.5);
    if (mockEncryptWait !== null) await mockEncryptWait;
    onProgress?.(1);
    return { uri: 'file:///tmp/enc', encryptedSize: 2048, chunkCount: 2 };
  },
  createMediaUpload: async (conversationId: string) => {
    mockCalls.push(`create:${conversationId}`);
    return { media_id: 'm-99', upload: { url: 'https://s3/put', requires_auth: false } };
  },
  uploadEncryptedBlob: async (_dest: unknown, _uri: string, onProgress?: (f: number) => void) => {
    mockCalls.push('upload');
    mockUploadProgress = onProgress ?? null;
    onProgress?.(0.5);
    if (mockUploadWait !== null) await mockUploadWait;
    if (mockUploadFails) throw new Error('업로드 실패');
    onProgress?.(1);
  },
  completeMediaUpload: async () => {
    mockCalls.push('complete');
    return { ok: true };
  },
  deleteTempFile: async () => {
    mockCalls.push('cleanup');
  },
}));

import { act, renderHook } from '@testing-library/react-native';

import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { useNormalLargeVideoSend } from '@/features/chats/use-normal-large-video-send';
import { mediaSendScope, useMediaProgressStore } from '@/features/media/media-progress-store';

const PICKED = {
  uri: 'file:///dcim/video.mp4',
  size: 700 * 1024 * 1024,
  mime: 'video/mp4',
  name: 'video.mp4',
  // 대용량 경로는 미리보기를 싣지 않아 이 약속을 await 하지 않는다 — 픽커가
  // 선택 즉시 돌아오게 하려고 값 대신 promise 가 됐다(`PickedVideoRef` 주석).
  thumbnailTask: Promise.resolve(undefined),
};

beforeEach(() => {
  mockCalls.length = 0;
  mockEncryptProgress = null;
  mockUploadProgress = null;
  mockUploadFails = false;
  mockEncryptWait = null;
  mockUploadWait = null;
  useMediaProgressStore.getState().clearAll();
});

describe('큰 동영상 전송', () => {
  it.each([
    { phase: 'encrypting', fails: false },
    { phase: 'uploading', fails: false },
    { phase: 'uploading', fails: true },
  ])(
    '$phase 중 재진입해도 이어서 표시하고 종료 시 정리한다 (실패=$fails)',
    async ({ phase, fails }) => {
      let finish = () => {};
      const paused = new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (phase === 'encrypting') mockEncryptWait = paused;
      else mockUploadWait = paused;
      mockUploadFails = fails;
      const scope = mediaSendScope('alice', 'room', true);
      const first = await renderHook(() => useNormalLargeVideoSend(scope));
      let sending: Promise<string | null> = Promise.resolve(null);
      await act(async () => {
        sending = first.result.current.prepareLargeVideo('bob', PICKED);
      });
      const key = first.result.current.progressKey;
      expect(key).not.toBeNull();
      expect(first.result.current.progress?.phase).toBe(phase);
      await first.unmount();

      const reopened = await renderHook(() => useNormalLargeVideoSend(scope));
      const otherRoom = await renderHook(() =>
        useNormalLargeVideoSend(mediaSendScope('alice', 'other-room', true)),
      );
      const otherAccount = await renderHook(() =>
        useNormalLargeVideoSend(mediaSendScope('bob', 'room', true)),
      );
      const normalRoom = await renderHook(() =>
        useNormalLargeVideoSend(mediaSendScope('alice', 'room')),
      );
      expect(reopened.result.current.progressKey).toBe(key);
      expect(reopened.result.current.progress?.phase).toBe(phase);
      expect(otherRoom.result.current.progressKey).toBeNull();
      expect(otherAccount.result.current.progressKey).toBeNull();
      expect(normalRoom.result.current.progressKey).toBeNull();
      await act(async () => {
        // 이전 화면의 콜백도 재진입한 화면이 구독하는 진행률을 계속 갱신한다.
        const onProgress = phase === 'encrypting' ? mockEncryptProgress : mockUploadProgress;
        onProgress?.(0.75);
      });
      expect(useMediaProgressStore.getState().progressOf(key!)?.ratio).toBe(0.75);
      let body: string | null = null;
      await act(async () => {
        finish();
        body = await sending;
      });
      expect(body === null).toBe(fails);
      expect(mockCalls.filter((call) => call === 'upload')).toHaveLength(1);
      expect(reopened.result.current.progressKey).toBeNull();
      expect(reopened.result.current.progress).toBeNull();
      expect(useMediaProgressStore.getState().byKey.size).toBe(0);
    },
  );

  it('암호화 → 업로드 → 완료 순서로 진행하고 media_ref 본문을 돌려준다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());

    let body: string | null = null;
    await act(async () => {
      body = await result.current.prepareLargeVideo('r_1', PICKED);
    });

    expect(mockCalls).toEqual(['encrypt', 'create:r_1', 'upload', 'complete', 'cleanup']);
    const payload = decodeMediaRefPayloadOrNull(body ?? '');
    expect(payload).not.toBeNull();
    expect(payload?.media_id).toBe('m-99');
    expect(payload?.size).toBe(PICKED.size);
    expect(payload?.chunk_count).toBe(2);
    // 파일키는 봉투 안에만 있다 — 서버는 블롭 암호문과 이 봉투의 암호문만 본다.
    expect(typeof payload?.file_key).toBe('string');
  });

  it('두 단계 모두 진행률 콜백을 받는다 — 화면에 보여 줄 값이 실제로 흐른다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    await act(async () => {
      await result.current.prepareLargeVideo('r_1', PICKED);
    });

    expect(mockEncryptProgress).not.toBeNull();
    expect(mockUploadProgress).not.toBeNull();
  });

  it('업로드가 실패하면 본문을 안 만들고 임시 파일을 지운다', async () => {
    mockUploadFails = true;
    const { result } = await renderHook(() => useNormalLargeVideoSend());

    let body: string | null = 'x';
    await act(async () => {
      body = await result.current.prepareLargeVideo('r_1', PICKED);
    });

    expect(body).toBeNull();
    expect(mockCalls).toContain('cleanup');
    expect(mockCalls).not.toContain('complete');
    expect(result.current.error?.message).toBe('업로드 실패');
  });

  it('끝나면 진행률은 사라진다(입력창 위 표시가 남지 않게)', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    await act(async () => {
      await result.current.prepareLargeVideo('r_1', PICKED);
    });
    expect(result.current.progress).toBeNull();
  });
});

/**
 * 2026-10-21 — 일반채팅 동영상은 8MB 넘으면 이 경로를 탄다. 그래서 작은 영상처럼 포스터 ·
 * 길이를 봉투에 싣는다(`includePreview`). 비밀채팅은 싣지 않는다.
 */
describe('큰 동영상 · 말풍선 미리보기', () => {
  const THUMB = {
    bytes: new Uint8Array([1, 2, 3, 4]),
    width: 1280,
    height: 720,
    durationMs: 14_000,
  };

  it('includePreview 면 포스터 · 길이를 봉투에 싣는다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    let body: string | null = null;
    await act(async () => {
      body = await result.current.prepareLargeVideo(
        'r_1',
        { ...PICKED, thumbnailTask: Promise.resolve(THUMB) },
        { includePreview: true },
      );
    });
    const payload = decodeMediaRefPayloadOrNull(body ?? '');
    expect(payload?.duration_ms).toBe(14_000);
    expect(payload?.preview).toEqual({ thumb: 'AQIDBA==', width: 1280, height: 720 });
  });

  it('포스터는 암호화와 나란히 만들기 시작한다 — 끝난 뒤에야 시작하면 3초 안에 못 끝난다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    let startedBeforeEncrypt: boolean | null = null;
    const picked = {
      ...PICKED,
      get thumbnailTask() {
        startedBeforeEncrypt ??= mockEncryptProgress === null;
        return Promise.resolve(THUMB);
      },
    };
    await act(async () => {
      await result.current.prepareLargeVideo('r_1', picked, { includePreview: true });
    });
    expect(startedBeforeEncrypt).toBe(true);
  });

  it('포스터가 없는 큰 영상도 픽커가 알려 준 길이는 싣는다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    let body: string | null = null;
    await act(async () => {
      body = await result.current.prepareLargeVideo(
        'r_1',
        { ...PICKED, durationMs: 95_000 },
        { includePreview: true },
      );
    });
    const payload = decodeMediaRefPayloadOrNull(body ?? '');
    expect(payload?.duration_ms).toBe(95_000);
    expect(payload?.preview).toBeUndefined();
  });

  it('포스터가 끝내 안 와도 전송은 멈추지 않는다 — 기다리는 시간이 묶여 있다', async () => {
    jest.useFakeTimers();
    try {
      const { result } = await renderHook(() => useNormalLargeVideoSend());
      let body: string | null = null;
      let done = false;
      await act(async () => {
        void result.current
          .prepareLargeVideo(
            'r_1',
            { ...PICKED, thumbnailTask: new Promise(() => undefined) },
            { includePreview: true },
          )
          .then((b) => {
            body = b;
            done = true;
          });
        await jest.advanceTimersByTimeAsync(3000);
      });
      expect(done).toBe(true);
      expect(decodeMediaRefPayloadOrNull(body ?? '')?.preview).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('비밀채팅(includePreview 없음)은 예전처럼 미리보기 · 길이를 싣지 않는다', async () => {
    const { result } = await renderHook(() => useNormalLargeVideoSend());
    let body: string | null = null;
    await act(async () => {
      body = await result.current.prepareLargeVideo('r_1', {
        ...PICKED,
        durationMs: 95_000,
        thumbnailTask: Promise.resolve(THUMB),
      });
    });
    const parsed = JSON.parse(body ?? '{}') as Record<string, unknown>;
    expect(parsed.duration_ms).toBeUndefined();
    expect(parsed.preview).toBeUndefined();
  });
});

describe('업로드 실패 사유 (2026-10-21)', () => {
  it('413 · 권한 · 그 밖의 실패를 사람이 읽을 문장으로 바꾼다 (상태 코드는 로그에만)', () => {
    const { uploadFailureMessage } = jest.requireActual<
      typeof import('@/features/media/large-media-transfer')
    >('@/features/media/large-media-transfer');
    expect(uploadFailureMessage(413)).toBe('The video is too large for the server to accept.');
    expect(uploadFailureMessage(403)).toContain('permission');
    expect(uploadFailureMessage(500)).toContain('send it again');
    expect(uploadFailureMessage(undefined)).toContain('send it again');
  });

  it('한국어 모드 문구는 그대로다', () => {
    const { useLanguageStore } = jest.requireActual<
      typeof import('@/features/i18n/language-store')
    >('@/features/i18n/language-store');
    useLanguageStore.setState({ language: 'ko' });
    const { uploadFailureMessage } = jest.requireActual<
      typeof import('@/features/media/large-media-transfer')
    >('@/features/media/large-media-transfer');
    expect(uploadFailureMessage(413)).toBe('동영상이 너무 커서 서버가 받지 못했어요.');
    expect(uploadFailureMessage(403)).toContain('권한');
    expect(uploadFailureMessage(500)).toContain('다시 보내 주세요');
  });
});
