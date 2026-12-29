import type { ImageProps } from 'expo-image';

import type { MediaPreviewSource } from './media-preview-model';

/** 미리보기 소스 → expo-image 소스 값(`placeholder` · `source` 둘 다 받는 모양). */
function previewImageSource(source: MediaPreviewSource | null) {
  if (source === null) return null;
  return source.kind === 'thumbhash' ? { thumbhash: source.thumbhash } : { uri: source.uri };
}

/**
 * 사진 · 포스터 한 장을 expo-image 로 그릴 때의 소스 · 흐린 미리보기 · 캐시 정책.
 *
 * 보통은 예전 그대로다 — 받은 파일을 소스로, 흐린 미리보기를 `placeholder` 로 넘기고 캐시는 기본(디스크).
 *
 * 보호된 작성자 미디어(`ephemeral` · 일반 1:1 모듈 보호 · 2026-11-01)는 기기 디스크에 남기지 않는다. 복호한 파일은
 * 임시 파일(뷰어 수명 · `secretRoom`)로 받지만, expo-image 는 그린 그림을 따로 디스크 캐시(iOS SDWebImage ·
 * Android Glide)에 둬 파일을 지워도 남는다 (2026-11-01). 그래서 캐시를 끄고(`'none'`), 흐린 미리보기도
 * `placeholder` 로 넘기지 않는다 — iOS 는 placeholder 를 캐시 정책과 상관없이 늘 디스크에 둔다(expo-image
 * `ImageView.loadPlaceholderIfNecessary`). 받기 전에는 미리보기를 본 소스로 그린다(같은 캐시 정책).
 */
export function mediaImageSourceProps(
  uri: string | null,
  preview: MediaPreviewSource | null,
  ephemeral: boolean,
): Pick<ImageProps, 'source' | 'placeholder' | 'cachePolicy'> {
  if (!ephemeral) {
    return { source: uri === null ? null : { uri }, placeholder: previewImageSource(preview) };
  }
  return {
    source: uri === null ? previewImageSource(preview) : { uri },
    cachePolicy: 'none',
  };
}
