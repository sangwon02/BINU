/**
 * 파일 모아보기 모델 — 어떤 메시지가 모아보기에 들어가고, 탭 · 보낸/받은 필터 · 날짜 묶음이
 * 어떻게 갈리는가.
 *
 * 지켜야 할 것:
 *   1. 잠긴 행(K_author 부재) · 전송 실패 · 서버 id 없는 옵티미스틱 행 · 깨진 봉투는 빠진다.
 *   2. 보호(DRM) 파일은 MIME 이 전부 DRM 이라 원래 파일명 확장자로 사진/문서를 가른다.
 *   3. 비밀방 K_author DRM 은 `secretDrm` 으로 표시된다(작성자 키가 있어야 열린다).
 *   4. 큰 동영상(`media_ref`)도 동영상으로 모인다.
 */

import {
  CHAT_FILE_OWNER,
  CHAT_FILE_TAB,
  collectChatFiles,
  filterChatFiles,
  sectionChatFilesByDay,
  type ChatFileCandidate,
} from '@/features/chats/chat-files-model';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { DRM_MIME, SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';

const ME = 'alice';
const PEER = 'bob';

function body(contentType: string, originalSize = 2048) {
  return {
    contentType,
    originalSize,
    attachmentId: 'att1',
    digest: new Uint8Array(32).fill(9),
    mediaKey: new Uint8Array(32).fill(7),
    mediaNonce: new Uint8Array(12).fill(8),
  };
}

/** 서버 message_id 는 16B → hex 32글자. */
function hexId(n: number): string {
  return n.toString(16).padStart(32, '0');
}

function media(
  n: number,
  sender: string,
  contentType: string,
  filename: string | undefined,
  timestamp: number,
  extra: Partial<ChatFileCandidate> = {},
): ChatFileCandidate {
  return {
    messageId: hexId(n),
    senderId: sender,
    bodyText: encodeMediaBodyText(
      body(contentType),
      filename === undefined ? undefined : { filename },
    ),
    timestamp,
    status: 'sent',
    ...extra,
  };
}

const DAY1 = new Date(2026, 10, 4, 10, 0).getTime();
const DAY2 = new Date(2026, 10, 5, 9, 30).getTime();

describe('collectChatFiles', () => {
  it('모든 종류의 첨부를 최신순으로 모은다 (사진 · 문서 · 음성 · 큰 동영상)', () => {
    const big = encodeMediaRefPayload({
      type: 'video',
      mime: 'video/mp4',
      name: 'trip.mp4',
      size: 300_000_000,
      mediaId: 'm1',
      fileKey: new Uint8Array(32).fill(1),
      chunkSize: 1024,
      chunkCount: 3,
    });
    const items = collectChatFiles(
      [
        media(1, ME, 'image/jpeg', 'a.jpg', DAY1),
        media(2, PEER, 'application/pdf', 'report.pdf', DAY2),
        media(3, PEER, 'audio/mp4', 'voice.m4a', DAY1 + 1000),
        { messageId: hexId(4), senderId: ME, bodyText: big, timestamp: DAY2 + 1, status: 'sent' },
        {
          messageId: hexId(5),
          senderId: PEER,
          bodyText: '그냥 글',
          timestamp: DAY2,
          status: 'sent',
        },
      ],
      ME,
    );
    expect(items.map((i) => i.messageId)).toEqual([hexId(4), hexId(2), hexId(3), hexId(1)]);
    expect(items.map((i) => i.kind)).toEqual(['video', 'document', 'audio', 'image']);
    expect(items[0]?.source.type).toBe('largeVideo');
    expect(items[0]?.name).toBe('trip.mp4');
    expect(items[0]?.sizeBytes).toBe(300_000_000);
    expect(items.find((i) => i.messageId === hexId(1))?.mine).toBe(true);
    expect(items.find((i) => i.messageId === hexId(2))?.mine).toBe(false);
  });

  it('보낸 사람 비교는 대소문자를 가리지 않는다', () => {
    const [item] = collectChatFiles([media(1, 'Alice', 'image/png', 'x.png', DAY1)], ME);
    expect(item?.mine).toBe(true);
  });

  it('잠긴 행 · 전송 실패 · 옵티미스틱 id · 깨진 봉투 · 깨진 보호 표시는 뺀다', () => {
    const items = collectChatFiles(
      [
        media(1, PEER, 'image/jpeg', 'a.jpg', DAY1, { lockedByAuthorId: PEER, bodyText: null }),
        media(2, ME, 'image/jpeg', 'b.jpg', DAY1, { status: 'failed' }),
        { ...media(3, ME, 'image/jpeg', 'c.jpg', DAY1), messageId: 'local-123' },
        {
          messageId: hexId(4),
          senderId: PEER,
          bodyText: '\x1EMEDIA\x1E{not json',
          timestamp: DAY1,
          status: 'sent',
        },
        media(5, PEER, 'image/jpeg', 'e.jpg', DAY1, { sealedBroken: true }),
        media(6, PEER, 'image/jpeg', 'ok.jpg', DAY1),
      ],
      ME,
    );
    expect(items.map((i) => i.messageId)).toEqual([hexId(6)]);
  });

  it('같은 id 는 한 번만 담는다', () => {
    const row = media(1, ME, 'image/jpeg', 'a.jpg', DAY1);
    expect(collectChatFiles([row, row], ME)).toHaveLength(1);
  });

  it('보호 파일은 원래 파일명으로 종류를 가르고 .binu 를 뗀다', () => {
    const items = collectChatFiles(
      [
        media(1, PEER, DRM_MIME, 'contract.pdf.binu', DAY1),
        media(2, PEER, SECRET_DRM_MIME, 'photo.jpg.binu', DAY1 + 1),
      ],
      ME,
    );
    const contract = items.find((i) => i.messageId === hexId(1));
    const photo = items.find((i) => i.messageId === hexId(2));
    expect(contract).toMatchObject({
      name: 'contract.pdf',
      kind: 'document',
      drm: true,
      secretDrm: false,
    });
    expect(photo).toMatchObject({ name: 'photo.jpg', kind: 'image', drm: true, secretDrm: true });
  });

  it('보호된 작성자(일반 1:1 모듈 보호)의 첨부는 ephemeral 로 표시된다', () => {
    const [item] = collectChatFiles(
      [media(1, PEER, 'image/jpeg', 'a.jpg', DAY1, { protectedAuthor: true })],
      ME,
    );
    expect(item?.ephemeral).toBe(true);
  });
});

describe('filterChatFiles', () => {
  const items = collectChatFiles(
    [
      media(1, ME, 'image/jpeg', 'a.jpg', DAY1),
      media(2, PEER, 'video/mp4', 'b.mp4', DAY1 + 1),
      media(3, ME, 'application/pdf', 'c.pdf', DAY1 + 2),
      media(4, PEER, SECRET_DRM_MIME, 'd.docx.binu', DAY1 + 3),
    ],
    ME,
  );
  const ids = (list: { messageId: string }[]) => list.map((i) => i.messageId);

  it('사진·동영상 탭과 파일 탭으로 나뉜다', () => {
    expect(ids(filterChatFiles(items, CHAT_FILE_TAB.media, CHAT_FILE_OWNER.all))).toEqual([
      hexId(2),
      hexId(1),
    ]);
    expect(ids(filterChatFiles(items, CHAT_FILE_TAB.file, CHAT_FILE_OWNER.all))).toEqual([
      hexId(4),
      hexId(3),
    ]);
    expect(filterChatFiles(items, CHAT_FILE_TAB.all, CHAT_FILE_OWNER.all)).toHaveLength(4);
  });

  it('보낸 파일 / 받은 파일로 거른다', () => {
    expect(ids(filterChatFiles(items, CHAT_FILE_TAB.all, CHAT_FILE_OWNER.sent))).toEqual([
      hexId(3),
      hexId(1),
    ]);
    expect(ids(filterChatFiles(items, CHAT_FILE_TAB.file, CHAT_FILE_OWNER.received))).toEqual([
      hexId(4),
    ]);
  });
});

describe('sectionChatFilesByDay', () => {
  it('최신순 그대로 날짜별로 묶는다', () => {
    const items = collectChatFiles(
      [
        media(1, ME, 'image/jpeg', 'a.jpg', DAY1),
        media(2, ME, 'image/jpeg', 'b.jpg', DAY2),
        media(3, ME, 'image/jpeg', 'c.jpg', DAY2 + 60_000),
      ],
      ME,
    );
    const sections = sectionChatFilesByDay(items);
    expect(sections.map((s) => s.data.map((i) => i.messageId))).toEqual([
      [hexId(3), hexId(2)],
      [hexId(1)],
    ]);
  });
});
