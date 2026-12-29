import { cacheDirectory, EncodingType, writeAsStringAsync } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { toBase64 } from '@/crypto/encoding';

import { buildFindUrl } from './qr-model';
import { renderQrPng } from './qr-png';

/** 앱 캐시에 쓰는 공유용 그림 이름. 늘 이 이름에 덮어쓴다. */
export const MY_QR_IMAGE_NAME = 'binu-friend-qr.png';

export interface ShareMyQrImageParams {
  /** QR 에 싣는 내 username — 화면 카드와 같은 `binu://find?u=` 가 된다. */
  username: string;
  /** 안드로이드 공유 선택 창 제목. */
  dialogTitle: string;
}

/**
 * 내 친구 QR 을 PNG 로 만들어 OS 공유 시트(카카오톡 · 메시지 · 파일 등)로 넘긴다.
 * 파일 + `Sharing.shareAsync` 순서는 `media-share.ts` 와 같다.
 *
 * 다 쓴 파일을 지우지 않는다. 안드로이드는 받는 앱이 파일을 다 읽기 전에 공유 결과가 돌아올
 * 수 있어서(받는 앱이 다른 태스크로 뜨면 선택 창 결과가 먼저 온다), 바로 지우면 받는 앱이
 * 파일을 못 읽는다. 이름이 하나라 공유할 때마다 덮어써 캐시에 쌓이지 않고, 담긴 것은 QR 에
 * 실린 공개 username 뿐이다(@핸들로 친구를 찾을 때와 같은 값).
 *
 * @returns 이 기기에서 공유를 쓸 수 없으면 false(호출부가 알린다). 쓰기 · 공유 실패는 던진다.
 */
export async function shareMyQrImage(params: ShareMyQrImageParams): Promise<boolean> {
  if (!cacheDirectory || !(await Sharing.isAvailableAsync())) return false;
  const fileUri = `${cacheDirectory}${MY_QR_IMAGE_NAME}`;
  const png = renderQrPng(buildFindUrl(params.username));
  await writeAsStringAsync(fileUri, toBase64(png), { encoding: EncodingType.Base64 });
  await Sharing.shareAsync(fileUri, {
    mimeType: 'image/png',
    UTI: 'public.png',
    dialogTitle: params.dialogTitle,
  });
  return true;
}
