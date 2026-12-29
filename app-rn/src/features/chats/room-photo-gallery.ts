/**
 * 뷰어에서 옆으로 넘길 **방 전체 사진 목록** — 묶음 경계를 넘어 전에 보낸 사진까지 이어 본다.
 *
 * 목록의 재료는 화면에 그리는 행(`collapseMediaAlbums` 결과)이다. 그래서 수정본 · 댓글 · 지워진
 * 메시지가 저절로 빠지고, 묶음은 그리드와 같은 순서(고른 순서)로 펼쳐진다. 말풍선에서 탭으로
 * 열 수 없는 사진은 넘기다가도 보이면 안 되므로 여기서 함께 거른다:
 *  - 눌러서 보기로 가려진 행 · 일반 보호로 잠겼거나 깨진 메시지
 *  - 아직 안 올라갔거나 실패한 내 사진(받을 파일이 서버에 없다)
 *  - 사진이 아닌 첨부(동영상 · 문서)와 DRM 파일 — 이 뷰어가 그릴 수 없다
 */

import type { MediaBody } from '@/crypto/normal/media/media';
import { isDrmMedia } from '@/features/media/drm-policy';
import { MEDIA_FILE_KIND, mediaFileKindOf } from '@/features/media/media-file-naming';

import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from './normal-media-body-codec';

export interface RoomPhotoMessage {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  status?: string;
  lockedByAuthorId?: string | undefined;
  sealedBroken?: true | undefined;
  protectedAuthor?: true | undefined;
}

export interface RoomPhotoItem {
  body: MediaBody;
  messageId: Uint8Array;
  messageIdHex: string;
  filename?: string;
  ephemeral?: boolean;
  /** 뷰어 상단에 적을 보낸 사람. */
  senderName: string;
}

/** 받을 파일이 서버에 있고 잠기지도 깨지지도 않은 메시지인가. */
export function isOpenableRoomMessage(message: RoomPhotoMessage): boolean {
  if (message.lockedByAuthorId !== undefined || message.sealedBroken === true) return false;
  return (
    message.status !== 'pending' && message.status !== 'sending' && message.status !== 'failed'
  );
}

/**
 * 목록에 그린 행 → 오래된 순 메시지. 묶음은 그 자리에서 펼치고, 가려진 행은 통째로 뺀다
 * (눌러서 보기는 묶음의 대표 행 하나로 판정한다).
 */
export function roomMessagesOldestFirst<T extends { messageId: string }>(
  rowsNewestFirst: readonly T[],
  membersOf: ReadonlyMap<string, T[]>,
  isHidden: (row: T) => boolean,
): T[] {
  const ordered: T[] = [];
  for (let i = rowsNewestFirst.length - 1; i >= 0; i--) {
    const row = rowsNewestFirst[i] as T;
    if (isHidden(row)) continue;
    ordered.push(...(membersOf.get(row.messageId) ?? [row]));
  }
  return ordered;
}

/** 일반방 뷰어가 넘겨 볼 사진 전부(오래된 순). */
export function normalRoomPhotos<T extends RoomPhotoMessage>(
  rowsNewestFirst: readonly T[],
  membersOf: ReadonlyMap<string, T[]>,
  isHidden: (row: T) => boolean,
  senderNameOf: (senderId: string) => string,
): RoomPhotoItem[] {
  return roomMessagesOldestFirst(rowsNewestFirst, membersOf, isHidden).flatMap((message) => {
    const text = message.bodyText ?? '';
    if (!isOpenableRoomMessage(message) || !isMediaBodyText(text)) return [];
    try {
      const { body, filename } = decodeMediaBodyText(text);
      const messageId = messageIdHexToBytes(message.messageId);
      if (messageId === null || isDrmMedia(body.contentType)) return [];
      if (mediaFileKindOf(body.contentType) !== MEDIA_FILE_KIND.image) return [];
      return [
        {
          body,
          messageId,
          messageIdHex: message.messageId,
          senderName: senderNameOf(message.senderId),
          ...(filename !== undefined && { filename }),
          ...(message.protectedAuthor === true && { ephemeral: true }),
        },
      ];
    } catch {
      return [];
    }
  });
}
