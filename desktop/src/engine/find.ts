/** 대화 내용 찾기 — 목록 검색(엔진)과 방 안 검색(화면)이 같은 글을 찾게 규칙을 한 곳에 둔다. */
import { searchableText } from '@/features/chats/chat-room-search-model';
import { isCommentBodyText } from '@/features/chats/message-comment';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { isStickerBody } from '@/features/stickers/sticker-body';

import { cardTextOf } from './card';

/** 찾은 방 하나. text = 맞은 글(null 이면 방 이름이 맞았다) · ts = 그 글의 시각. */
export interface PcFound {
  room: string;
  text: string | null;
  ts: number;
}

export const queryOf = (typed: string): string => typed.trim().toLowerCase();

/**
 * `q`(= `queryOf`)가 든 글이면 눈에 보이는 글을, 아니면 null 을 준다. 수정본은 먼저 얹어서 넘긴다.
 * 휴대폰처럼 사진 · 파일 · 이모티콘 · 댓글 · 답장에 실린 인용에서는 찾지 않는다.
 */
export function foundText(text: string | null, q: string): string | null {
  if (q === '' || text === null || isCommentBodyText(text)) return null;
  if (decodeMediaRefPayloadOrNull(text) !== null) return null;
  const shown = cardTextOf(text) ?? searchableText({ messageId: '', bodyText: text });
  return !isStickerBody(shown) && shown.toLowerCase().includes(q) ? shown : null;
}
