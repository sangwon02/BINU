/**
 * 일반방 미디어는 **한 번 받으면 다시 안 받는다.**
 *
 * ⚠️ 회귀 (2026-08-18): 같은 사진을 열 때마다 CDN 재다운로드 + 재복호가 돌았다 —
 * 사용자 제보: "미디어 받고 나갔다가 다시 누르면 다시 다운받으면서 다시 로딩되는데".
 *
 * 원인은 캐시가 없어서가 아니라 **조회가 없어서**였다. `writeToTempFile` 이 매번
 * `Date.now()-난수` 로 새 파일을 만들었고, 일반방 파일은 시작 sweep 대상이 아니라
 * 디스크에 남는데도 아무도 그것을 다시 찾지 않았다. 증상이 둘이었다:
 *   1. 열 때마다 네트워크 + 복호
 *   2. 열 때마다 사본이 하나씩 쌓이고 아무도 안 지움
 *
 * 그래서 이 스위트가 지키는 핵심은 **write 와 find 의 경로 계산이 같다**는 것이다.
 * 갈라지면 조회는 늘 빗나가고 증상은 고치기 전과 똑같아진다 — 그리고 조용하다.
 *
 * 비밀방은 반대 규율이다: 평문은 뷰어 수명만큼만 존재해야 하므로 캐시를 **쓰지도
 * 찾지도 않는다**. 그 경계가 무너지면 K_author 회수가 디스크의 평문 사본 앞에서
 * 무력해진다.
 */

import { act, renderHook } from '@testing-library/react-native';

const mockDownloadNormalMedia = jest.fn();

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));

jest.mock('expo-file-system', () => {
  /** 디스크에 실제로 존재하는 파일 uri 집합 — 테스트가 들여다본다. */
  const files = new Set<string>();
  class DirectoryMock {
    uri: string;
    name: string;
    constructor(base: unknown, name: string) {
      const prefix = typeof base === 'string' ? base : ((base as { uri: string }).uri ?? '');
      this.uri = `${prefix}/${name}`;
      this.name = name;
    }
    create() {}
  }
  class FileMock {
    uri: string;
    constructor(base: unknown, name: string) {
      const prefix = typeof base === 'string' ? base : ((base as { uri: string }).uri ?? '');
      this.uri = `${prefix}/${name}`;
    }
    get exists(): boolean {
      return files.has(this.uri);
    }
    delete() {
      files.delete(this.uri);
    }
    create() {
      files.add(this.uri);
    }
    open() {
      return { writeBytes: () => {}, close: () => {} };
    }
  }
  return {
    File: FileMock,
    Directory: DirectoryMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
    __files: files,
  };
});

// eslint-disable-next-line import/first
import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';
// eslint-disable-next-line import/first
import {
  findCachedNormalMedia,
  normalMediaCacheKey,
  useNormalMediaDownload,
  writeToTempFile,
} from '@/features/chats/use-normal-media-download';

const fsMock = jest.requireMock('expo-file-system') as { __files: Set<string> };

const body = {
  contentType: 'image/jpeg',
  originalSize: 4,
  attachmentId: 'srv-att-1',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
};
const messageId = new Uint8Array(16).fill(0xab);

beforeEach(() => {
  mockDownloadNormalMedia.mockReset();
  fsMock.__files.clear();
  useSecretPlaintextCache.setState({ entries: new Map(), version: 0 });
});

describe('normalMediaCacheKey', () => {
  it('봉투 messageId 의 hex — 같은 메시지는 언제나 같은 키', () => {
    expect(normalMediaCacheKey(messageId)).toBe('ab'.repeat(16));
    expect(normalMediaCacheKey(messageId)).toBe(normalMediaCacheKey(new Uint8Array(16).fill(0xab)));
  });

  it('다른 메시지는 다른 키', () => {
    expect(normalMediaCacheKey(new Uint8Array(16).fill(0x01))).not.toBe(
      normalMediaCacheKey(messageId),
    );
  });
});

describe('write ↔ find 경로 일치 (이 기능의 급소)', () => {
  it('이름 없이 쓴 파일을 그대로 찾는다', async () => {
    const key = normalMediaCacheKey(messageId);
    const written = await writeToTempFile(
      new Uint8Array([1, 2, 3]),
      'image/jpeg',
      undefined,
      'normal-media-',
      key,
    );

    expect(findCachedNormalMedia(key, 'image/jpeg')).toBe(written);
  });

  it('원본 파일명으로 쓴 파일도 그대로 찾는다 (하위 디렉터리 경로)', async () => {
    const key = normalMediaCacheKey(messageId);
    const written = await writeToTempFile(
      new Uint8Array([1, 2, 3]),
      'application/pdf',
      '계약서.pdf',
      'normal-media-',
      key,
    );

    expect(findCachedNormalMedia(key, 'application/pdf', '계약서.pdf')).toBe(written);
  });

  it('키가 고정이라 다시 써도 같은 경로다 — 사본이 쌓이지 않는다', async () => {
    const key = normalMediaCacheKey(messageId);
    const a = await writeToTempFile(
      new Uint8Array([1]),
      'image/jpeg',
      undefined,
      'normal-media-',
      key,
    );
    const b = await writeToTempFile(
      new Uint8Array([2]),
      'image/jpeg',
      undefined,
      'normal-media-',
      key,
    );

    expect(b).toBe(a);
    expect(fsMock.__files.size).toBe(1);
  });

  it('키를 안 주면 예전처럼 매번 새 경로다 (비밀방 규율)', async () => {
    const a = await writeToTempFile(new Uint8Array([1]), 'image/jpeg', undefined, 'secret-media-');
    const b = await writeToTempFile(new Uint8Array([2]), 'image/jpeg', undefined, 'secret-media-');

    expect(b).not.toBe(a);
  });

  it('없는 파일은 null — 조회 실패는 미스와 같다', () => {
    expect(findCachedNormalMedia('deadbeef', 'image/jpeg')).toBeNull();
    expect(findCachedNormalMedia('', 'image/jpeg')).toBeNull();
  });
});

describe('useNormalMediaDownload · 캐시 적중', () => {
  it('이미 받아 둔 파일이 있으면 네트워크를 아예 안 탄다', async () => {
    // 1회차: 받아서 캐시에 남긴다.
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([9, 9, 9]),
      contentType: 'image/jpeg',
    });
    const first = await renderHook(() => useNormalMediaDownload(body, messageId));
    await act(async () => {
      await first.result.current.download();
    });
    expect(first.result.current.state).toBe('ready');
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
    const cachedUri = first.result.current.localUri;
    await first.unmount();

    // 2회차: 방을 나갔다 다시 들어와 같은 미디어를 연 상황.
    const second = await renderHook(() => useNormalMediaDownload(body, messageId));
    await act(async () => {
      await second.result.current.download();
    });

    expect(second.result.current.state).toBe('ready');
    expect(second.result.current.localUri).toBe(cachedUri);
    // 회귀 지점: 여기서 2가 되면 다시 받고 있는 것이다.
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
  });

  it('비밀방은 캐시를 찾지 않는다 — 평문은 뷰어 수명만큼만', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: 'image/jpeg',
    });
    const first = await renderHook(() =>
      useNormalMediaDownload(body, messageId, { secretRoom: true }),
    );
    await act(async () => {
      await first.result.current.download();
    });
    await first.unmount();

    const second = await renderHook(() =>
      useNormalMediaDownload(body, messageId, { secretRoom: true }),
    );
    await act(async () => {
      await second.result.current.download();
    });

    // 두 번 다 받아야 한다. 여기서 1이 되면 평문이 디스크에서 재사용된 것이다.
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(2);
  });

  it('일반방이 남긴 캐시를 비밀방이 주워 쓰지 않는다', async () => {
    // 같은 messageId 로 일반방이 먼저 캐시를 만들어 둔 상황.
    await writeToTempFile(
      new Uint8Array([7]),
      'image/jpeg',
      undefined,
      'normal-media-',
      normalMediaCacheKey(messageId),
    );
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: 'image/jpeg',
    });

    const view = await renderHook(() =>
      useNormalMediaDownload(body, messageId, { secretRoom: true }),
    );
    await act(async () => {
      await view.result.current.download();
    });

    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
  });
});

/**
 * 비밀방은 **디스크가 아니라 RAM** 으로 빨라진다.
 *
 * 평문 임시 파일의 수명은 그대로 뷰어 수명이다(언마운트 즉시 삭제 + 시작 sweep).
 * 대신 복호된 바이트가 방 수명만큼 RAM 에 남아, 다시 열 때 네트워크·복호를 건너뛰고
 * 임시 파일만 다시 쓴다. 디스크 노출 창을 늘리지 않으면서 체감을 즉시로 만든다.
 */
describe('useNormalMediaDownload · 비밀방 RAM 캐시', () => {
  it('방 축을 주면 두 번째 열기는 네트워크를 안 탄다', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9, 9, 9]),
      contentType: 'image/jpeg',
    });
    const opts = { secretRoom: true, secretRoomId: 'sd_room1' };

    const first = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await first.result.current.download();
    });
    expect(first.result.current.state).toBe('ready');
    await first.unmount();

    const second = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await second.result.current.download();
    });

    expect(second.result.current.state).toBe('ready');
    // 회귀 지점: 2가 되면 다시 받고 다시 복호하고 있는 것이다.
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
  });

  it('방을 나가 캐시가 비면 다시 받는다 — 수명이 실제로 방에 묶여 있다', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9, 9, 9]),
      contentType: 'image/jpeg',
    });
    const opts = { secretRoom: true, secretRoomId: 'sd_room1' };

    const first = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await first.result.current.download();
    });
    await first.unmount();

    // 방 나가기 = clearConversation (스레드 언마운트가 부르는 것과 같은 호출).
    useSecretPlaintextCache.getState().clearConversation('sd_room1');

    const second = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await second.result.current.download();
    });

    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(2);
  });

  it('RAM 캐시가 뷰어의 바이트와 배열을 공유하지 않는다', async () => {
    // 공유하면 방을 나갈 때의 zeroize 가 뷰어가 들고 있던 바이트까지 0 으로 만든다.
    const downloaded = new Uint8Array([9, 9, 9]);
    mockDownloadNormalMedia.mockResolvedValue({ bytes: downloaded, contentType: 'image/jpeg' });

    const view = await renderHook(() =>
      useNormalMediaDownload(body, messageId, { secretRoom: true, secretRoomId: 'sd_room1' }),
    );
    await act(async () => {
      await view.result.current.download();
    });

    useSecretPlaintextCache.getState().clearConversation('sd_room1');

    expect(Array.from(downloaded)).toEqual([9, 9, 9]);
    await view.unmount();
  });

  it('방 축이 없으면 예전 동작 — 안전한 쪽으로 떨어진다', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: 'image/jpeg',
    });
    const opts = { secretRoom: true };

    const first = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await first.result.current.download();
    });
    await first.unmount();

    const second = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await second.result.current.download();
    });

    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(2);
    expect(useSecretPlaintextCache.getState().entries.size).toBe(0);
  });
});

// ─── 다시 들어와도 "받으라"고 하지 않는다 ────────────────────────────────────
//
// ⚠️ 회귀 (2026-08-30 실기기 제보): "채팅방을 안 나가면 처음 다운받았으면 다운받는
// UI 가 안 뜨는데, 채팅방을 나가거나 앱을 껐다 키면 이 문제가 있어."
//
// 위 스위트가 지킨 것은 `download()` 가 캐시를 **찾는다**는 것이고, 여기서 지키는 것은
// 훅이 **처음 렌더부터 그것을 안다**는 것이다. 둘은 다르다. 캐시 조회가 `download()`
// 안에만 있으면 파일이 디스크에 멀쩡히 있어도 훅은 `idle` 로 시작하고, UI 는 다운로드
// 버튼을 다시 그린다 — 눌러야만 `ready` 가 된다. 방에 머무는 동안에는 state 가 살아
// 있어 증상이 안 보이고, 언마운트(방 나가기 · 앱 재시작) 후에만 드러난다.
describe('useNormalMediaDownload · 재마운트 시 캐시 인지', () => {
  it('이미 받아 둔 파일이면 · download() 없이 · 첫 렌더부터 ready', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/jpeg',
    });

    // 1회차 — 실제로 받는다.
    const first = await renderHook(() => useNormalMediaDownload(body, messageId));
    expect(first.result.current.state).toBe('idle');
    await act(async () => {
      await first.result.current.download();
    });
    expect(first.result.current.state).toBe('ready');
    const uri = first.result.current.localUri;
    expect(uri).not.toBeNull();
    await first.unmount();

    // 2회차(방을 나갔다 다시 들어옴) — download() 를 **부르지 않는다.**
    // 고치기 전에는 여기가 'idle' 이라 다운로드 UI 가 다시 떴다.
    const second = await renderHook(() => useNormalMediaDownload(body, messageId));
    expect(second.result.current.state).toBe('ready');
    expect(second.result.current.localUri).toBe(uri);
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
    await second.unmount();
  });

  it('원본 파일명으로 받은 것도 재마운트에서 알아본다', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([1]),
      contentType: 'application/pdf',
    });
    const docBody = { ...body, contentType: 'application/pdf' };
    const opts = { fileName: '계약서.pdf' };

    const first = await renderHook(() => useNormalMediaDownload(docBody, messageId, opts));
    await act(async () => {
      await first.result.current.download();
    });
    const uri = first.result.current.localUri;
    await first.unmount();

    const second = await renderHook(() => useNormalMediaDownload(docBody, messageId, opts));
    expect(second.result.current.state).toBe('ready');
    expect(second.result.current.localUri).toBe(uri);
    await second.unmount();
  });

  it('받은 적 없으면 idle 로 시작한다 — 없는 파일을 ready 로 속이지 않는다', async () => {
    const view = await renderHook(() => useNormalMediaDownload(body, messageId));
    expect(view.result.current.state).toBe('idle');
    expect(view.result.current.localUri).toBeNull();
    await view.unmount();
  });

  it('비밀방은 재마운트에서도 ready 로 시작하지 않는다 — 평문 재사용 금지', async () => {
    mockDownloadNormalMedia.mockResolvedValue({
      bytes: new Uint8Array([9]),
      contentType: 'image/jpeg',
    });
    const opts = { secretRoom: true };

    const first = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    await act(async () => {
      await first.result.current.download();
    });
    await first.unmount();

    const second = await renderHook(() => useNormalMediaDownload(body, messageId, opts));
    expect(second.result.current.state).toBe('idle');
    expect(second.result.current.localUri).toBeNull();
    await second.unmount();
  });
});
