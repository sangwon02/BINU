/**
 * media-preview-model · 미디어 말풍선의 순수 규칙.
 *
 * 왜 여기에 다 모아 테스트하나 — 크기 계산·미리보기 판정·자동 수신 정책은 눈으로만
 * 확인되는 값이라 컴포넌트 안에 두면 회귀를 잡을 수 없다(#16 · 이 저장소는 컴포넌트
 * 렌더 검증이 제한적이다). 전부 입력→출력이 결정적이라 여기서 고정한다.
 *
 * 커버리지:
 *   1. 비율 유지 축소 · 가로/세로/정사각
 *   2. 비율 미상(0 · undefined · NaN) → 기본 정사각 상자
 *   3. 아주 가늘고 긴 파노라마 → 최소 높이까지 벌리되 상자를 안 넘는다
 *   4. thumbhash / 레거시 이미지 썸네일 소스 판정
 *   5. 인라인 썸네일 예산
 *   6. 재생시간 표기
 *   7. 자동 수신 정책
 */

import { MEDIA_THUMBNAIL_FORMAT, type MediaThumbnail } from '@/crypto/normal/media/media';
import { maxBubbleMediaWidth, maxSingleMediaWidth } from '@/features/chats/bubble-metrics';
import {
  formatMediaDuration,
  isWithinInlineThumbnailBudget,
  MEDIA_AUTO_DOWNLOAD_MAX_BYTES,
  MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES,
  MEDIA_PREVIEW_BOX,
  MEDIA_PREVIEW_FALLBACK,
  mediaPreviewSize,
  mediaPreviewSourceOf,
  planMediaPreview,
  shouldAutoDownloadMedia,
} from '@/features/media/media-preview-model';

describe('mediaPreviewSize', () => {
  it('좁은 채팅 말풍선에서는 영상·사진의 가로폭과 비율을 함께 줄인다', () => {
    const limit = maxBubbleMediaWidth(412);
    expect(limit).toBe(237); // 2026-11-09 0.66 → 0.72
    const video = mediaPreviewSize({ width: 1920, height: 1080 }, limit);
    expect(video.width).toBe(limit);
    expect(video.height).toBe(Math.round((limit * 9) / 16));
    expect(mediaPreviewSize(undefined, limit)).toEqual({ width: 200, height: 200 });
    expect(mediaPreviewSize(undefined, 160)).toEqual({ width: 160, height: 160 });
  });

  it('사진 한 장은 묶음 칸보다 크게 — 원본에 가깝게 (2026-11-09)', () => {
    expect(maxSingleMediaWidth(393)).toBe(259);
    expect(maxSingleMediaWidth(393)).toBeGreaterThan(maxBubbleMediaWidth(393));
    // 상대 행: 여백 + 아바타 + 간격 + 사진 + 간격 + 시각이 화면 안에 든다.
    expect(20 + 36 + 11 + maxSingleMediaWidth(393) + 10 + 37 + 20).toBeLessThanOrEqual(393);
  });

  it('가로 사진 · 최대 폭에 맞춰 비율 유지 축소', () => {
    const size = mediaPreviewSize({ width: 4000, height: 3000 });
    expect(size.width).toBe(MEDIA_PREVIEW_BOX.maxWidth);
    // 4:3 → 320 × 240
    expect(size.height).toBe(Math.round((MEDIA_PREVIEW_BOX.maxWidth * 3) / 4));
  });

  it('세로 사진 · 최대 높이에 걸리고 폭은 그에 맞춰 줄어든다', () => {
    // 1:2 는 상자 비율(320:400)보다 세로로 길어서 높이가 먼저 한도에 닿는다.
    const size = mediaPreviewSize({ width: 2000, height: 4000 });
    expect(size.height).toBe(MEDIA_PREVIEW_BOX.maxHeight);
    expect(size.width).toBe(Math.round(MEDIA_PREVIEW_BOX.maxHeight / 2));
    expect(size.width).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxWidth);
  });

  it('9:10 세로 사진은 상자 비율(320:400)보다 넓어 폭이 먼저 닿는다', () => {
    const size = mediaPreviewSize({ width: 3600, height: 4000 });
    expect(size.width).toBe(MEDIA_PREVIEW_BOX.maxWidth);
    expect(size.height).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxHeight);
  });

  it('정사각 · 폭·높이 중 작은 한도에 맞춘다', () => {
    const size = mediaPreviewSize({ width: 1000, height: 1000 });
    expect(size.width).toBe(MEDIA_PREVIEW_BOX.maxWidth);
    expect(size.height).toBe(MEDIA_PREVIEW_BOX.maxWidth);
  });

  it('작은 원본도 상자를 채운다 (확대 허용 · 말풍선 크기가 들쭉날쭉하지 않게)', () => {
    const size = mediaPreviewSize({ width: 40, height: 30 });
    expect(size.width).toBe(MEDIA_PREVIEW_BOX.maxWidth);
  });

  it('비율 미상 → 기본 정사각 상자', () => {
    expect(mediaPreviewSize(undefined)).toEqual(MEDIA_PREVIEW_FALLBACK);
    expect(mediaPreviewSize({ width: 0, height: 0 })).toEqual(MEDIA_PREVIEW_FALLBACK);
    expect(mediaPreviewSize({ width: 100, height: 0 })).toEqual(MEDIA_PREVIEW_FALLBACK);
    expect(mediaPreviewSize({ width: Number.NaN, height: 100 })).toEqual(MEDIA_PREVIEW_FALLBACK);
    expect(mediaPreviewSize({ width: -5, height: 10 })).toEqual(MEDIA_PREVIEW_FALLBACK);
  });

  it('극단적 파노라마 · 최소 높이까지 벌리되 상자를 넘지 않는다', () => {
    const size = mediaPreviewSize({ width: 6000, height: 200 });
    expect(size.height).toBeGreaterThanOrEqual(MEDIA_PREVIEW_BOX.minHeight);
    expect(size.width).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxWidth);
    expect(size.height).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxHeight);
  });

  it('아주 긴 세로 · 최소 폭까지 벌리되 상자를 넘지 않는다', () => {
    const size = mediaPreviewSize({ width: 200, height: 6000 });
    expect(size.width).toBeGreaterThanOrEqual(MEDIA_PREVIEW_BOX.minWidth);
    expect(size.width).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxWidth);
    expect(size.height).toBeLessThanOrEqual(MEDIA_PREVIEW_BOX.maxHeight);
  });

  it('항상 정수 dp (기기별 1px 흔들림 방지)', () => {
    const size = mediaPreviewSize({ width: 1234, height: 777 });
    expect(Number.isInteger(size.width)).toBe(true);
    expect(Number.isInteger(size.height)).toBe(true);
  });
});

describe('mediaPreviewSourceOf', () => {
  const blob = new Uint8Array([1, 2, 3, 4]);

  it('thumbhash 포맷 → thumbhash 문자열 소스', () => {
    const thumbnail: MediaThumbnail = {
      inlineBlob: blob,
      width: 10,
      height: 20,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
    };
    const source = mediaPreviewSourceOf({ contentType: 'image/jpeg', thumbnail });
    expect(source).toEqual({ kind: 'thumbhash', thumbhash: 'AQIDBA==' });
  });

  it('포맷 미지정(레거시) → data: URI 이미지 소스', () => {
    const thumbnail: MediaThumbnail = { inlineBlob: blob, width: 10, height: 20 };
    const source = mediaPreviewSourceOf({ contentType: 'image/png', thumbnail });
    expect(source).toEqual({ kind: 'image', uri: 'data:image/png;base64,AQIDBA==' });
  });

  it('동영상 첨부의 이미지 썸네일 → data: URI MIME 을 image/jpeg 로 고친다', () => {
    // `data:video/mp4;base64,<jpeg>` 는 어떤 렌더러도 못 그린다.
    const thumbnail: MediaThumbnail = {
      inlineBlob: blob,
      width: 10,
      height: 20,
      format: MEDIA_THUMBNAIL_FORMAT.image,
    };
    const source = mediaPreviewSourceOf({ contentType: 'video/mp4', thumbnail });
    expect(source).toEqual({ kind: 'image', uri: 'data:image/jpeg;base64,AQIDBA==' });
  });

  it('썸네일 없음 · 빈 blob → null', () => {
    expect(mediaPreviewSourceOf({ contentType: 'image/jpeg' })).toBeNull();
    expect(
      mediaPreviewSourceOf({
        contentType: 'image/jpeg',
        thumbnail: { inlineBlob: new Uint8Array(0), width: 1, height: 1 },
      }),
    ).toBeNull();
  });
});

describe('인라인 썸네일 예산', () => {
  it('예산 이하만 통과', () => {
    expect(isWithinInlineThumbnailBudget(1)).toBe(true);
    expect(isWithinInlineThumbnailBudget(MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES)).toBe(true);
    expect(isWithinInlineThumbnailBudget(MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES + 1)).toBe(false);
  });

  it('0 · 음수 · NaN 은 미리보기로 치지 않는다', () => {
    expect(isWithinInlineThumbnailBudget(0)).toBe(false);
    expect(isWithinInlineThumbnailBudget(-1)).toBe(false);
    expect(isWithinInlineThumbnailBudget(Number.NaN)).toBe(false);
  });

  it('프로토콜 상한(10KB) 보다 훨씬 낮게 잡혀 있다', () => {
    // 봉투는 base64 라 실제 전송량이 ×4/3 이 된다 — 상한을 다 쓰면 안 된다.
    expect(MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES).toBeLessThan(10 * 1024);
  });
});

describe('formatMediaDuration', () => {
  it('분:초', () => {
    expect(formatMediaDuration(7_000)).toBe('0:07');
    expect(formatMediaDuration(14_400)).toBe('0:14');
    expect(formatMediaDuration(222_000)).toBe('3:42');
  });

  it('시:분:초', () => {
    expect(formatMediaDuration(3_723_000)).toBe('1:02:03');
  });

  it('모르면 빈 문자열', () => {
    expect(formatMediaDuration(undefined)).toBe('');
    expect(formatMediaDuration(0)).toBe('');
    expect(formatMediaDuration(-1)).toBe('');
    expect(formatMediaDuration(Number.NaN)).toBe('');
  });
});

describe('shouldAutoDownloadMedia', () => {
  const base = { previewOnly: false, autoDownload: false, originalSize: 1000, hasPreview: true };

  it('작은 사진 + 미리보기 → 받는다(카톡처럼 선명한 사진이 떠야 한다)', () => {
    expect(shouldAutoDownloadMedia({ ...base, kind: 'image' })).toBe(true);
  });

  it('큰 사진 → 안 받는다(방을 여는 것만으로 수십 MB 가 나가면 안 된다)', () => {
    expect(
      shouldAutoDownloadMedia({
        ...base,
        kind: 'image',
        originalSize: MEDIA_AUTO_DOWNLOAD_MAX_BYTES + 1,
      }),
    ).toBe(false);
    expect(
      shouldAutoDownloadMedia({
        ...base,
        kind: 'image',
        originalSize: MEDIA_AUTO_DOWNLOAD_MAX_BYTES,
      }),
    ).toBe(true);
  });

  it('미리보기 없는 사진은 크기와 무관하게 받는다(구버전 봉투 · 안 받으면 빈 상자)', () => {
    expect(
      shouldAutoDownloadMedia({
        ...base,
        kind: 'image',
        hasPreview: false,
        originalSize: MEDIA_AUTO_DOWNLOAD_MAX_BYTES * 10,
      }),
    ).toBe(true);
  });

  it('동영상 · 문서 · 음성은 자동으로 받지 않는다', () => {
    expect(shouldAutoDownloadMedia({ ...base, kind: 'video' })).toBe(false);
    expect(shouldAutoDownloadMedia({ ...base, kind: 'document' })).toBe(false);
    expect(shouldAutoDownloadMedia({ ...base, kind: 'audio' })).toBe(false);
  });

  it('previewOnly 는 무엇도 받지 않는다(비밀채팅 스레드)', () => {
    expect(shouldAutoDownloadMedia({ ...base, kind: 'image', previewOnly: true })).toBe(false);
    expect(
      shouldAutoDownloadMedia({ ...base, kind: 'image', previewOnly: true, hasPreview: false }),
    ).toBe(false);
  });

  it('autoDownload 는 previewOnly 를 제외한 모든 정책을 앞선다(뷰어가 켠다)', () => {
    expect(shouldAutoDownloadMedia({ ...base, kind: 'video', autoDownload: true })).toBe(true);
    expect(
      shouldAutoDownloadMedia({
        ...base,
        kind: 'image',
        autoDownload: true,
        originalSize: MEDIA_AUTO_DOWNLOAD_MAX_BYTES * 100,
      }),
    ).toBe(true);
  });
});

describe('planMediaPreview', () => {
  it('크기 · 소스 · 길이 라벨을 한 번에 준다', () => {
    const plan = planMediaPreview({
      contentType: 'video/mp4',
      originalSize: 5_000_000,
      attachmentId: 'a',
      digest: new Uint8Array(32),
      mediaKey: new Uint8Array(32),
      mediaNonce: new Uint8Array(12),
      thumbnail: {
        inlineBlob: new Uint8Array([9, 9]),
        width: 1920,
        height: 1080,
        format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
        durationMs: 14_000,
      },
    });
    expect(plan.size.width).toBe(MEDIA_PREVIEW_BOX.maxWidth);
    expect(plan.source).toEqual({ kind: 'thumbhash', thumbhash: 'CQk=' });
    expect(plan.durationLabel).toBe('0:14');
  });

  it('썸네일이 없으면 기본 상자 · 소스 없음 · 라벨 없음', () => {
    const plan = planMediaPreview({
      contentType: 'image/jpeg',
      originalSize: 100,
      attachmentId: 'a',
      digest: new Uint8Array(32),
      mediaKey: new Uint8Array(32),
      mediaNonce: new Uint8Array(12),
    });
    expect(plan.size).toEqual(MEDIA_PREVIEW_FALLBACK);
    expect(plan.source).toBeNull();
    expect(plan.durationLabel).toBe('');
  });
});
