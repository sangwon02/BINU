import { parseBubblePayload } from '@/features/chats/chat-card';
import { isMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { stripTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { resolveReplyBody } from '@/features/chats/reply-view-model';
import { isGameBody } from '@/features/games/game-body';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { isStickerBody } from '@/features/stickers/sticker-body';

/**
 * 말풍선 본문 → 분석할 글. 글 말풍선이 아니면 null.
 *
 * 스레드 훅(`use-lime-room`)과 제보의 대화 창(`report-model`)이 같은 글을 본다. 훅이 제보 창을 부르므로 훅 안에
 * 두면 둘이 서로를 불러들인다 — 그래서 따로 둔다.
 */
export function analyzableText(bodyText: string | null): string | null {
  if (bodyText === null) return null;
  if (isMediaBodyText(bodyText) || decodeMediaRefPayloadOrNull(bodyText) !== null) return null;
  const text = resolveReplyBody(stripTtlBodyText(bodyText)).text;
  if (parseBubblePayload(text).kind !== 'plain') return null;
  // 스티커 · 게임 카드는 사람이 쓴 글이 아니라 약속된 형식이다 — `parseBubblePayload` 는 모른다.
  if (isStickerBody(text) || isGameBody(text)) return null;
  return text.trim() === '' ? null : text;
}
