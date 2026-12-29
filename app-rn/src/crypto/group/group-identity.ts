/**
 * Group Identity · 시그널 Groups V2 정합 · Group ID 파생 (2026-08-05)
 *
 * ## 배경
 *
 * 이전 · 서버가 · `secrets.token_hex(4)` · 32-bit random · Group ID 발급.
 * 6.5만 그룹 · 충돌 50% · 재발급 로직 · 없음 · 성장 · 위험.
 *
 * 시그널 · Groups V2 · 정합 (docs/GROUP_ID_SIGNAL_PARITY.md):
 *   - 크기 · 256-bit (32B · hex 64자)
 *   - 클라이언트 · 생성 · 서버 · master key · 절대 안 봄
 *   - HKDF · 파생 · groupMasterKey · 재현 가능
 *
 * ## 파생 규약
 *
 * ```
 * groupMasterKey (32B · TRNG · CSPRNG 랜덤)
 *     ↓ HKDF-SHA256
 *   salt = 32B zero
 *   info = "BINU_GROUP_ID_v1"
 *   L    = 32
 * groupIdentifier (32B)
 * groupId = `${prefix}_${hex(groupIdentifier)}` · 66-67자
 * ```
 *
 * ## 시그널 · 원본 · 스펙 · 대비 · 차이
 *
 * 시그널 · Groups V2 · 3층 파생 (secretParams · publicParams · identifier)
 * · zkgroup · Ristretto255 · anonymous credentials · 필수.
 *
 * BINU · zkgroup · 영구 스킵 결정 (자체 구현 위험) · 단순 · HKDF · 파생만.
 * 3 요소 · 정합 · **크기 (256-bit) · 생성 주체 (클라) · 파생 관계 (master key)**.
 *
 * zkgroup · 도입 · 향후 · 결정 · 시 · 파생 함수 · 교체 · 나머지 · 재사용.
 */

import { hkdfSha256, ZERO_SALT_32 } from '@/crypto/normal/primitives/hkdf';
import { randomBytes } from '@/crypto/normal/primitives/random';

/** 시그널 정합 · Group ID · master key · 32B · AES-256 등가 크기. */
export const GROUP_MASTER_KEY_LEN = 32;

/** groupIdentifier · 32B · hex 64자 · 시그널 · Groups V2 · 정합. */
export const GROUP_IDENTIFIER_LEN = 32;

/** HKDF · info · 도메인 분리 · Group ID · 파생 전용 · "-v1" 스키마 버전. */
const GROUP_ID_HKDF_INFO = 'BINU_GROUP_ID_v1';

/**
 * 그룹 종류 · prefix.
 *
 *   - `g`  · 정상 그룹
 *   - `sg` · 비밀 그룹 (정상 그룹 위에 · K_author 재봉인 층 · 얹음)
 */
export type GroupIdPrefix = 'g' | 'sg' | 'sg_e';

export interface GroupIdentity {
  /** 32B · master key · 클라 · SecureStore 저장 · 서버 · 절대 안 봄. */
  masterKey: Uint8Array;
  /** `${prefix}_${hex(identifier)}` · 66-67자. 서버 등록. */
  groupId: string;
}

/**
 * `masterKey` 로부터 · Group ID · 파생. Deterministic · 같은 master key · 항상 · 같은 ID.
 *
 * 서버 · 재현 · 불가 (master key · 서버 · 없음) · 다른 참여자 · master key · 배포
 * · 받으면 · 같은 파생 · 검증 · 가능.
 */
/**
 * 이 대화 id 가 **그룹**인가 (= 서버에 방이 있는가).
 *
 * P2-CD 이후 1:1 은 서버 방이 없어 `conversationId` 슬롯이 상대 username 이다.
 * 그룹만 `g_`/`sg_` + hex64 형태를 갖는다 — 즉 **id 접두가 축의 정본**이다.
 * 서버가 내려주는 `type` 은 비밀 그룹도 'group' 이라 못 믿는다 (2026-08-06 실기기).
 *
 * 방 축 전용 서버 자원(정책 등)을 부르기 전에 이걸로 거른다. 안 거르면 1:1 에서
 * 403/410 이 끝없이 재시도되며 진단 로그를 덮는다.
 */
export function isGroupConversationId(conversationId: string): boolean {
  return conversationId.startsWith('g_') || conversationId.startsWith('sg_');
}

/**
 * 이 대화 id 가 **비밀 그룹**인가 (P2-E).
 *
 * 비밀 그룹은 그룹이긴 한데 **서버에 참여자 명부가 없다** — 방 상태가 봉인 blob
 * 안에만 있고 서버는 누가 멤버인지 모른다. 그래서 `RoomMember` 를 근거로 삼는
 * 방 축 서버 자원(정책 등)은 정상 그룹에서는 되고 비밀 그룹에서는 403 이다.
 *
 * `isGroupConversationId` 로만 거르면 비밀 그룹이 그 그물을 통과해 방을 열
 * 때마다 403 을 부른다 (2026-08-06 실기기 · 서버 로그 반복).
 */
export function isSecretGroupId(conversationId: string): boolean {
  return conversationId.startsWith('sg_');
}

/** 방 비밀번호 + 5분 키를 쓰는 새 비밀 그룹. 기존 `sg_<hex>` 방은 K_author 방식 그대로다. */
export function isEpochGroupId(conversationId: string): boolean {
  return conversationId.startsWith('sg_e_');
}

/** 기존 K_author · GKEK 방식의 비밀 그룹. */
export function isKAuthorGroupId(conversationId: string): boolean {
  return isSecretGroupId(conversationId) && !isEpochGroupId(conversationId);
}

export function deriveGroupId(masterKey: Uint8Array, prefix: GroupIdPrefix): string {
  if (masterKey.length !== GROUP_MASTER_KEY_LEN) {
    throw new Error(
      `deriveGroupId: masterKey must be ${GROUP_MASTER_KEY_LEN}B, got ${masterKey.length}`,
    );
  }
  const identifier = hkdfSha256(masterKey, ZERO_SALT_32, GROUP_ID_HKDF_INFO, GROUP_IDENTIFIER_LEN);
  return `${prefix}_${toHex(identifier)}`;
}

/**
 * 새 그룹 · master key · CSPRNG · 생성 + Group ID · 파생.
 *
 * @param prefix 'g' (정상) 또는 'sg' (비밀).
 * @returns { masterKey (32B · SecureStore 저장), groupId (서버 등록) }
 */
export function generateGroupIdentity(prefix: GroupIdPrefix): GroupIdentity {
  const masterKey = randomBytes(GROUP_MASTER_KEY_LEN);
  const groupId = deriveGroupId(masterKey, prefix);
  return { masterKey, groupId };
}

/** Uint8Array → hex 문자열 (소문자). */
function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}
