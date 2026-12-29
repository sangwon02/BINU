import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';

import { largeVideoSizeBlocker } from './large-media-policy';

/**
 * Media picker for normal-chat send. Images via expo-image-picker (이슈 #10);
 * HWP/Word documents via expo-document-picker (이슈 #16 — server converts them to
 * page images for in-app preview). Returns the picked asset's local uri + metadata;
 * the caller uploads it via `useUploadMedia`.
 */
export interface PickedMedia {
  uri: string;
  name: string;
  mime: string;
  size: number;
}

/** 확장자 → 문서 MIME(서버 DOCUMENT_MEDIA_TYPES 와 일치). */
const DOCUMENT_MIME_BY_EXT: Record<string, string> = {
  // PDF — 비밀채팅에서만 인라인 미리보기 지원(그 외 문서는 저장 승인만).
  pdf: 'application/pdf',
  // Word
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  // 한글(HWP/HWPX)
  hwp: 'application/x-hwp',
  hwpx: 'application/vnd.hancom.hwpx',
  // Excel
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // PowerPoint
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // OpenDocument
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  // RTF / 텍스트 / CSV
  rtf: 'application/rtf',
  txt: 'text/plain',
  csv: 'text/csv',
};
const DOCUMENT_MIME_TYPES = new Set<string>([
  ...Object.values(DOCUMENT_MIME_BY_EXT),
  // 서버가 허용하는 동일 문서군의 별칭 MIME(확장자 매핑엔 없지만 시스템이 줄 수 있음).
  'application/haansofthwp',
  'application/vnd.hancom.hwp',
  'text/rtf',
]);

/** Launch the system photo library and return the first picked image, or null if cancelled/denied. */
export async function pickImageFromLibrary(): Promise<PickedMedia | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return null;

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 0.7,
  });
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    name: asset.fileName ?? 'image.jpg',
    mime: asset.mimeType ?? 'image/jpeg',
    size: asset.fileSize ?? 0,
  };
}

/**
 * Pre-upload validation mirroring the server whitelist
 * (`media_storage.ALLOWED_MEDIA_TYPES`): jpeg/png/webp ≤ 2MB, mp4 ≤ 20MB —
 * except SECRET-room videos, which may reach 2GB via the chunk-encrypted
 * presigned-blob path (`large-media-transfer` + `media_ref` envelope; the
 * inline body path freezes/OOMs far below 1GB by design). Normal rooms keep
 * the 20MB cap: their upload hits the server's `/media` per-type limit.
 * Returns a user-facing Korean reason, or null when the upload can proceed —
 * WITHOUT this the server 415/413 made the optimistic bubble vanish silently.
 *
 * ⚠️ 큰 동영상 상한은 여기서 직접 정하지 않는다 — picker·발신 훅·서버가 서로 다른
 * 숫자를 들고 있으면 "고를 수는 있는데 보내면 실패"가 된다. 단일 출처는
 * `large-media-policy.ts`.
 */
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const VIDEO_MAX_BYTES = 20 * 1024 * 1024;
/** Above this, secret-room videos switch from inline body to the blob path. */
export const INLINE_VIDEO_MAX_BYTES = VIDEO_MAX_BYTES;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function uploadBlocker(
  picked: PickedMedia,
  opts?: { largeVideoAllowed?: boolean },
): string | null {
  const mime = picked.mime.toLowerCase();
  if (mime.startsWith('image/')) {
    if (!ALLOWED_IMAGE_MIMES.has(mime)) {
      return '지원하지 않는 사진 형식이에요 (JPEG·PNG·WebP만 가능).';
    }
    if (picked.size > IMAGE_MAX_BYTES) {
      return '사진이 너무 커요 (최대 2MB).';
    }
    return null;
  }
  if (mime.startsWith('video/')) {
    if (mime !== 'video/mp4') {
      return '동영상은 MP4만 보낼 수 있어요.';
    }
    if (opts?.largeVideoAllowed) {
      // size 0 = 시스템이 크기를 알려주지 않은 경우. 예전처럼 통과시킨다 — 호출부가
      // 인라인 경로로 보내면서 실제 바이트를 읽을 때 크기를 알게 된다. 여기서 막으면
      // fileSize 를 안 주는 기기에서 동영상 전송이 통째로 죽는다.
      return picked.size <= 0 ? null : largeVideoSizeBlocker(picked.size);
    }
    if (picked.size > VIDEO_MAX_BYTES) {
      return '동영상이 너무 커요 (최대 20MB).';
    }
    return null;
  }
  return null; // documents: server enforces its own per-type limits
}

/** Launch the system library for a video (#17). Returns null if cancelled/denied. */
export async function pickVideoFromLibrary(): Promise<PickedMedia | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return null;

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['videos'],
  });
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    name: asset.fileName ?? 'video.mp4',
    mime: asset.mimeType ?? 'video/mp4',
    size: asset.fileSize ?? 0,
  };
}

/** Launch the document picker for HWP/Word (이슈 #16). Returns null if cancelled or unsupported type. */
export async function pickDocument(): Promise<PickedMedia | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
  });
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  const name = asset.name ?? 'document';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  // 시스템이 MIME 을 모르거나 모호하면(HWP 등) 확장자로 추론·검증한다.
  let mime = (asset.mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (!DOCUMENT_MIME_TYPES.has(mime)) {
    mime = DOCUMENT_MIME_BY_EXT[ext] ?? '';
  }
  if (!mime) return null; // 지원하지 않는 형식(HWP·Word·Excel·PPT·ODF·RTF·텍스트)
  return { uri: asset.uri, name, mime, size: asset.size ?? 0 };
}
