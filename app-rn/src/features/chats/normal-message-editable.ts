import { parseBubblePayload } from '@/features/chats/chat-card';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { isStickerBody } from '@/features/stickers/sticker-body';

import { isEditBodyText } from './normal-edit-body-codec';
import { isMediaBodyText } from './normal-media-body-codec';
import { isReplyBodyText } from './normal-reply-body-codec';

/**
 * 일반 채팅(1:1 · 단톡)에서 이 본문을 롱프레스 [Edit] 로 고칠 수 있나 — 평범한 글만.
 *
 * 미디어 · 대용량 미디어 참조 · 답장 · 카드(친구 · 연락처 · 바로가기) · 이모티콘은 뺀다. 비밀방의
 * `editable` 판정과 같고, 이모티콘만 더 뺀다(글처럼 보이지 않는 그림이다). 작성자 검사는 호출부
 * (`mine`)와 DAO(SQL)가 한다.
 */
export function isEditableNormalBody(bodyText: string | null | undefined): boolean {
  if (typeof bodyText !== 'string' || bodyText.trim().length === 0) return false;
  if (isMediaBodyText(bodyText) || isReplyBodyText(bodyText) || isEditBodyText(bodyText)) {
    return false;
  }
  if (decodeMediaRefPayloadOrNull(bodyText) !== null) return false;
  if (isStickerBody(bodyText)) return false;
  return parseBubblePayload(bodyText).kind === 'plain';
}
