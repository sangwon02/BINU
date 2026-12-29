/**
 * 묶음(사진 · 동영상 · 파일) 한 덩어리를 **어떤 모양으로** 그릴지 정한다.
 *
 * 묶음 접기(`collapseMediaAlbums`)는 같은 묶음 id 를 단 연속 메시지를 대표 행 하나로 접기만 한다.
 * 접힌 덩어리를 그리는 쪽은 안에 무엇이 있는지 보고 모양을 고른다:
 *
 * - **그리드** — 사진 · 동영상(작은 영상 · 큰 영상)만 있을 때. 사진 묶음과 같은 바둑판이다.
 * - **목록** — 파일(문서 · 음성 · 보호 파일)이 하나라도 있으면. 한 말풍선 안에 파일 카드가 쌓인다.
 *   바둑판 한 칸에 파일 이름을 욱여넣으면 무엇이 왔는지 읽을 수 없다.
 *
 * React 밖의 순수 함수라 단위 테스트로 지킨다.
 */

import { isDrmMedia } from '@/features/media/drm-policy';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { MEDIA_FILE_KIND, mediaFileKindOf } from '@/features/media/media-file-naming';

import { decodeMediaBodyText, isMediaBodyText } from './normal-media-body-codec';

/** 묶음 안 한 개의 종류. */
export const BUNDLE_MEMBER_KIND = {
  image: 'image',
  video: 'video',
  /** 큰 동영상(`media_ref` 봉투) — 파일키만 오고 원본은 탭한 뒤 받는다. */
  largeVideo: 'largeVideo',
  file: 'file',
} as const;
export type BundleMemberKind = (typeof BUNDLE_MEMBER_KIND)[keyof typeof BUNDLE_MEMBER_KIND];

export const BUNDLE_LAYOUT = {
  grid: 'grid',
  list: 'list',
} as const;
export type BundleLayout = (typeof BUNDLE_LAYOUT)[keyof typeof BUNDLE_LAYOUT];

/**
 * 메시지 본문 → 묶음 안 종류. 첨부가 아니거나 봉투가 깨졌으면 null.
 *
 * 보호(DRM) 파일은 MIME 이 전부 DRM 이라 사진이어도 **파일**로 본다 — 바둑판 칸에 평문 미리보기를
 * 깔 수 없고, 여는 길도 보호 뷰어라 사진 묶음 뷰어로 넘겨 볼 수 없다.
 */
export function bundleMemberKindOf(bodyText: string | null): BundleMemberKind | null {
  const text = bodyText ?? '';
  if (isMediaBodyText(text)) {
    let contentType: string;
    try {
      contentType = decodeMediaBodyText(text).body.contentType;
    } catch {
      return null;
    }
    if (isDrmMedia(contentType)) return BUNDLE_MEMBER_KIND.file;
    const kind = mediaFileKindOf(contentType);
    if (kind === MEDIA_FILE_KIND.image) return BUNDLE_MEMBER_KIND.image;
    if (kind === MEDIA_FILE_KIND.video) return BUNDLE_MEMBER_KIND.video;
    return BUNDLE_MEMBER_KIND.file;
  }
  return decodeMediaRefPayloadOrNull(text) === null ? null : BUNDLE_MEMBER_KIND.largeVideo;
}

/** 묶음 전체를 어떤 모양으로 그릴지 — 파일이 하나라도 있으면 목록, 아니면 그리드. */
export function mediaBundleLayout(members: readonly { bodyText: string | null }[]): BundleLayout {
  return members.some((member) => bundleMemberKindOf(member.bodyText) === BUNDLE_MEMBER_KIND.file)
    ? BUNDLE_LAYOUT.list
    : BUNDLE_LAYOUT.grid;
}
