/** 친구 · 연락처 · 비밀 대화 바로가기 카드 — 글 자리에 태그로 온다(휴대폰 `chat-card.ts`). */

import { parseBubblePayload } from '@/features/chats/chat-card';

/** 대화 목록 · 알림 · 인용에 쓸 말(휴대폰 목록과 같다). 카드가 아니면 null. */
export function cardLabelOf(text: string): string | null {
  const { kind } = parseBubblePayload(text);
  return kind === 'plain'
    ? null
    : { friend: '프로필', contact: '연락처', secret_shortcut: '비밀 대화' }[kind];
}

/** 찾기에 쓸, 카드에 보이는 글. 카드가 아니면 null. */
export function cardTextOf(text: string): string | null {
  const card = parseBubblePayload(text);
  if (card.kind === 'friend') return `${card.nickname} @${card.handle ?? card.username}`;
  if (card.kind === 'contact')
    return card.phone === null ? card.name : `${card.name} ${card.phone}`;
  return cardLabelOf(text);
}
