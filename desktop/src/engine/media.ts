/**
 * PC 비누 · 일반 1:1 사진 · 영상 (2026-12-01). 메시지 글은 휴대폰끼리 쓰는 미디어 문자열 그대로다
 * (`\x1eMEDIA\x1e…` · 큰 영상은 media_ref JSON). 열쇠가 들어 있으니 화면(renderer)에는 `MediaView` 만 준다.
 */

import { mediaOpen, mediaSeal, type MediaThumbnail } from '@/crypto/normal/media';
import { INLINE_MEDIA_MAX_BYTES } from '@/crypto/normal/media/media';
import {
  decodeMediaBodyText,
  encodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import { decodeCommentBodyText } from '@/features/chats/message-comment';
import { decodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { isDrmMedia } from '@/features/media/drm-policy';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';

import { cardLabelOf } from './card';

export type MediaKind = 'photo' | 'video' | 'file';

/** 화면에 주는 것 — 열쇠 없이 종류 · 비율 · 길이만. `large` = 청크 암호 큰 영상(media_ref). */
export interface MediaView {
  kind: MediaKind;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  large: boolean;
  /** 보낸 사람이 붙인 파일 이름 · 원본 크기. */
  name: string | null;
  size: number | null;
  /** 보호 파일(DRM) — 휴대폰의 보호 뷰어에서만 열린다. */
  locked: boolean;
}

const kindOf = (mime: string): MediaKind =>
  mime.startsWith('image/') ? 'photo' : mime.startsWith('video/') ? 'video' : 'file';

export function mediaOf(text: string | null): MediaView | null {
  if (text === null) return null;
  if (isMediaBodyText(text)) {
    try {
      const { body, filename } = decodeMediaBodyText(text);
      const t = body.thumbnail;
      const locked = isDrmMedia(body.contentType);
      return {
        kind: kindOf(body.contentType),
        width: t?.width ?? null,
        height: t?.height ?? null,
        durationMs: t?.durationMs ?? null,
        large: false,
        name: (locked ? filename?.replace(/\.binu$/i, '') : filename) || null,
        size: body.originalSize,
        locked,
      };
    } catch {
      return {
        kind: 'file',
        width: null,
        height: null,
        durationMs: null,
        large: false,
        name: null,
        size: null,
        locked: true,
      };
    }
  }
  const ref = decodeMediaRefPayloadOrNull(text);
  if (ref === null) return null;
  // 큰 영상(청크 암호) — 누르면 받아서 구간씩 풀어 재생한다(large-media.ts).
  return {
    kind: kindOf(ref.mime),
    width: ref.preview?.width ?? null,
    height: ref.preview?.height ?? null,
    durationMs: ref.duration_ms ?? null,
    large: true,
    name: ref.name || null,
    size: ref.size,
    locked: false,
  };
}

/**
 * 수정본 줄이면 고칠 원본 id · 새 글, 아니면 null. 휴대폰 `message-edit.ts` 의 `decodeEditBodyText` 와 같은 규칙 —
 * 그 파일은 화면용 그림 코드(react-native)를 불러 여기(main)선 못 쓴다. 꼬리로 가린다(같은 파일 `EDIT_ROW_SQL`).
 */
export function editOf(text: string | null): { targetId: string; text: string } | null {
  if (text === null || !text.endsWith(',"edit":true}')) return null;
  const reply = decodeReplyBodyText(text);
  return reply === null ? null : { targetId: reply.quote.messageId, text: reply.text };
}

/**
 * 대화 목록 · 알림 문구 — 미디어면 '사진' · '동영상' · '파일', 이모티콘 · 답장 · 댓글 · 카드도 사람 말로, 아니면 글 그대로.
 * `edited` = 고친 글(글 · 답장에만 얹는다 · 휴대폰과 같다).
 */
export function previewOf(text: string, edited?: string): string {
  // sticker-body 의 STICKER_TAG — 그 파일은 화면용 그림 코드(react-native)를 불러 여기(main)선 못 쓴다.
  if (text.trimStart().startsWith('[[BINU_STICKER]]')) return '이모티콘';
  const comment = decodeCommentBodyText(text);
  if (comment !== null) return `댓글: ${comment.text}`;
  const m = mediaOf(text);
  if (m === null) return edited ?? cardLabelOf(text) ?? decodeReplyBodyText(text)?.text ?? text;
  return m.kind === 'photo' ? '사진' : m.kind === 'video' ? '동영상' : '파일';
}

/**
 * 원본을 받아 연다 — 작은 첨부만. 서버 주소는 휴대폰과 같은 `/media/download/{id}`(PC 토큰).
 * 저장소가 S3 면 307 로 서명된 주소를 주므로 그쪽엔 토큰을 싣지 않는다.
 */
export async function openSmallMedia(
  server: string,
  token: string,
  text: string,
  messageIdHex: string,
): Promise<{ mime: string; bytes: Uint8Array }> {
  const { body } = decodeMediaBodyText(text);
  const id = messageIdHexToBytes(messageIdHex);
  if (id === null) throw new Error('bad message id');
  const auth = { authorization: `Bearer ${token}` };
  const first = await fetch(`${server}/media/download/${encodeURIComponent(body.attachmentId)}`, {
    headers: auth,
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });
  let res = first;
  if (first.status >= 300 && first.status < 400) {
    const to = new URL(first.headers.get('location') ?? '', server);
    const ours = to.origin === new URL(server).origin;
    res = await fetch(to, { headers: ours ? auth : {}, signal: AbortSignal.timeout(120_000) });
  }
  if (!res.ok) throw new Error(`media download ${res.status}`);
  const ciphertext = new Uint8Array(await res.arrayBuffer());
  return { mime: body.contentType, bytes: mediaOpen(body, ciphertext, id) };
}

/** 보낼 수 있는 크기 — 휴대폰과 같게: 사진 · 파일 48 MiB, 영상은 한 덩어리 상한 8 MiB(`large-media-policy.ts`). */
export const SEND_LIMIT = {
  photo: INLINE_MEDIA_MAX_BYTES,
  file: INLINE_MEDIA_MAX_BYTES,
  video: 8 * 1024 * 1024,
} as const;

export interface OutgoingMedia {
  bytes: Uint8Array;
  mime: string;
  name: string;
  thumbnail?: MediaThumbnail;
}

/**
 * 사진 · 영상을 휴대폰과 같은 방식으로 봉인해 올리고, 메시지 글(미디어 문자열)을 돌려준다.
 * 이 글을 평소 1:1 처럼 보내면 받는 휴대폰 · PC 가 사진 · 영상으로 연다. 메시지 id 가 봉인에 들어간다.
 */
export async function uploadSmallMedia(
  server: string,
  token: string,
  messageIdHex: string,
  file: OutgoingMedia,
): Promise<string> {
  const id = messageIdHexToBytes(messageIdHex);
  if (id === null) throw new Error('bad message id');
  const auth = { authorization: `Bearer ${token}` };
  const t = await fetch(`${server}/media/upload_ticket`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ size: file.bytes.length }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!t.ok) throw new Error(`upload ticket ${t.status}`);
  const ticket = (await t.json()) as { attachment_id: string; upload_url: string };
  const { body, ciphertext } = mediaSeal(
    {
      fileBytes: file.bytes,
      contentType: file.mime,
      messageId: id,
      ...(file.thumbnail ? { thumbnail: file.thumbnail } : {}),
    },
    ticket.attachment_id,
  );
  // S3 면 서명된 주소(토큰을 싣지 않는다), 아니면 우리 서버 주소.
  const to = new URL(ticket.upload_url, server);
  const ours = to.origin === new URL(server).origin;
  const put = await fetch(to, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream', ...(ours ? auth : {}) },
    body: ciphertext.slice(),
    signal: AbortSignal.timeout(300_000),
  });
  if (!put.ok) {
    await fetch(`${server}/media/${ticket.attachment_id}`, {
      method: 'DELETE',
      headers: auth,
    }).catch(() => undefined);
    throw new Error(`media upload ${put.status}`);
  }
  return encodeMediaBodyText(body, { filename: file.name });
}
