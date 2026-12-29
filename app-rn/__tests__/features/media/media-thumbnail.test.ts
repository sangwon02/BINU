/**
 * buildPickedThumbnail · 보낼 때 봉투에 실을 인라인 미리보기 생성.
 *
 * 커버리지:
 *   1. thumbhash 문자열 → 바이트 + 포맷 태그 + 원본 비율
 *   2. 동영상 길이(ms) 를 같이 싣는다
 *   3. 네이티브가 실패/부재 → undefined (전송은 계속 · fail-open)
 *   4. 예산 초과 → undefined (봉투를 부풀리느니 미리보기를 포기)
 *   5. 크기 미상(0 · undefined) → 0 으로 정규화 (말풍선이 기본 상자를 쓴다)
 */

const mockGenerateThumbhash = jest.fn();

jest.mock('expo-image', () => ({
  Image: {
    generateThumbhashAsync: (source: unknown) => mockGenerateThumbhash(source),
  },
}));

// eslint-disable-next-line import/first
import { toBase64 } from '@/crypto/encoding';
// eslint-disable-next-line import/first
import { MEDIA_THUMBNAIL_FORMAT } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { buildPickedThumbnail } from '@/features/media/media-thumbnail';
// eslint-disable-next-line import/first
import { MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES } from '@/features/media/media-preview-model';

beforeEach(() => {
  mockGenerateThumbhash.mockReset();
});

describe('buildPickedThumbnail', () => {
  it('thumbhash → 바이트 + 포맷 태그 + 원본 비율', async () => {
    // 실제 thumbhash 는 20~30B 다. 그 크기의 값으로 왕복을 확인한다.
    const hashBytes = new Uint8Array(25).map((_, i) => i + 1);
    mockGenerateThumbhash.mockResolvedValueOnce(toBase64(hashBytes));

    const out = await buildPickedThumbnail({
      uri: 'file:///tmp/a.jpg',
      width: 4032,
      height: 3024,
    });

    expect(out).toBeDefined();
    expect(Array.from(out!.bytes)).toEqual(Array.from(hashBytes));
    expect(out!.format).toBe(MEDIA_THUMBNAIL_FORMAT.thumbhash);
    expect(out!.width).toBe(4032);
    expect(out!.height).toBe(3024);
    expect(out!.durationMs).toBeUndefined();
    expect(mockGenerateThumbhash).toHaveBeenCalledWith('file:///tmp/a.jpg');
    // 봉투에 실려도 메시지가 사실상 안 커진다 — 이게 이 방식을 고른 이유다.
    expect(out!.bytes.length).toBeLessThanOrEqual(MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES);
  });

  it('동영상 길이를 같이 싣는다 (말풍선 0:14 칩)', async () => {
    mockGenerateThumbhash.mockResolvedValueOnce(toBase64(new Uint8Array(24).fill(7)));
    const out = await buildPickedThumbnail({
      uri: 'file:///tmp/a.mp4',
      width: 1920,
      height: 1080,
      durationMs: 14_400.6,
    });
    expect(out!.durationMs).toBe(14_401);
  });

  it('길이가 0 · 음수면 싣지 않는다', async () => {
    mockGenerateThumbhash.mockResolvedValue(toBase64(new Uint8Array(24).fill(7)));
    expect((await buildPickedThumbnail({ uri: 'x', durationMs: 0 }))!.durationMs).toBeUndefined();
    expect((await buildPickedThumbnail({ uri: 'x', durationMs: -1 }))!.durationMs).toBeUndefined();
  });

  it('네이티브 실패 → undefined (전송은 계속된다)', async () => {
    mockGenerateThumbhash.mockRejectedValueOnce(new Error('no decoder for video/mp4'));
    await expect(buildPickedThumbnail({ uri: 'file:///tmp/a.mp4' })).resolves.toBeUndefined();
  });

  it('네이티브가 빈 값을 주면 → undefined', async () => {
    mockGenerateThumbhash.mockResolvedValueOnce('');
    await expect(buildPickedThumbnail({ uri: 'file:///tmp/a.jpg' })).resolves.toBeUndefined();
    mockGenerateThumbhash.mockResolvedValueOnce(null);
    await expect(buildPickedThumbnail({ uri: 'file:///tmp/a.jpg' })).resolves.toBeUndefined();
  });

  it('빈 uri 는 네이티브를 부르지도 않는다', async () => {
    await expect(buildPickedThumbnail({ uri: '' })).resolves.toBeUndefined();
    expect(mockGenerateThumbhash).not.toHaveBeenCalled();
  });

  it('예산 초과 → undefined (봉투를 부풀리지 않는다)', async () => {
    const tooBig = new Uint8Array(MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES + 1).fill(3);
    mockGenerateThumbhash.mockResolvedValueOnce(toBase64(tooBig));
    await expect(buildPickedThumbnail({ uri: 'file:///tmp/a.jpg' })).resolves.toBeUndefined();
  });

  it('크기 미상 → 0 (말풍선이 기본 상자를 쓴다)', async () => {
    mockGenerateThumbhash.mockResolvedValueOnce(toBase64(new Uint8Array(24).fill(1)));
    const out = await buildPickedThumbnail({ uri: 'file:///tmp/a.jpg', width: 0 });
    expect(out!.width).toBe(0);
    expect(out!.height).toBe(0);
  });
});
