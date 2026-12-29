/**
 * 암호문 blob 캐시 TTL 판정 — **앱이 도는 중에도** 강제되는가 (2026-09-08).
 *
 * 배경: `BLOB_CACHE_TTL_MS` 주석은 "디스크가 '최근에 본 영상' 이상으로 늘어나지 않는
 * 선" 이라고 선언하는데, 그 판정을 돌리는 곳이 `sweepLargeMediaTempFiles` 하나뿐이었고
 * 그건 앱 시작 시 한 번만 돈다. 앱을 죽이지 않고 계속 쓰면 6시간이 한참 지난 blob 이
 * 그대로 남아, 본 영상 수만큼 원본 크기 암호문이 쌓였다 — 주석이 약속한 상한이
 * 실제로는 없었다. 이제 `ensureEncryptedBlob` 이 새 blob 을 잡기 직전에도 걷어낸다.
 *
 * 여기서 못 박는 건 "지운다" 만이 아니라 **안 지워야 할 것을 안 지킨다** 는 쪽이다.
 * 지금 쓰려는 blob 을 스스로 지우면 그대로 대용량 재다운로드이고, 평문·일반방 캐시는
 * 수명 규칙이 아예 다른 축이다(`isSweptTempName` · `isOrphanedNormalMediaName` 주석).
 */

import {
  BLOB_CACHE_TTL_MS,
  LARGE_MEDIA_BLOB_PREFIX,
  shouldEvictBlobCache,
} from '@/features/media/large-media-transfer';

const NOW = Date.now();
const STALE = NOW - BLOB_CACHE_TTL_MS - 60_000;
const FRESH = NOW - 60_000;

const blob = (id: string) => `${LARGE_MEDIA_BLOB_PREFIX}${id}.bin`;

describe('shouldEvictBlobCache', () => {
  it('TTL 을 넘긴 blob 은 지운다', () => {
    expect(shouldEvictBlobCache(blob('old'), STALE, NOW)).toBe(true);
  });

  it('아직 신선한 blob 은 남긴다', () => {
    expect(shouldEvictBlobCache(blob('recent'), FRESH, NOW)).toBe(false);
  });

  it('경계에서는 남긴다 (딱 TTL 은 아직 만료가 아니다)', () => {
    expect(shouldEvictBlobCache(blob('edge'), NOW - BLOB_CACHE_TTL_MS, NOW)).toBe(false);
    expect(shouldEvictBlobCache(blob('edge'), NOW - BLOB_CACHE_TTL_MS - 1, NOW)).toBe(true);
  });

  it('지금 쓰려는 blob 과 그 조각은 TTL 이 지나도 남긴다', () => {
    const keep = blob('current');
    expect(shouldEvictBlobCache(keep, STALE, NOW, keep)).toBe(false);
    expect(shouldEvictBlobCache(`${keep}.part0`, STALE, NOW, keep)).toBe(false);
    expect(shouldEvictBlobCache(`${keep}.part1`, STALE, NOW, keep)).toBe(false);
    // 다른 blob 은 그대로 대상이다 — keepPrefix 가 전체를 봐주면 안 된다.
    expect(shouldEvictBlobCache(blob('other'), STALE, NOW, keep)).toBe(true);
  });

  it('blob 이 아닌 이름은 건드리지 않는다 (평문·일반방은 다른 축)', () => {
    for (const name of [
      'secret-large-plain-abc.mp4',
      'secret-large-dl-abc.bin',
      'secret-media-abc',
      'normal-media-ab12cd.jpg',
      'binu-m1.jpg',
    ]) {
      expect(shouldEvictBlobCache(name, STALE, NOW)).toBe(false);
    }
  });

  it('수정 시각을 모르면 남긴다', () => {
    // 모른다고 지우면 방금 받은 영상을 지울 수 있다 (isStaleBlobCache 의 규칙).
    expect(shouldEvictBlobCache(blob('unknown'), undefined, NOW)).toBe(false);
  });
});
