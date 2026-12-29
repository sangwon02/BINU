import type { LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { analyzableText } from '@/features/assistant/report/analyzable-text';

import type { PrevMessage } from '../types';

/**
 * 판정 입력의 `[prev]` — 이 방의 가장 최근 글 하나(규격 6절). 목록은 최신이 앞이다(스레드 inverted).
 *
 * 아직 보내는 중인 내 글(`local-…`)은 빼고, 사진 · 이모티콘 · 카드처럼 사람이 쓴 글이 아닌 것도 뺀다(라임이
 * 분석과 같은 `analyzableText`). 가린 글(잠김 · 일반 보호)은 본문이 null 이라 저절로 빠진다.
 */
export function latestPrevMessage(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
): PrevMessage | null {
  const self = selfId.toLowerCase();
  for (const m of newestFirst) {
    if (m.messageId.startsWith('local-')) continue;
    const text = analyzableText(m.bodyText);
    if (text === null) continue;
    return { sender: m.senderId.toLowerCase() === self ? 'me' : 'peer', text };
  }
  return null;
}
