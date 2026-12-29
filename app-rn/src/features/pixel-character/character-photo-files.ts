import {
  cacheDirectory,
  deleteAsync,
  documentDirectory,
  createDownloadResumable,
  EncodingType,
  getInfoAsync,
  moveAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from 'expo-file-system/legacy';

import { toBase64 } from '@/crypto/encoding';

import { renderCharacterPng } from './pixel-png';
import type { PixelRecipe } from './pixel-recipe';
import { clearCharacterStorage } from './pixel-storage';

/** 네트워크가 멈추면 사진 바꾸기까지 같이 묶이므로 기다리는 시간을 정해 둔다. */
const DOWNLOAD_TIMEOUT_MS = 15_000;

const safeName = (username: string) => username.replace(/[^a-zA-Z0-9._-]/g, '_');
const BACKUP_PREFIX = 'profile-photo-backup-';
const backupBase = (username: string) =>
  `${documentDirectory ?? ''}${BACKUP_PREFIX}${safeName(username)}`;

/** 서버는 프로필 사진을 항상 JPEG 로 다시 저장하므로 확장자와 형식이 고정이다. */
export const PHOTO_BACKUP_MIME = 'image/jpeg';
export const photoBackupUri = (username: string) => `${backupBase(username)}.jpg`;
let sequence = 0;
const pendingBackupUri = (username: string) =>
  `${backupBase(username)}.${Date.now()}-${++sequence}.pending.jpg`;

interface BackupDownload {
  cancelled: boolean;
  cancel: () => Promise<void>;
}
const downloads = new Map<string, BackupDownload>();

/** 업로드할 PNG 를 캐시에 쓴다. 업로드가 끝나면 부른 쪽에서 지운다. */
export async function writeCharacterPng(
  recipe: PixelRecipe,
): Promise<{ uri: string; size: number }> {
  const bytes = renderCharacterPng(recipe);
  const uri = `${cacheDirectory ?? ''}binu-character-${Date.now()}.png`;
  await writeAsStringAsync(uri, toBase64(bytes), { encoding: EncodingType.Base64 });
  return { uri, size: bytes.length };
}

export async function removeFile(uri: string): Promise<void> {
  await deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

export async function hasPhotoBackup(username: string): Promise<boolean> {
  try {
    return (await getInfoAsync(photoBackupUri(username))).exists;
  } catch {
    return false;
  }
}

/** 임시본마다 다른 이름을 써서 늦게 끝난 다운로드가 새 보관본을 덮지 않게 한다. */
export async function downloadPendingBackup(username: string, url: string): Promise<string | null> {
  if (!documentDirectory) return null;
  const uri = pendingBackupUri(username);
  let task: ReturnType<typeof createDownloadResumable>;
  try {
    task = createDownloadResumable(url, uri);
  } catch {
    return null;
  }
  let release: () => void = () => undefined;
  const cancelled = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  let cancellation: Promise<void> | undefined;
  const job: BackupDownload = {
    cancelled: false,
    cancel: () => {
      job.cancelled = true;
      release();
      return (cancellation ??= task
        .cancelAsync()
        .catch(() => undefined)
        .then(() => removeFile(uri)));
    },
  };
  downloads.set(uri, job);
  const timer = setTimeout(() => void job.cancel(), DOWNLOAD_TIMEOUT_MS);
  try {
    const download = task.downloadAsync().finally(async () => {
      // 네이티브 취소와 완료가 엇갈려도 파일을 남기지 않는다.
      if (job.cancelled) await removeFile(uri);
    });
    const result = await Promise.race([download, cancelled]);
    if (!job.cancelled && result && result.status >= 200 && result.status < 300) return uri;
  } catch (error) {
    console.warn('[character-maker] backup download failed', error);
  } finally {
    clearTimeout(timer);
    downloads.delete(uri);
    if (cancellation) await cancellation;
  }
  await removeFile(uri);
  return null;
}

/** 업로드가 확인된 뒤에만 기존 보관본을 교체한다. */
export async function commitPendingBackup(username: string, uri: string): Promise<boolean> {
  try {
    await moveAsync({ from: uri, to: photoBackupUri(username) });
    return true;
  } catch (error) {
    console.warn('[character-maker] backup commit failed', error);
    return false;
  }
}

export async function discardPendingBackup(uri: string): Promise<void> {
  await downloads.get(uri)?.cancel();
  await removeFile(uri);
}

export async function deletePhotoBackup(username: string): Promise<void> {
  await removeFile(photoBackupUri(username));
}

/** 전체 삭제에서 이전 계정의 사진 복사본과 조합이 기기에 남지 않게 한다. 로그아웃에서는 부르지 않는다. */
export async function clearAllCharacterData(): Promise<void> {
  clearCharacterStorage();
  await Promise.all([...downloads.values()].map((job) => job.cancel()));
  if (!documentDirectory) return;
  const names = await readDirectoryAsync(documentDirectory);
  await Promise.all(
    names
      .filter((name) => name.startsWith(BACKUP_PREFIX))
      .map((name) => removeFile(`${documentDirectory}${name}`)),
  );
}
