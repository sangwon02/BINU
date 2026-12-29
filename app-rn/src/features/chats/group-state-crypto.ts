/**
 * 봉인 GroupState crypto · P2-B Step 2 · 2026-08-03.
 *
 * 서버 (`server/binu_server/api/routers/groups.py`) 는 pinned Ed25519 pub 로
 * signature 만 검증하고 blob 자체는 opaque bytes 로 저장한다. 앱만이 다음을
 * 수행할 수 있다.
 *
 *   1. Group master key (32B random · 그룹당 1개) 로 GroupState JSON 을 봉인/복호.
 *   2. Owner Ed25519 keypair 로 encrypted blob 을 서명/검증. 서명은 서버 pub 로
 *      검증되므로 owner priv 를 가진 폰만이 state 를 update 할 수 있다.
 *
 * Wire (서버 스키마 · `services/groups.py`):
 *   - pinned_owner_pub_key: 32B raw Ed25519 pub
 *   - state_signature: 64B raw Ed25519 sig (message = encrypted_state_blob 전체)
 *   - encrypted_state_blob: [nonce12 ‖ ciphertext ‖ tag16]
 *     · AES-256-GCM · key = 32B group master key
 *     · aad = "binu/group-state/v1" || pinned_owner_pub_key (32B)
 *
 * AAD 로 pinned pub 을 포함하는 이유: master key 만 · 유출된 · 다른 그룹의
 * blob 을 · 이 그룹으로 · 재사용/치환하는 · 크로스 · 컨텍스트 공격을 · 최소화.
 */

import {
  AES_GCM_NONCE_LEN,
  AES_GCM_TAG_LEN,
  ED25519_KEY_LEN,
  ED25519_SIG_LEN,
  aeadDecrypt,
  aeadEncrypt,
  ed25519GenerateKeyPair,
  ed25519Sign,
  ed25519Verify,
  randomBytes,
} from '@/crypto/normal/primitives';

/** Group master key 크기 (AES-256). */
export const GROUP_MASTER_KEY_LEN = 32;

/** encrypted_state_blob AAD 도메인 태그 (버전 1). */
const GROUP_STATE_AAD_V1 = new TextEncoder().encode('binu/group-state/v1');

/**
 * 그룹 blob 안 · JSON 스키마 (앱만 · 열어 · 소비).
 *
 * 서버 스키마 (`schemas/group.py`) 코멘트와 · 반드시 · 일치해야 한다. version 은
 * 앞으로 · 마이그레이션이 · 필요할 때 · 올린다 (지금은 1 고정).
 */
export interface GroupStatePayload {
  version: 1;
  /** 방장 (owner_id) · 봉인 blob 안에만 존재 · 서버는 알지 못한다. */
  ownerId: string;
  /** 멤버 user_id 배열 · 정렬해서 저장 (deterministic hashing 을 위해). */
  members: string[];
  /** 표시 이름 · nullable. */
  name: string | null;
  /** 설명 · nullable. */
  description: string | null;
  /** 이미지 참조 (예: `media_uploads/<id>`) · nullable. */
  imageRef: string | null;
  /**
   * epoch counter · state update 마다 1 씩 증가. rekey/이양이 아니라 · 단순
   * · 이름 변경 · 초대 등도 · 카운트. 앱은 · GET 응답의 · epoch 이 · 로컬 캐시
   * 보다 · 낮으면 · replay 로 · 취급 (봉인 blob · 그대로 · 다시 · 쓰지 · 않도록).
   */
  epoch: number;
  /** ISO8601. 앱이 · 갱신 시점 · 기록. */
  updatedAt: string;
}

/**
 * 봉인 결과. sealGroupState 가 · 반환하는 · 바이트열이 · 서버 body 의
 * · encrypted_state_blob (base64 인코딩 · 전) 이다.
 */
export interface SealedGroupState {
  encryptedBlob: Uint8Array;
}

/** 32B 그룹 마스터 키 생성. SecureStore 에만 저장 · 서버 · 절대 · 전송 금지. */
export function generateGroupMasterKey(): Uint8Array {
  return randomBytes(GROUP_MASTER_KEY_LEN);
}

/**
 * Owner Ed25519 keypair 생성. priv 는 · owner 폰 SecureStore 에만 · 저장 ·
 * pub 는 · 서버 · `pinned_owner_pub_key` 필드로 · create 시 · 한 번만 · 업로드.
 */
export function generateOwnerKeyPair(): { priv: Uint8Array; pub: Uint8Array } {
  return ed25519GenerateKeyPair();
}

/**
 * GroupStatePayload → 봉인 blob.
 *
 * AAD 규율: `"binu/group-state/v1" ‖ pinned_owner_pub_key(32B)`. 이 두 값이
 * 같아야 · unseal 이 · 성공하므로 · 블롭이 · 다른 그룹으로 · 옮겨져도 · pinned
 * pub 이 · 다르면 · 열리지 않는다 (`_buildAad` 참조).
 */
export function sealGroupState(
  state: GroupStatePayload,
  groupMasterKey: Uint8Array,
  pinnedOwnerPubKey: Uint8Array,
): SealedGroupState {
  _assertKey(groupMasterKey, 'groupMasterKey');
  _assertPub(pinnedOwnerPubKey);
  _validatePayload(state);

  const nonce = randomBytes(AES_GCM_NONCE_LEN);
  const plaintext = new TextEncoder().encode(_stableJson(state));
  const aad = _buildAad(pinnedOwnerPubKey);
  const ctAndTag = aeadEncrypt(groupMasterKey, nonce, plaintext, aad);

  const out = new Uint8Array(nonce.length + ctAndTag.length);
  out.set(nonce, 0);
  out.set(ctAndTag, nonce.length);
  return { encryptedBlob: out };
}

/**
 * 봉인 blob → GroupStatePayload. GCM tag 검증 실패 시 null (fail-closed).
 * JSON parse 실패 · schema 어긋남 · null.
 */
export function unsealGroupState(
  encryptedBlob: Uint8Array,
  groupMasterKey: Uint8Array,
  pinnedOwnerPubKey: Uint8Array,
): GroupStatePayload | null {
  _assertKey(groupMasterKey, 'groupMasterKey');
  _assertPub(pinnedOwnerPubKey);
  if (encryptedBlob.length < AES_GCM_NONCE_LEN + AES_GCM_TAG_LEN) return null;

  const nonce = encryptedBlob.subarray(0, AES_GCM_NONCE_LEN);
  const ctAndTag = encryptedBlob.subarray(AES_GCM_NONCE_LEN);
  const aad = _buildAad(pinnedOwnerPubKey);
  const pt = aeadDecrypt(groupMasterKey, nonce, ctAndTag, aad);
  if (pt === null) return null;
  try {
    const decoded = JSON.parse(new TextDecoder().decode(pt)) as unknown;
    return _parsePayload(decoded);
  } catch {
    return null;
  }
}

/**
 * 봉인 blob 에 · owner priv 로 · Ed25519 서명. 서버는 · 이 서명을 · pinned pub 로
 * · verify · 실패 시 · 400.
 */
export function signGroupState(encryptedBlob: Uint8Array, ownerPriv: Uint8Array): Uint8Array {
  _assertKey(ownerPriv, 'ownerPriv');
  return ed25519Sign(ownerPriv, encryptedBlob);
}

/**
 * 봉인 blob + signature · pinned pub 로 · verify. 서버는 · 자기 필드로 · 동일
 * verify 를 · 이미 · 수행하지만 · 클라도 · 저장 전에 · check 해서 · 서버 400 을 ·
 * 피한다 (또한 · fetch 응답 · 위/변조 · 방어).
 */
export function verifyGroupState(
  encryptedBlob: Uint8Array,
  signature: Uint8Array,
  pinnedOwnerPubKey: Uint8Array,
): boolean {
  if (signature.length !== ED25519_SIG_LEN) return false;
  if (pinnedOwnerPubKey.length !== ED25519_KEY_LEN) return false;
  return ed25519Verify(pinnedOwnerPubKey, encryptedBlob, signature);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function _assertKey(key: Uint8Array, field: string): void {
  if (key.length !== GROUP_MASTER_KEY_LEN) {
    throw new Error(`${field} must be ${GROUP_MASTER_KEY_LEN}B, got ${key.length}`);
  }
}

function _assertPub(pub: Uint8Array): void {
  if (pub.length !== ED25519_KEY_LEN) {
    throw new Error(`pinnedOwnerPubKey must be ${ED25519_KEY_LEN}B, got ${pub.length}`);
  }
}

function _buildAad(pinnedOwnerPubKey: Uint8Array): Uint8Array {
  const out = new Uint8Array(GROUP_STATE_AAD_V1.length + pinnedOwnerPubKey.length);
  out.set(GROUP_STATE_AAD_V1, 0);
  out.set(pinnedOwnerPubKey, GROUP_STATE_AAD_V1.length);
  return out;
}

/**
 * 결정적 JSON serialization. Key 를 · 정렬하고 · 안전한 · 대상 · 필드만 · 낸다.
 * Signal Group Info wire 처럼 · byte-exact reproducibility 는 · 서명 대상이
 * · 봉인 blob 자체 (nonce 포함) 이므로 · 필수는 · 아니지만 · unseal ↔ reseal
 * 사이클에서 · blob 이 · 자연스럽게 · stable 하도록.
 */
function _stableJson(state: GroupStatePayload): string {
  const ordered = {
    version: state.version,
    ownerId: state.ownerId,
    members: [...state.members].sort(),
    name: state.name,
    description: state.description,
    imageRef: state.imageRef,
    epoch: state.epoch,
    updatedAt: state.updatedAt,
  };
  return JSON.stringify(ordered);
}

function _validatePayload(state: GroupStatePayload): void {
  if (state.version !== 1) throw new Error(`GroupState.version must be 1, got ${state.version}`);
  if (typeof state.ownerId !== 'string' || state.ownerId.length === 0) {
    throw new Error('GroupState.ownerId must be non-empty string');
  }
  if (!Array.isArray(state.members)) {
    throw new Error('GroupState.members must be an array');
  }
  for (const m of state.members) {
    if (typeof m !== 'string' || m.length === 0) {
      throw new Error('GroupState.members contains non-string or empty entry');
    }
  }
  if (state.name !== null && typeof state.name !== 'string') {
    throw new Error('GroupState.name must be string or null');
  }
  if (state.description !== null && typeof state.description !== 'string') {
    throw new Error('GroupState.description must be string or null');
  }
  if (state.imageRef !== null && typeof state.imageRef !== 'string') {
    throw new Error('GroupState.imageRef must be string or null');
  }
  if (typeof state.epoch !== 'number' || !Number.isFinite(state.epoch) || state.epoch < 0) {
    throw new Error('GroupState.epoch must be non-negative finite number');
  }
  if (typeof state.updatedAt !== 'string' || state.updatedAt.length === 0) {
    throw new Error('GroupState.updatedAt must be non-empty string');
  }
}

function _parsePayload(decoded: unknown): GroupStatePayload | null {
  if (decoded === null || typeof decoded !== 'object') return null;
  const obj = decoded as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (typeof obj.ownerId !== 'string' || obj.ownerId.length === 0) return null;
  if (!Array.isArray(obj.members)) return null;
  for (const m of obj.members) {
    if (typeof m !== 'string' || m.length === 0) return null;
  }
  if (obj.name !== null && typeof obj.name !== 'string') return null;
  if (obj.description !== null && typeof obj.description !== 'string') return null;
  if (obj.imageRef !== null && typeof obj.imageRef !== 'string') return null;
  if (typeof obj.epoch !== 'number' || !Number.isFinite(obj.epoch) || obj.epoch < 0) {
    return null;
  }
  if (typeof obj.updatedAt !== 'string' || obj.updatedAt.length === 0) return null;
  return {
    version: 1,
    ownerId: obj.ownerId,
    members: obj.members as string[],
    name: obj.name as string | null,
    description: obj.description as string | null,
    imageRef: obj.imageRef as string | null,
    epoch: obj.epoch,
    updatedAt: obj.updatedAt,
  };
}
