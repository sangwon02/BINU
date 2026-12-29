/**
 * 동영상 · 파일 여러 개 묶어 보내기 + 보내기 전 확인.
 *
 * 지켜야 할 것:
 *   1. 고른 뒤 확인에서 취소하면 아무것도 읽거나 보내지 않는다. [전송] 이면 그대로 보낸다.
 *   2. 파일 묶음 · 동영상 묶음은 같은 묶음 id 와 **종류**를 단다. 사진 묶음은 종류 칸을 싣지 않는다
 *      (칸이 없으면 사진 — 이전 앱이 보낸 묶음과 봉투가 같다).
 *   3. 큰 동영상(`media_ref`)도 같은 표식을 싣고, 받는 쪽 묶음 접기가 작은 영상과 한 덩어리로 묶는다.
 *   4. 그리는 모양: 사진 · 동영상만이면 그리드, 파일이 하나라도 있으면 목록.
 *   5. 비밀방: 사진 묶음은 예전 그대로(DRM 사진만), 동영상 · 파일 묶음은 잠기지 않은 첨부를 묶는다.
 *   6. 목록 미리보기는 종류대로 `동영상 N개` · `파일 N개`.
 */

import { MediaSizeExceeded } from '@/crypto/normal/media';
import {
  runAttachImages,
  runVideoBatch,
  sendBatchedFile,
  type VideoBatchTurn,
} from '@/features/chats/attach-actions-model';
import { listPreviewText } from '@/features/chats/list-preview-text';
import { collapseMediaAlbums, MEDIA_ALBUM_KIND } from '@/features/chats/media-album';
import {
  BUNDLE_LAYOUT,
  BUNDLE_MEMBER_KIND,
  bundleMemberKindOf,
  mediaBundleLayout,
} from '@/features/chats/media-bundle';
import {
  albumPreviewLabel,
  encodeMediaBodyText,
  mediaAlbumOf,
  mediaPreviewInfo,
} from '@/features/chats/normal-media-body-codec';
import { useLanguageStore } from '@/features/i18n/language-store';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import {
  canGroupSecretBundle,
  isSecretPhotoAlbum,
} from '@/features/module/option-b/components/secret-album-modal';

beforeEach(() => useLanguageStore.setState({ language: 'ko' }));

const PICKED = { bytes: new Uint8Array([1]), contentType: 'application/pdf', originalSize: 1 };

function body(contentType: string) {
  return {
    contentType,
    originalSize: 10,
    attachmentId: 'att',
    digest: new Uint8Array(32).fill(9),
    mediaKey: new Uint8Array(32).fill(7),
    mediaNonce: new Uint8Array(12).fill(8),
  };
}

function bigVideo(album?: { id: string; index: number; count: number; kind?: string }) {
  return encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name: 'trip.mp4',
    size: 300_000_000,
    mediaId: 'm1',
    fileKey: new Uint8Array(32).fill(1),
    chunkSize: 1024,
    chunkCount: 3,
    ...(album !== undefined && { album }),
  });
}

describe('보내기 전 확인', () => {
  it('파일 묶음 — 취소하면 읽지도 보내지도 않는다', async () => {
    const read = jest.fn(async () => PICKED);
    const send = jest.fn(async () => undefined);
    const confirm = jest.fn(async () => false);
    await runAttachImages({
      pick: async () => ['a', 'b'],
      read,
      send,
      newAlbumId: () => 'id1',
      alert: jest.fn(),
      kind: MEDIA_ALBUM_KIND.file,
      confirm,
    });
    expect(confirm).toHaveBeenCalledWith(2);
    expect(read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('고르기를 취소했으면 묻지도 않는다', async () => {
    const confirm = jest.fn(async () => true);
    await runAttachImages({
      pick: async () => null,
      read: jest.fn(),
      send: jest.fn(),
      newAlbumId: () => 'id',
      alert: jest.fn(),
      confirm,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('[전송] 이면 보낸다 — 한 개도 같은 확인을 거친다', async () => {
    const send = jest.fn(async () => undefined);
    const confirm = jest.fn(async () => true);
    await runAttachImages({
      pick: async () => ['a'],
      read: async () => PICKED,
      send,
      newAlbumId: () => 'id',
      alert: jest.fn(),
      kind: MEDIA_ALBUM_KIND.file,
      confirm,
    });
    expect(confirm).toHaveBeenCalledWith(1);
    // 한 개는 묶음 표식 없이 예전 한 개짜리와 같다.
    expect(send).toHaveBeenCalledWith(PICKED);
  });

  it('동영상 — 취소하면 한 개도 보내지 않는다', async () => {
    const send = jest.fn(async () => undefined);
    await runVideoBatch({
      videos: ['v1', 'v2'],
      send,
      alert: jest.fn(),
      confirm: async () => false,
      newAlbumId: () => 'vid',
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('묶음 표식', () => {
  it('파일 묶음은 같은 id · 순서 · 개수 · 종류(file)를 단다', async () => {
    const send = jest.fn(async () => undefined);
    await runAttachImages({
      pick: async () => ['a', 'b', 'c'],
      read: async () => PICKED,
      send,
      newAlbumId: () => 'files1',
      alert: jest.fn(),
      kind: MEDIA_ALBUM_KIND.file,
    });
    expect(send.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { id: 'files1', index: 0, count: 3, kind: 'file' },
      { id: 'files1', index: 1, count: 3, kind: 'file' },
      { id: 'files1', index: 2, count: 3, kind: 'file' },
    ]);
  });

  it('사진 묶음은 종류 칸을 싣지 않는다(이전 앱과 같은 봉투)', async () => {
    const send = jest.fn(async () => undefined);
    await runAttachImages({
      pick: async () => ['a', 'b'],
      read: async () => PICKED,
      send,
      newAlbumId: () => 'p1',
      alert: jest.fn(),
    });
    expect((send.mock.calls[0] as unknown[])[1]).toEqual({ id: 'p1', index: 0, count: 2 });
  });

  it('파일 묶음 실패 알림은 `파일 N개` 로 센다', async () => {
    const alert = jest.fn();
    await runAttachImages({
      pick: async () => ['a', 'b'],
      read: async () => PICKED,
      send: async () => {
        throw new MediaSizeExceeded(99, 10);
      },
      newAlbumId: () => 'f',
      alert,
      kind: MEDIA_ALBUM_KIND.file,
    });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(String(alert.mock.calls[0]?.[1])).toContain('파일 2개를 보내지 못했습니다');
  });

  it('동영상 두 개 이상은 같은 묶음 id 와 video 종류, 한 개면 묶지 않는다', async () => {
    const turns: VideoBatchTurn[] = [];
    await runVideoBatch({
      videos: ['v1', 'v2'],
      send: async (_v, turn) => {
        turns.push(turn);
      },
      alert: jest.fn(),
      newAlbumId: () => 'vid',
    });
    expect(turns.map((turn) => turn.album)).toEqual([
      { id: 'vid', index: 0, count: 2, kind: 'video' },
      { id: 'vid', index: 1, count: 2, kind: 'video' },
    ]);
    expect(turns.map((turn) => turn.sound)).toEqual([true, false]);

    const single: VideoBatchTurn[] = [];
    await runVideoBatch({
      videos: ['v1'],
      send: async (_v, turn) => {
        single.push(turn);
      },
      alert: jest.fn(),
      newAlbumId: () => 'x',
    });
    expect(single[0]?.album).toBeUndefined();
  });

  it('sendBatchedFile — 묶음 안 작은 영상의 throw 는 사유 그대로 묶음 알림으로 모은다', async () => {
    const say = jest.fn();
    const send = jest.fn(async () => {
      throw new Error('업로드 실패 사유');
    });
    await sendBatchedFile(send, PICKED, {
      sound: false,
      say,
      album: { id: 'v', index: 0, count: 2, kind: 'video' },
    });
    expect(send).toHaveBeenCalledWith(PICKED, { id: 'v', index: 0, count: 2, kind: 'video' }, say);
    expect(say).toHaveBeenCalledWith(expect.any(String), '업로드 실패 사유');
  });

  it('sendBatchedFile — 묶음이 아니면 스레드가 직접 알리게 say 를 넘긴다', async () => {
    const say = jest.fn();
    const send = jest.fn(async () => undefined);
    await sendBatchedFile(send, PICKED, { sound: true, say });
    expect(send).toHaveBeenCalledWith(PICKED, undefined, say);
  });
});

describe('봉투 · 묶음 접기', () => {
  it('종류가 봉투를 오가고, 모르는 종류는 버린다(사진으로 본다)', () => {
    const text = encodeMediaBodyText(body('application/pdf'), {
      album: { id: 'a1', index: 1, count: 3, kind: 'file' },
    });
    expect(mediaAlbumOf(text)).toEqual({ id: 'a1', index: 1, count: 3, kind: 'file' });
    const forged =
      '\x1EMEDIA\x1E' +
      JSON.stringify({
        ...JSON.parse(encodeMediaBodyText(body('image/jpeg')).slice(7)),
        album: { id: 'a2', index: 0, count: 2, kind: 'weird' },
      });
    expect(mediaAlbumOf(forged)).toEqual({ id: 'a2', index: 0, count: 2 });
  });

  it('큰 동영상 봉투에서도 묶음 표식을 읽는다', () => {
    expect(mediaAlbumOf(bigVideo({ id: 'v1', index: 1, count: 2, kind: 'video' }))).toEqual({
      id: 'v1',
      index: 1,
      count: 2,
      kind: 'video',
    });
    expect(mediaAlbumOf(bigVideo())).toBeNull();
  });

  it('작은 영상 + 큰 영상이 같은 묶음이면 한 덩어리로 접는다(고른 순서대로)', () => {
    const small = {
      messageId: 'm-small',
      senderId: 'alice',
      bodyText: encodeMediaBodyText(body('video/mp4'), {
        album: { id: 'v1', index: 0, count: 2, kind: 'video' },
      }),
    };
    const big = {
      messageId: 'm-big',
      senderId: 'alice',
      bodyText: bigVideo({ id: 'v1', index: 1, count: 2, kind: 'video' }),
    };
    // 최신순(inverted) — 큰 영상이 나중에 갔다.
    const { rows, membersOf } = collapseMediaAlbums([big, small]);
    expect(rows.map((row) => row.messageId)).toEqual(['m-big']);
    expect(membersOf.get('m-big')?.map((m) => m.messageId)).toEqual(['m-small', 'm-big']);
  });
});

describe('그리는 모양', () => {
  it('묶음 안 종류를 가른다 — 보호 파일은 사진이어도 파일', () => {
    expect(bundleMemberKindOf(encodeMediaBodyText(body('image/png')))).toBe(
      BUNDLE_MEMBER_KIND.image,
    );
    expect(bundleMemberKindOf(encodeMediaBodyText(body('video/mp4')))).toBe(
      BUNDLE_MEMBER_KIND.video,
    );
    expect(bundleMemberKindOf(bigVideo())).toBe(BUNDLE_MEMBER_KIND.largeVideo);
    expect(bundleMemberKindOf(encodeMediaBodyText(body('application/pdf')))).toBe(
      BUNDLE_MEMBER_KIND.file,
    );
    expect(bundleMemberKindOf(encodeMediaBodyText(body(SECRET_DRM_MIME)))).toBe(
      BUNDLE_MEMBER_KIND.file,
    );
    expect(bundleMemberKindOf('그냥 글')).toBeNull();
  });

  it('사진 · 동영상만이면 그리드, 파일이 하나라도 있으면 목록', () => {
    const photo = { bodyText: encodeMediaBodyText(body('image/png')) };
    const video = { bodyText: encodeMediaBodyText(body('video/mp4')) };
    const large = { bodyText: bigVideo() };
    const doc = { bodyText: encodeMediaBodyText(body('application/pdf')) };
    expect(mediaBundleLayout([photo, video, large])).toBe(BUNDLE_LAYOUT.grid);
    expect(mediaBundleLayout([doc, photo])).toBe(BUNDLE_LAYOUT.list);
  });
});

describe('비밀방 묶음', () => {
  const tag = (kind?: 'video' | 'file') => ({
    id: 's1',
    index: 0,
    count: 2,
    ...(kind && { kind }),
  });

  it('사진 묶음은 예전 그대로 DRM 사진만 묶는다', () => {
    const drmPhoto = {
      messageId: 'a',
      senderId: 'alice',
      bodyText: encodeMediaBodyText(body(SECRET_DRM_MIME), { album: tag() }),
    };
    const plainPhoto = {
      messageId: 'b',
      senderId: 'alice',
      bodyText: encodeMediaBodyText(body('image/heic'), { album: tag() }),
    };
    expect(canGroupSecretBundle(drmPhoto)).toBe(true);
    expect(canGroupSecretBundle(plainPhoto)).toBe(false);
    expect(isSecretPhotoAlbum([drmPhoto])).toBe(true);
  });

  it('동영상 · 파일 묶음은 잠기지 않은 첨부를 묶고, 사진 묶음 모양이 아니다', () => {
    const doc = {
      messageId: 'c',
      senderId: 'alice',
      bodyText: encodeMediaBodyText(body(SECRET_DRM_MIME), {
        filename: 'a.pdf.binu',
        album: tag('file'),
      }),
    };
    const video = { messageId: 'd', senderId: 'alice', bodyText: bigVideo(tag('video')) };
    const locked = { ...doc, messageId: 'e', lockedByAuthorId: 'alice' };
    expect(canGroupSecretBundle(doc)).toBe(true);
    expect(canGroupSecretBundle(video)).toBe(true);
    expect(canGroupSecretBundle(locked)).toBe(false);
    // 보호 문서 묶음은 DRM 사진 뷰어로 넘겨 볼 수 없다 → 목록 말풍선.
    expect(isSecretPhotoAlbum([doc])).toBe(false);
  });
});

describe('목록 미리보기', () => {
  it('묶음 종류대로 센다', () => {
    expect(albumPreviewLabel(3)).toBe('사진 3장');
    expect(albumPreviewLabel(2, MEDIA_ALBUM_KIND.video)).toBe('동영상 2개');
    expect(albumPreviewLabel(4, MEDIA_ALBUM_KIND.file)).toBe('파일 4개');
    const fileText = encodeMediaBodyText(body('application/pdf'), {
      album: { id: 'f', index: 2, count: 3, kind: 'file' },
    });
    expect(mediaPreviewInfo(fileText)).toMatchObject({ albumCount: 3, albumKind: 'file' });
    expect(listPreviewText(fileText)).toBe('파일 3개');
  });

  it('동영상 묶음의 마지막이 큰 영상이어도 `동영상 N개`', () => {
    expect(listPreviewText(bigVideo({ id: 'v', index: 1, count: 2, kind: 'video' }))).toBe(
      '동영상 2개',
    );
  });
});

describe('옛 앱과 섞여도 묶음이 깨지지 않는다', () => {
  const jsonOf = (text: string) =>
    JSON.parse(text.slice(text.indexOf('{'))) as Record<string, unknown>;

  it.each(['video', 'file'] as const)('%s 묶음은 옛 앱이 읽는 album 칸에 싣지 않는다', (kind) => {
    const text = encodeMediaBodyText(body('video/mp4'), {
      album: { id: 'a', index: 0, count: 2, kind },
    });
    expect(jsonOf(text).album).toBeUndefined();
    expect(jsonOf(text).bundle).toBeDefined();
    // 새 앱은 그대로 묶는다.
    expect(mediaAlbumOf(text)).toEqual({ id: 'a', index: 0, count: 2, kind });
    expect(mediaPreviewInfo(text)).toMatchObject({ albumCount: 2, albumKind: kind });
  });

  it('사진 묶음은 지금처럼 album 칸이라 옛 앱도 바둑판으로 묶는다', () => {
    const text = encodeMediaBodyText(body('image/png'), {
      album: { id: 'a', index: 0, count: 2 },
    });
    expect(jsonOf(text).album).toEqual({ id: 'a', index: 0, count: 2 });
    expect(jsonOf(text).bundle).toBeUndefined();
  });
});
