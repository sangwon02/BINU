import type { FollowResultState } from '@/api/schemas/friends';
import { MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';
import { FRIEND_RELATION, type FriendRelation } from '@/features/friends/friend-relation';

/**
 * 주변 친구 찾기 — 순수 규칙(화면 · 네이티브와 무관).
 *
 * - 잡힌 사람은 마지막으로 들린 지 `NEARBY_PEER_TTL_MS` 가 지나면 레이더에서 내린다(화면을 닫았거나
 *   멀어졌다).
 * - 사람마다 마스티콘 · 자리를 **username 으로 정해** 준다 — 신호가 다시 들릴 때마다 모양 · 자리가
 *   바뀌면 정신없다. 토스의 "주변 사람" 처럼 무작위로 보이지만 같은 사람은 늘 같다.
 */

/**
 * 레이더 위 사람의 상태. 2026-10-29 부터 한쪽 추가 · 차단도 가른다 — 이름 아래 붙는 말은 아이디
 * 검색 결과의 관계 칩 · 프로필 버튼과 같은 말이다(요청됨 · 추가됨 · 친구 · 차단됨).
 */
export const NEARBY_PEER_STATE = {
  /** 누를 수 있다 — 추가 · 요청 · 맞추가 · 받은 요청 수락. */
  idle: 'idle',
  /** 누른 뒤 서버 답을 기다리는 중. */
  sending: 'sending',
  /** 승인 대기 요청을 보냈다(비공개 계정 · `follow_state` 가 없는 옛 서버의 요청) — "요청됨". */
  sent: 'sent',
  /** 공개 계정을 이미 추가했다(한쪽 추가) — 더 할 게 없다. "추가됨". */
  added: 'added',
  /**
   * 서로 추가한 친구 — 누르면 친구 요청 대신 그 사람 프로필로 간다. 2026-10-30 부터 친구도 레이더에
   * 세운다(예전에는 숨겨서, 친구끼리 열면 "찾고 있어요" 만 떠 고장처럼 보였다). 방금 수락 · 맞추가로
   * 친구가 된 사람도 이 모습이다.
   */
  friend: 'friend',
  /** 내가 차단한 사람 — 누를 수 없다(프로필 화면 · 아이디 검색처럼 "차단됨" 으로 보여 준다). */
  blocked: 'blocked',
} as const;
export type NearbyPeerState = (typeof NEARBY_PEER_STATE)[keyof typeof NEARBY_PEER_STATE];

/** 레이더에 그릴 주변 사람 하나. */
export interface NearbyRadarPeer {
  username: string;
  name: string;
  masticon: MasticonId;
  /** 바깥 링 띠의 자리(0~7) — `assignSlots`. */
  slot: number;
  state: NearbyPeerState;
  /**
   * 누르면 상대 승인을 기다리는 요청이 되나(`followNeedsApproval`) — 읽기 도구 문구 · "보내는 중"
   * 문구만 가른다. 모르면(옛 서버 · 조회 전) null 이고 예전 문구("친구 요청")를 쓴다.
   */
  needsApproval?: boolean | null;
}

/**
 * 관계 → 레이더 위 모습 (2026-10-29 한쪽 추가). `null` 이면 세우지 않는다 — 나 자신. 관계의
 * 우선순위(나 > 차단 > 친구 > 받은 요청 > 보낸 요청 > 추가함 > 나를 추가함)는
 * `resolveFriendRelation` 이 이미 가렸다.
 *
 *   - 친구(서로 추가) — "친구", 누르면 프로필(2026-10-30 · 예전에는 세우지 않았다).
 *   - 받은 요청(`incoming`) · 나를 추가함(`follower`) · 없음 — 누를 수 있다(수락 · 맞추가 · 추가).
 *   - 보낸 요청(`requested`, 비공개 계정 승인 대기) — "요청됨".
 *   - 추가함(`following`, 공개 계정) — "추가됨". 다시 누를 일이 없다.
 *   - 차단(`blocked`) — "차단됨", 누를 수 없다.
 *   - 모름(목록을 아직 못 받음) — 예전처럼 누를 수 있다. 누르면 서버가 판정한다.
 *
 * 옛 서버는 `following` · `follower` · `blocked` 가 나오지 않아 예전 그대로다(요청됨 · 누를 수 있음).
 */
export function nearbyStateForRelation(relation: FriendRelation): NearbyPeerState | null {
  switch (relation) {
    case FRIEND_RELATION.self:
      return null;
    case FRIEND_RELATION.friend:
      return NEARBY_PEER_STATE.friend;
    case FRIEND_RELATION.requested:
      return NEARBY_PEER_STATE.sent;
    case FRIEND_RELATION.following:
      return NEARBY_PEER_STATE.added;
    case FRIEND_RELATION.blocked:
      return NEARBY_PEER_STATE.blocked;
    default:
      return NEARBY_PEER_STATE.idle;
  }
}

/**
 * 추가(`POST /friends/requests`) 결과 → 누른 사람의 모습. 공개 계정은 바로 "추가됨", 비공개 계정은
 * "요청됨", 상대가 나를 이미 추가해 뒀으면 "친구". 옛 서버(결과 상태 없음)는 예전처럼 "요청됨".
 */
export function nearbyStateAfterFollow(state: FollowResultState | undefined): NearbyPeerState {
  switch (state) {
    case 'following':
      return NEARBY_PEER_STATE.added;
    case 'friend':
      return NEARBY_PEER_STATE.friend;
    default:
      return NEARBY_PEER_STATE.sent;
  }
}

/**
 * 그릴 모습 — 목록이 무언가를 말하면(요청됨 · 추가됨 · 차단됨) 목록이 정본이다. 목록이 아직 "누를
 * 수 있음" 인 동안만 이 화면에서 누른 결과(보내는 중 · 방금 추가됨 …)를 보여 준다 — 서버 목록이
 * 따라오기 전까지의 다리다. 목록이 한 번 따라오면 `useNearbyFind` 가 누른 결과를 지운다 — 그 뒤
 * 목록이 다시 "누를 수 있음" 이면 상대가 되돌린 것이라 다시 누를 수 있어야 한다.
 */
export function nearbyDisplayState(
  fromRelation: NearbyPeerState,
  pressed: NearbyPeerState | undefined,
): NearbyPeerState {
  if (fromRelation !== NEARBY_PEER_STATE.idle) return fromRelation;
  return pressed ?? fromRelation;
}

/** 신호에 실을 수 있는 username 길이(바이트) — 네이티브 `NearbyProtocol.MAX_NAME_BYTES`(안드로이드). */
export const NEARBY_NAME_MAX = 24;
/**
 * 아이폰이 광고 Local Name 에 잘리지 않고 싣는 길이(바이트) — 네이티브
 * `NearbyProtocol.maxAdvertisedNameBytes`. 128비트 서비스 UUID 가 자리를 먹어 약 8바이트뿐이다.
 */
export const NEARBY_IOS_NAME_MAX = 8;

const NAME = /^[A-Za-z0-9_.-]+$/;
/** 서버 임시 코드 — `~` + 헷갈리는 글자(0 · 1 · i · l · o)를 뺀 소문자 · 숫자 7자(server `nearby_codes.py`). */
const CODE = /^~[2-9a-hjkmnp-z]{7}$/;

/** 들은 이름이 서버 임시 코드인가(아니면 username). */
export function isNearbyCode(name: string): boolean {
  return CODE.test(name);
}

/**
 * 이 이름을 신호에 실을 수 있나 — 못 실으면 듣기만 한다(남에게는 안 보인다). 아이폰은 8바이트까지만
 * 잘리지 않는다(그래서 아이폰은 username 대신 임시 코드를 알린다 · `use-nearby-peers`).
 */
export function canBroadcastName(name: string, platform: 'ios' | 'android' = 'android'): boolean {
  if (isNearbyCode(name)) return true;
  const max = platform === 'ios' ? NEARBY_IOS_NAME_MAX : NEARBY_NAME_MAX;
  return name.length > 0 && name.length <= max && NAME.test(name);
}

/** 들은 이름으로 받아 줄 수 있나 — username(24바이트까지) 또는 임시 코드. */
export function isHeardName(name: string): boolean {
  return canBroadcastName(name, 'android');
}

/** 같은 사람 신호를 이보다 자주 받으면 시각을 고치지 않는다 — 광고 패킷마다 화면을 다시 그리지 않게. */
export const NEARBY_SIGHTING_REFRESH_MS = 1_000;

/** 이만큼 안 들리면 내린다(ms). 균형 모드 광고 간격(약 250ms)의 수십 배라 잠깐 끊겨도 버틴다. */
export const NEARBY_PEER_TTL_MS = 12_000;

/** 레이더에 한 번에 띄우는 사람 수 — 바깥 링 띠의 자리 수. */
export const NEARBY_SLOTS = 8;

export interface NearbySighting {
  username: string;
  /** 마지막으로 들린 때(ms). */
  seenAt: number;
  /** 처음 들린 때 — 자리 배정 순서. */
  firstSeenAt: number;
}

/**
 * 들린 신호 하나를 반영한다. 같은 이름이면 시각만 갱신. `username` 자리에는 임시 코드도 온다(풀기는
 * `use-nearby-peers` 가 한다). 바뀐 게 없으면 — 이상한 이름 · {@link NEARBY_SIGHTING_REFRESH_MS} 안에
 * 또 들림 — 같은 배열을 돌려준다(광고 패킷마다 리렌더하지 않게).
 */
export function noteSighting(
  list: readonly NearbySighting[],
  username: string,
  now: number,
): readonly NearbySighting[] {
  if (!isHeardName(username)) return list;
  const found = list.find((s) => s.username === username);
  if (found) {
    if (now - found.seenAt < NEARBY_SIGHTING_REFRESH_MS) return list;
    return list.map((s) => (s === found ? { ...s, seenAt: now } : s));
  }
  return [...list, { username, seenAt: now, firstSeenAt: now }];
}

/** 오래 안 들린 사람을 내린다. 바뀐 게 없으면 같은 배열(리렌더 방지). */
export function pruneSightings(
  list: readonly NearbySighting[],
  now: number,
): readonly NearbySighting[] {
  const kept = list.filter((s) => now - s.seenAt <= NEARBY_PEER_TTL_MS);
  return kept.length === list.length ? list : kept;
}

/** FNV-1a — username 에서 늘 같은 수를 뽑는다(암호용 아님 · 모양 · 자리 고르기용). */
function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** 이 사람의 마스티콘 — 9종 중 하나. */
export function masticonFor(username: string): MasticonId {
  return MASTICON_IDS[hashOf(username) % MASTICON_IDS.length] ?? 'lime';
}

/**
 * 자리 배정 — 처음 들린 순서대로, username 이 고른 자리에 앉히고 차 있으면 다음 빈자리로.
 * 자리가 다 차면 늦게 온 사람은 안 보인다(null). 반환 순서는 입력 순서.
 */
export function assignSlots(usernames: readonly string[]): (number | null)[] {
  const taken = new Set<number>();
  return usernames.map((u) => {
    if (taken.size >= NEARBY_SLOTS) return null;
    let slot = hashOf(`slot:${u}`) % NEARBY_SLOTS;
    while (taken.has(slot)) slot = (slot + 1) % NEARBY_SLOTS;
    taken.add(slot);
    return slot;
  });
}

/**
 * 자리의 위치(레이더 가운데 기준 pt). 자리 0 이 오른쪽 위에서 시작해 시계 방향으로 돈다 —
 * 정확히 위 · 아래는 피한다(이름표가 다른 자리와 겹치지 않게 반 칸 돌려 둔다).
 */
export function slotPosition(slot: number, radius: number): { x: number; y: number } {
  const angle = ((slot + 0.5) / NEARBY_SLOTS) * 2 * Math.PI - Math.PI / 2;
  return { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) };
}

/** 이름을 짧게 — 레이더 이름표는 한 줄. */
export function shortName(name: string, max = 8): string {
  const chars = Array.from(name.trim());
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}
