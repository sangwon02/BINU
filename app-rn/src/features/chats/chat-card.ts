/**
 * Message "card" payloads (#17), ported from Kotlin `ChatRoomScreen` /
 * `ChatRoomViewModel` (B1-fix v3). A card is a plain TEXT message whose body
 * starts with a magic tag, so tag-unaware clients still show the raw text
 * (graceful degradation):
 *
 *   [[BINU_FRIEND]]              [[BINU_CONTACT]]
 *   username=alice              name=엄마
 *   nickname=앨리스              phone=010-1234-5678
 *   handle=alice
 *   imageUrl=https://…
 *   bio=상태메시지          (2026-10-15 · 있을 때만)
 *
 * Pure + unit-tested — the bubble renders the parsed card, the composer builds
 * the body via `buildFriendCardBody` / `buildContactCardBody`.
 */

export const FRIEND_CARD_TAG = '[[BINU_FRIEND]]';
export const CONTACT_CARD_TAG = '[[BINU_CONTACT]]';
/**
 * 비밀채팅 "바로가기" 카드 — 일반채팅 대화 중에 보내면, 받은/보낸 어느 쪽이든 버블을
 * 탭해 **같은 비밀방**으로 들어간다. 태그 미인식 클라는 라벨 텍스트를 그대로 본다.
 *
 * ⚠️ 예전에는 방 정보를 싣지 않고 "탭한 사람의 대화 상대로 비밀채팅을 연다" 였는데,
 * 서버는 비밀방을 **부를 때마다 새로 만든다**(room_name 에 랜덤 접미사를 붙여 dedup 을
 * 일부러 막는다). 그래서 보낸 쪽과 받은 쪽이 각자 자기가 방장인 **다른 방**을 만들어
 * 서로 만나지 못했다. 이제 보낸 사람이 **자기가 방장인 방을 먼저 확보**(있으면 재사용,
 * 없으면 생성)해서 그 id 를 카드에 싣는다 — 양쪽 다 그 방으로 들어간다.
 */
export const SECRET_SHORTCUT_CARD_TAG = '[[BINU_SECRET_CHAT]]';
const SECRET_SHORTCUT_DEFAULT_LABEL = '🔒 비밀채팅으로 이동';

export interface FriendCardPayload {
  kind: 'friend';
  username: string;
  nickname: string;
  handle: string | null;
  imageUrl: string | null;
  /**
   * 상태메시지(2026-10-15 목업의 카드 둘째 줄). 옛 카드 · 상태메시지가 없는 친구는 null —
   * 카드는 그 줄을 안 그린다.
   */
  bio: string | null;
}

export interface ContactCardPayload {
  kind: 'contact';
  name: string;
  phone: string | null;
}

export interface SecretShortcutCardPayload {
  kind: 'secret_shortcut';
  /** 버블에 보일 문구(태그 미인식 폴백 텍스트 겸용). */
  label: string;
  /**
   * Step 5 (2026-08-03) · P2-CD · **roomId 필드 제거**. 비밀 1:1 · 서버 방 개념 폐기 ·
   * 카드가 · 담는 · 정보는 · label · 뿐. 탭 시 · 앱은 · 봉투 · 발신자 (즉 · 카드 보낸
   * 사람) · 를 · peer · 로 삼아 · 그대로 · 대화 진입 · 필요 시 · 즉시 · K_author · 획득.
   * 구버전 · 카드 · (`room=` 줄) · 은 · parse · 시 · 무시 (하위 호환 · 데이터 정보 · 손실
   * 없음).
   */
}

export interface PlainPayload {
  kind: 'plain';
}

export type BubblePayload =
  | PlainPayload
  | FriendCardPayload
  | ContactCardPayload
  | SecretShortcutCardPayload;

const PLAIN: PlainPayload = { kind: 'plain' };

/** Parse `key=value` lines (first `=` splits; blank keys dropped). */
function parseKvLines(payload: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of payload.split('\n')) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (key.length === 0) continue;
    map[key] = line.slice(idx + 1);
  }
  return map;
}

const nonBlank = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t && t.length > 0 ? t : null;
};

/** Classify a message body: friend card, contact card, or plain text. */
export function parseBubblePayload(body: string): BubblePayload {
  const trimmed = body.replace(/^\s+/, '');
  if (trimmed.startsWith(FRIEND_CARD_TAG)) {
    const map = parseKvLines(trimmed.slice(FRIEND_CARD_TAG.length));
    const username = nonBlank(map.username);
    if (!username) return PLAIN;
    return {
      kind: 'friend',
      username,
      nickname: nonBlank(map.nickname) ?? username,
      handle: nonBlank(map.handle),
      imageUrl: nonBlank(map.imageUrl),
      bio: nonBlank(map.bio),
    };
  }
  if (trimmed.startsWith(CONTACT_CARD_TAG)) {
    const map = parseKvLines(trimmed.slice(CONTACT_CARD_TAG.length));
    const name = nonBlank(map.name);
    if (!name) return PLAIN;
    return { kind: 'contact', name, phone: nonBlank(map.phone) };
  }
  if (trimmed.startsWith(SECRET_SHORTCUT_CARD_TAG)) {
    const map = parseKvLines(trimmed.slice(SECRET_SHORTCUT_CARD_TAG.length));
    // Step 5 (2026-08-03) · `room=` 필드 · 제거 · 구버전 · 카드 · 는 · parse · 시 · 무시.
    // 정보 · 손실 · 없음 · 탭 핸들러 · 가 · 봉투 · 발신자 · 를 · peer · 로 사용.
    void map.room;
    return {
      kind: 'secret_shortcut',
      label: nonBlank(map.label) ?? SECRET_SHORTCUT_DEFAULT_LABEL,
    };
  }
  return PLAIN;
}

export interface FriendCardInput {
  username: string;
  nickname?: string | null;
  handle?: string | null;
  imageUrl?: string | null;
  bio?: string | null;
}

/**
 * 친구 요약(`GET /friends` 한 행) → 친구 카드 본문. 채팅의 Share Friend 가 쓰는 **유일한** 길.
 *
 * ⚠️ 핸들 자리에 `username` 을 넣지 마라(2026-09-29 버그). username 은 서버가 만든 난수 계정
 * 아이디라, 공유된 카드의 이름 아래에 `@uxe99po2s1p6x` 같은 엉뚱한 핸들이 찍혔다. 호출부 여섯
 * 곳이 같은 실수를 복사하고 있어서 여기로 모았다. 핸들이 없는 옛 계정만 빌더가 username 으로
 * 떨어진다(`buildFriendCardBody`). username · handle · nickname 은 서로 다른 값이다.
 */
export function buildFriendCardBodyFromSummary(friend: {
  username: string;
  nickname?: string | null;
  handle?: string | null;
  profile_image_url?: string | null;
  bio?: string | null;
}): string {
  // ⚠️ 친구 목록 요약에는 서버가 아직 bio 를 안 담는다(`friendSummarySchema` 주석) — 그동안은
  // 카드에 상태메시지 줄이 안 생긴다. 서버가 담아 주면 그날부터 저절로 실린다.
  return buildFriendCardBody({
    username: friend.username,
    nickname: friend.nickname,
    handle: friend.handle,
    imageUrl: friend.profile_image_url,
    bio: friend.bio,
  });
}

/** Build a `[[BINU_FRIEND]]` card body (matches the Kotlin `sendFriendCard`). */
export function buildFriendCardBody(friend: FriendCardInput): string {
  const nickname = nonBlank(friend.nickname ?? undefined) ?? friend.username;
  const handle = nonBlank(friend.handle ?? undefined) ?? friend.username;
  const lines = [
    FRIEND_CARD_TAG,
    `username=${friend.username}`,
    `nickname=${nickname}`,
    `handle=${handle}`,
  ];
  const imageUrl = nonBlank(friend.imageUrl ?? undefined);
  if (imageUrl) lines.push(`imageUrl=${imageUrl}`);
  // 본문은 한 줄에 key=value 하나라 줄바꿈이 섞이면 다음 줄이 잘려 나간다 — 공백으로 편다.
  const bio = nonBlank(friend.bio?.replace(/\s*\n\s*/g, ' ') ?? undefined);
  if (bio) lines.push(`bio=${bio}`);
  return lines.join('\n') + '\n';
}

/** Build a `[[BINU_CONTACT]]` card body (matches the Kotlin `sendContactCard`). */
export function buildContactCardBody(name: string, phone?: string | null): string {
  const safeName = nonBlank(name) ?? '이름 없음';
  const lines = [CONTACT_CARD_TAG, `name=${safeName}`];
  const safePhone = nonBlank(phone ?? undefined);
  if (safePhone) lines.push(`phone=${safePhone}`);
  return lines.join('\n') + '\n';
}

export interface SecretShortcutCardInput {
  /** 버블/폴백 문구. */
  label?: string | null;
}

/**
 * Build a `[[BINU_SECRET_CHAT]]` shortcut card body.
 *
 * Step 5 (2026-08-03) · P2-CD · **roomId 필드 제거**. 비밀 1:1 · 서버 방 개념 폐기 ·
 * 카드가 · 담는 · 정보는 · label · 뿐. 탭 시 · 앱은 · 봉투 · 발신자 (즉 · 카드 보낸
 * 사람) · 를 · peer · 로 삼아 · 그대로 · 대화 진입 · K_author · 는 · 즉시 · 획득.
 *
 * 원 · `room=` 줄 (구버전 카드) · 은 · parse · 시 · 무시 (하위 호환).
 */
export function buildSecretShortcutCardBody(input: SecretShortcutCardInput = {}): string {
  const lines = [
    SECRET_SHORTCUT_CARD_TAG,
    `label=${nonBlank(input.label ?? undefined) ?? SECRET_SHORTCUT_DEFAULT_LABEL}`,
  ];
  return lines.join('\n') + '\n';
}
