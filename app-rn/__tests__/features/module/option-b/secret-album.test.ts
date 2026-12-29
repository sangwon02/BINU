/**
 * 비밀방 사진 묶음 — 어떤 장을 묶고, 뷰어에 무엇을 넘기는가.
 */

import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';
import {
  canGroupSecretPhoto,
  secretAlbumItems,
} from '@/features/module/option-b/components/secret-album-modal';

const body = (contentType: string) => ({
  contentType,
  originalSize: 10,
  attachmentId: 'att',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
});
const ALBUM = { id: 'al1', index: 0, count: 2 };
const row = (contentType: string, over: Record<string, unknown> = {}) => ({
  messageId: '00112233445566778899aabbccddeeff',
  senderId: 'bob',
  bodyText: encodeMediaBodyText(body(contentType), { filename: '74.png.binu', album: ALBUM }),
  ...over,
});

describe('canGroupSecretPhoto', () => {
  it('groups unlocked DRM photos only', () => {
    expect(canGroupSecretPhoto(row(SECRET_DRM_MIME))).toBe(true);
    // DRM 으로 못 보낸 형식은 다른 뷰어로 열리므로 한 뷰어에서 넘길 수 없다.
    expect(canGroupSecretPhoto(row('image/heic'))).toBe(false);
    // 잠긴 장(작성자 키 없음)은 내용을 모르니 묶지 않는다.
    expect(canGroupSecretPhoto(row(SECRET_DRM_MIME, { lockedByAuthorId: 'bob' }))).toBe(false);
    expect(canGroupSecretPhoto({ messageId: 'x', senderId: 'bob', bodyText: '안녕' })).toBe(false);
    expect(canGroupSecretPhoto({ messageId: 'x', senderId: 'bob', bodyText: null })).toBe(false);
  });
});

describe('secretAlbumItems', () => {
  it('hands the viewer each photo with its own message id and author', () => {
    const items = secretAlbumItems([
      row(SECRET_DRM_MIME),
      row(SECRET_DRM_MIME, { messageId: 'not-hex', senderId: 'bob' }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      messageIdHex: '00112233445566778899aabbccddeeff',
      senderId: 'bob',
      filename: '74.png.binu',
    });
    expect(items[0]?.messageIdBytes).toHaveLength(16);
    expect(items[0]?.body.contentType).toBe(SECRET_DRM_MIME);
  });
});
