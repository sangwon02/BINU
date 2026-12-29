/**
 * normal-media-picker · thin wrapper tests.
 *
 * 커버리지:
 *   1. pickNormalImages + readPickedImage · asset → { bytes, contentType, originalSize }
 *   2. pickNormalImages · 권한을 묻지 않는다
 *   3. pickNormalImages · 취소 → null
 *   4. readPickedImage · 크기 초과 → MediaPickerTooLarge
 *   4-1. readPickedImage · 인라인 미리보기 탑재 · 생성 실패해도 전송 진행(fail-open)
 *   4-2'. pickNormalImages · 여러 장 · 고른 순서 · 한도
 *   4-3. pickNormalCameraPhoto · 권한 거부 → CameraPermissionDenied · 취소 → null
 *   4-2. pickNormalVideo · 포스터 + 길이 탑재 · 실패해도 전송 진행
 *   5. pickNormalDocument · asset → { bytes, contentType, originalSize }
 *   6. pickNormalDocument · 취소 → null
 *   7. recordNormalVoiceMessage · driver 주입 · 성공
 *   8. recordNormalVoiceMessage · driver 미주입 · throw
 *   9. recordNormalVoiceMessage · 취소 → null
 */

const mockRequestMediaLibraryPermissions = jest.fn();
const mockLaunchImageLibrary = jest.fn();
const mockRequestCameraPermissions = jest.fn();
const mockLaunchCamera = jest.fn();
const mockGetDocumentAsync = jest.fn();
const mockReadPickedBytes = jest.fn();
const mockBuildPickedThumbnail = jest.fn();

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: () => mockRequestMediaLibraryPermissions(),
  launchImageLibraryAsync: (opts?: unknown) => mockLaunchImageLibrary(opts),
  requestCameraPermissionsAsync: () => mockRequestCameraPermissions(),
  launchCameraAsync: (opts?: unknown) => mockLaunchCamera(opts),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (opts?: unknown) => mockGetDocumentAsync(opts),
}));
jest.mock('@/features/media/read-picked-bytes', () => ({
  readPickedBytes: (...args: unknown[]) => mockReadPickedBytes(...args),
}));
jest.mock('@/features/media/media-thumbnail', () => ({
  buildPickedThumbnail: (...args: unknown[]) => mockBuildPickedThumbnail(...args),
}));

// eslint-disable-next-line import/first
import { Platform } from 'react-native';

import { MEDIA_THUMBNAIL_FORMAT } from '@/crypto/normal/media/media';
import { DRM_MAX_BYTES } from '@/features/media/drm-policy';
import {
  CameraPermissionDenied,
  MediaPickerTooLarge,
  pickNormalCameraPhoto,
  pickNormalDocument,
  pickNormalDocuments,
  pickNormalImages,
  readPickedDocument,
  pickNormalVideo,
  readPickedImage,
  recordNormalVoiceMessage,
  resetNormalVoiceRecorderDriver,
  setNormalVoiceRecorderDriver,
  pickNormalVideoRefs,
  previewWithinWait,
  VIDEO_PREVIEW_WAIT_MS,
} from '@/features/media/normal-media-picker';

beforeEach(() => {
  mockRequestMediaLibraryPermissions.mockReset();
  mockLaunchImageLibrary.mockReset();
  mockRequestCameraPermissions.mockReset();
  mockLaunchCamera.mockReset();
  mockGetDocumentAsync.mockReset();
  mockReadPickedBytes.mockReset();
  mockBuildPickedThumbnail.mockReset();
  mockBuildPickedThumbnail.mockResolvedValue(undefined);
  resetNormalVoiceRecorderDriver();
});

/** 사진 한 장 = 여러 장 고르기 + 한 장 읽기(첨부 메뉴가 쓰는 흐름 그대로). */
async function pickOneImage(protectWithDrm = false) {
  const assets = await pickNormalImages(10);
  return assets === null ? null : readPickedImage(assets[0]!, protectWithDrm);
}

describe('pickNormalImages + readPickedImage', () => {
  it('여러 장을 고른 순서대로 한도까지만 돌려준다', async () => {
    const asset = (n: number) => ({ uri: `file:///${n}.jpg`, width: 1, height: 1 });
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [asset(1), asset(2), asset(3)],
    });
    const out = await pickNormalImages(2);
    expect(out?.map((a) => a.uri)).toEqual(['file:///1.jpg', 'file:///2.jpg']);
    expect(mockLaunchImageLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        allowsMultipleSelection: true,
        selectionLimit: 2,
        orderedSelection: true,
      }),
    );
    // 고르기만 한다 — 파일은 보낼 차례에 한 장씩 읽는다.
    expect(mockReadPickedBytes).not.toHaveBeenCalled();
  });

  it('허용 · 픽업 · bytes 반환', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/a.jpg', mimeType: 'image/jpeg' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
    const out = await pickOneImage();
    expect(out).not.toBeNull();
    expect(out!.contentType).toBe('image/jpeg');
    expect(out!.originalSize).toBe(3);
    expect(Array.from(out!.bytes)).toEqual([1, 2, 3]);
  });

  // 2026-08: 예전엔 여기서 권한을 먼저 물었고, 거부면 조용히 null 이었다. SDK 56 의
  // `launchImageLibraryAsync` 는 양쪽 플랫폼 모두 권한이 필요 없는데(iOS PHPicker ·
  // 안드로이드 Photo Picker), 그 물음 때문에 한 번 "허용 안 함" 을 누른 아이폰에서는
  // 사진 첨부가 영영 아무 반응 없는 상태가 됐다 — 다시 묻지도 않기 때문이다.
  it('권한을 묻지 않고 곧장 앨범을 연다', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/a.jpg', mimeType: 'image/jpeg' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));

    const out = await pickOneImage();

    expect(mockRequestMediaLibraryPermissions).not.toHaveBeenCalled();
    expect(out).not.toBeNull();
  });

  it('취소 → null', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({ canceled: true, assets: [] });
    const out = await pickOneImage();
    expect(out).toBeNull();
  });

  // DRM으로 보내는 JPEG는 서버 한도를 읽은 뒤에도 확인한다.
  it('DRM 크기 초과를 거부한다', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/big.jpg', mimeType: 'image/jpeg' }],
    });
    const oversized = { length: DRM_MAX_BYTES + 1 } as unknown as Uint8Array;
    mockReadPickedBytes.mockResolvedValueOnce(oversized);
    await expect(pickOneImage(true)).rejects.toThrow('This file is too large.');
  });

  it('일반방 사진은 DRM 25MiB 제한 대신 기존 인라인 첨부 제한을 따른다', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/large.jpg', mimeType: 'image/jpeg' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce({ length: DRM_MAX_BYTES + 1 } as Uint8Array);
    await expect(pickOneImage(false)).resolves.toMatchObject({
      originalSize: DRM_MAX_BYTES + 1,
    });
  });

  // ⚠️ 이 칸은 오랫동안 배선만 되어 있고 아무도 안 채웠다 — 그래서 받는 쪽 말풍선이
  // "미리보기 없음" 으로 판단하고 마운트 즉시 원본을 통째로 받았다.
  it('인라인 미리보기를 봉투에 실어 보낸다', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/a.jpg', mimeType: 'image/jpeg', width: 4032, height: 3024 }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
    mockBuildPickedThumbnail.mockResolvedValueOnce({
      bytes: new Uint8Array([9, 9, 9]),
      width: 4032,
      height: 3024,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
    });

    const out = await pickOneImage();
    expect(mockBuildPickedThumbnail).toHaveBeenCalledWith({
      uri: 'file:///tmp/a.jpg',
      width: 4032,
      height: 3024,
    });
    expect(out!.thumbnail).toEqual({
      bytes: new Uint8Array([9, 9, 9]),
      width: 4032,
      height: 3024,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
    });
  });

  it('미리보기 생성 실패해도 전송은 진행한다 (fail-open)', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/a.jpg', mimeType: 'image/jpeg' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
    mockBuildPickedThumbnail.mockResolvedValueOnce(undefined);

    const out = await pickOneImage();
    expect(out).not.toBeNull();
    expect(out!.thumbnail).toBeUndefined();
  });

  it('한도 이하는 통과한다 (경계값 · 한도 정확히)', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/exact.jpg', mimeType: 'image/jpeg' }],
    });
    const atLimit = { length: DRM_MAX_BYTES } as unknown as Uint8Array;
    mockReadPickedBytes.mockResolvedValueOnce(atLimit);
    await expect(pickOneImage(true)).resolves.toMatchObject({
      originalSize: DRM_MAX_BYTES,
    });
  });
});

describe('pickNormalCameraPhoto', () => {
  it('권한을 받은 뒤 카메라를 열고, 찍은 한 장을 앨범 사진과 같은 모양으로 돌려준다', async () => {
    mockRequestCameraPermissions.mockResolvedValueOnce({ granted: true });
    const shot = { uri: 'file:///shot.jpg', mimeType: 'image/jpeg', width: 4, height: 3 };
    mockLaunchCamera.mockResolvedValueOnce({ canceled: false, assets: [shot] });

    await expect(pickNormalCameraPhoto()).resolves.toEqual([shot]);
    expect(mockLaunchCamera).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images'], base64: false }),
    );
    expect(mockLaunchImageLibrary).not.toHaveBeenCalled();
  });

  it('권한 거부는 취소(null)와 구분해 CameraPermissionDenied 로 알린다', async () => {
    mockRequestCameraPermissions.mockResolvedValueOnce({ granted: false });

    await expect(pickNormalCameraPhoto()).rejects.toBeInstanceOf(CameraPermissionDenied);
    expect(mockLaunchCamera).not.toHaveBeenCalled();
  });

  it('촬영 취소 → null', async () => {
    mockRequestCameraPermissions.mockResolvedValueOnce({ granted: true });
    mockLaunchCamera.mockResolvedValueOnce({ canceled: true, assets: [] });

    await expect(pickNormalCameraPhoto()).resolves.toBeNull();
  });
});

describe('pickNormalVideo', () => {
  it('포스터 + 길이를 봉투에 실어 보낸다 (말풍선의 재생 카드가 이걸 쓴다)', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///tmp/a.mp4',
          mimeType: 'video/mp4',
          width: 1920,
          height: 1080,
          duration: 14_000,
        },
      ],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2]));
    mockBuildPickedThumbnail.mockResolvedValueOnce({
      bytes: new Uint8Array([4, 4]),
      width: 1920,
      height: 1080,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
      durationMs: 14_000,
    });

    const out = await pickNormalVideo();
    expect(mockBuildPickedThumbnail).toHaveBeenCalledWith({
      uri: 'file:///tmp/a.mp4',
      width: 1920,
      height: 1080,
      durationMs: 14_000,
    });
    expect(out!.thumbnail?.durationMs).toBe(14_000);
  });

  it('포스터를 못 뽑아도(iOS · 코덱 미지원) 전송은 진행한다', async () => {
    mockLaunchImageLibrary.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/a.mp4', mimeType: 'video/mp4' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2]));
    mockBuildPickedThumbnail.mockResolvedValueOnce(undefined);

    const out = await pickNormalVideo();
    expect(out).not.toBeNull();
    expect(out!.contentType).toBe('video/mp4');
    expect(out!.thumbnail).toBeUndefined();
  });
});

describe('pickNormalDocument', () => {
  it('asset · bytes 반환', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/x.pdf', name: 'x.pdf', mimeType: 'application/pdf' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([9, 9, 9, 9]));
    const out = await pickNormalDocument();
    expect(out).not.toBeNull();
    expect(out!.contentType).toBe('application/pdf');
    expect(out!.originalSize).toBe(4);
  });

  it('취소 · null', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: [] });
    const out = await pickNormalDocument();
    expect(out).toBeNull();
  });

  it('확장자와 MIME 모두 미상이어도 일반 암호화 첨부로 선택한다', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/x', name: 'x' }],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1]));
    await expect(pickNormalDocument()).resolves.toMatchObject({
      contentType: 'application/octet-stream',
      fileName: 'x',
      originalSize: 1,
    });
    expect(mockReadPickedBytes).toHaveBeenCalled();
  });

  it('파일 피커가 octet-stream으로 준 MP4를 동영상 뷰어용 MIME으로 보낸다', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///tmp/clip.mp4', name: 'clip.mp4', mimeType: 'application/octet-stream' },
      ],
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2]));
    await expect(pickNormalDocument()).resolves.toMatchObject({
      contentType: 'video/mp4',
      fileName: 'clip.mp4',
    });
  });
});

describe('pickNormalDocuments + readPickedDocument (2026-11-07 · 파일 여러 개)', () => {
  it('여러 개 고르기를 켜고, 고르기만 하고 읽지는 않는다', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///tmp/a.pdf', name: 'a.pdf', mimeType: 'application/pdf', size: 3 },
        { uri: 'file:///tmp/b.hwp', name: 'b.hwp', size: 4 },
      ],
    });
    const assets = await pickNormalDocuments(10);
    expect(mockGetDocumentAsync).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: true, copyToCacheDirectory: true }),
    );
    expect(assets?.map((a) => a.name)).toEqual(['a.pdf', 'b.hwp']);
    // 열 개를 한꺼번에 메모리에 올리지 않는다 — 읽기는 보낼 차례에.
    expect(mockReadPickedBytes).not.toHaveBeenCalled();
  });

  it('한도보다 많이 골랐으면 앞에서부터 한도까지만', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: Array.from({ length: 12 }, (_, i) => ({ uri: `file:///tmp/${i}`, name: `${i}.txt` })),
    });
    const assets = await pickNormalDocuments(10);
    expect(assets).toHaveLength(10);
    expect(assets?.[0]?.name).toBe('0.txt');
  });

  it('한 개만 고르는 호출은 여러 개 고르기를 켜지 않는다', async () => {
    mockGetDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: [] });
    await expect(pickNormalDocuments(1)).resolves.toBeNull();
    expect(mockGetDocumentAsync).toHaveBeenCalledWith(expect.objectContaining({ multiple: false }));
  });

  it('readPickedDocument 는 한 개짜리 파일 첨부와 같은 결과를 낸다(이름 · MIME 보정)', async () => {
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2]));
    await expect(
      readPickedDocument({
        uri: 'file:///tmp/clip.mp4',
        name: 'clip.mp4',
        mimeType: 'application/octet-stream',
        size: 2,
      }),
    ).resolves.toMatchObject({ contentType: 'video/mp4', fileName: 'clip.mp4', originalSize: 2 });
  });

  it('readPickedDocument 는 읽기 전에 크기를 막는다', async () => {
    await expect(
      readPickedDocument({
        uri: 'file:///tmp/huge.zip',
        name: 'huge.zip',
        mimeType: 'application/zip',
        size: 10 * 1024 ** 3,
      }),
    ).rejects.toBeInstanceOf(MediaPickerTooLarge);
    expect(mockReadPickedBytes).not.toHaveBeenCalled();
  });
});

describe('recordNormalVoiceMessage', () => {
  it('driver 성공 · bytes 반환', async () => {
    setNormalVoiceRecorderDriver({
      record: async () => ({ uri: 'file:///tmp/v.opus', contentType: 'audio/opus' }),
    });
    mockReadPickedBytes.mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4, 5]));
    const out = await recordNormalVoiceMessage();
    expect(out).not.toBeNull();
    expect(out!.contentType).toBe('audio/opus');
    expect(out!.originalSize).toBe(5);
  });

  it('driver 미주입 · throw', async () => {
    await expect(recordNormalVoiceMessage()).rejects.toThrow(/voice recorder driver not set/);
  });

  it('driver 취소 · null', async () => {
    setNormalVoiceRecorderDriver({ record: async () => null });
    const out = await recordNormalVoiceMessage();
    expect(out).toBeNull();
  });
});

describe('pickNormalVideoRefs', () => {
  const libraryPick = mockLaunchImageLibrary;
  const video = (name: string) => ({
    uri: `file:///tmp/${name}`,
    fileName: name,
    fileSize: 1000,
    mimeType: 'video/mp4',
    width: 100,
    height: 100,
  });
  const platform = Platform.OS;

  afterEach(() => {
    Platform.OS = platform;
    jest.useRealTimers();
  });

  it('사진처럼 여러 개를 고르고 확정하게 연다', async () => {
    libraryPick.mockResolvedValueOnce({ canceled: true, assets: [] });
    await expect(pickNormalVideoRefs(10)).resolves.toEqual([]);
    expect(libraryPick).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowsMultipleSelection: true, selectionLimit: 10 }),
    );
  });

  it('고른 순서대로 돌려주고 한도를 넘기지 않는다', async () => {
    libraryPick.mockResolvedValueOnce({
      canceled: false,
      assets: [video('a.mp4'), video('b.mp4'), video('c.mp4')],
    });
    const picked = await pickNormalVideoRefs(2);
    expect(picked.map((item) => item.name)).toEqual(['a.mp4', 'b.mp4']);
  });

  it('iOS 는 미리보기를 기다리지 않는다', async () => {
    Platform.OS = 'ios';
    mockBuildPickedThumbnail.mockClear();
    libraryPick.mockResolvedValueOnce({ canceled: false, assets: [video('a.mp4')] });
    const [picked] = await pickNormalVideoRefs(1);
    await expect(picked?.thumbnailTask).resolves.toBeUndefined();
    expect(mockBuildPickedThumbnail).not.toHaveBeenCalled();
  });

  it('미리보기는 읽을 때 한 번만 만든다 — 여러 개를 골라도 한꺼번에 돌지 않는다', async () => {
    Platform.OS = 'android';
    mockBuildPickedThumbnail.mockClear();
    libraryPick.mockResolvedValueOnce({
      canceled: false,
      assets: [video('a.mp4'), video('b.mp4'), video('c.mp4')],
    });
    const [first, second] = await pickNormalVideoRefs(3);
    expect(mockBuildPickedThumbnail).not.toHaveBeenCalled();

    await first?.thumbnailTask;
    await first?.thumbnailTask;
    expect(mockBuildPickedThumbnail).toHaveBeenCalledTimes(1);

    await second?.thumbnailTask;
    expect(mockBuildPickedThumbnail).toHaveBeenCalledTimes(2);
  });

  it('미리보기 실패는 없이 보낸다', async () => {
    Platform.OS = 'android';
    mockBuildPickedThumbnail.mockRejectedValueOnce(new Error('no frame'));
    libraryPick.mockResolvedValueOnce({ canceled: false, assets: [video('a.mp4')] });
    const [picked] = await pickNormalVideoRefs(1);
    await expect(picked?.thumbnailTask).resolves.toBeUndefined();
  });

  it('미리보기가 끝나지 않으면 시간이 지나 없이 보낸다', async () => {
    jest.useFakeTimers();
    let done = false;
    void previewWithinWait(new Promise<undefined>(() => undefined)).then(() => {
      done = true;
    });
    await jest.advanceTimersByTimeAsync(VIDEO_PREVIEW_WAIT_MS - 1);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});
