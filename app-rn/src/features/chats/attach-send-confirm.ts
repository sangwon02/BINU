import { Alert } from 'react-native';

import { translate } from '@/features/i18n/language-store';

import { MEDIA_ALBUM_KIND, type MediaAlbumKind } from './media-album';

/**
 * 보내기 전 확인 — 고르기를 마친 뒤 실제로 보내기 전에 한 번 묻는다. 고른 개수를 받아
 * true(보낸다) · false(취소)를 돌려준다. 순수 흐름 함수들은 이걸 주입받아서, 넘기지 않으면 예전처럼
 * 바로 보낸다(테스트 · 묻지 않아도 되는 경로).
 */
export type AttachConfirm = (count: number) => Promise<boolean>;

/**
 * 확인 창의 물음 — `사진 N장을` · `동영상 N개를` · `파일 N개를` 전송하시겠습니까?
 * 조사는 단위의 받침을 따른다(`장을` · `개를`).
 */
export function attachConfirmMessage(kind: MediaAlbumKind, count: number): string {
  if (kind === MEDIA_ALBUM_KIND.photo) {
    return translate(
      count === 1 ? 'Send this photo?' : `Send ${count} photos?`,
      `사진 ${count}장을 전송하시겠습니까?`,
    );
  }
  if (kind === MEDIA_ALBUM_KIND.video) {
    return translate(
      count === 1 ? 'Send this video?' : `Send ${count} videos?`,
      `동영상 ${count}개를 전송하시겠습니까?`,
    );
  }
  return translate(
    count === 1 ? 'Send this file?' : `Send ${count} files?`,
    `파일 ${count}개를 전송하시겠습니까?`,
  );
}

/**
 * 시스템 알림으로 묻는다 — [취소] · [전송]. 바깥을 눌러 닫아도(Android) 취소다.
 *
 * ⚠️ 응답이 오기 전에 promise 를 끝내지 않는다. 확인 전에 보내기가 시작되면 확인 창이 의미가 없다.
 */
export function confirmAttachSend(kind: MediaAlbumKind): AttachConfirm {
  return (count) =>
    new Promise<boolean>((resolve) => {
      let settled = false;
      const settle = (value: boolean) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      Alert.alert(
        translate('Send', '전송'),
        attachConfirmMessage(kind, count),
        [
          { text: translate('Cancel', '취소'), style: 'cancel', onPress: () => settle(false) },
          { text: translate('Send', '전송'), onPress: () => settle(true) },
        ],
        { cancelable: true, onDismiss: () => settle(false) },
      );
    });
}
