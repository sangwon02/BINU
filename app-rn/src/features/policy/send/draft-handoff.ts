import { useChatDraftStore } from '@/features/chats/chat-draft-store';

/**
 * 일반방 → 비밀방 초안 넘기기 — 설계서 v1.8 9절 "비밀방으로 초안 이관".
 *
 * 메모리 안의 1회용 전달함이다. 라우트 파라미터 · 클립보드 · 디스크는 쓰지 않는다 — URL 은 딥링크 · 로그 ·
 * 화면 복원에 남고, 클립보드는 다른 앱이 읽는다. 상대 id(소문자)가 열쇠이고, 비밀방 화면이 열릴 때 꺼내
 * 바로 비운다. 비밀방에 들어가지 못하고 끝나면(모듈 · PIN 취소) 2분 뒤 버려지고 원래 초안은 그대로 남는다.
 */

export interface DraftHandoff {
  peer: string;
  text: string;
  /** 원래 방의 초안 열쇠(`chatDraftKey`). */
  sourceKey: string;
  /** 넘길 때 원래 방 초안 — 그사이 고쳤으면 지우지 않는다. */
  sourceSnapshot: string;
  createdAt: number;
}

export const DRAFT_HANDOFF_TTL_MS = 120_000;

const box = new Map<string, { handoff: DraftHandoff; token: number }>();
/** 넣을 때마다 새 번호 — 늦게 끝난 옛 시도가 새 시도의 글을 거두지 않게(같은 상대 열쇠를 쓴다). */
let seq = 0;

function keyOf(peer: string): string {
  return peer.toLowerCase();
}

/** 넣고 그 번호를 돌려준다 — 거둘 때 `removeDraftHandoff(peer, 번호)`. */
export function putDraftHandoff(
  h: Omit<DraftHandoff, 'createdAt'>,
  now: number = Date.now(),
): number {
  seq += 1;
  box.set(keyOf(h.peer), { handoff: { ...h, createdAt: now }, token: seq });
  return seq;
}

/** 한 번만 꺼낸다 — 꺼내면 비운다. 오래된 것은 버린다. */
export function takeDraftHandoff(peer: string, now: number = Date.now()): DraftHandoff | null {
  const key = keyOf(peer);
  const entry = box.get(key);
  if (entry === undefined) return null;
  box.delete(key);
  return now - entry.handoff.createdAt > DRAFT_HANDOFF_TTL_MS ? null : entry.handoff;
}

/** 번호를 주면 그 번호로 넣은 것일 때만 거둔다 — 그사이 다른 시도가 다시 넣었으면 둔다. */
export function removeDraftHandoff(peer: string, token?: number): void {
  const key = keyOf(peer);
  if (token !== undefined && box.get(key)?.token !== token) return;
  box.delete(key);
}

/**
 * 비밀방 입력창이 글을 받은 뒤 — 원래 방 초안을 지운다. 넘긴 뒤 그 초안을 고쳤으면(다른 글) 남긴다.
 */
export function finishDraftHandoff(h: DraftHandoff): void {
  const drafts = useChatDraftStore.getState();
  if ((drafts.drafts[h.sourceKey] ?? '') !== h.sourceSnapshot) return;
  drafts.setDraft(h.sourceKey, '');
}

export function clearDraftHandoffs(): void {
  box.clear();
}
