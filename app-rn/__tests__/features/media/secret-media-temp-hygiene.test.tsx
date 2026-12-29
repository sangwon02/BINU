/**
 * 비밀방 미디어 평문 임시 파일 위생 (2026-08-06).
 *
 * 배경: 비밀방 뷰어(SecretMediaModal)가 복호 평문을 `normal-media-*` 로 쓰고
 * 아무도 지우지 않아, K_author 회수 후에도 디스크에 평문이 남았다.
 *
 * 커버리지:
 *   1. secretRoom · 임시 파일 prefix 가 `secret-media-`
 *   2. secretRoom · 언마운트 시 임시 파일 삭제
 *   3. secretRoom · 언마운트 후 download 완료 race · 파일 즉시 삭제 · state 미갱신
 *   4. 기본(일반방) · prefix `normal-media-` 유지 · 언마운트 삭제 없음
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockDownloadNormalMedia = jest.fn();
const deletedUris: string[] = [];
const createdUris: string[] = [];
/** sweep 테스트 픽스처 — Directory.list() 가 반환할 엔트리. */
const sweepEntries: { name: string; delete: () => void }[] = [];

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(dirOrUri: string | { uri: string }, name?: string) {
      // new File(uri) (삭제 경로) 와 new File(dir, name) (생성 경로) 둘 다 흉내낸다.
      if (name === undefined) {
        this.uri = typeof dirOrUri === 'string' ? dirOrUri : dirOrUri.uri;
      } else {
        this.uri = `file:///cache/${name}`;
      }
    }
    get parentDirectory() {
      // 파일명만 있는 flat 경로 — 부모는 캐시 루트 (prefix 미매칭 → 디렉터리 삭제 없음).
      return { name: 'cache', delete: () => {} };
    }
    delete = () => {
      deletedUris.push(this.uri);
    };
    create = () => {
      createdUris.push(this.uri);
    };
    open = () => ({
      writeBytes: () => {},
      close: () => {},
    });
  }
  class DirectoryMock {
    name: string;
    constructor(_parent: unknown, name?: string) {
      this.name = name ?? 'cache';
    }
    create = () => {};
    delete = () => {};
    list = () => sweepEntries;
  }
  return {
    File: FileMock,
    Directory: DirectoryMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});

// eslint-disable-next-line import/first
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';

const bodyStub = {
  contentType: 'image/jpeg',
  originalSize: 4,
  attachmentId: 'srv-att-H',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
};
const messageId = new Uint8Array(16).fill(0xbb);

beforeEach(() => {
  mockDownloadNormalMedia.mockReset();
  deletedUris.length = 0;
  createdUris.length = 0;
});

describe('secretRoom 평문 임시 파일 위생', () => {
  it('secretRoom · 파일 prefix 가 secret-media-', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/jpeg',
    });
    const { result } = await renderHook(() =>
      useNormalMediaDownload(bodyStub, messageId, { secretRoom: true }),
    );
    await act(async () => {
      await result.current.download();
    });
    expect(result.current.state).toBe('ready');
    expect(result.current.localUri).toMatch(/secret-media-/);
    expect(result.current.localUri).not.toMatch(/normal-media-/);
  });

  it('secretRoom · 언마운트 시 임시 파일 삭제', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/jpeg',
    });
    const { result, unmount } = await renderHook(() =>
      useNormalMediaDownload(bodyStub, messageId, { secretRoom: true }),
    );
    await act(async () => {
      await result.current.download();
    });
    const uri = result.current.localUri;
    expect(uri).not.toBeNull();
    await act(async () => {
      unmount();
    });
    expect(deletedUris).toContain(uri);
  });

  it('secretRoom · 언마운트 후 download 완료 race · 파일 즉시 삭제', async () => {
    let resolveDl: (v: unknown) => void = () => {};
    mockDownloadNormalMedia.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveDl = r;
        }),
    );
    const { result, unmount } = await renderHook(() =>
      useNormalMediaDownload(bodyStub, messageId, { secretRoom: true }),
    );
    let doneP: Promise<void> = Promise.resolve();
    await act(async () => {
      doneP = result.current.download();
    });
    await act(async () => {
      unmount();
    });
    await act(async () => {
      resolveDl({ bytes: new Uint8Array([9]), contentType: 'image/jpeg' });
      await doneP;
    });
    // 파일은 만들어졌다가(쓰기 완료) 곧바로 지워져야 한다.
    const secretUri = createdUris.find((u) => u.includes('secret-media-'));
    expect(secretUri).toBeDefined();
    expect(deletedUris).toContain(secretUri);
  });

  it('일반방 기본값 · normal-media- prefix · 언마운트 삭제 없음', async () => {
    mockDownloadNormalMedia.mockResolvedValueOnce({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/jpeg',
    });
    const { result, unmount } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    await act(async () => {
      await result.current.download();
    });
    const uri = result.current.localUri;
    expect(uri).toMatch(/normal-media-/);
    // writeToTempFile 은 쓰기 전에 stale 파일을 지우는 자체 delete 를 하므로,
    // 언마운트 "이후" 새 삭제가 없는지만 본다.
    const deletesBeforeUnmount = deletedUris.length;
    await act(async () => {
      unmount();
    });
    expect(deletedUris.length).toBe(deletesBeforeUnmount);
  });
});

describe('시작 sweep · secret-media- prefix 포함', () => {
  // sweep 자체는 RN 런타임 전용 dynamic import 라 jest 로 직행 검증이 안 된다
  // (같은 이유가 use-normal-media-download 의 getFs() require 주석에 있다).
  // 판정 로직을 순수 함수(isSweptTempName)로 추출해 그걸 고정한다.
  it('isSweptTempName · secret-large-* 와 secret-media-* 만 true', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isSweptTempName } = require('@/features/media/large-media-transfer') as {
      isSweptTempName: (name: string) => boolean;
    };
    // ⚠️ 계약이 뒤집혔다 (2026-08-19). 예전엔 blob 캐시도 매 시작 지웠다.
    // 그 파일은 **암호문**이라 지워도 보안 이득이 없고, 지우면 대용량 영상
    // 재다운로드만 강제한다 — 아래 'blob 캐시 · TTL' 스위트가 새 규칙을 고정한다.
    expect(isSweptTempName('secret-large-blob-abc.bin')).toBe(false);
    expect(isSweptTempName('secret-large-enc-123.bin')).toBe(true);
    expect(isSweptTempName('secret-large-plain-123.mp4')).toBe(true);
    expect(isSweptTempName('secret-media-123.jpg')).toBe(true);
    expect(isSweptTempName('secret-media-1-2/계약서.hwp'.split('/')[0] as string)).toBe(true);
    expect(isSweptTempName('normal-media-456.jpg')).toBe(false);
    expect(isSweptTempName('unrelated.txt')).toBe(false);
  });
});

/**
 * 일반방 고아 파일 sweep (2026-08-18).
 *
 * ⚠️ 배경: `writeToTempFile` 이 열 때마다 `Date.now()-난수` 로 새 파일을 만들었고,
 * 일반방 파일은 sweep 대상이 아니라 아무도 안 지웠다. 같은 사진을 열 때마다 사본이
 * 하나씩 쌓여 저장소가 찼다 — 에뮬은 /data 가 94% 까지 차서 APK 설치가 실패했다.
 *
 * ⛔ 이 스위트의 **진짜 목적은 안 지우는 것을 지키는 것**이다. 일반방 캐시는 곧
 * 히스토리다(CDN TTL 30일이 지나면 재다운로드 불가). 그래서 나이나 총량이 아니라
 * **이름 모양**으로만 가른다 — 고정 이름(messageId hex)을 하나라도 지우면 사용자는
 * 되찾을 수 없는 사진을 잃는다. 아래 false 단언들이 그 방어선이다.
 */
describe('일반방 고아 파일 판정 · isOrphanedNormalMediaName', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { isOrphanedNormalMediaName } = require('@/features/media/large-media-transfer') as {
    isOrphanedNormalMediaName: (name: string) => boolean;
  };

  it('옛 난수 이름은 고아다 — 아무도 그 이름을 다시 계산할 수 없다', () => {
    expect(isOrphanedNormalMediaName('normal-media-1723980000000-482913.jpg')).toBe(true);
    expect(isOrphanedNormalMediaName('normal-media-1723980000000-482913.mp4')).toBe(true);
    // 원본 파일명을 살리려고 판 디렉터리(확장자 없음)도 같은 모양이다.
    expect(isOrphanedNormalMediaName('normal-media-1723980000000-482913')).toBe(true);
  });

  it('⛔ 고정 이름(messageId hex)은 절대 지우지 않는다 — 되찾을 수 없는 사진이다', () => {
    const hex = 'ab'.repeat(16);
    expect(isOrphanedNormalMediaName(`normal-media-${hex}.jpg`)).toBe(false);
    expect(isOrphanedNormalMediaName(`normal-media-${hex}`)).toBe(false);
    // hex 는 숫자만으로도 이루어질 수 있다 — 그래도 `숫자-숫자` 모양이 아니라 안전하다.
    expect(isOrphanedNormalMediaName(`normal-media-${'12'.repeat(16)}.jpg`)).toBe(false);
  });

  it('다른 prefix 는 이 판정의 소관이 아니다', () => {
    expect(isOrphanedNormalMediaName('secret-media-1-2.jpg')).toBe(false);
    expect(isOrphanedNormalMediaName('secret-large-plain-1-2.mp4')).toBe(false);
    expect(isOrphanedNormalMediaName('1723980000000-482913.jpg')).toBe(false);
    expect(isOrphanedNormalMediaName('unrelated.txt')).toBe(false);
  });

  it('두 판정은 서로 겹치지 않는다 — 같은 이름이 양쪽 true 면 규칙이 꼬인 것이다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isSweptTempName } = require('@/features/media/large-media-transfer') as {
      isSweptTempName: (name: string) => boolean;
    };
    for (const name of [
      'normal-media-1723980000000-482913.jpg',
      `normal-media-${'ab'.repeat(16)}.jpg`,
      'secret-media-123.jpg',
      'secret-large-blob-abc.bin',
    ]) {
      expect(isSweptTempName(name) && isOrphanedNormalMediaName(name)).toBe(false);
    }
  });
});

/**
 * 대용량 영상의 **암호문 blob 캐시**는 시작 sweep 이 지우지 않는다.
 *
 * ⚠️ 회귀 (2026-08-19): `blobCacheName` 은 mediaId 로 이름이 고정이라 한 세션 안에서는
 * 재사용됐고, `LargeVideoContent` 의 언마운트 정리도 복호 평문만 지우고 blob 은
 * 남겼다 — 주석에도 "a re-open reuses it instead of re-downloading" 라고 의도가
 * 적혀 있었다. 그런데 시작 sweep 이 `secret-large-*` 를 **전부** 지워서, 앱을 껐다
 * 켜면 같은 영상을 처음부터 다시 받았다. 제보: "영상 처음에 다운 받으면 1시간 이내로
 * 다시 열면 다시 다운 받을 필요 없이".
 *
 * 이 파일은 **평문이 아니라 암호문**이다 — 열쇠는 봉투에 있지 파일에 없다. 지워도
 * 보안 이득이 없고 K_author 회수를 무력화하지도 않는다. 그래서 "평문은 뷰어 수명
 * 만큼만" 규율에서 분리하고 TTL 로 관리한다.
 */
describe('암호문 blob 캐시 · TTL', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('@/features/media/large-media-transfer') as {
    isSweptTempName: (n: string) => boolean;
    isStaleBlobCache: (n: string, m: number | undefined, now: number, ttl?: number) => boolean;
    BLOB_CACHE_TTL_MS: number;
  };
  const BLOB = 'secret-large-blob-abc123.bin';
  const NOW = 1_700_000_000_000;

  it('blob 캐시는 sweep 의 일괄 삭제 대상이 아니다 — 이게 회귀 지점이다', () => {
    expect(mod.isSweptTempName(BLOB)).toBe(false);
  });

  it('평문·전송 임시 파일은 여전히 매 시작 지운다', () => {
    expect(mod.isSweptTempName('secret-large-plain-123.mp4')).toBe(true);
    expect(mod.isSweptTempName('secret-large-enc-123.bin')).toBe(true);
    expect(mod.isSweptTempName('secret-large-dl-123.bin')).toBe(true);
    expect(mod.isSweptTempName('secret-media-123.jpg')).toBe(true);
  });

  it('TTL 안이면 남긴다 — 1시간 뒤 재생은 재다운로드가 없어야 한다', () => {
    const oneHour = 60 * 60 * 1000;
    expect(mod.isStaleBlobCache(BLOB, NOW - oneHour, NOW)).toBe(false);
    // 요청받은 1시간을 여유 있게 덮는지 못박는다.
    expect(mod.BLOB_CACHE_TTL_MS).toBeGreaterThan(oneHour);
  });

  it('TTL 을 넘기면 지운다 — 디스크가 무한히 늘지 않는다', () => {
    expect(mod.isStaleBlobCache(BLOB, NOW - mod.BLOB_CACHE_TTL_MS - 1, NOW)).toBe(true);
  });

  it('시각을 모르면 남긴다 — 방금 받은 영상을 지우는 쪽이 더 나쁘다', () => {
    expect(mod.isStaleBlobCache(BLOB, undefined, NOW)).toBe(false);
  });

  it('blob 이 아닌 이름에는 관여하지 않는다', () => {
    expect(mod.isStaleBlobCache('secret-large-plain-1.mp4', 0, NOW)).toBe(false);
    expect(mod.isStaleBlobCache('normal-media-1-2.jpg', 0, NOW)).toBe(false);
  });
});
