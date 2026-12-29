import { MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';

/**
 * 이모티콘 메시지 본문 — 카드(`chat-card.ts`)와 같은 규칙의 글 메시지다. 첫 줄이 태그고 아래가
 * `key=value` 줄이다. 그림은 보내지 않고 **어떤 이모티콘인지만** 싣는다 — 그림은 앱에 들어
 * 있다. 그래서 본문은 다른 글 메시지처럼 그대로 E2EE 로 봉인되고, 서버는 이모티콘인지도
 * 모른다.
 *
 *   [[BINU_STICKER]]
 *   pack=masticon
 *   id=hello
 *   tint=lime          (보낸 사람이 고른 마스티콘 색 — 받는 쪽도 그 색으로 그린다)
 *   label=안녕          (태그를 모르는 옛 앱이 원문을 그대로 보일 때 읽히라고)
 *
 * 모르는 팩 · 이모티콘(새 앱이 보낸 것)도 파싱은 한다 — 그리는 쪽이 "(이모티콘)" 으로 대신한다.
 * 일반 채팅 전용이다(비밀 채팅은 다른 스택이라 붙이지 않았다).
 */

export const STICKER_TAG = '[[BINU_STICKER]]';

export interface StickerRef {
  pack: string;
  id: string;
  tint: MasticonId;
}

const DEFAULT_TINT: MasticonId = MASTICON_IDS[0];

function isMasticonId(v: string | undefined): v is MasticonId {
  return v !== undefined && (MASTICON_IDS as readonly string[]).includes(v);
}

export function isStickerBody(body: string): boolean {
  return body.replace(/^\s+/, '').startsWith(STICKER_TAG);
}

/** 이모티콘 본문이면 무엇인지, 아니면(또는 깨졌으면) null. */
export function parseStickerBody(body: string): StickerRef | null {
  const trimmed = body.replace(/^\s+/, '');
  if (!trimmed.startsWith(STICKER_TAG)) return null;
  const map: Record<string, string> = {};
  for (const line of trimmed.slice(STICKER_TAG.length).split('\n')) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    map[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const pack = map.pack ?? '';
  const id = map.id ?? '';
  if (!/^[a-z0-9_-]{1,32}$/.test(pack) || !/^[a-z0-9_-]{1,32}$/.test(id)) return null;
  return { pack, id, tint: isMasticonId(map.tint) ? map.tint : DEFAULT_TINT };
}

export function buildStickerBody(ref: StickerRef, label: string): string {
  // label 은 사람이 읽는 한 줄 — 줄바꿈 · '=' 가 섞이면 다른 키로 읽힐 수 있어 걸러 둔다.
  const safeLabel = label.replace(/[\n=]/g, ' ').trim();
  return [
    STICKER_TAG,
    `pack=${ref.pack}`,
    `id=${ref.id}`,
    `tint=${ref.tint}`,
    `label=${safeLabel}`,
  ].join('\n');
}
