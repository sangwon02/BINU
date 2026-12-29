/**
 * 받는 쪽 진행률의 **수명 규율** — 링이 유령이 되거나, 사라진 화면 뒤에서 전송이
 * 계속 도는 것을 막는 자리.
 *
 * 여기서 고정하는 것:
 *   1. 언마운트(방 나가기 · 뷰어 닫기 · FlatList 윈도우 밖)는 진행 중인 다운로드를
 *      **실제로 abort** 한다 — 예전엔 스토어 엔트리만 지우고 네이티브 다운로드는
 *      수백 MB 를 끝까지 받았다(사용자가 보는 것과 실제가 어긋났다)
 *   2. 언마운트 뒤 도착한 실패가 **주인 없는 엔트리를 되살리지 않는다** — 그 엔트리는
 *      아무도 못 지워서 다시 그릴 때마다 '받는 중 실패' 링이 사진을 영구히 덮었다
 *   3. 다운로드를 **시작하지 않은** 인스턴스(비밀방 previewOnly 말풍선)는 언마운트해도
 *      같은 키를 받는 중인 다른 인스턴스(모달 뷰어)의 엔트리를 지우지 않는다
 *   4. 복호로 넘어간 뒤 늦게 도착한 다운로드 프레임이 '푸는 중' 에 없는 퍼센트를
 *      지어내지 않는다
 *   5. 링 밑 바이트가 평문 크기(봉투 값)로 고정된다 — 네이티브가 보고하는 암호문
 *      크기로 도중에 커지지 않고, 복호 단계에서는 비워진다
 *
 * ⚠️ 테스트 규율 두 가지 (안 지키면 **다음 케이스**가 엉뚱한 곳에서 깨진다):
 *   - 모든 케이스는 끝나기 전에 진행 중인 다운로드 promise 를 반드시 정착시킨다(`settle`).
 *   - 진행률 콜백은 `await act(async () => …)` 안에서 부른다. 동기 `act(() => …)` 로
 *     부르면 act 스코프가 뒤엉켜 다음 `renderHook` 의 effect 가 흐르지 않고
 *     `result.current` 가 null 로 남는다(RNTL 은 result 를 effect 에서 채운다).
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockDownloadNormalMedia = jest.fn();

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(dirOrUri: string | { uri: string }, name?: string) {
      this.uri = name === undefined ? String(dirOrUri) : `file:///cache/${name}`;
    }
    get parentDirectory() {
      return { name: 'cache', delete: () => {} };
    }
    delete = () => {};
    create = () => {};
    open = () => ({ writeBytes: () => {}, close: () => {} });
  }
  class DirectoryMock {
    name = 'cache';
    create = () => {};
    delete = () => {};
    list = () => [];
  }
  return {
    File: FileMock,
    Directory: DirectoryMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});

// eslint-disable-next-line import/first
import {
  mediaDownloadProgressKey,
  useNormalMediaDownload,
} from '@/features/chats/use-normal-media-download';
// eslint-disable-next-line import/first
import { useMediaProgressStore } from '@/features/media/media-progress-store';

/** `downloadNormalMedia` 가 실제로 받는 훅 묶음(진행률 sink · 취소 signal). */
interface CapturedHooks {
  signal: AbortSignal;
  onDownloadProgress: (p: { fraction: number; bytesDone: number; bytesTotal: number }) => void;
  onDecryptStart: () => void;
}

const ORIGINAL_SIZE = 12_000_000;
const bodyStub = {
  contentType: 'image/jpeg',
  originalSize: ORIGINAL_SIZE,
  attachmentId: 'srv-att-P',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
};
const messageId = new Uint8Array(16).fill(0x5a);
const KEY = mediaDownloadProgressKey(messageId);

beforeEach(() => {
  mockDownloadNormalMedia.mockReset();
  useMediaProgressStore.getState().clearAll();
});

/** 스스로 끝나지 않는 다운로드 — 훅 묶음을 붙잡아 두고 테스트가 직접 정착시킨다. */
function pendingDownload() {
  let captured: CapturedHooks | null = null;
  let rejectFn: (e: unknown) => void = () => {};
  mockDownloadNormalMedia.mockImplementation((_body, _mid, hooks: CapturedHooks) => {
    captured = hooks;
    return new Promise((_resolve, reject) => {
      rejectFn = reject;
    });
  });
  return {
    hooks: (): CapturedHooks => {
      if (captured === null) throw new Error('download() 가 아직 안 불렸다');
      return captured;
    },
    reject: (e: unknown) => rejectFn(e),
  };
}

/**
 * `download()` 를 띄우고 그 promise 를 돌려준다(테스트가 끝에서 정착시킨다).
 *
 * ⚠️ promise 를 **객체에 싸서** 돌려준다. 그냥 반환하면 `await startDownload(...)` 가
 * thenable 을 흡수해(Promise 채택) 끝나지 않는 다운로드를 그 자리에서 기다린다.
 */
async function startDownload(start: () => Promise<void>): Promise<{ pending: Promise<void> }> {
  let p: Promise<void> = Promise.resolve();
  await act(async () => {
    p = start();
  });
  await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalled());
  return { pending: p };
}

/** 진행 중인 다운로드를 끝내고 훅의 catch 까지 흘려 보낸다. */
async function settle(
  dl: ReturnType<typeof pendingDownload>,
  pending: Promise<void>,
): Promise<void> {
  await act(async () => {
    dl.reject(new Error('테스트 종료'));
    await pending;
  });
}

describe('언마운트 · 진행 중인 다운로드를 실제로 끊는다', () => {
  it('언마운트가 AbortController 를 abort 하고 엔트리를 회수한다', async () => {
    const dl = pendingDownload();
    const { result, unmount } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    const { pending } = await startDownload(() => result.current.download());

    expect(dl.hooks().signal.aborted).toBe(false);
    expect(useMediaProgressStore.getState().progressOf(KEY)).not.toBeNull();

    await act(async () => {
      unmount();
    });

    // 이게 없으면 방을 나가도 100MB 가 계속 내려온다.
    expect(dl.hooks().signal.aborted).toBe(true);
    expect(useMediaProgressStore.getState().progressOf(KEY)).toBeNull();
    await settle(dl, pending);
  });

  it('언마운트 뒤 늦게 도착한 실패가 유령 엔트리를 만들지 않는다', async () => {
    const dl = pendingDownload();
    const { result, unmount } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    const { pending } = await startDownload(() => result.current.download());
    await act(async () => {
      unmount();
    });

    // 네트워크가 끊겼다 — 언마운트 이후 도착하는 실패다.
    await settle(dl, pending);

    expect(useMediaProgressStore.getState().progressOf(KEY)).toBeNull();
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
  });

  it('실패 엔트리는 남지만, 그 뒤 언마운트가 회수한다', async () => {
    mockDownloadNormalMedia.mockRejectedValueOnce(new Error('digest mismatch'));
    const { result, unmount } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    await act(async () => {
      await result.current.download();
    });
    // 링이 '받는 중 실패 · 다시 시도' 를 그릴 근거가 화면에 남아야 한다.
    expect(useMediaProgressStore.getState().progressOf(KEY)?.failure).toBeDefined();

    await act(async () => {
      unmount();
    });
    expect(useMediaProgressStore.getState().progressOf(KEY)).toBeNull();
  });
});

describe('소유권 · 두 인스턴스가 같은 recv 키를 볼 때', () => {
  it('다운로드를 시작하지 않은 말풍선이 언마운트돼도 모달의 링이 살아남는다', async () => {
    const dl = pendingDownload();
    // 모달 뷰어 — 실제로 받는 쪽.
    const viewer = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    // 스레드 말풍선 — previewOnly 라 download() 를 한 번도 부르지 않는다.
    const bubble = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));

    const { pending } = await startDownload(() => viewer.result.current.download());
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
    expect(useMediaProgressStore.getState().progressOf(KEY)).not.toBeNull();

    // FlatList 가 그 row 를 윈도우 밖으로 밀어 냈다.
    await act(async () => {
      bubble.unmount();
    });

    // 예전엔 여기서 모달이 받는 중이던 엔트리가 사라져 전체 화면 링이 증발했다.
    expect(useMediaProgressStore.getState().progressOf(KEY)).not.toBeNull();
    expect(dl.hooks().signal.aborted).toBe(false);

    await act(async () => {
      viewer.unmount();
    });
    expect(useMediaProgressStore.getState().progressOf(KEY)).toBeNull();
    await settle(dl, pending);
  });
});

describe('단계 경계 · 늦게 도착한 다운로드 프레임', () => {
  it('복호 전환 뒤 도착한 progress 가 푸는 중에 퍼센트를 지어내지 않는다', async () => {
    const dl = pendingDownload();
    const { result } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    const { pending } = await startDownload(() => result.current.download());

    const hooks = dl.hooks();
    await act(async () => {
      hooks.onDownloadProgress({ fraction: 0.5, bytesDone: 1, bytesTotal: 2 });
      hooks.onDecryptStart();
      // 네이티브 큐에 남아 있던 마지막 프레임 — `downloadNormalMedia` 가 복호 직전
      // 한 프레임을 양보하는 그 창에서 실제로 도착한다.
      hooks.onDownloadProgress({ fraction: 1, bytesDone: 2, bytesTotal: 2 });
    });

    const entry = useMediaProgressStore.getState().progressOf(KEY);
    expect(entry?.phase).toBe('decrypting');
    // ratio 가 1 로 박히면 링이 '푸는 중 100%' 로 멈춘 채 복호가 끝날 때까지 서 있는다.
    expect(entry?.ratio).toBeNull();
    await settle(dl, pending);
  });

  it('링 밑 바이트는 봉투의 원본 크기로 고정되고, 복호 단계에서는 비워진다', async () => {
    const dl = pendingDownload();
    const { result } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    const { pending } = await startDownload(() => result.current.download());

    const hooks = dl.hooks();
    await act(async () => {
      // 네이티브는 **암호문** 크기(패딩+GCM 태그)를 보고한다 — 원본보다 크다.
      hooks.onDownloadProgress({
        fraction: 0.5,
        bytesDone: ORIGINAL_SIZE / 2 + 8,
        bytesTotal: ORIGINAL_SIZE + 16,
      });
    });
    const mid = useMediaProgressStore.getState().progressOf(KEY);
    // 총량이 도중에 커지면 보조 문구가 '12.0MB' → '12.3MB' 로 슬쩍 자란다.
    expect(mid?.bytesTotal).toBe(ORIGINAL_SIZE);
    expect(mid?.bytesDone).toBe(ORIGINAL_SIZE / 2);

    await act(async () => {
      hooks.onDecryptStart();
    });
    const after = useMediaProgressStore.getState().progressOf(KEY);
    expect(after?.bytesDone).toBeUndefined();
    expect(after?.bytesTotal).toBeUndefined();
    await settle(dl, pending);
  });
});
