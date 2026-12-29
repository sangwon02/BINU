/**
 * 비밀 1:1 · **방장별 방 id** · 결정적 파생 (순수 로직 · React/IO 없음).
 *
 * ## 왜 필요한가
 *
 * 지금 비밀 1:1 의 대화 id 슬롯은 **상대 username** 이다(peer 축). 그래서 상대
 * 한 명당 방이 딱 하나뿐이고, "내가 시작한 방"과 "상대가 시작한 방"을 나눌 수가
 * 없다. 방장은 표시만이 아니라 실제 권한 차이가 있어(폭파는 방장만 —
 * {@link resolveDestructiveAction}) 축이 하나로 뭉개지면 권한도 뭉개진다.
 *
 * 그래서 축을 **(방장, 상대) 쌍**으로 바꾼다:
 *
 * ```
 * roomId = "sd_" + hex(sha256("binu/secret-direct/v1|" + owner + "|" + peer))
 * ```
 *
 * ## 왜 해시인가 (랜덤 id 가 아니라)
 *
 * 1. **결정적** — 같은 (방장, 상대) 쌍은 언제나 같은 id 다. "없으면 만든다" 가
 *    저절로 멱등이 된다. 양쪽이 동시에 방을 열어도 같은 id 에 수렴하므로 중복
 *    방이 생기지 않는다.
 * 2. **방장을 별도로 동기화할 필요가 없다** — 이게 이 형식을 고른 핵심 이유다.
 *    수신 측에서 가능한 후보는 `H(self, peer)` 와 `H(peer, self)` 둘뿐이라,
 *    **방 id 만 보고 방장이 누구인지 도출**할 수 있다
 *    ({@link resolveSecretDirectOwner}). "이 방의 방장은 나/너다" 를 알리는
 *    별도 배선(서버 필드·핸드셰이크·재동기화)이 통째로 불필요해진다.
 *
 * ## 접두 `sd_`
 *
 * 그룹은 `g_`/`sg_` + hex64 이고 앱·서버 20여 곳이 그 접두로 축을 판정한다
 * (`isGroupRoomId`, `startsWith('sg_')`, 서버 `^(?:g|sg)_[0-9a-f]{64}$`).
 * `sd_` 는 그중 어디에도 걸리지 않는다 — `startsWith('g_')`/`startsWith('sg_')`
 * 모두 false 이고 서버 regex 도 매치하지 않는다. 즉 이 id 를 도입해도 기존
 * 그룹 판정은 한 글자도 바뀌지 않는다.
 *
 * 길이는 3 + 64 = **67자**로 그룹 id(`sg_` + hex64)와 같고, 서버
 * `ROOM_ID_MAX_LENGTH = 80` (`server/binu_server/db/session.py`) 안에 든다.
 *
 * ## username 정규화
 *
 * 사용자 동일성 판단은 앱 전체가 {@link sameUsername} 을 지나가고, 그건
 * **대소문자를 무시**한다(서버가 username 표기 케이스를 보존해 돌려준다는 보장이
 * 없어서다). 해시 입력을 정규화하지 않으면 `Alice` 와 `alice` 가 서로 다른 방을
 * 갖게 되는데, 정작 권한 판정은 둘을 같은 사람으로 본다 — 축이 어긋난다.
 * 그래서 해시 입력도 같은 규율로 소문자화한다.
 *
 * 앞뒤 공백은 추가로 제거한다. 공백은 사용자 동일성에 아무 의미가 없는데, 방 id
 * 는 한번 만들어지면 영구적이라 오타성 공백 하나가 방을 영원히 갈라놓는다.
 */

import { sha256 } from '@/crypto/normal/primitives';

/** 비밀 1:1 방 id 접두. 그룹(`g_`/`sg_`)과 겹치지 않는다. */
export const SECRET_DIRECT_ROOM_ID_PREFIX = 'sd_';

/**
 * 해시 도메인 분리 문자열. 다른 용도의 sha256 과 입력이 우연히 겹치지 않게 하고,
 * 형식이 바뀌면 `v1` 을 올려 옛 id 와 충돌 없이 갈아탈 수 있게 한다.
 */
export const SECRET_DIRECT_ROOM_ID_DOMAIN = 'binu/secret-direct/v1';

/** `sd_` (3) + sha256 hex (64) = 67자. 서버 ROOM_ID_MAX_LENGTH(80) 이내. */
export const SECRET_DIRECT_ROOM_ID_LENGTH = 67;

const SECRET_DIRECT_ROOM_ID_PATTERN = /^sd_[0-9a-f]{64}$/;

/** 방장이 누구인가. `resolveSecretDirectOwner` 의 반환 축. */
export const SECRET_DIRECT_OWNER = {
  /** 내가 방장 — 이 방은 내가 시작했다. */
  self: 'self',
  /** 상대가 방장 — 이 방은 상대가 시작했다. */
  peer: 'peer',
} as const;
export type SecretDirectOwner = (typeof SECRET_DIRECT_OWNER)[keyof typeof SECRET_DIRECT_OWNER];

/** 해시 입력 정규화. 파일 상단 "username 정규화" 참조. */
function normalizeUserId(userId: string | null | undefined): string {
  return typeof userId === 'string' ? userId.trim().toLowerCase() : '';
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * (방장, 상대) → 방 id 메모 캐시.
 *
 * ## 왜 캐시가 안전한가
 *
 * `secretDirectRoomId` 는 **순수 · 결정적** 함수다 — 같은 (방장, 상대) 쌍은 언제나
 * 같은 id 이고 시간·상태·환경에 전혀 의존하지 않는다. 그래서 캐시가 정답을 바꿀
 * 여지가 없고, 비워도(아래 상한 초과) 다음 호출이 같은 값을 다시 만든다.
 *
 * ## 왜 캐시가 필요한가
 *
 * 이 값은 **읽기 경로에서 반복 호출된다.** 특히 방장 도출
 * ({@link resolveSecretDirectOwner})은 호출 한 번에 후보 두 개를 해시하므로,
 * 목록 N 행이면 한 번의 재계산에 2N 회다. 앱이 도는 Hermes 는 JIT 이 없어
 * 순수 JS SHA-256 이 V8 대비 두 자릿수 배 느리고(측정: V8 에서 1회 ≈ 8µs),
 * 같은 쌍을 몇 번이고 다시 해시할 이유가 전혀 없다.
 *
 * ## 상한
 *
 * 방 id 는 (나, 상대) 쌍마다 두 개뿐이라 실사용 상한이 친구 수 × 2 로 낮다.
 * 그래도 무한히 자라지 않도록 상한을 두고, 넘으면 통째로 비운다 — LRU 를 둘
 * 만큼 값이 크지도 않고, 비워도 정확성에 영향이 없다(위 "왜 안전한가").
 */
const ROOM_ID_CACHE_LIMIT = 512;
const roomIdCache = new Map<string, string>();

/**
 * 테스트 전용 — 캐시 비우기. 캐시 유무가 결과를 바꾸지 않으므로 프로덕션 코드에서
 * 부를 이유는 없다 (`__resetSecretModuleProvider` 와 같은 규율).
 */
export function __resetSecretDirectRoomIdCache(): void {
  roomIdCache.clear();
}

/**
 * (방장, 상대) 쌍에서 비밀 1:1 방 id 를 파생한다. 결정적 — 같은 쌍은 항상 같은 id.
 *
 * 순서가 의미를 갖는다: `secretDirectRoomId(a, b)` 와 `secretDirectRoomId(b, a)`
 * 는 **다른 방**이다(= 방장이 다른 두 개의 방).
 *
 * @throws {Error} 정규화 후 빈 문자열인 경우. 빈 id 로 방을 파생하면 서로 다른
 *   사람이 같은 방에 수렴해버리므로 조용히 넘기지 않는다.
 */
export function secretDirectRoomId(ownerUserId: string, peerUserId: string): string {
  const owner = normalizeUserId(ownerUserId);
  const peer = normalizeUserId(peerUserId);
  if (owner.length === 0 || peer.length === 0) {
    throw new Error('secretDirectRoomId: ownerUserId/peerUserId must be non-empty');
  }
  // 캐시 키는 **정규화 후** 값이라 `Alice`/`alice `/`alice` 가 한 항목을 공유한다.
  // 구분자는 username 에 나올 수 없는 NUL — `a|b` 와 `a` + `|b` 가 섞이지 않는다.
  const cacheKey = `${owner}\u0000${peer}`;
  const cached = roomIdCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const input = new TextEncoder().encode(`${SECRET_DIRECT_ROOM_ID_DOMAIN}|${owner}|${peer}`);
  const roomId = `${SECRET_DIRECT_ROOM_ID_PREFIX}${toHex(sha256(input))}`;
  if (roomIdCache.size >= ROOM_ID_CACHE_LIMIT) roomIdCache.clear();
  roomIdCache.set(cacheKey, roomId);
  return roomId;
}

/** 이 id 가 비밀 1:1 방 id 형식인가 (`sd_` + hex64 · 67자). */
export function isSecretDirectRoomId(id: string | null | undefined): boolean {
  return typeof id === 'string' && SECRET_DIRECT_ROOM_ID_PATTERN.test(id);
}

/**
 * 방 id 만 보고 **방장이 누구인지** 도출한다.
 *
 * 후보는 둘뿐이다 — 내가 방장인 방 `H(self, peer)`, 상대가 방장인 방
 * `H(peer, self)`. 둘 중 맞는 쪽을 돌려준다.
 *
 * 어느 후보와도 안 맞으면 **null** — 다른 상대의 방이거나, 형식이 다르거나,
 * self/peer 를 아직 모르는 경우다. "모르면 침묵" 규율({@link secretOwnerRole}
 * 과 동일): 방장을 잘못 단정해 폭파 버튼을 잘못 그리는 것보다 아무것도 안 그리는
 * 쪽이 낫다.
 *
 * self 와 peer 가 같은 사람이면(나에게 보내는 방) 두 후보가 같은 값이라 구분이
 * 불가능하다 — 그때는 내가 방장이므로 `self` 를 돌려준다.
 */
export function resolveSecretDirectOwner(
  roomId: string | null | undefined,
  selfUserId: string | null | undefined,
  peerUserId: string | null | undefined,
): SecretDirectOwner | null {
  if (!isSecretDirectRoomId(roomId)) return null;
  const self = normalizeUserId(selfUserId);
  const peer = normalizeUserId(peerUserId);
  if (self.length === 0 || peer.length === 0) return null;

  if (roomId === secretDirectRoomId(self, peer)) return SECRET_DIRECT_OWNER.self;
  if (roomId === secretDirectRoomId(peer, self)) return SECRET_DIRECT_OWNER.peer;
  return null;
}

/**
 * 방장 username 을 그대로 돌려준다 — 방 id 에서 도출한 **정본** 판정.
 *
 * 목록의 👑 배지와 폭파 권한이 같은 값을 봐야 두 기기 표시가 갈리지 않는다.
 * 도출이 안 되면 null (형식 불일치 · self/peer 미상) — "모르면 침묵" 규율.
 */
export function secretDirectOwnerUserId(
  roomId: string | null | undefined,
  selfUserId: string | null | undefined,
  peerUserId: string | null | undefined,
): string | null {
  const role = resolveSecretDirectOwner(roomId, selfUserId, peerUserId);
  if (role === null) return null;
  return role === SECRET_DIRECT_OWNER.self ? (selfUserId as string) : (peerUserId as string);
}

/**
 * 어떤 사건(신호·카드)이 가리키는 방의 id 를 도출한다.
 *
 * 1:1 이라 참여자는 `{self, other}` 둘뿐이고 방장은 그중 하나다. 방장이 정해지면
 * "방장의 상대" 도 자동으로 정해지므로 방 id 가 하나로 확정된다 — 그래서 방 id 를
 * 프레임에 실어 나를 필요가 없다 (2단계 파일 상단 "왜 해시인가" 2번).
 *
 * 어느 인자든 비어 있으면 null.
 */
export function secretDirectRoomIdForOwner(
  ownerUserId: string | null | undefined,
  selfUserId: string | null | undefined,
  otherUserId: string | null | undefined,
): string | null {
  const owner = normalizeUserId(ownerUserId);
  const self = normalizeUserId(selfUserId);
  const other = normalizeUserId(otherUserId);
  if (owner.length === 0 || self.length === 0 || other.length === 0) return null;
  // 방장이 나면 상대는 other · 방장이 상대면 상대는 나.
  const ownerPeer = owner === self ? other : self;
  return secretDirectRoomId(owner, ownerPeer);
}

/**
 * 나와 이 상대 사이에 존재할 수 있는 **두 방** — 내가 방장인 방, 상대가 방장인 방.
 *
 * 상대 단위 사건(자석 뗌 · 재부착)이 왔을 때 어느 방을 다시 읽어야 하는지 계산하는
 * 데 쓴다. 방 id 가 결정적이라 저장된 목록을 뒤질 필요 없이 곧바로 나온다.
 */
export function secretDirectRoomIdsFor(
  selfUserId: string | null | undefined,
  peerUserId: string | null | undefined,
): string[] {
  const self = normalizeUserId(selfUserId);
  const peer = normalizeUserId(peerUserId);
  if (self.length === 0 || peer.length === 0) return [];
  return [secretDirectRoomId(self, peer), secretDirectRoomId(peer, self)];
}
