import type { PolicyHit } from '../types';

/**
 * 초안 하나 동안의 알림 규칙(순수) — 제안서 §5 · 설계서 v1.8 9절.
 *
 * - 진동은 초안당 한 번. 입력 중에 진동을 줬으면 SEND 카드는 진동 없이 뜬다.
 * - 같은 방에서 이미 알린 것(`roomSeen`)은 그 뒤로 안내만 한다(진동 없음). 알린 열쇠는 메모리에만 둔다.
 * - 같은 글로 다시 SEND 하면 이미 판단한 카드는 다시 띄우지 않는다.
 * - 초안을 비우면(보냈거나 지웠거나) 새 초안이다.
 */

export interface DraftFeedbackState {
  /** 몇 번째 초안인가 — 비울 때마다 1 씩. */
  epoch: number;
  hapticGiven: boolean;
  /** SEND 카드를 띄운 글 — 같은 글로 다시 SEND 하면 보낸다. */
  cardShownFor: string | null;
}

export interface HitsFeedback {
  haptic: boolean;
  /** 이 방에서 처음 알리는 열쇠 — 호출부가 방의 본 목록에 더한다. */
  newlySeen: string[];
  next: DraftFeedbackState;
}

export type SendFeedback = { action: 'send' } | ({ action: 'card' } & HitsFeedback);

export function initialDraftFeedback(): DraftFeedbackState {
  return { epoch: 0, hapticGiven: false, cardShownFor: null };
}

export function feedbackOnHits(
  s: DraftFeedbackState,
  hits: readonly PolicyHit[],
  roomSeen: ReadonlySet<string>,
): HitsFeedback {
  const newlySeen = unseenKeys(hits, roomSeen);
  const haptic = !s.hapticGiven && newlySeen.length > 0;
  return { haptic, newlySeen, next: haptic ? { ...s, hapticGiven: true } : s };
}

export function feedbackOnSend(
  s: DraftFeedbackState,
  text: string,
  hits: readonly PolicyHit[],
  roomSeen: ReadonlySet<string>,
): SendFeedback {
  if (s.cardShownFor === text || hits.length === 0) return { action: 'send' };
  const { haptic, newlySeen, next } = feedbackOnHits(s, hits, roomSeen);
  return { action: 'card', haptic, newlySeen, next: { ...next, cardShownFor: text } };
}

export function feedbackOnCleared(s: DraftFeedbackState): DraftFeedbackState {
  return { epoch: s.epoch + 1, hapticGiven: false, cardShownFor: null };
}

function unseenKeys(hits: readonly PolicyHit[], roomSeen: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const hit of hits) {
    if (!roomSeen.has(hit.key) && !out.includes(hit.key)) out.push(hit.key);
  }
  return out;
}
