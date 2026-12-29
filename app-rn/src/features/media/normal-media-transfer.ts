import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  readAsStringAsync,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
// Expo SDK 56 deprecated the top-level `expo-media-library` functions
// (saveToLibraryAsync + requestPermissionsAsync) in favor of the legacy
// namespace or a new class-based API. Use the legacy namespace so the save
// path keeps working under a release build on Android 13+ scoped storage.
import * as MediaLibrary from 'expo-media-library/legacy';
import { Platform } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { fromBase64, toBase64 } from '@/crypto/encoding';

import { sanitizeMediaFileName } from './media-file-naming';

import type { NormalMediaEntry } from './normal-media-cache';

/**
 * Normal-chat media transfer (이슈 #10): download bytes from the server file
 * store and save them to the device gallery. This is the "기기에 저장" path —
 * server holds the file, the device pulls + persists a copy.
 */

/** A display/save filename derived from MIME (server media carries no original name). */
export function fileNameForMime(mime: string | undefined, messageId: string): string {
  const ext =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/webp'
        ? 'webp'
        : mime === 'video/mp4'
          ? 'mp4'
          : mime === 'application/pdf'
            ? 'pdf'
            : 'jpg';
  return `binu-${messageId}.${ext}`;
}

/** Extract the media id from a "/media/{id}" reference. */
export function mediaIdFromUrl(mediaUrl: string): string {
  const slash = mediaUrl.lastIndexOf('/');
  return slash >= 0 ? mediaUrl.slice(slash + 1) : mediaUrl;
}

/** `GET /media/{id}` — fetch the raw bytes for a media_url reference. */
export async function downloadNormalMediaBytes(mediaUrl: string): Promise<Uint8Array> {
  return apiClient.requestBinary(endpoints.mediaDownload(mediaIdFromUrl(mediaUrl)));
}

/** Read a picked local file's bytes (sender-side preview, before upload completes). */
export async function readLocalFileBytes(uri: string): Promise<Uint8Array> {
  const base64 = await readAsStringAsync(uri, { encoding: EncodingType.Base64 });
  return fromBase64(base64);
}

/**
 * 갤러리 **저장**에 필요한 권한만 묻는다 (2026-11-22).
 *
 * Android 는 쓰기 전용으로 묻는다 — 13 이상은 저장에 권한이 필요 없어 아무 창도 뜨지 않고,
 * 12 이하는 저장소 쓰기 권한만 묻는다. 예전처럼 읽기까지 물으면 사진 · 동영상 읽기 권한
 * (READ_MEDIA_IMAGES · READ_MEDIA_VIDEO)이 필요한데, 이 권한은 Google Play 에 따로 신고해야
 * 해서 매니페스트에서 뺐다(app.json `blockedPermissions`). iOS 는 예전 그대로다.
 */
function requestGallerySavePermission(): Promise<MediaLibrary.PermissionResponse> {
  return MediaLibrary.requestPermissionsAsync(Platform.OS === 'android');
}

/**
 * Save cached media bytes to the device photo gallery. Writes a temp file in the
 * cache dir (base64) then hands it to MediaLibrary. Returns false if the user
 * denied the media-library permission.
 */
export async function saveMediaToGallery(entry: NormalMediaEntry): Promise<boolean> {
  const permission = await requestGallerySavePermission();
  if (!permission.granted) return false;

  // 이름은 서버/상대가 준 값이라 그대로 경로에 붙이지 않는다 — `shareMediaBytes` 와
  // 같은 정규화를 태운다(구분자·상위경로가 섞이면 캐시 밖에 쓰게 된다).
  const safeName = sanitizeMediaFileName(entry.name) || 'binu-media';
  const fileUri = `${cacheDirectory ?? ''}${safeName}`;
  await writeAsStringAsync(fileUri, toBase64(entry.bytes), { encoding: EncodingType.Base64 });
  try {
    await MediaLibrary.saveToLibraryAsync(fileUri);
  } finally {
    // MediaLibrary 는 갤러리로 **복사**한다(이동이 아니다). 여기서 안 지우면 캐시에
    // 원본 크기 사본이 저장할 때마다 하나씩 영구히 쌓인다 — 파일명이
    // `binu-<messageId>.<ext>` 라 large-media-transfer 의 부팅 sweep 이 보는 프리픽스
    // (`normal-media-`·`secret-media-`·`secret-large-`)에도 안 걸려 재부팅으로도
    // 회수되지 않는다. 바로 옆 `shareMediaBytes` 는 같은 자리에서 이미 이렇게 지운다.
    //
    // best-effort — 갤러리 복사가 끝난 뒤라 지워도 저장본에는 영향이 없다.
    await deleteAsync(fileUri, { idempotent: true });
  }
  return true;
}

/**
 * Save an already-on-disk media file (by uri) to the device gallery — used for
 * LARGE secret videos whose plaintext is a temp file, never RAM bytes (a 2 GB
 * video can't be base64'd through `saveMediaToGallery`). Returns false if the
 * media-library permission was denied. The caller owns the temp file's deletion.
 */
export async function saveFileUriToGallery(fileUri: string): Promise<boolean> {
  const permission = await requestGallerySavePermission();
  if (!permission.granted) return false;
  await MediaLibrary.saveToLibraryAsync(fileUri);
  return true;
}
