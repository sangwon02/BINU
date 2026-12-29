import type { MediaBody } from '@/crypto/normal/media/media';
import { collapseMediaAlbums } from '@/features/chats/media-album';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { normalRoomPhotos, type RoomPhotoMessage } from '@/features/chats/room-photo-gallery';
import { DRM_MIME } from '@/features/media/drm-policy';

const body = (contentType: string, seed: number): MediaBody => ({
  contentType,
  originalSize: 1024,
  attachmentId: `att-${seed}`,
  digest: new Uint8Array(32).fill(seed),
  mediaKey: new Uint8Array(32).fill(seed),
  mediaNonce: new Uint8Array(12).fill(seed),
});

const hexId = (seed: number) => seed.toString(16).padStart(32, '0');

type Row = RoomPhotoMessage & { senderId: string };

function message(
  seed: number,
  extra: Partial<Row> = {},
  contentType = 'image/jpeg',
  album?: { id: string; index: number; count: number },
): Row {
  return {
    messageId: hexId(seed),
    senderId: 'alice',
    status: 'read',
    bodyText: encodeMediaBodyText(body(contentType, seed), album ? { album } : undefined),
    ...extra,
  };
}

const visible = () => false;
const senderName = (senderId: string) => `name-${senderId}`;
const seeds = (rows: Row[], isHidden: (row: Row) => boolean = visible) => {
  const { rows: collapsed, membersOf } = collapseMediaAlbums(rows);
  return normalRoomPhotos(collapsed, membersOf, isHidden, senderName).map((item) =>
    parseInt(item.messageIdHex, 16),
  );
};

describe('normalRoomPhotos', () => {
  it('묶음을 펼쳐 전에 보낸 사진부터 시간순으로 잇는다', () => {
    const album = (index: number) => ({ id: 'a1', index, count: 3 });
    // 최신순 — 3장 묶음(12,11,10)이 가장 최근이고 그 앞에 낱장 2와 1.
    const newestFirst = [
      message(12, {}, 'image/jpeg', album(2)),
      message(11, {}, 'image/jpeg', album(1)),
      message(10, {}, 'image/jpeg', album(0)),
      message(2),
      message(1),
    ];
    expect(seeds(newestFirst)).toEqual([1, 2, 10, 11, 12]);
  });

  it('글 · 동영상 · 문서 · DRM 파일은 넘기는 목록에 넣지 않는다', () => {
    const newestFirst = [
      message(5, {}, 'video/mp4'),
      message(4, { bodyText: '안녕' }),
      message(3, {}, 'application/pdf'),
      message(2, {}, DRM_MIME),
      message(1),
    ];
    expect(seeds(newestFirst)).toEqual([1]);
  });

  it('눌러서 보기로 가려진 사진은 넘기다가도 보이지 않는다', () => {
    expect(
      seeds([message(3), message(2), message(1)], (row) => row.messageId === hexId(2)),
    ).toEqual([1, 3]);
  });

  it('잠겼거나 깨졌거나 아직 안 보내진 사진은 뺀다', () => {
    const newestFirst = [
      message(6),
      message(5, { lockedByAuthorId: 'bob' }),
      message(4, { sealedBroken: true }),
      message(3, { status: 'pending' }),
      message(2, { status: 'failed' }),
      message(1, { status: 'sending' }),
    ];
    expect(seeds(newestFirst)).toEqual([6]);
  });

  it('보호된 작성자의 사진은 평문을 디스크에 남기지 않는 장으로 넘긴다', () => {
    const { rows, membersOf } = collapseMediaAlbums([message(1, { protectedAuthor: true })]);
    expect(normalRoomPhotos(rows, membersOf, visible, senderName)[0]?.ephemeral).toBe(true);
  });

  it('뷰어 상단에 적을 보낸 사람 이름을 붙인다', () => {
    const { rows, membersOf } = collapseMediaAlbums([message(1)]);
    expect(normalRoomPhotos(rows, membersOf, visible, senderName)[0]?.senderName).toBe(
      'name-alice',
    );
  });
});
