import { useEffect, useState } from 'react';
import { Alert } from 'react-native';

import { confirmAttachSend, runAttachImages } from '@/features/chats/attach-actions-model';
import {
  MEDIA_ALBUM_KIND,
  newMediaAlbumId,
  type MediaAlbumTag,
} from '@/features/chats/media-album';
import { withSendSoundOnce } from '@/features/chats/use-attach-actions';
import { translate } from '@/features/i18n/language-store';
import { readPickedImage, type PickedFile } from '@/features/media/normal-media-picker';

import { deleteSharedPhoto, type SharedPhoto } from '../../../modules/binu-share-intake';

import { sameShareRoom, sharedPhotoAsset, type ShareRoomKind } from './share-intake-model';
import { discardShareBatch, useShareIntakeStore, type ClaimedShare } from './share-intake-store';

/** 단톡 sender chain 을 다시 확인하는 간격. 만들어지면 알려 주는 신호가 없다. */
export const SHARE_READY_POLL_MS = 1_000;
/** 입력창 잠금 판정을 기다리는 상한. 넘으면 입력창처럼 지금 아는 대로 판단한다. */
export const SHARE_LOCK_WAIT_MS = 5_000;

type SendPicked = (picked: PickedFile, album?: MediaAlbumTag) => Promise<void>;

export interface ShareSendInput {
  kind: ShareRoomKind;
  roomId: string;
  /** 이 방 화면이 보이고 앱이 앞에 있다. */
  viewing: boolean;
  /** 암호 세션이 준비됐다. 아니면 미디어 전송이 조용히 아무것도 하지 않는다. */
  ready: boolean;
  /** 준비 여부를 더 물어야 할 때 — 단톡의 내 sender chain 은 비동기로 만들어진다. */
  checkReady?: () => Promise<boolean>;
  /** 이 방에서 다른 전송이 돌고 있다. */
  busy: boolean;
  /** 입력창이 잠긴 이유. null 이면 열려 있다. */
  lockedReason?: string | null;
  /** 잠금 판정에 필요한 정보가 다 왔다. */
  lockSettled?: boolean;
  /** 방의 첨부 전송. 묶음 전송은 시작할 때 받은 이 함수 하나로 끝까지 간다. */
  send: SendPicked;
}

/** 이 방으로 공유 사진을 보내는 중인가. 첨부 잠금(`attachBusy`)에 더한다. */
export function useShareSending(kind: ShareRoomKind, roomId: string): boolean {
  return useShareIntakeStore(
    (s) => s.claimed && s.target !== null && sameShareRoom(s.target, kind, roomId),
  );
}

/**
 * 가져간 묶음을 첨부 사진과 같은 길로 보낸다 — 한 장씩 읽어 보내고, 효과음 · 실패 알림도 같다.
 *
 * 보낸 사진은 그 자리에서 파일을 지운다. 여러 장을 보내는 도중 앱이 죽으면 묶음이 남아 다시 켤 때
 * 피커가 뜨는데, 그때 **남은 사진만** 보이게 하려는 것이다(없어진 파일은 네이티브 목록이 뺀다).
 *
 * ⚠️ 알고 받아들인 한계: 한 장을 보낸 직후 파일을 지우기 전에 앱이 죽으면 그 한 장은 또 나갈 수 있다.
 * 실패한 사진도 묶음과 함께 지워진다. 실패 알림이 뜨고 원본은 사진 앱에 남아 있어 다시 공유하면 된다.
 */
export async function runShareSend(claimed: ClaimedShare, send: SendPicked): Promise<void> {
  const { batch, target } = claimed;
  // 로그아웃하면 store 가 비워진다. 남은 사진은 다음 사람 세션으로 나가면 안 된다.
  const stillOurs = () => useShareIntakeStore.getState().target?.batchId === target.batchId;
  // 한 번에 한 장씩이라 마지막으로 읽은 사진이 곧 보내는 사진이다.
  let reading: SharedPhoto | null = null;
  const sendOne: SendPicked = async (picked, album) => {
    // 읽는 동안 로그아웃했을 수 있다. 업로드는 그 순간의 토큰을 쓰니 여기서 한 번 더 막는다.
    if (!stillOurs()) throw new Error('share cancelled');
    await send(picked, album);
    const sent = reading;
    if (sent !== null) {
      await deleteSharedPhoto(batch.id, sent.fileName).catch((err: unknown) => {
        console.warn('[share-intake] 보낸 사진을 지우지 못했다', err);
      });
    }
  };
  try {
    await runAttachImages<SharedPhoto>({
      pick: async () => batch.photos,
      read: async (photo) => {
        if (!stillOurs()) throw new Error('share cancelled');
        reading = photo;
        return readPickedImage(sharedPhotoAsset(photo));
      },
      send: withSendSoundOnce(sendOne),
      newAlbumId: newMediaAlbumId,
      alert: (title, message) => {
        if (stillOurs()) Alert.alert(title, message);
      },
      // 공유받은 사진도 보내기 전에 한 번 묻는다(2026-11-07 · 첨부 전송 확인). 취소하면 아래
      // `finally` 가 묶음을 지운다 — 원본은 사진 앱에 그대로 있다.
      confirm: confirmAttachSend(MEDIA_ALBUM_KIND.photo),
    });
  } finally {
    // 로그아웃이 끼었으면 정리가 이미 지웠다.
    if (stillOurs()) await discardShareBatch(batch.id);
  }
}

/**
 * 고른 방의 화면이 공유 사진을 받아 보낸다. 일반 1:1 · 단톡 스레드만 쓴다.
 *
 * 아래가 **모두** 맞을 때만 가져간다. 그전에는 요청을 그대로 두고 기다린다.
 *
 * - 요청의 종류와 방이 이 화면과 같다. 라우트는 서버 목록이 오기 전까지 단톡도 1:1 스레드로 그리는데,
 *   그 임시 화면은 종류가 달라 단톡 요청을 가져가지 못한다.
 * - 이 화면이 보이고 앱이 앞에 있다. 피커 밑에 깔린 화면이 먼저 보내면 안 된다.
 * - 입력창이 잠기지 않았다. 잠겼으면 이유를 알리고 묶음을 버린다.
 * - 암호 세션이 준비됐고 다른 전송이 없다.
 *
 * `busy` 를 다시 보는 곳은 없다 — `send` 는 busy 가 거짓인 렌더의 함수라 사진 사이에 자기 잠금에
 * 걸리지 않는다. 대신 보내는 동안 스레드의 `attachBusy` 가 켜져(`useShareSending`) 다른 첨부가
 * 끼어들지 못한다.
 */
export function useShareSend({
  kind,
  roomId,
  viewing,
  ready,
  checkReady,
  busy,
  lockedReason = null,
  lockSettled = true,
  send,
}: ShareSendInput): void {
  const pending = useShareIntakeStore(
    (s) => !s.claimed && s.target !== null && sameShareRoom(s.target, kind, roomId),
  );

  const [lockWaitOver, setLockWaitOver] = useState(false);
  const waitingLock = pending && viewing && !lockSettled && !lockWaitOver;
  useEffect(() => {
    if (!waitingLock) return undefined;
    const timer = setTimeout(() => setLockWaitOver(true), SHARE_LOCK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitingLock]);

  useEffect(() => {
    if (!pending || !viewing || waitingLock) return undefined;
    if (lockedReason !== null) {
      const claimed = useShareIntakeStore.getState().claim(kind, roomId);
      if (claimed !== null) {
        Alert.alert(translate("Couldn't send photos", '사진을 보내지 못했어요'), lockedReason);
        void discardShareBatch(claimed.batch.id);
      }
      return undefined;
    }
    if (!ready || busy) return undefined;
    const start = () => {
      const claimed = useShareIntakeStore.getState().claim(kind, roomId);
      if (claimed !== null) void runShareSend(claimed, send);
    };
    if (checkReady === undefined) {
      start();
      return undefined;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const usable = await checkReady().catch(() => false);
      if (cancelled) return;
      if (usable) start();
      else timer = setTimeout(() => void poll(), SHARE_READY_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [pending, viewing, waitingLock, lockedReason, ready, busy, checkReady, send, kind, roomId]);
}
