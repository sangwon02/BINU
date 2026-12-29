import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { toBase64 } from '@/crypto/encoding';

import { sanitizeMediaFileName } from './media-file-naming';

/**
 * Secret-media file save via the system share sheet. Ports the "non-gallery"
 * branch of the Kotlin `MediaDownloadSaver` — PDFs and office documents are
 * NOT gallery media, so they go through `expo-sharing` (Documents / Files /
 * Drive / KakaoTalk / …) instead of `expo-media-library`.
 *
 * Flow: base64-write the plaintext bytes to app-private cache → hand the file
 * URI to the share sheet → best-effort delete on completion. The cache dir is
 * app-scoped (Android internal cache, iOS app container), so no other app sees
 * the bytes until the user explicitly picks a destination. Sender-approval
 * (SaveRequestStore) gates whether this function ever runs — one approval,
 * one save.
 */
export async function shareMediaBytes(params: {
  bytes: Uint8Array;
  mime: string;
  name: string;
}): Promise<boolean> {
  const available = await Sharing.isAvailableAsync();
  if (!available) return false;

  const safeName = sanitizeMediaFileName(params.name) || 'binu-media';
  const fileUri = `${cacheDirectory ?? ''}${safeName}`;
  await writeAsStringAsync(fileUri, toBase64(params.bytes), { encoding: EncodingType.Base64 });
  try {
    await Sharing.shareAsync(fileUri, { mimeType: params.mime, UTI: 'public.data' });
  } finally {
    // Best-effort — the sharing target may have already copied the bytes.
    await deleteAsync(fileUri, { idempotent: true });
  }
  return true;
}

/**
 * 이미 앱 캐시에 **파일로 존재하는** 첨부를 공유 시트로 넘긴다.
 *
 * `shareMediaBytes` 와 달리 바이트를 다시 base64 로 감았다 풀지 않는다. 비밀채팅
 * 문서 경로는 복호 결과를 이미 임시 파일로 써 두므로(`writeToTempFile`), 여기서
 * 한 번 더 RAM 에 올리면 큰 문서에서 그대로 OOM 이다. 파일명은 그 임시 파일의
 * 이름이 그대로 쓰이니 호출부가 원본 이름으로 만들어 두어야 한다.
 *
 * @returns 이 기기에서 공유를 쓸 수 없으면 false (호출부가 사용자에게 알린다).
 */
export async function shareMediaFileUri(params: { uri: string; mime: string }): Promise<boolean> {
  const available = await Sharing.isAvailableAsync();
  if (!available) return false;
  await Sharing.shareAsync(params.uri, { mimeType: params.mime, UTI: 'public.data' });
  return true;
}
