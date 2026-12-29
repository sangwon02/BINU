/**
 * Prekey 서버 API 계약 · PROTOCOL_SPEC § 13.1.
 *
 * 이 파일은 **타입 · 변환 헬퍼만** 정의. 실제 HTTP client 는 슬라이스 5+ 에서 별도.
 *
 * Wire form (JSON over HTTPS):
 *   - 모든 바이너리 필드 · base64 문자열
 *   - 필드명 · snake_case 아님 · TS interface 는 camelCase (직렬화 시 서버 계약대로 매핑)
 *
 * Server 계약 (§ 13.1):
 *   POST /prekeys/upload      → { signed_prekey, one_time_prekeys }
 *   GET  /prekeys/{user_id}   → { identity_pub, signed_prekey, one_time_prekey? }
 *   POST /prekeys/replenish   → { one_time_prekeys }
 *   GET  /prekeys/inventory   → { one_time_count, signed_prekey_age_days }
 */

import type { OneTimePrekey, PrekeyInventory, SignedPrekey } from './prekeys';

// ─── Wire types (POST /prekeys/upload) ───────────────────────────
export interface PrekeyUploadRequest {
  identityPub: string; // base64 · 32B Ed25519
  signedPrekey: {
    id: number;
    publicKey: string; // base64 · 32B X25519
    signature: string; // base64 · 64B Ed25519 sig
    timestamp: number; // ms since epoch
  };
  oneTimePrekeys: Array<{
    id: number;
    publicKey: string; // base64 · 32B X25519
  }>;
}

export interface PrekeyUploadResponse {
  ok: true;
  /** 서버가 · 업로드 후 총 재고 (배포 이력 반영) */
  oneTimePrekeyCount: number;
}

// ─── Wire types (GET /prekeys/:user_id) ──────────────────────────
export interface PrekeyBundleResponse {
  userId: string;
  identityPub: string; // base64 · 32B Ed25519
  signedPrekey: {
    id: number;
    publicKey: string; // base64
    signature: string; // base64
    timestamp: number;
  };
  /** null · 서버 재고 소진 · X3DH DH4 생략 · 첫 세션 강도 살짝 저하 (§ 4.4) */
  oneTimePrekey: {
    id: number;
    publicKey: string; // base64
  } | null;
}

// ─── Wire types (POST /prekeys/replenish) ────────────────────────
export interface PrekeyReplenishRequest {
  oneTimePrekeys: Array<{
    id: number;
    publicKey: string; // base64
  }>;
}
export type PrekeyReplenishResponse = PrekeyUploadResponse;

// ─── Wire types (GET /prekeys/inventory) ─────────────────────────
export interface PrekeyInventoryResponse {
  oneTimeCount: number;
  /**
   * `null` = **서버에 내 signed prekey 가 없다**. 0 (=오늘 올림) 과 절대 섞으면
   * 안 된다 — 이 둘을 합치면 "서버에 키가 없다" 는 유일한 신호가 "방금 올린
   * 새 키" 라는 가장 안심되는 값으로 뒤집힌다 (2026-08-16 실측 사고).
   *
   * 서버는 identity_pub 이 바뀌면 SPK/OPK 를 cascade wipe 하고
   * (`normal_e2ee/identity.py:67-76`) 클라가 다시 올려주기를 기다린다. 그
   * 재업로드가 한 번 유실되면 상대가 내 prekey 번들을 404 로 받게 되어 나에게
   * 새 세션을 열 수 없다 — 화면에는 아무 표시도 없이 "그룹에서 내 메시지만
   * 안 간다" 로만 나타난다.
   */
  signedPrekeyAgeDays: number | null;
}

// ─── Encode / decode helpers ─────────────────────────────────────

/** Uint8Array → base64 · Node (Buffer) · RN (btoa) 공용 fallback */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] as number);
  }
  // eslint-disable-next-line no-undef
  return btoa(binary);
}

/** base64 → Uint8Array · 잘못된 문자열은 throw */
export function base64ToBytes(b64: string): Uint8Array {
  if (typeof b64 !== 'string') {
    throw new Error(`base64ToBytes: expected string, got ${typeof b64}`);
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  // eslint-disable-next-line no-undef
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

// ─── Builders (Uint8Array → wire) ────────────────────────────────

/**
 * Upload request 빌더 · caller 의 identity_pub · inventory 로부터.
 *
 * @param identityPub  32B Ed25519 · caller 소유
 * @param inventory    signed prekey + one-time prekey 재고
 */
export function buildPrekeyUploadRequest(
  identityPub: Uint8Array,
  inventory: PrekeyInventory,
): PrekeyUploadRequest {
  return {
    identityPub: bytesToBase64(identityPub),
    signedPrekey: {
      id: inventory.currentSignedPrekey.id,
      publicKey: bytesToBase64(inventory.currentSignedPrekey.publicKey),
      signature: bytesToBase64(inventory.currentSignedPrekey.signature),
      timestamp: inventory.currentSignedPrekey.timestamp,
    },
    oneTimePrekeys: inventory.oneTimePrekeys.map((otp) => ({
      id: otp.id,
      publicKey: bytesToBase64(otp.publicKey),
    })),
  };
}

/**
 * Replenish request 빌더 · 100개 배치 재업로드 시.
 */
export function buildPrekeyReplenishRequest(batch: OneTimePrekey[]): PrekeyReplenishRequest {
  return {
    oneTimePrekeys: batch.map((otp) => ({
      id: otp.id,
      publicKey: bytesToBase64(otp.publicKey),
    })),
  };
}

// ─── Parsers (wire → Uint8Array bundle) ──────────────────────────

/**
 * X3DH `PreKeyBundle` 로 소비 가능한 형태.
 *
 * `@/crypto/normal/x3dh` 의 `PreKeyBundle` 과 shape 호환:
 *   { userId, identityPub, signedPrekeyPub, signedPrekeySignature,
 *     signedPrekeyTimestamp, oneTimePrekeyPub, oneTimePrekeyId }
 */
export interface DecodedPrekeyBundle {
  userId: string;
  identityPub: Uint8Array; // 32B Ed25519
  signedPrekeyId: number;
  signedPrekeyPub: Uint8Array; // 32B X25519
  signedPrekeySignature: Uint8Array; // 64B Ed25519 sig
  signedPrekeyTimestamp: number;
  oneTimePrekeyPub: Uint8Array | null; // 32B X25519 · null = 재고 소진
  oneTimePrekeyId: number | null;
}

const KEY_LEN = 32;
const SIG_LEN = 64;

/**
 * 서버 응답 → 내부 bundle · X3DH 가 소비.
 * 형태 · 크기 · 재고 소진 정합성 검증 (fail-closed).
 */
export function parsePrekeyBundleResponse(resp: PrekeyBundleResponse): DecodedPrekeyBundle {
  const identityPub = base64ToBytes(resp.identityPub);
  if (identityPub.length !== KEY_LEN) {
    throw new Error(
      `parsePrekeyBundleResponse: identityPub must be ${KEY_LEN}B, got ${identityPub.length}`,
    );
  }
  const signedPrekeyPub = base64ToBytes(resp.signedPrekey.publicKey);
  if (signedPrekeyPub.length !== KEY_LEN) {
    throw new Error(
      `parsePrekeyBundleResponse: signedPrekey.publicKey must be ${KEY_LEN}B, got ${signedPrekeyPub.length}`,
    );
  }
  const signedPrekeySignature = base64ToBytes(resp.signedPrekey.signature);
  if (signedPrekeySignature.length !== SIG_LEN) {
    throw new Error(
      `parsePrekeyBundleResponse: signedPrekey.signature must be ${SIG_LEN}B, got ${signedPrekeySignature.length}`,
    );
  }

  let oneTimePrekeyPub: Uint8Array | null = null;
  let oneTimePrekeyId: number | null = null;
  if (resp.oneTimePrekey !== null) {
    oneTimePrekeyPub = base64ToBytes(resp.oneTimePrekey.publicKey);
    if (oneTimePrekeyPub.length !== KEY_LEN) {
      throw new Error(
        `parsePrekeyBundleResponse: oneTimePrekey.publicKey must be ${KEY_LEN}B, got ${oneTimePrekeyPub.length}`,
      );
    }
    oneTimePrekeyId = resp.oneTimePrekey.id;
  }

  return {
    userId: resp.userId,
    identityPub,
    signedPrekeyId: resp.signedPrekey.id,
    signedPrekeyPub,
    signedPrekeySignature,
    signedPrekeyTimestamp: resp.signedPrekey.timestamp,
    oneTimePrekeyPub,
    oneTimePrekeyId,
  };
}

/**
 * SignedPrekey 내부 레코드 · wire form 으로 encode (upload payload 조각).
 */
export function encodeSignedPrekey(record: SignedPrekey): PrekeyUploadRequest['signedPrekey'] {
  return {
    id: record.id,
    publicKey: bytesToBase64(record.publicKey),
    signature: bytesToBase64(record.signature),
    timestamp: record.timestamp,
  };
}

/**
 * OneTimePrekey 내부 레코드 · wire form 으로 encode (upload payload 조각).
 */
export function encodeOneTimePrekey(
  record: OneTimePrekey,
): PrekeyUploadRequest['oneTimePrekeys'][number] {
  return {
    id: record.id,
    publicKey: bytesToBase64(record.publicKey),
  };
}
