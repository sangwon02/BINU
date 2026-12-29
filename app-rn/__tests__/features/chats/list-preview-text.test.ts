/**
 * 채팅 목록 미리보기 — 봉투 원문이 새지 않는다 (2026-09-29 제보: 답장을 보내고 목록으로
 * 나오면 `REPLY{"quote":{"messageId":…` 가 보였다).
 */

import { buildContactCardBody } from '@/features/chats/chat-card';
import { toConversationRow } from '@/features/chats/chats-model';
import {
  LIST_PREVIEW_LABEL,
  LIST_PREVIEW_LABEL_KO,
  listPreviewText,
} from '@/features/chats/list-preview-text';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { useLanguageStore } from '@/features/i18n/language-store';

const QUOTE = { messageId: '49c64ac0', senderId: 'mj', snippet: '원본 메시지' };

describe('listPreviewText', () => {
  it('답장은 인용을 빼고 내가 보낸 본문만 보여 준다', () => {
    expect(listPreviewText(encodeReplyBodyText(QUOTE, '보낸 답장'))).toBe('보낸 답장');
  });

  it('사라지는 메시지 타이머로 감싼 답장도 본문만', () => {
    const wire = encodeTtlBodyText(5, encodeReplyBodyText(QUOTE, '곧 사라질 답장'));
    expect(listPreviewText(wire)).toBe('곧 사라질 답장');
  });

  it('평문은 그대로', () => {
    expect(listPreviewText('안녕하세요')).toBe('안녕하세요');
  });

  it('깨진 답장 봉투는 원문을 흘리지 않는다', () => {
    const broken = encodeReplyBodyText(QUOTE, 'x').slice(0, 12);
    const out = listPreviewText(broken);
    expect(out).not.toContain('quote');
    expect(out).not.toContain('messageId');
  });

  it('연락처 카드는 종류 라벨로', () => {
    expect(listPreviewText(buildContactCardBody('홍길동', '01012345678'))).toBe(
      LIST_PREVIEW_LABEL.contact,
    );
  });

  it('DRM 첨부는 답장·타이머 안에서도 파일명만 표시한다', () => {
    const media = encodeMediaBodyText(
      {
        contentType: 'application/vnd.binu.drm',
        originalSize: 1024,
        attachmentId: 'att1',
        digest: new Uint8Array(32).fill(9),
        mediaKey: new Uint8Array(32).fill(7),
        mediaNonce: new Uint8Array(12).fill(8),
      },
      { filename: '보고서.pdf.binu' },
    );
    expect(listPreviewText(media)).toBe('보고서.pdf');
    expect(listPreviewText(encodeTtlBodyText(5, encodeReplyBodyText(QUOTE, media)))).toBe(
      '보고서.pdf',
    );
  });

  it('파일명이 없으면 기존 종류 라벨로, 구버전·손상 봉투는 원문 대신 파일로 표시한다', () => {
    const media = encodeMediaBodyText({
      contentType: 'image/png',
      originalSize: 1024,
      attachmentId: 'att1',
      digest: new Uint8Array(32).fill(9),
      mediaKey: new Uint8Array(32).fill(7),
      mediaNonce: new Uint8Array(12).fill(8),
    });
    expect(listPreviewText(media)).toBe(LIST_PREVIEW_LABEL.photo);
    expect(listPreviewText('MEDIA{"body":"opaque","filename":"구문서.pdf.binu"}')).toBe(
      '구문서.pdf',
    );
    expect(listPreviewText('\x1EMEDIA\x1Enot-json')).toBe('File');
  });

  it('사진은 파일명(카메라 UUID · IMG_1234) 대신 Sent a photo 로 표시한다', () => {
    const body = {
      originalSize: 1024,
      attachmentId: 'att1',
      digest: new Uint8Array(32).fill(9),
      mediaKey: new Uint8Array(32).fill(7),
      mediaNonce: new Uint8Array(12).fill(8),
    };
    const camera = encodeMediaBodyText(
      { ...body, contentType: 'image/jpeg' },
      { filename: '6F1C2B9E-4A1D-4C55-9E0B-3D2F1A7B8C90.jpg' },
    );
    expect(listPreviewText(camera)).toBe('Sent a photo');
    expect(listPreviewText(encodeTtlBodyText(5, camera))).toBe('Sent a photo');
    // 비밀방 DRM 사진 — MIME 은 DRM 이라 이름의 확장자로 본다.
    const drmPhoto = encodeMediaBodyText(
      { ...body, contentType: 'application/vnd.binu.drm' },
      { filename: 'IMG_1234.JPG.binu' },
    );
    expect(listPreviewText(drmPhoto)).toBe('Sent a photo');
    // 여러 장 묶음은 장수 그대로.
    const album = encodeMediaBodyText(
      { ...body, contentType: 'image/jpeg' },
      { filename: 'a.jpg', album: { id: 'al1', index: 2, count: 3 } },
    );
    expect(listPreviewText(album)).toBe('3 photos');
  });

  it('한국어 모드는 예전 문구 그대로 — 사진 · 묶음 · 파일', () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const body = {
        originalSize: 1024,
        attachmentId: 'att1',
        digest: new Uint8Array(32).fill(9),
        mediaKey: new Uint8Array(32).fill(7),
        mediaNonce: new Uint8Array(12).fill(8),
      };
      const camera = encodeMediaBodyText(
        { ...body, contentType: 'image/jpeg' },
        { filename: 'IMG_0001.jpg' },
      );
      expect(listPreviewText(camera)).toBe('사진을 보냈습니다');
      expect(LIST_PREVIEW_LABEL_KO.photo).toBe('사진을 보냈습니다');
      const album = encodeMediaBodyText(
        { ...body, contentType: 'image/jpeg' },
        { filename: 'a.jpg', album: { id: 'al1', index: 0, count: 4 } },
      );
      expect(listPreviewText(album)).toBe('사진 4장');
      expect(listPreviewText('\x1EMEDIA\x1Enot-json')).toBe('파일');
      const video = encodeMediaBodyText({ ...body, contentType: 'video/mp4' });
      expect(listPreviewText(video)).toBe('동영상');
      expect(listPreviewText(buildContactCardBody('홍길동', '01012345678'))).toBe('연락처');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('비밀방 행 미리보기 — 언어별 안내 문구', () => {
    const summary = {
      conversation_id: 'r_s',
      type: 'secret',
      title: 'MJ',
      participant_user_ids: ['me', 'mj'],
      last_message_preview: '[Encrypted message]',
      last_message_at: null,
      unread_count: 0,
    } as never;
    expect(toConversationRow(summary, 'me').preview).toBe('This is a secured message room.');
    useLanguageStore.setState({ language: 'ko' });
    try {
      expect(toConversationRow(summary, 'me').preview).toBe('보안화된 메세지 방입니다.');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('비어 있으면 빈 문자열', () => {
    expect(listPreviewText(null)).toBe('');
    expect(listPreviewText('')).toBe('');
  });
});

describe('목록 행에 반영된다', () => {
  it('일반 1:1 행의 preview 가 답장 본문이다', () => {
    const row = toConversationRow(
      {
        conversation_id: 'mj',
        type: 'normal',
        title: 'MJ',
        participant_user_ids: ['me', 'mj'],
        last_message_preview: encodeReplyBodyText(QUOTE, '보낸 답장'),
        last_message_at: '2026-09-29T01:06:00.000Z',
        unread_count: 0,
      } as never,
      'me',
    );
    expect(row.preview).toBe('보낸 답장');
  });
});
