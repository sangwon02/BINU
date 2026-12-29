import { translate } from '@/features/i18n/language-store';

/** Renderable formats use DRM; other attachments retain the E2EE media path. */
export const DRM_MIME = 'application/vnd.binu.drm';
export const SECRET_DRM_MIME = 'application/vnd.binu.drm.kauthor';
export function isDrmMedia(contentType: string): boolean {
  return contentType === DRM_MIME || contentType === SECRET_DRM_MIME;
}
/** DRM 으로 보낸 사진이면 보여 줄 파일명(`74.png.binu` → `74.png`), 문서면 null. */
export function drmPhotoName(filename: string | undefined): string | null {
  const name = filename?.replace(/\.binu$/i, '') ?? '';
  return /\.(png|jpe?g|webp|bmp)$/i.test(name) ? name : null;
}
export const DRM_MAX_BYTES = 25 * 1024 * 1024;
// 화면에 그대로 뜨는 오류 문구 — 던지는 순간의 언어로 고른다(모듈 로드 시점에 고정하지 않는다).
const DRM_MAX_MB = DRM_MAX_BYTES / (1024 * 1024);
const DRM_TOO_LARGE_TEXT = {
  en: `This file is too large. You can send up to ${DRM_MAX_MB}MB.`,
  ko: `파일이 너무 커요. ${DRM_MAX_MB}MB까지 보낼 수 있어요.`,
};
export function drmTooLargeMessage(): string {
  return translate(DRM_TOO_LARGE_TEXT.en, DRM_TOO_LARGE_TEXT.ko);
}
/** 언어를 바꾸기 전에 만든 오류도 알아보도록 두 언어 문구를 모두 받는다. */
export function isDrmTooLargeMessage(message: string): boolean {
  return message === DRM_TOO_LARGE_TEXT.en || message === DRM_TOO_LARGE_TEXT.ko;
}
/**
 * 서버가 413 으로 막은 경우 — 바이트 한도는 앱이 먼저 걸렀으니(`assertDrmSize`) 화소 수처럼 다른 한도에 걸린 것이다.
 * 그래서 "25MB까지" 라고 적지 않는다(15MB 사진이 막혔는데 25MB까지 된다고 하면 거짓말이 된다).
 */
const DRM_SERVER_TOO_LARGE_TEXT = { en: 'This file is too large.', ko: '용량이 큰 파일입니다.' };
export function drmServerTooLargeMessage(): string {
  return translate(DRM_SERVER_TOO_LARGE_TEXT.en, DRM_SERVER_TOO_LARGE_TEXT.ko);
}
export function isDrmServerTooLargeMessage(message: string): boolean {
  return message === DRM_SERVER_TOO_LARGE_TEXT.en || message === DRM_SERVER_TOO_LARGE_TEXT.ko;
}
export function drmBusyMessage(): string {
  return translate(
    'The file server is busy. Please try again in a moment.',
    '파일 서버가 붐빕니다. 잠시 후 다시 시도해 주세요.',
  );
}
export function drmUnsupportedMessage(): string {
  return translate(
    'This file format can’t be opened in the protected viewer.',
    '이 파일 형식은 보호 뷰어에서 열 수 없습니다.',
  );
}
export class DrmPolicyError extends Error {}
export const DRM_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'odt',
  'rtf',
  'ppt',
  'pptx',
  'pps',
  'ppsx',
  'odp',
  'xls',
  'xlsx',
  'ods',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
] as const;
const mimeExtensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/rtf': 'rtf',
  'text/rtf': 'rtf',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.presentationml.slideshow': 'ppsx',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

function candidateFilename(name: string | undefined, mime: string): string {
  const picked = name?.replace(/\\/g, '/').split('/').pop();
  const normalizedMime = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return picked || (mimeExtensions[normalizedMime] ? `file.${mimeExtensions[normalizedMime]}` : '');
}

/** Unknown formats use the existing end-to-end media path, never the DRM API. */
export function isDrmSupportedFile(name: string | undefined, mime: string): boolean {
  const filename = candidateFilename(name, mime);
  const extension = filename.split('.').pop()?.toLowerCase();
  return DRM_EXTENSIONS.some((ext) => ext === extension);
}

export function drmFilename(name: string | undefined, mime: string): string {
  const filename = candidateFilename(name, mime);
  const extension = filename.split('.').pop()?.toLowerCase();
  if (
    !DRM_EXTENSIONS.some((ext) => ext === extension) ||
    /[\x00-\x1f\x7f]/.test(filename) ||
    filename.length > 190
  ) {
    throw new DrmPolicyError(drmUnsupportedMessage());
  }
  return filename;
}

export function assertDrmSize(size: number): void {
  if (size > DRM_MAX_BYTES) throw new DrmPolicyError(drmTooLargeMessage());
}
