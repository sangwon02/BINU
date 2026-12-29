/**
 * 미디어 말풍선이 **무엇을 · 얼마만 한 크기로** 그릴지 정하는 순수 규칙 모음.
 *
 * 왜 React 밖인가 — 이 저장소는 컴포넌트 렌더 검증이 제한적이라(RNTL + React 19 · #16),
 * 눈으로만 확인되는 로직을 컴포넌트 안에 두면 회귀를 잡을 방법이 없다. 비율 계산과
 * 썸네일 예산은 전부 입력 → 출력이 결정적이므로 여기 모아 단위 테스트로 고정한다.
 *
 * ## 배경 (2026-07-29)
 * 예전 말풍선은 `THUMB_SIZE = 200` 정사각형 + `contentFit="cover"` 였다. 세로 사진이
 * 위아래로 잘리고, 썸네일이 아예 없으니 방을 열자마자 원본을 전부 내려받았다.
 * 카톡은 (1) 원본 비율 그대로 (2) 최대 상자 안에서 (3) 받기 전에도 자리를 잡아 둔다.
 * 여기 있는 세 함수가 그 (1)(2)(3) 을 담당한다.
 */

import { toBase64 } from '@/crypto/encoding';
import {
  MEDIA_THUMBNAIL_FORMAT,
  type MediaBody,
  type MediaThumbnail,
} from '@/crypto/normal/media/media';

// ---------------------------------------------------------------------------
// 말풍선 상자
// ---------------------------------------------------------------------------

/**
 * 미디어 말풍선이 차지할 수 있는 최대/최소 상자(dp).
 *
 * 최대 폭 240 은 스레드 말풍선 폭(`maxWidth: 260` - 좌우 패딩 12×2 ≈ 236)에 맞춘
 * 값이다. 이걸 넘기면 말풍선이 이미지를 잘라 버린다. 최대 높이 320 은 세로로 긴
 * 사진 한 장이 화면을 다 먹지 않게 하는 한도(카톡도 비슷한 지점에서 자른다).
 * 최소값은 아주 가늘고 긴 파노라마가 실선처럼 보이지 않게 하는 바닥이다.
 */
// 2026-11-09 사진 한 장을 원본에 가깝게(사용자 요청) — 236 × 320 → 320 × 400. 실제 폭은 화면에 맞춘
// `maxSingleMediaWidth` 가 더 작게 자른다.
export const MEDIA_PREVIEW_BOX = {
  maxWidth: 320,
  maxHeight: 400,
  minWidth: 96,
  minHeight: 72,
} as const;

/** 비율을 모를 때 쓰는 기본 상자 — 예전 정사각 썸네일과 같은 인상. */
export const MEDIA_PREVIEW_FALLBACK = { width: 200, height: 200 } as const;

export interface MediaPreviewSize {
  width: number;
  height: number;
}

/**
 * 원본 가로·세로 → 말풍선에 그릴 크기.
 *
 * - 비율을 모르면(0 · 음수 · NaN · undefined) 기본 정사각 상자.
 * - 알면 상자 안에 **비율을 유지한 채** 최대한 크게 넣는다(축소만 · 확대도 허용).
 * - 그 뒤 최소값으로 한 번 더 벌린다 — 벌리면서 상자를 넘길 수 있지만, 실선처럼
 *   보이는 것보다는 살짝 넘치는 편이 낫다(넘치는 축은 다시 최대값으로 자른다).
 *
 * 정수로 반올림하는 이유: 소수 dp 는 기기에 따라 1px 씩 흔들려서, 같은 방을
 * 다시 열 때 말풍선 높이가 미세하게 달라 보인다.
 */
export function mediaPreviewSize(
  source?: { width?: number | undefined; height?: number | undefined },
  maxWidth: number = MEDIA_PREVIEW_BOX.maxWidth,
): MediaPreviewSize {
  const widthLimit = Math.max(1, Math.min(maxWidth, MEDIA_PREVIEW_BOX.maxWidth));
  const w = source?.width;
  const h = source?.height;
  if (!isPositiveFinite(w) || !isPositiveFinite(h)) {
    const side = Math.min(MEDIA_PREVIEW_FALLBACK.width, widthLimit);
    return { width: side, height: side };
  }

  const scale = Math.min(widthLimit / w, MEDIA_PREVIEW_BOX.maxHeight / h);
  let width = w * scale;
  let height = h * scale;

  // 너무 납작·너무 가느다란 경우 최소치까지 벌린다(비율 유지).
  const grow = Math.max(
    Math.min(MEDIA_PREVIEW_BOX.minWidth, widthLimit) / width,
    MEDIA_PREVIEW_BOX.minHeight / height,
    1,
  );
  width *= grow;
  height *= grow;

  // 벌리다 상자를 넘겼으면 그 축만 자른다(비율보다 레이아웃 안정이 우선).
  width = Math.min(width, widthLimit);
  height = Math.min(height, MEDIA_PREVIEW_BOX.maxHeight);

  return { width: Math.round(width), height: Math.round(height) };
}

// ---------------------------------------------------------------------------
// 미리보기 소스
// ---------------------------------------------------------------------------

/** 말풍선/뷰어가 expo-image 에 그대로 넘길 수 있는 형태. */
export type MediaPreviewSource =
  | { kind: 'thumbhash'; thumbhash: string }
  | { kind: 'image'; uri: string };

/**
 * 봉투에 실려 온 썸네일 → 렌더 가능한 소스. 없거나 비었으면 null.
 *
 * thumbhash 는 이미지 바이트가 아니라서 `data:` URI 로 그리면 깨진 이미지가 된다 —
 * 포맷 태그를 보고 갈라 주는 게 이 함수의 전부이자 존재 이유다.
 */
export function mediaPreviewSourceOf(body: {
  contentType: string;
  thumbnail?: MediaThumbnail | undefined;
}): MediaPreviewSource | null {
  const thumb = body.thumbnail;
  if (thumb === undefined || thumb.inlineBlob.length === 0) return null;
  if (thumb.format === MEDIA_THUMBNAIL_FORMAT.thumbhash) {
    return { kind: 'thumbhash', thumbhash: toBase64(thumb.inlineBlob) };
  }
  // 구버전/실 이미지 썸네일. contentType 이 이미지가 아니면(동영상 첨부에 JPEG
  // 썸네일이 붙은 경우) data: URI 의 MIME 을 image/jpeg 로 고쳐 준다 —
  // `data:video/mp4;base64,<jpeg>` 는 어떤 렌더러도 못 그린다.
  const mime = body.contentType.startsWith('image/') ? body.contentType : 'image/jpeg';
  return { kind: 'image', uri: `data:${mime};base64,${toBase64(thumb.inlineBlob)}` };
}

/** 말풍선 크기 — 썸네일이 알려준 원본 비율 우선, 없으면 기본 상자. */
export function mediaPreviewSizeOf(
  body: { thumbnail?: MediaThumbnail | undefined },
  maxWidth?: number,
): MediaPreviewSize {
  return mediaPreviewSize(body.thumbnail, maxWidth);
}

// ---------------------------------------------------------------------------
// 인라인 썸네일 예산
// ---------------------------------------------------------------------------

/**
 * 봉투에 실어 보내도 되는 인라인 썸네일 상한(바이트).
 *
 * 프로토콜 상한은 10KB(§ 11.5) 지만 그건 "여기까지는 봉투가 견딘다" 는 값이지
 * 목표치가 아니다. 인라인 썸네일은 **모든 미디어 메시지마다** 실려 나가고, 봉투는
 * base64 JSON 이라 실제 전송량은 ×4/3 이 된다 — 10KB 를 다 쓰면 사진 한 장 보낼 때
 * 13.6KB 가 본문에 얹힌다(Double Ratchet 메시지 하나가 그만큼 커진다).
 *
 * 우리가 쓰는 thumbhash 는 보통 21~25B 라 이 예산은 사실상 "포맷이 바뀌어도 이 선은
 * 넘지 마라" 는 안전판이다. 256B = base64 로도 ~350B, 텍스트 메시지 한 통 수준.
 */
export const MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES = 256;

/** 예산 안이면 true. 넘으면 썸네일 없이 보낸다(첨부 전송 자체는 막지 않는다). */
export function isWithinInlineThumbnailBudget(byteLength: number): boolean {
  return (
    Number.isFinite(byteLength) &&
    byteLength > 0 &&
    byteLength <= MEDIA_INLINE_THUMBNAIL_BUDGET_BYTES
  );
}

// ---------------------------------------------------------------------------
// 표시용 포맷
// ---------------------------------------------------------------------------

/**
 * 재생시간 표기 — `0:07` · `3:42` · `1:02:03`.
 * 알 수 없으면 빈 문자열(호출부가 그 자리를 통째로 비운다).
 */
export function formatMediaDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs <= 0) return '';
  const total = Math.round(durationMs / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * 자동 다운로드 상한 — 이보다 큰 사진은 탭해야 받는다.
 *
 * 카톡처럼 말풍선에 **선명한 사진**이 떠야 하므로 이미지는 기본적으로 받아 온다.
 * 다만 원본이 크면 얘기가 다르다: 사진 여러 장이 있는 방을 여는 것만으로 수십 MB 가
 * 나가고, 그동안 흐린 미리보기는 이미 자리를 잡고 있으니 급할 이유도 없다.
 * 4MB 는 요즘 폰 카메라 한 장(2~5MB)의 경계선이라 "보통 사진은 바로, 원본급 대용량은
 * 탭해서" 가 된다.
 */
export const MEDIA_AUTO_DOWNLOAD_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 이미지 말풍선을 마운트하자마자 원본까지 받아야 하는가.
 *
 * - `autoDownload`(뷰어가 켠다) 면 종류·크기 불문 받는다.
 * - `previewOnly`(비밀채팅 스레드) 면 아무것도 받지 않는다: 복호된 평문이 목록에
 *   깔리는 것 자체가 그 방의 전제와 어긋난다 — 탭해서 뷰어에서 본다.
 * - 동영상은 받지 않는다. 수십 MB 를 방 열 때마다 자동으로 받을 수 없고, 포스터와
 *   재생 배지만으로 "무엇이 왔는지" 는 충분히 전달된다.
 * - 미리보기가 **없는** 이미지는 크기와 무관하게 받는다(구버전 봉투 · 안 받으면
 *   말풍선이 빈 상자로 남는다 — 예전 동작 그대로).
 */
export function shouldAutoDownloadMedia(params: {
  kind: string;
  previewOnly: boolean;
  autoDownload: boolean;
  originalSize: number;
  hasPreview: boolean;
}): boolean {
  if (params.autoDownload) return true;
  if (params.previewOnly) return false;
  if (params.kind !== 'image') return false;
  if (!params.hasPreview) return true;
  return params.originalSize <= MEDIA_AUTO_DOWNLOAD_MAX_BYTES;
}

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** 봉투 → 말풍선이 필요한 것 한 묶음. 컴포넌트는 이 결과만 보고 그린다. */
export interface MediaPreviewPlan {
  size: MediaPreviewSize;
  source: MediaPreviewSource | null;
  /** 동영상 길이 라벨(`0:14`) · 없으면 빈 문자열. */
  durationLabel: string;
}

export function planMediaPreview(body: MediaBody, maxWidth?: number): MediaPreviewPlan {
  return {
    size: mediaPreviewSizeOf(body, maxWidth),
    source: mediaPreviewSourceOf(body),
    durationLabel: formatMediaDuration(body.thumbnail?.durationMs),
  };
}
