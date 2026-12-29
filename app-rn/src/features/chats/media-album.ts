/**
 * 여러 장 사진 묶음 — 보내는 쪽 표식 만들기와 받는 쪽 화면 묶기.
 *
 * 전송은 그대로 **한 장 = 메시지 한 통**이다. 봉인 · 업로드 · 실패 재시도 · 3초펑이 전부
 * 메시지 단위로 돌기 때문에, 여러 장을 한 봉투에 담으면 그 규칙을 모두 새로 만들어야
 * 한다. 대신 같은 묶음 id 를 단 메시지가 목록에서 **바로 붙어 있으면** 화면에서만 한
 * 덩어리로 그린다(일반방은 그리드, 비밀방은 "사진 N장").
 */

import { randomBytes } from '@/crypto/normal/primitives';

import { mediaAlbumOf, messageIdBytesToHex } from './normal-media-body-codec';

export {
  MEDIA_ALBUM_KIND,
  MEDIA_ALBUM_MAX,
  mediaAlbumKindOf,
  type MediaAlbumKind,
  type MediaAlbumTag,
} from './normal-media-body-codec';

/** 묶음마다 새 id. 같은 방에서 겹치지만 않으면 되므로 8바이트면 충분하다. */
export function newMediaAlbumId(): string {
  return messageIdBytesToHex(randomBytes(8));
}

interface AlbumCandidate {
  messageId: string;
  senderId: string;
  /** 그룹 DB 는 본문이 null 일 수 있다. */
  bodyText: string | null;
}

export interface CollapsedMediaAlbums<T> {
  /** 목록에 실제로 그릴 행. 묶음은 대표 행 하나만 남는다. */
  rows: T[];
  /** 대표 행 messageId → 묶음 전체(고른 순서). 두 장 이상 모인 묶음만 들어 있다. */
  membersOf: ReadonlyMap<string, T[]>;
}

export interface CollapseMediaAlbumsOptions {
  /**
   * 목록이 방의 맨 처음까지 다 올라온 게 아니다(30통씩 쪽으로 읽는 중이라 더 오래된 메시지가
   * DB 에 남아 있다). 이때 가장 오래된 끝의 묶음이 첫 장(index 0)을 못 가졌으면 나머지 장은
   * 아직 안 읽은 쪽에 있다 — 그 묶음은 **그리지 않고** 다음 쪽을 기다린다. 그리면 최신 한두
   * 장만 큰 사진으로 떴다가 위 쪽을 읽는 순간 그리드로 바뀌어 말풍선 높이가 출렁인다.
   * 그 자리는 목록 위 스켈레톤이 대신 채운다.
   */
  olderNotLoaded?: boolean;
}

/**
 * 최신순(`inverted` FlatList 의 data 순서) 목록에서 같은 묶음을 하나로 접는다.
 *
 * - **붙어 있는 것끼리만** 묶는다. 사이에 다른 메시지가 끼면 따로 그린다 — 대화 순서를
 *   바꿔 그리면 안 된다.
 * - 같은 사람이 보낸 것만 묶는다(id 가 우연히 같아도 남의 사진과 섞지 않는다).
 * - 대표 행은 묶음에서 **가장 최신** 메시지다. 시각 · 읽음 · 날짜 구분이 마지막 장
 *   기준으로 붙는다.
 * - 아직 한 장만 도착했으면 묶지 않고 그 한 장을 그대로 그린다.
 * - 쪽 경계에 걸린 묶음은 미룬다 — {@link CollapseMediaAlbumsOptions.olderNotLoaded}.
 *
 * `canGroup` 으로 묶을 수 있는 메시지를 좁힌다(비밀방은 DRM 사진만 묶는다).
 */
export function collapseMediaAlbums<T extends AlbumCandidate>(
  newestFirst: readonly T[],
  canGroup: (message: T) => boolean = () => true,
  options: CollapseMediaAlbumsOptions = {},
): CollapsedMediaAlbums<T> {
  const rows: T[] = [];
  const groups = new Map<string, { message: T; index: number }[]>();
  let open: { anchorId: string; albumId: string; senderId: string } | null = null;

  for (const message of newestFirst) {
    const tag = canGroup(message) ? mediaAlbumOf(message.bodyText ?? '') : null;
    if (
      tag !== null &&
      open !== null &&
      open.albumId === tag.id &&
      open.senderId === message.senderId
    ) {
      groups.get(open.anchorId)?.push({ message, index: tag.index });
      continue;
    }
    rows.push(message);
    if (tag === null) {
      open = null;
      continue;
    }
    open = { anchorId: message.messageId, albumId: tag.id, senderId: message.senderId };
    groups.set(message.messageId, [{ message, index: tag.index }]);
  }

  // 끝까지 열려 있는 묶음 = 목록의 가장 오래된 끝에 걸린 묶음이다(대표 행이 `rows` 의 마지막).
  // 첫 장이 없고 더 오래된 쪽이 남아 있으면 잘린 묶음이라 다음 쪽을 읽을 때까지 미룬다.
  if (options.olderNotLoaded === true && open !== null) {
    const edge = groups.get(open.anchorId) ?? [];
    const hasFirst = edge.some((member) => member.index === 0);
    if (!hasFirst && rows[rows.length - 1]?.messageId === open.anchorId) {
      rows.pop();
      groups.delete(open.anchorId);
    }
  }

  const membersOf = new Map<string, T[]>();
  for (const [anchorId, members] of groups) {
    if (members.length < 2) continue;
    membersOf.set(
      anchorId,
      // 최신순으로 모였으니 뒤집어 오래된 순으로 두고, 고른 순서로 정렬한다(같으면 시간순).
      [...members]
        .reverse()
        .map((member, order) => ({ ...member, order }))
        .sort((a, b) => a.index - b.index || a.order - b.order)
        .map((member) => member.message),
    );
  }
  return { rows, membersOf };
}

/**
 * 그리드의 줄별 칸 수. 한 줄에 최대 3칸이고, 마지막 줄이 1칸으로 남지 않게 2칸 두 줄로
 * 나눈다. 2 → [2] · 4 → [2,2] · 5 → [3,2] · 7 → [3,2,2] · 10 → [3,3,2,2].
 */
export function albumGridRows(count: number): number[] {
  if (count <= 3) return count > 0 ? [count] : [];
  const full = Math.floor(count / 3);
  const rest = count % 3;
  if (rest === 0) return Array<number>(full).fill(3);
  if (rest === 2) return [...Array<number>(full).fill(3), 2];
  return [...Array<number>(full - 1).fill(3), 2, 2];
}

/** {@link albumGridRows} 대로 칸을 줄별로 나눈다. */
export function albumGridChunks<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = [];
  let start = 0;
  for (const columns of albumGridRows(items.length)) {
    chunks.push(items.slice(start, start + columns));
    start += columns;
  }
  return chunks;
}
