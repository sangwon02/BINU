/**
 * 보낼 때 봉투 안에 실을 **인라인 미리보기**를 만든다 (§ 11.5 thumbnail).
 *
 * ## 왜 thumbhash 인가 (2026-07-29)
 *
 * 원래 계획은 "원본을 320px 로 줄여 JPEG 로 다시 굽는" 것이었고, 그러려면
 * `expo-image-manipulator` 같은 네이티브 모듈이 필요하다. 이 프로젝트에는 없고,
 * `expo-image-picker` 의 `quality` 는 **압축률만** 바꿀 뿐 해상도를 못 줄인다(4000px
 * 사진을 quality 0.1 로 구워도 수백 KB 다 — 10KB 예산의 수십 배). 네이티브 모듈을
 * 새로 넣으면 팀 전원이 APK 를 다시 빌드해야 한다.
 *
 * 이미 의존 중인 `expo-image` 에 `Image.generateThumbhashAsync()` 가 있다. thumbhash 는
 * 원본의 색·명암·구도를 20~30 바이트로 압축하는 포맷이고, 같은 라이브러리가
 * `source={{ thumbhash }}` 로 곧바로 복원해 그린다. 선명한 축소본은 아니지만
 * (Signal·Apple 이 쓰는 그 흐릿한 미리보기다) **말풍선이 받기 전에 제 크기와 색을
 * 갖는다**는 목적에는 정확히 부합하고, 메시지 크기 증가가 사실상 0 이다.
 *
 * ## fail-open
 *
 * 미리보기 생성이 실패해도 **전송은 그대로 진행한다**. 썸네일은 장식이고, 여기서
 * throw 하면 "사진을 고르면 전송이 안 된다" 가 된다. 모든 실패는 undefined 로 삼킨다.
 *
 * ## 동영상
 *
 * Android 의 expo-image 는 Glide 로 소스를 읽는데, Glide 는 로컬 동영상 파일에서
 * 첫 프레임을 디코딩할 수 있다 — 그래서 동영상 uri 를 그대로 넘겨 보고, 되면 진짜
 * 포스터 프레임의 thumbhash 가 나온다. iOS(SDWebImage) 는 동영상을 못 읽으므로
 * 실패하고, 그때는 포스터 없이 재생 카드로 떨어진다.
 */

import { fromBase64 } from '@/crypto/encoding';
import { MEDIA_THUMBNAIL_FORMAT, type MediaThumbnailFormat } from '@/crypto/normal/media/media';

import { isWithinInlineThumbnailBudget } from './media-preview-model';

export interface PickedThumbnail {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: MediaThumbnailFormat;
  durationMs?: number;
}

export interface BuildPickedThumbnailInput {
  /** 픽커가 준 로컬 파일 uri. */
  uri: string;
  /** 픽커가 알려준 원본 크기(모르면 0 · 그대로 실어 보내면 말풍선이 기본 상자를 쓴다). */
  width?: number | undefined;
  height?: number | undefined;
  /** 동영상 길이(ms) · 이미지면 undefined. */
  durationMs?: number | undefined;
}

/**
 * 로컬 파일 uri → 봉투에 실을 미리보기. 실패하면 undefined(전송은 계속).
 */
export async function buildPickedThumbnail(
  input: BuildPickedThumbnailInput,
): Promise<PickedThumbnail | undefined> {
  const hash = await generateThumbhashOrNull(input.uri);
  if (hash === null) return undefined;

  let bytes: Uint8Array;
  try {
    bytes = fromBase64(hash);
  } catch {
    return undefined;
  }
  // 예산을 넘으면 미리보기를 포기한다 — 봉투를 부풀리느니 없는 편이 낫다.
  // (thumbhash 는 20~30B 라 실제로는 걸릴 일이 없고, 포맷이 바뀔 때를 위한 방어다.)
  if (!isWithinInlineThumbnailBudget(bytes.length)) return undefined;

  const thumbnail: PickedThumbnail = {
    bytes,
    width: normalizeDimension(input.width),
    height: normalizeDimension(input.height),
    format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
  };
  if (
    typeof input.durationMs === 'number' &&
    Number.isFinite(input.durationMs) &&
    input.durationMs > 0
  ) {
    thumbnail.durationMs = Math.round(input.durationMs);
  }
  return thumbnail;
}

/**
 * expo-image 의 thumbhash 인코더 호출. 모듈이 없거나(테스트 환경) 네이티브가
 * 소스를 못 읽으면(iOS + 동영상) null.
 *
 * ⚠️ 정적 import 를 피한 이유: 이 모듈은 픽커가 끌고 오고, 픽커는 채팅방 첨부
 * 메뉴가 끌고 온다. 미리보기 하나 때문에 방을 여는 경로에 네이티브 이미지 모듈을
 * 얹을 이유가 없다 — 실제로 필요한 순간(사진을 고른 뒤)에만 로드한다.
 */
async function generateThumbhashOrNull(uri: string): Promise<string | null> {
  if (typeof uri !== 'string' || uri.length === 0) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-image') as typeof import('expo-image');
    const generate = mod?.Image?.generateThumbhashAsync;
    if (typeof generate !== 'function') return null;
    const hash = await generate.call(mod.Image, uri);
    return typeof hash === 'string' && hash.length > 0 ? hash : null;
  } catch {
    return null;
  }
}

/** 픽커가 크기를 모르면 0 — 말풍선은 0 을 "비율 미상" 으로 읽는다. */
function normalizeDimension(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}
