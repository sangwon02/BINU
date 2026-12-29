import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  writeAsStringAsync,
} from 'expo-file-system/legacy';

import { toBase64 } from '@/crypto/encoding';
import { saveFileUriToGallery } from '@/features/media/normal-media-transfer';

import type { MakerCells } from './maker-grid';
import { renderMasticonPng } from './maker-png';

/**
 * 만든 마스티콘을 갤러리에 PNG 로 저장한다. 사진 권한을 거절하면 false.
 * 갤러리는 사본을 만들므로 캐시 파일은 바로 지운다(`saveMediaToGallery` 와 같은 이유).
 */
export async function saveMasticonImage(cells: MakerCells, color: string): Promise<boolean> {
  const fileUri = `${cacheDirectory ?? ''}binu-masticon-${Date.now()}.png`;
  await writeAsStringAsync(fileUri, toBase64(renderMasticonPng(cells, color)), {
    encoding: EncodingType.Base64,
  });
  try {
    return await saveFileUriToGallery(fileUri);
  } finally {
    await deleteAsync(fileUri, { idempotent: true });
  }
}
