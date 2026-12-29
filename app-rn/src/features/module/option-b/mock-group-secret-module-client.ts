/**
 * mock 모듈의 **비밀 그룹 연산** (GKEK · 그룹 K_author).
 *
 * ## 왜 필요한가
 *
 * 비밀 그룹은 에뮬레이터에서 **아예 쓸 수 없었다.** `group-secret-module-provider` 의
 * `NOT_IMPLEMENTED_STUB` 이 모든 호출에 `not_connected` 를 던지고, 부트스트랩은
 * `instance instanceof RealSecretModuleClient` 일 때만 그룹 클라이언트를 바인딩했다.
 * 그래서 에뮬에서 비밀 그룹 메시지를 보내면 내 그룹 K_author 를 못 만들어
 * `SecretGroupInsertError(kauthor_missing_self)` 로 전송이 실패했다(2026-08-16 실측).
 *
 * ## 범위 — 에뮬끼리가 목표, 다만 **wire 는 정본을 그대로 따랐다**
 *
 * 요구는 "에뮬끼리 되면 된다" 였지만, 형식을 임의로 정할 이유가 없어 펌웨어
 * (`firmware_optb/src/group_kauthor.c`)의 계약을 그대로 구현했다:
 *
 *   - GKEK wrap  · `[eph_x25519_pub(32)][nonce(12)][ct(32)][tag(16)]` = 92B
 *     세션키 = `HKDF-SHA256(ECDH, salt=zero32, info="P2E_GKEK_WRAP_v1")` · AAD 없음
 *   - K_author wrap · `[nonce(12)][ct(32)][tag(16)]` = 60B · AAD 없음
 *   - X25519 개인키 = `clamp(SHA-512(ed25519_seed)[0..32])` (RFC 8032 유도와 동일)
 *
 * 그래서 **실기기 ↔ 에뮬 혼합 그룹도 원리상 맞물린다.** 다만 실제로 검증한 것은
 * mock ↔ mock 뿐이다(테스트 참고) — 혼합은 실기기 2대가 생기면 확인할 일로 남긴다.
 *
 * ## 키 보존
 *
 * K_seal · 1:1 K_author · 모듈 신원키와 같은 규율로 **SecureStore 에 보존**한다.
 * 앱을 껐다 켤 때마다 GKEK 가 바뀌면 상대가 보낸 wrap 을 못 풀고, 내 지난 메시지의
 * 재봉인 키도 사라진다 — 1:1 에서 이미 겪은 실패 모드다.
 *
 * ## X25519 축
 *
 * 초대하는 쪽은 상대의 **모듈 Ed25519 신원 pub** 을 `ed25519.utils.toMontgomery` 로
 * 변환해 그 X25519 pub 앞으로 GKEK 를 봉인한다(`use-group-kauthor-hydration.ts:170`).
 * 받는 쪽은 그 wrap 을 풀어야 하므로, **같은 신원키에서 X25519 개인키를 유도**해야
 * 한다 — Ed25519 는 `clamp(SHA-512(seed)[0..32])` 가 곧 X25519 스칼라다.
 */

import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import * as SecureStore from 'expo-secure-store';

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 as sha256Fn } from '@noble/hashes/sha2.js';

import { randomBytes } from '@/crypto/normal/primitives/random';
import { sha512 } from '@/crypto/normal/primitives/hash';

import type { GroupId, GroupSecretModuleClient } from './group-kauthor-session-store';
import { SecretModuleRequestError } from './types';
import type { SecretKey32 } from './types';

/** GKEK wrap = `[eph_x25519_pub(32)][nonce(12)][ct(32)+tag(16)]`. 실기기 계약과 동일. */
const GKEK_WRAP_LEN = 32 + 12 + 32 + 16;
/** K_author wrap = `[nonce(12)][ct(32)][tag(16)]`. 실기기 계약과 동일. */
const KAUTHOR_WRAP_LEN = 12 + 32 + 16;

const NONCE_LEN = 12;

export interface MockGroupModuleOptions {
  /** 키 네임스페이스. 1:1 mock 과 같은 규율 — 계정별로 분리한다. */
  selfUserId: string;
  /**
   * 모듈 Ed25519 **시드**(32B) 조회. 1:1 mock 이 이미 들고 있는 그 값이다.
   * GKEK wrap 을 푸는 X25519 개인키가 여기서 유도된다.
   */
  identitySeed: () => Promise<SecretKey32>;
}

function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Ed25519 시드 → X25519 개인 스칼라.
 *
 * RFC 8032 의 키 유도와 같다: `SHA-512(seed)` 앞 32B 를 clamp 한 값이 스칼라이고,
 * 그 스칼라의 X25519 공개키가 `toMontgomery(ed25519_pub)` 와 일치한다. 그래서
 * 초대하는 쪽이 내 Ed25519 pub 을 변환해 봉인한 wrap 을 내가 풀 수 있다.
 */
function x25519PrivFromEdSeed(seed: SecretKey32): Uint8Array {
  const h = sha512(seed).slice(0, 32);
  h[0] = (h[0] as number) & 248;
  h[31] = ((h[31] as number) & 127) | 64;
  return h;
}

/**
 * GKEK wrap 세션키 — **펌웨어와 바이트 단위로 같은 유도**를 쓴다.
 *
 * `HKDF-SHA256(secret=ECDH, salt=zero32, info="P2E_GKEK_WRAP_v1")` · 32B
 * (`firmware_optb/src/group_kauthor.c` 의 `HKDF_INFO_GKEK_WRAP`).
 *
 * 처음엔 mock 전용으로 아무 유도나 써도 된다고 봤지만(에뮬끼리만 목표), 정본을
 * 그대로 쓰는 쪽이 **공짜로 실기기 호환**을 준다. info 는 정확히 16바이트이고
 * 1B 만 어긋나도 복호가 깨진다 — 1:1 K_author 에서 HKDF info 가 1B 어긋나 실기기↔에뮬이
 * 양방향으로 깨진 적이 있어(`kauthor-wire-format` 상단 주석) 여기서도 상수를 박아 둔다.
 */
const HKDF_INFO_GKEK_WRAP = new TextEncoder().encode('P2E_GKEK_WRAP_v1');
const HKDF_SALT_ZERO32 = new Uint8Array(32);

function deriveWrapKey(shared: Uint8Array): SecretKey32 {
  return hkdf(sha256Fn, shared, HKDF_SALT_ZERO32, HKDF_INFO_GKEK_WRAP, 32);
}

/**
 * mock 그룹 모듈. 1:1 mock 과 **같은 인스턴스 수명**을 갖도록 부트스트랩에서 함께
 * 만들어 바인딩한다.
 */
export function createMockGroupSecretModuleClient(
  options: MockGroupModuleOptions,
): GroupSecretModuleClient {
  const gkekKey = (gid: string) => `binu.optionb.mock.gkek.${options.selfUserId}.${gid}`;
  const kauthorKey = (gid: string) => `binu.optionb.mock.gkauthor.${options.selfUserId}.${gid}`;

  /** RAM 캐시 — SecureStore 왕복을 줄인다. 값은 항상 저장본과 같다. */
  const gkeks = new Map<string, SecretKey32>();
  const kauthors = new Map<string, SecretKey32>();

  async function loadOrNull(
    cache: Map<string, SecretKey32>,
    key: string,
    gid: string,
  ): Promise<SecretKey32 | null> {
    const hit = cache.get(gid);
    if (hit !== undefined) return hit;
    const saved = await SecureStore.getItemAsync(key);
    if (typeof saved !== 'string' || saved.length !== 64) return null;
    const bytes = fromHex(saved);
    cache.set(gid, bytes);
    return bytes;
  }

  /**
   * 없으면 만든다. **저장이 실패하면 던진다** — 보존되지 않는 키로 방을 열면 다음
   * 실행에서 그 방의 지난 메시지를 통째로 못 읽는다(1:1 K_seal 과 같은 판단).
   */
  async function ensure(
    cache: Map<string, SecretKey32>,
    key: string,
    gid: string,
  ): Promise<SecretKey32> {
    const existing = await loadOrNull(cache, key, gid);
    if (existing !== null) return existing;
    const fresh = randomBytes(32);
    await SecureStore.setItemAsync(key, toHex(fresh));
    cache.set(gid, fresh);
    return fresh;
  }

  async function forget(cache: Map<string, SecretKey32>, key: string, gid: string): Promise<void> {
    cache.delete(gid);
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {
      // 없던 키를 지우는 건 무해하다 — 멱등 계약.
    }
  }

  async function requireGkek(groupId: GroupId): Promise<SecretKey32> {
    const gkek = await loadOrNull(gkeks, gkekKey(groupId), groupId);
    if (gkek === null) {
      // 실기기는 이 상황에 UNKNOWN_ROOM 을 준다 — 상위가 그걸 보고 재설치/재초대를
      // 유도하므로 같은 종류로 맞춘다.
      throw new SecretModuleRequestError('unknown_room', `mock: GKEK 없음 · group=${groupId}`);
    }
    return gkek;
  }

  return {
    async mintGkek(groupId) {
      await ensure(gkeks, gkekKey(groupId), groupId);
    },

    async destroyGkek(groupId) {
      await forget(gkeks, gkekKey(groupId), groupId);
    },

    async mintGroupKAuthor(groupId) {
      await ensure(kauthors, kauthorKey(groupId), groupId);
    },

    async destroyGroupKAuthor(groupId) {
      await forget(kauthors, kauthorKey(groupId), groupId);
    },

    async getMyGroupKAuthor(groupId) {
      // 실기기와 같이 **멱등**하게 — 없으면 만들어 준다. 상위 스토어가
      // UNKNOWN_ROOM 을 보고 재-mint 하는 경로가 있지만, 여기서 만들어 두면 그
      // 왕복이 없어도 첫 전송이 성공한다.
      const bytes = await ensure(kauthors, kauthorKey(groupId), groupId);
      return { groupId, authorId: options.selfUserId, bytes: bytes.slice() };
    },

    async sealGroupKAuthorUnderGkek(groupId) {
      const gkek = await requireGkek(groupId);
      const kauthor = await ensure(kauthors, kauthorKey(groupId), groupId);
      // nonce 는 **매 호출 새로** 만든다 — GKEK 는 장기 키라 nonce 재사용이 곧 파국이다.
      const nonce = randomBytes(NONCE_LEN);
      const ct = gcm(gkek, nonce).encrypt(kauthor);
      const out = new Uint8Array(KAUTHOR_WRAP_LEN);
      out.set(nonce, 0);
      out.set(ct, NONCE_LEN);
      return out;
    },

    async unwrapGroupKAuthorUnderGkek(groupId, wrap) {
      if (wrap.length !== KAUTHOR_WRAP_LEN) {
        throw new SecretModuleRequestError(
          'malformed',
          `mock unwrapGroupKAuthorUnderGkek: expected ${KAUTHOR_WRAP_LEN}B, got ${wrap.length}`,
        );
      }
      const gkek = await requireGkek(groupId);
      let bytes: Uint8Array;
      try {
        bytes = gcm(gkek, wrap.slice(0, NONCE_LEN)).decrypt(wrap.slice(NONCE_LEN));
      } catch {
        // 태그 실패 = 다른 GKEK 로 봉인된 것. 실기기의 AUTH_FAIL 과 같은 자리다.
        throw new SecretModuleRequestError('auth_fail', 'mock: K_author wrap 복호 실패');
      }
      // authorId 는 상위 스토어가 normalize 로 채운다(실기기와 동일).
      return { groupId, authorId: '', bytes };
    },

    async wrapGkekForPeer(groupId, peerPubKey) {
      if (peerPubKey.length !== 32) {
        throw new SecretModuleRequestError(
          'malformed',
          `mock wrapGkekForPeer: peer_x25519_pub must be 32B, got ${peerPubKey.length}`,
        );
      }
      const gkek = await requireGkek(groupId);
      const ephPriv = x25519.utils.randomSecretKey();
      const ephPub = x25519.getPublicKey(ephPriv);
      const wrapKey = deriveWrapKey(x25519.getSharedSecret(ephPriv, peerPubKey));
      const nonce = randomBytes(NONCE_LEN);
      const ct = gcm(wrapKey, nonce).encrypt(gkek);
      const out = new Uint8Array(GKEK_WRAP_LEN);
      out.set(ephPub, 0);
      out.set(nonce, 32);
      out.set(ct, 32 + NONCE_LEN);
      return out;
    },

    async installGkek(groupId, wrappedGkek) {
      if (wrappedGkek.length !== GKEK_WRAP_LEN) {
        throw new SecretModuleRequestError(
          'malformed',
          `mock installGkek: expected ${GKEK_WRAP_LEN}B, got ${wrappedGkek.length}`,
        );
      }
      const seed = await options.identitySeed();
      const myPriv = x25519PrivFromEdSeed(seed);
      const ephPub = wrappedGkek.slice(0, 32);
      const nonce = wrappedGkek.slice(32, 32 + NONCE_LEN);
      const ct = wrappedGkek.slice(32 + NONCE_LEN);
      const wrapKey = deriveWrapKey(x25519.getSharedSecret(myPriv, ephPub));
      let gkek: Uint8Array;
      try {
        gkek = gcm(wrapKey, nonce).decrypt(ct);
      } catch {
        throw new SecretModuleRequestError('auth_fail', 'mock: GKEK wrap 복호 실패');
      }
      await SecureStore.setItemAsync(gkekKey(groupId), toHex(gkek));
      gkeks.set(groupId, gkek);
    },
  };
}
