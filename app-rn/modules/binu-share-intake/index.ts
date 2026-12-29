/**
 * `modules/binu-share-intake` · Expo Module JS entry.
 *
 * 사진 앱의 공유 시트로 받은 사진 묶음을 읽고 지운다. 저장소 계약은 README.md.
 * 네이티브 모듈이 없는 dev client 에서는 빈 결과만 돌려준다 — 앱이 죽지 않고 기능만 없다.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

export interface SharedPhoto {
  /** 앱 안 저장소의 file:// uri. */
  uri: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  width: number;
  height: number;
}

export interface ShareBatch {
  id: string;
  /** 밀리초 epoch. */
  createdAt: number;
  photos: SharedPhoto[];
  /** 제한을 넘었거나 읽지 못해 빠진 사진 수. */
  skipped: number;
}

export interface ShareSubscription {
  remove(): void;
}

interface BinuShareIntakeNativeModule {
  listPendingShares(): Promise<ShareBatch[]>;
  deleteShareBatch(id: string): Promise<void>;
  deleteSharedPhoto(id: string, fileName: string): Promise<void>;
  clearShares(): Promise<void>;
  addListener(event: typeof SHARE_RECEIVED_EVENT, listener: () => void): ShareSubscription;
}

const SHARE_RECEIVED_EVENT = 'onShareReceived';

const BinuShareIntake = requireOptionalNativeModule<BinuShareIntakeNativeModule>('BinuShareIntake');

/**
 * 공개된 묶음을 오래된 순으로 준다. 72시간 지난 묶음과 1시간 지난 미공개 폴더는 네이티브가
 * 이때 지운다.
 */
export async function listPendingShares(): Promise<ShareBatch[]> {
  if (BinuShareIntake === null) return [];
  return BinuShareIntake.listPendingShares();
}

export async function deleteShareBatch(id: string): Promise<void> {
  if (BinuShareIntake === null) return;
  await BinuShareIntake.deleteShareBatch(id);
}

/**
 * 보낸 사진 한 장을 지운다. 묶음을 맡은 네이티브가 지운다 — 안드로이드 저장소(`noBackupFilesDir`)는
 * expo-file-system 이 쓰기를 막는 자리라 `deleteAsync` 가 거절된다.
 */
export async function deleteSharedPhoto(id: string, fileName: string): Promise<void> {
  if (BinuShareIntake === null) return;
  await BinuShareIntake.deleteSharedPhoto(id, fileName);
}

export async function clearShares(): Promise<void> {
  if (BinuShareIntake === null) return;
  await BinuShareIntake.clearShares();
}

/**
 * 안드로이드에서 JS 가 살아 있을 때 새 묶음이 도착하면 부른다. iOS 는 알려 주지 않는다 — 앱이
 * 앞으로 올 때 {@link listPendingShares} 로 찾는다.
 */
export function addShareReceivedListener(listener: () => void): ShareSubscription {
  if (BinuShareIntake === null) return { remove() {} };
  return BinuShareIntake.addListener(SHARE_RECEIVED_EVENT, listener);
}
