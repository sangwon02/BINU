import type { ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER, filterChatRows } from '@/features/chats/chats-selectors';
import { sameUsername } from '@/features/chats/secret-destructive-model';
import type { PickedImageAsset } from '@/features/media/normal-media-picker';

import type { SharedPhoto } from '../../../modules/binu-share-intake';

/**
 * 사진 앱에서 공유한 사진을 일반 채팅방으로 보내기 — 렌더와 상관없는 규칙만 둔다.
 *
 * 받는 방은 일반 1:1 · 일반 단톡뿐이다. 비밀방은 목록에서 빼고, 보내기 직전에도 다시 거른다.
 */

export const SHARE_ROOM_KIND = { direct: 'direct', group: 'group' } as const;
export type ShareRoomKind = (typeof SHARE_ROOM_KIND)[keyof typeof SHARE_ROOM_KIND];

/** 사용자가 고른 방. 방 화면이 이 요청을 받아 보낸다. */
export interface ShareTarget {
  batchId: string;
  /** 1:1 은 상대 username, 단톡은 방 id 다. */
  roomId: string;
  kind: ShareRoomKind;
}

/** 방 고르기에 필요한 만큼만 추린 목록 행. */
export type ShareRoomRow = Pick<ChatRow, 'id' | 'isSecret' | 'isSecretGroup' | 'isGroup'>;

/** id 접두가 비밀방이라고 말하는가 — 라우트 · 목록과 같은 판정이다. */
export function isSecretRoomId(roomId: string): boolean {
  return /^s[deg]_/.test(roomId);
}

/** 고른 행 → 보낼 곳. 비밀방이면 null 이다. */
export function shareTargetOf(batchId: string, row: ShareRoomRow): ShareTarget | null {
  if (row.isSecret || row.isSecretGroup || isSecretRoomId(row.id)) return null;
  return {
    batchId,
    roomId: row.id,
    kind: row.isGroup ? SHARE_ROOM_KIND.group : SHARE_ROOM_KIND.direct,
  };
}

/** 이 방 화면이 받을 요청인가. 1:1 방 id 는 username 이라 대소문자를 가리지 않는다. */
export function sameShareRoom(target: ShareTarget, kind: ShareRoomKind, roomId: string): boolean {
  if (target.kind !== kind) return false;
  if (kind === SHARE_ROOM_KIND.direct) return sameUsername(target.roomId, roomId);
  return target.roomId === roomId;
}

/** 대화 목록에서 사진을 보낼 수 있는 방만 남긴다. */
export function shareRoomRows(rows: ChatRow[]): ChatRow[] {
  return filterChatRows(rows, CHATS_FILTER.normal).filter((row) => !isSecretRoomId(row.id));
}

/** 방 이름 · 상대 아이디로 찾는다. */
export function searchShareRooms(rows: ChatRow[], query: string): ChatRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return rows;
  return rows.filter(
    (row) =>
      row.title.toLowerCase().includes(needle) ||
      (row.peerUsername ?? '').toLowerCase().includes(needle),
  );
}

/** 공유 받은 사진 → 첨부 사진 읽기가 받는 모양. 이후 길은 앨범 사진과 같다. */
export function sharedPhotoAsset(photo: SharedPhoto): PickedImageAsset {
  return {
    uri: photo.uri,
    fileName: photo.fileName,
    fileSize: photo.fileSize,
    mimeType: photo.mimeType,
    width: photo.width,
    height: photo.height,
  };
}
