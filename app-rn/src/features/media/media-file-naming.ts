/**
 * 첨부 파일의 **이름 · 확장자 · 저장 목적지** 를 정하는 순수 규칙 모음.
 *
 * 왜 따로 두는가 — 비밀채팅에서 문서를 보내면 받는 쪽이 `(파일)` 한 줄만 보고,
 * 저장을 눌러도 실패했다. 원인이 한 곳이 아니라 세 곳에 흩어져 있었다:
 *   1. 픽커가 원본 파일명을 버려서 표시할 이름이 없었다.
 *   2. MIME → 확장자 표가 이미지/동영상만 알아서 문서는 전부 `.bin` 으로 떨어졌다
 *      (한글·워드가 열 수 없는 이름).
 *   3. 저장이 무조건 갤러리(`expo-media-library`) 로 갔다 — 갤러리는 사진/동영상만
 *      받으므로 hwp/docx/pdf 는 승인받고도 예외로 죽었다.
 * 세 규칙 다 렌더와 무관한 순수 판정이라 React 밖에 두고 단위 테스트로 고정한다
 * (이 저장소는 RNTL + React 19 이슈로 컴포넌트를 렌더해 검증할 수 없다 · #16).
 */

import { translate } from '@/features/i18n/language-store';

/** 첨부 종류 — 확장자·라벨·저장 목적지가 전부 여기서 갈린다. */
export const MEDIA_FILE_KIND = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  document: 'document',
} as const;
export type MediaFileKind = (typeof MEDIA_FILE_KIND)[keyof typeof MEDIA_FILE_KIND];

/** 저장 목적지. 갤러리는 사진·동영상 전용이라 나머지는 공유 시트로 보낸다. */
export const MEDIA_SAVE_TARGET = {
  gallery: 'gallery',
  share: 'share',
} as const;
export type MediaSaveTarget = (typeof MEDIA_SAVE_TARGET)[keyof typeof MEDIA_SAVE_TARGET];

/**
 * 비밀방 인라인 미디어의 복호 평문 임시 파일 prefix (2026-08-06).
 *
 * 일반방의 `normal-media-` 와 달리 이 prefix 는 (1) 앱 시작 sweep 의 삭제 대상이고
 * (2) 비밀 미디어 뷰어 언마운트 시 즉시 삭제된다 (`use-normal-media-download` 의
 * `secretRoom` 옵션). 크래시로 뷰어 정리가 못 돈 세션의 잔존 평문을 다음 부팅이
 * 반드시 걷어내기 위한 분리 prefix 다. 순수 상수라 이 모듈에 둔다 — sweep
 * (`large-media-transfer`) 과 훅 (chats) 양쪽이 무거운 의존 없이 공유.
 */
export const SECRET_MEDIA_TMP_PREFIX = 'secret-media-';

/**
 * 일반방 미디어 캐시 파일 prefix. 비밀방과 달리 시작 sweep 의 **일괄** 삭제
 * 대상이 아니다 — CDN TTL(30일)이 지나면 재다운로드가 불가해 이 캐시가 곧
 * 히스토리이기 때문이다.
 *
 * 여기(순수 상수 모듈)에 두는 이유는 `SECRET_MEDIA_TMP_PREFIX` 와 같다: sweep
 * (`large-media-transfer`) 과 훅 (`use-normal-media-download`) 이 서로를 import
 * 하지 않고 공유해야 한다.
 */
export const NORMAL_MEDIA_TMP_PREFIX = 'normal-media-';

/**
 * 보안 뷰어가 전체화면으로 띄우려고 캐시에 푸는 **복호 평문** prefix (2026-09-13).
 *
 * PDF·동영상은 네이티브 뷰어에 파일 경로를 줘야 열리므로, 잠깐이지만 평문이 디스크에
 * 내려앉는다. 뷰어가 언마운트될 때 스스로 지우지만 **크래시·강제종료·OOM 이면 남는다** —
 * 그리고 남으면 아무도 안 치웠다. 세 prefix(`secret-large-`·`secret-media-`·
 * `normal-media-`) 어디에도 안 걸려서 시작 sweep 도 로그아웃 정리도 그냥 지나쳤다.
 *
 * 문자열이 뷰어 파일에 하드코딩돼 있던 것이 원인이라, 여기로 끌어와 **쓰는 쪽과 치우는
 * 쪽이 같은 상수를 보게** 한다.
 */
export const SECRET_PDF_TMP_PREFIX = 'secret-pdf-';
export const SECRET_VIDEO_TMP_PREFIX = 'secret-video-';

/**
 * MIME(파라미터 포함 가능) → 첨부 종류. 모르는 타입은 문서로 본다 — 문서 경로는
 * 공유 시트라 어떤 바이트든 사용자가 목적지를 골라 저장할 수 있다.
 */
export function mediaFileKindOf(contentType: string): MediaFileKind {
  const mime = normalizeMime(contentType);
  if (mime.startsWith('image/')) return MEDIA_FILE_KIND.image;
  if (mime.startsWith('video/')) return MEDIA_FILE_KIND.video;
  if (mime.startsWith('audio/')) return MEDIA_FILE_KIND.audio;
  return MEDIA_FILE_KIND.document;
}

/**
 * 저장 목적지 판정.
 *
 * `expo-media-library.saveToLibraryAsync` 는 Android scoped storage 에서 사진·동영상
 * 이외를 거부한다(문서를 넘기면 throw). 그래서 문서·음성은 시스템 공유 시트로 보내
 * 사용자가 파일/드라이브/한글 같은 목적지를 직접 고르게 한다 — 레거시 뷰어
 * (`secure-media-viewer-screen`) 가 이미 쓰던 규율과 같다.
 */
export function mediaSaveTargetFor(contentType: string): MediaSaveTarget {
  const kind = mediaFileKindOf(contentType);
  return kind === MEDIA_FILE_KIND.image || kind === MEDIA_FILE_KIND.video
    ? MEDIA_SAVE_TARGET.gallery
    : MEDIA_SAVE_TARGET.share;
}

/**
 * 기기에 저장해도 되는 미디어인가 (2026-10-21).
 *
 * 동영상은 **보기만** 한다 — 사용자 지시: "동영상 저장 안되게 해줄래? 그냥 볼수만 있게".
 * 사진 · 문서는 예전처럼 저장할 수 있다. DRM 보호 파일은 원래부터 저장하지 않는다.
 */
export function isSaveableMedia(contentType: string): boolean {
  if (
    contentType === 'application/vnd.binu.drm' ||
    contentType === 'application/vnd.binu.drm.kauthor'
  ) {
    return false;
  }
  return mediaFileKindOf(contentType) !== MEDIA_FILE_KIND.video;
}

/** 명시 매핑 — 자동 추론(subtype 자르기)이 틀리는 것들만 적는다. */
const MIME_TO_EXT: Record<string, string> = {
  'application/vnd.binu.drm': 'binu',
  'application/vnd.binu.drm.kauthor': 'binu',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'm4a',
  'audio/x-m4a': 'm4a',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  // 한글(HWP) — 기기·앱마다 서로 다른 MIME 을 붙여 보낸다. 전부 hwp 로 모은다.
  'application/haansofthwp': 'hwp',
  'application/x-hwp': 'hwp',
  'application/vnd.hancom.hwp': 'hwp',
  'application/hwp': 'hwp',
  'application/vnd.hancom.hwpx': 'hwpx',
  'application/haansofthwpx': 'hwpx',
  'application/x-hwpx': 'hwpx',
  'application/octet-stream': 'bin',
  'application/x-zip-compressed': 'zip',
  'application/rtf': 'rtf',
};

/** 확장자로 그대로 쓰기에 안전한가(영숫자 1~8자). */
function isPlausibleExtension(candidate: string): boolean {
  return /^[a-z0-9]{1,8}$/.test(candidate);
}

function normalizeMime(contentType: string): string {
  // "application/pdf; charset=binary" 같은 파라미터를 떨군다.
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * MIME → 확장자. 표에 없으면 subtype 에서 뽑는다(`application/x-hwp` → `hwp`,
 * `image/gif` → `gif`). 그래도 못 뽑으면 `bin`.
 *
 * 임시 파일 이름이 곧 다른 앱이 보게 되는 이름이라, 여기서 틀리면 "저장은 됐는데
 * 한글이 못 여는 파일" 이 된다.
 */
export function extensionForMime(contentType: string): string {
  const mime = normalizeMime(contentType);
  const mapped = MIME_TO_EXT[mime];
  if (mapped !== undefined) return mapped;
  const slash = mime.indexOf('/');
  if (slash < 0) return 'bin';
  let subtype = mime.slice(slash + 1);
  if (subtype.startsWith('x-')) subtype = subtype.slice(2);
  // `*+xml` 계열은 접미사를 떼야 쓸 만한 확장자가 나온다.
  const plus = subtype.indexOf('+');
  if (plus > 0) subtype = subtype.slice(0, plus);
  // `vnd.…` 처럼 점이 남으면 확장자가 아니다.
  if (subtype.includes('.')) return 'bin';
  return isPlausibleExtension(subtype) ? subtype : 'bin';
}

/** 파일명 길이 상한 — 파일시스템과 공유 시트 표시를 함께 고려한 보수적 값. */
const MAX_FILE_NAME_LEN = 96;

/** 제어문자(U+0000–U+001F, U+007F) — 파일명에 남으면 공유 시트에서 깨진다. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const PATH_CHARS = /[\\/:*?"<>|]/g;

/**
 * 파일명을 **파일시스템에 그대로 쓸 수 있는 형태**로 정리한다.
 *
 * 파일명은 상대가 보낸 값이라 신뢰 대상이 아니다. 경로 구분자(`/`, `\`)가 남으면
 * 캐시 디렉터리 밖으로 쓰기가 새고, 앞의 점은 숨김파일/상위경로가 된다. 정리 결과가
 * 비면 '' 를 돌려주고 호출부가 기본 이름으로 대체한다.
 */
export function sanitizeMediaFileName(name: string): string {
  if (typeof name !== 'string') return '';
  const cleaned = name
    .replace(CONTROL_CHARS, '')
    .replace(PATH_CHARS, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim();
  if (cleaned.length === 0) return '';
  if (cleaned.length <= MAX_FILE_NAME_LEN) return cleaned;
  // 길면 자르되 확장자는 살린다 — 확장자가 잘리면 열 앱을 못 찾는다.
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 ? cleaned.slice(dot) : '';
  if (ext.length > 1 && ext.length < 10) {
    return cleaned.slice(0, MAX_FILE_NAME_LEN - ext.length) + ext;
  }
  return cleaned.slice(0, MAX_FILE_NAME_LEN);
}

/** 이미 쓸 만한 확장자가 붙어 있는지. */
function hasUsableExtension(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  return isPlausibleExtension(name.slice(dot + 1).toLowerCase());
}

/**
 * 저장·공유·임시파일에 쓸 최종 파일명.
 *
 * - 원본 파일명이 있으면 그걸 쓴다(확장자가 없으면 MIME 으로 붙여 준다).
 * - 없으면 `binu-<messageId 앞 8자>.<ext>` — 최소한 확장자는 맞아서 열린다.
 */
export function mediaFileName(params: {
  filename?: string | undefined;
  contentType: string;
  /** 봉투 messageId hex. 이름이 없을 때 서로 다른 파일이 겹치지 않게 하는 용도. */
  messageId?: string | undefined;
}): string {
  const ext = extensionForMime(params.contentType);
  const picked = sanitizeMediaFileName(params.filename ?? '');
  if (picked.length > 0) {
    return hasUsableExtension(picked) ? picked : `${picked}.${ext}`;
  }
  const suffix = (params.messageId ?? '').slice(0, 8);
  return suffix.length > 0 ? `binu-${suffix}.${ext}` : `binu-media.${ext}`;
}

/**
 * 버블/배너에 쓰는 짧은 종류 라벨(부르는 순간의 언어).
 * 문서는 이름이 곧 정보라 라벨만으로는 부족하다 — {@link mediaBubbleLabel} 참고.
 */
export function mediaKindLabel(contentType: string): string {
  const kind = mediaFileKindOf(contentType);
  if (kind === MEDIA_FILE_KIND.image) return translate('Photo', '사진');
  if (kind === MEDIA_FILE_KIND.video) return translate('Video', '동영상');
  if (kind === MEDIA_FILE_KIND.audio) return translate('Voice message', '음성 메시지');
  return translate('File', '파일');
}

/**
 * 타임라인 버블에 찍을 한 줄.
 *
 * 문서는 `📄 계약서.hwp` 처럼 **이름을 보여준다**. 예전엔 종류만 `(파일)` 로 찍어서
 * 받는 쪽이 무슨 파일이 왔는지 열어 보기 전엔 알 수 없었다 — "문서 보내기가 제대로
 * 안 된다" 는 신고의 절반이 이것이었다.
 */
export function mediaBubbleLabel(params: {
  contentType: string;
  filename?: string | undefined;
}): string {
  const kind = mediaFileKindOf(params.contentType);
  if (kind === MEDIA_FILE_KIND.image) return translate('(Photo)', '(사진)');
  if (kind === MEDIA_FILE_KIND.video) return translate('(Video)', '(동영상)');
  const filename = sanitizeMediaFileName(params.filename ?? '');
  // DRM 봉투의 .binu 확장자는 전송·저장 이름에만 필요하다. 비밀 1:1·그룹
  // 문서 말풍선에는 원본 확장자까지만 표시한다.
  const mime = normalizeMime(params.contentType);
  const name =
    mime === 'application/vnd.binu.drm' || mime === 'application/vnd.binu.drm.kauthor'
      ? filename.replace(/\.binu$/i, '')
      : filename;
  if (kind === MEDIA_FILE_KIND.audio) {
    return name.length > 0 ? `🎤 ${name}` : translate('(Voice message)', '(음성 메시지)');
  }
  return name.length > 0 ? `📄 ${name}` : translate('(File)', '(파일)');
}

/** 배너 문구 — 무엇을 저장하겠다는 요청인지 알려 준다. */
export function saveRequestSubjectLabel(params: {
  contentType?: string | undefined;
  filename?: string | undefined;
}): string {
  const name = sanitizeMediaFileName(params.filename ?? '');
  if (name.length > 0) return name;
  return params.contentType !== undefined && params.contentType.length > 0
    ? mediaKindLabel(params.contentType)
    : translate('Attachment', '첨부');
}

/** 사람이 읽는 크기 표기 — 문서 카드가 큰 파일을 "51200.0 KB" 로 찍던 것을 대체한다. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}
