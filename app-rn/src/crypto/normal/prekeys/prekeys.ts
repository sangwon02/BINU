/**
 * Prekey 생명주기 · PROTOCOL_SPEC § 4.
 *
 * - Signed prekey: X25519 · 48시간 회전 (Signal 규격) · 90일 hard max
 * - One-time prekey: X25519 · 100개 배치 · 재고 < 20 시 replenish
 * - Signed prekey signature: Ed25519(identity_priv) over `0x05 || signed_prekey_pub`
 *   (§ 4.3 · libsignal 관례 · X25519 pub 도메인 태그)
 *
 * `signSignedPrekey` helper 는 B1 (X3DH 에이전트) 이 canonical 로 소유.
 * `@/crypto/normal/x3dh` 에서 import 해 사용 · 도메인 태그 `0x05` 일치 보장.
 *
 * 시간 파라미터 (`now`) 는 항상 caller 가 주입 · `Date.now()` 직접 호출 금지
 * (테스트 결정성).
 */

import { x25519GenerateKeyPair, zeroize } from '@/crypto/normal/primitives';
import { signSignedPrekey } from '@/crypto/normal/x3dh';

/** 48h · signed prekey 자동 회전 (PROTOCOL_SPEC § 4.2 · Signal 실전 정책) */
export const SIGNED_PREKEY_ROTATION_MS = 48 * 60 * 60 * 1000;

/** 90일 hard max · 이 값 넘으면 throw (§ 4.1 최대 수명) */
export const SIGNED_PREKEY_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** 회원가입 · 재보충 시 · 한 배치 크기 (§ 4.1) */
export const ONE_TIME_PREKEY_BATCH_SIZE = 100;

/** 재고 < 20 시 replenish 트리거 (§ 4.2) */
export const ONE_TIME_PREKEY_REFILL_THRESHOLD = 20;

/** 하나의 signed prekey 레코드 · 서버 업로드 · 로컬 저장 공용 */
export interface SignedPrekey {
  /** monotonic · caller 소유 (store 가 관리) */
  id: number;
  /** 32B X25519 */
  publicKey: Uint8Array;
  /** 32B X25519 · Keystore 진입 전까지 JS 메모리 · 이후 SQLCipher 봉인 */
  privateKey: Uint8Array;
  /** 64B Ed25519 · identity_priv 로 서명 · msg = `0x05 || publicKey` */
  signature: Uint8Array;
  /** ms since epoch · 회전 판단 기준 */
  timestamp: number;
}

/** 하나의 one-time prekey 레코드 · 1회 pop 후 폐기 */
export interface OneTimePrekey {
  /** 서버 · 로컬 공용 · 유저별 unique */
  id: number;
  /** 32B X25519 */
  publicKey: Uint8Array;
  /** 32B X25519 · pop 시 함께 반환 · 이후 zeroize · 재사용 금지 */
  privateKey: Uint8Array;
}

/** 유저가 소유한 prekey 재고 전체 · 서버 업로드 payload 생성 근거 */
export interface PrekeyInventory {
  currentSignedPrekey: SignedPrekey;
  /** 회전 후 · 48h grace 동안 유지 (§ 4.2) · 이후 폐기 */
  previousSignedPrekey: SignedPrekey | null;
  oneTimePrekeys: OneTimePrekey[];
}

/**
 * Signed prekey 새로 생성 · 서명 · 반환.
 *
 * @param id            monotonic id · caller 가 관리 (store `getNextSignedPrekeyId` 등)
 * @param identityPriv  Ed25519 32B priv · 서명 후 caller 가 소유 · 여기서 zeroize 안 함
 * @param now           ms since epoch · 테스트 결정성 위해 주입
 */
export function generateSignedPrekey(
  id: number,
  identityPriv: Uint8Array,
  now: number,
): SignedPrekey {
  if (!Number.isInteger(id) || id < 0) {
    throw new Error(`generateSignedPrekey: id must be non-negative integer, got ${id}`);
  }
  if (!Number.isFinite(now) || now < 0) {
    throw new Error(`generateSignedPrekey: now must be non-negative finite number, got ${now}`);
  }

  const kp = x25519GenerateKeyPair();
  const signature = signSignedPrekey(identityPriv, kp.pub);

  return {
    id,
    publicKey: kp.pub,
    privateKey: kp.priv,
    signature,
    timestamp: now,
  };
}

/**
 * One-time prekey 배치 생성 · 기본 100개 (§ 4.1).
 *
 * @param startId  첫 id · 연속 배치 시 이전 배치의 마지막 id + 1
 * @param count    개수 · 회원가입 시 100 · replenish 시 100
 */
export function generateOneTimePrekeyBatch(startId: number, count: number): OneTimePrekey[] {
  if (!Number.isInteger(startId) || startId < 0) {
    throw new Error(
      `generateOneTimePrekeyBatch: startId must be non-negative integer, got ${startId}`,
    );
  }
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error(`generateOneTimePrekeyBatch: count must be positive integer, got ${count}`);
  }

  const batch: OneTimePrekey[] = [];
  for (let i = 0; i < count; i++) {
    const kp = x25519GenerateKeyPair();
    batch.push({
      id: startId + i,
      publicKey: kp.pub,
      privateKey: kp.priv,
    });
  }
  return batch;
}

/**
 * 회전 트리거 판정 · true 시 caller 가 새 signed prekey 를 생성 후 rotate.
 *
 * - `now - timestamp >= 48h` → true (§ 4.2)
 * - `now - timestamp >= 90d` → **throw** (hard max · UX 경고 · 강제 갱신)
 */
export function shouldRotateSignedPrekey(current: SignedPrekey, now: number): boolean {
  if (!Number.isFinite(now)) {
    throw new Error(`shouldRotateSignedPrekey: now must be finite, got ${now}`);
  }
  const age = now - current.timestamp;
  if (age < 0) {
    // 시계가 뒤로 감 · 회전 안 함 · 하지만 이상 상황 · 조용히 false 보다 명시적 에러
    throw new Error(
      `shouldRotateSignedPrekey: now (${now}) is earlier than timestamp (${current.timestamp})`,
    );
  }
  if (age >= SIGNED_PREKEY_MAX_AGE_MS) {
    throw new Error(
      `shouldRotateSignedPrekey: signed prekey age ${age}ms exceeds hard max ${SIGNED_PREKEY_MAX_AGE_MS}ms`,
    );
  }
  return age >= SIGNED_PREKEY_ROTATION_MS;
}

/**
 * One-time prekey 재보충 트리거 판정 · true 시 caller 가 100개 배치 생성.
 * 기준: 재고 < 20 (§ 4.2 · Signal 실전 임계).
 */
export function shouldReplenishOneTimePrekeys(remaining: number): boolean {
  if (!Number.isFinite(remaining) || remaining < 0) {
    throw new Error(
      `shouldReplenishOneTimePrekeys: remaining must be non-negative finite number, got ${remaining}`,
    );
  }
  return remaining < ONE_TIME_PREKEY_REFILL_THRESHOLD;
}

/**
 * 회전 시 이전 prekey 의 priv 를 zeroize · caller 정책.
 * 48h grace 경과 후 이 함수를 호출해 서버 · 로컬에서 폐기.
 */
export function zeroizeSignedPrekey(record: SignedPrekey): void {
  zeroize(record.privateKey);
}

/**
 * One-time prekey pop 후 · caller 가 priv 사용 완료 시 · zeroize.
 */
export function zeroizeOneTimePrekey(record: OneTimePrekey): void {
  zeroize(record.privateKey);
}
