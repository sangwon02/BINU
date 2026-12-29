/**
 * 그룹 마스터 키 + Owner Ed25519 priv · SecureStore · P2-B Step 2 · 2026-08-03.
 *
 * ## 무엇을 · 저장하나
 *
 *   1. `group.master_key.<gid>` — 32B AES-256 · 그룹 blob 봉인 키. 그룹 owner 는
 *      · 생성 시 · 만들어서 · 자신 · SecureStore 에 · 저장 · 각 · 멤버에게 ·
 *      X3DH 1:1 로 · 개별 봉인 배포. 멤버 폰은 · 배포 봉투 · 열어 · 이 store 에
 *      · 저장.
 *   2. `group.owner_priv.<gid>` — 32B Ed25519 priv (@noble raw seed · @noble
 *      은 · priv 를 · 32B seed 로 · 취급 · legacy nacl 64B secret 은 · 사용 · 하
 *      지 · 않는다). Owner 폰 · 전용 · 다른 멤버 폰에는 · 절대 · 저장 · 안 함.
 *      Owner 만이 · state update signature 를 · 만들 수 있다.
 *
 * ## 정책
 *
 *   - keychainAccessible: AFTER_FIRST_UNLOCK · 다른 SecureStore 항목과 · 동일.
 *   - base64 인코딩으로 · 저장 (bytes → SecureStore string).
 *   - group_id 는 서버 스키마 `^(g|sg)_[0-9a-f]{8,62}$` · 앱은 · 형식 검증 · 안
 *     · 하고 · 그대로 · SecureStore key 로 · 사용 (호출자 · 신뢰).
 *   - deleteGroupKeys 는 · 방 폭파 · 방 나가기 시 · 호출 · master key 와 · owner
 *     · priv 를 · 모두 · 지운다.
 *
 * ## Zeroize
 *
 * SecureStore 에서 · load 한 · Uint8Array 는 · 호출자가 · 사용 후 · `.fill(0)`
 * 로 · zeroize 해야 · 한다 (다른 · store 들과 · 동일 · 규율).
 */

import * as SecureStore from 'expo-secure-store';

import { bytesToBase64, base64ToBytes } from '@/crypto/normal/prekeys';

import { GROUP_MASTER_KEY_LEN } from './group-state-crypto';
import { ED25519_KEY_LEN } from '@/crypto/normal/primitives';

const MASTER_KEY_PREFIX = 'group.master_key.';
const OWNER_PRIV_PREFIX = 'group.owner_priv.';

/**
 * 이 기기에 키를 저장한 그룹 id 목록.
 *
 * SecureStore 는 키를 열거할 수 없어서, 계정 전환 정리가 지울 그룹을 찾을 방법이 없었다.
 * 그래서 같은 폰에서 다른 계정으로 로그인해도 이전 계정의 그룹 마스터키와 **방장 서명키**가
 * 남았고, 새 계정이 그 그룹의 멤버라면 이전 계정의 키로 그룹을 폭파할 수 있었다
 * (`canBlastGroup` 은 서명키가 있으면 true). 저장할 때 여기에 기록해 두고
 * `deleteAllGroupKeys` 가 이 목록을 돈다.
 */
const KEY_INDEX_KEY = 'group.key-index';

/** 인덱스 읽고-고치고-쓰기를 직렬화한다 — 동시에 저장되는 그룹끼리 서로를 덮지 않게. */
let indexChain: Promise<unknown> = Promise.resolve();

async function readKeyIndex(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(KEY_INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
  } catch {
    return [];
  }
}

function updateKeyIndex(change: (ids: Set<string>) => void): Promise<void> {
  const next = indexChain.then(async () => {
    const ids = new Set(await readKeyIndex());
    change(ids);
    if (ids.size === 0) await SecureStore.deleteItemAsync(KEY_INDEX_KEY);
    else await SecureStore.setItemAsync(KEY_INDEX_KEY, JSON.stringify([...ids]));
  });
  indexChain = next.catch(() => undefined);
  return next;
}

/**
 * 키를 저장하기 **전에** 인덱스에 올린다 — 그 사이 앱이 죽으면 키 없는 id 가 남을 뿐이라
 * 무해하다. 반대 순서면 정리가 찾지 못하는 키가 남는다. 인덱스 실패가 키 저장을 막지는
 * 않는다(그룹 기능이 먼저다).
 */
async function indexGroupKey(groupId: string): Promise<void> {
  await updateKeyIndex((ids) => ids.add(groupId)).catch(() => undefined);
}

function _masterKeyKey(groupId: string): string {
  _assertGroupId(groupId);
  return `${MASTER_KEY_PREFIX}${groupId}`;
}

function _ownerPrivKey(groupId: string): string {
  _assertGroupId(groupId);
  return `${OWNER_PRIV_PREFIX}${groupId}`;
}

function _assertGroupId(groupId: string): void {
  // SecureStore · Android · KEY_MAX ≈ 200 · 실용 · 상한. 그룹 id 는 최대 64자.
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new Error('group id must be non-empty string');
  }
  if (groupId.length > 128) {
    throw new Error(`group id too long: ${groupId.length}`);
  }
}

// ---------------------------------------------------------------------------
// master key
// ---------------------------------------------------------------------------

/**
 * 그룹 마스터 키 조회. 없으면 null (멤버가 아니거나 · 아직 · X3DH 배포 · 미수신).
 * 반환 · Uint8Array 는 · 호출자가 · 사용 후 · zeroize.
 */
export async function getGroupMasterKey(groupId: string): Promise<Uint8Array | null> {
  const b64 = await SecureStore.getItemAsync(_masterKeyKey(groupId));
  if (b64 === null) return null;
  try {
    const bytes = base64ToBytes(b64);
    if (bytes.length !== GROUP_MASTER_KEY_LEN) {
      // 손상 · 방어적으로 삭제 · null 반환 (다음 배포 대기).
      await SecureStore.deleteItemAsync(_masterKeyKey(groupId));
      return null;
    }
    return bytes;
  } catch {
    await SecureStore.deleteItemAsync(_masterKeyKey(groupId));
    return null;
  }
}

/**
 * 그룹 마스터 키 저장. 이미 · 있으면 · 덮어씀 (rotate/rekey · 시).
 */
export async function saveGroupMasterKey(groupId: string, key: Uint8Array): Promise<void> {
  if (key.length !== GROUP_MASTER_KEY_LEN) {
    throw new Error(`group master key must be ${GROUP_MASTER_KEY_LEN}B, got ${key.length}`);
  }
  const storageKey = _masterKeyKey(groupId);
  await indexGroupKey(groupId);
  await SecureStore.setItemAsync(storageKey, bytesToBase64(key), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

// ---------------------------------------------------------------------------
// owner Ed25519 priv (owner 폰 전용)
// ---------------------------------------------------------------------------

/**
 * Owner Ed25519 priv 조회. 방장 아닌 폰은 · 항상 · null. 반환 값은 · 사용 후 ·
 * `.fill(0)` 로 · zeroize.
 */
export async function getGroupOwnerPriv(groupId: string): Promise<Uint8Array | null> {
  const b64 = await SecureStore.getItemAsync(_ownerPrivKey(groupId));
  if (b64 === null) return null;
  try {
    const bytes = base64ToBytes(b64);
    if (bytes.length !== ED25519_KEY_LEN) {
      await SecureStore.deleteItemAsync(_ownerPrivKey(groupId));
      return null;
    }
    return bytes;
  } catch {
    await SecureStore.deleteItemAsync(_ownerPrivKey(groupId));
    return null;
  }
}

/**
 * Owner Ed25519 priv 저장. 방장이 · 그룹 생성 시 · 한 번만 · 호출. 방장 이양 시
 * · 새 방장이 · 자기 · 폰에서 · 새 keypair 를 · 저장하고 · rotate 프로토콜로 ·
 * 서버 pinned pub 을 · 업데이트 (P2-B 후속).
 */
export async function saveGroupOwnerPriv(groupId: string, priv: Uint8Array): Promise<void> {
  if (priv.length !== ED25519_KEY_LEN) {
    throw new Error(`owner priv must be ${ED25519_KEY_LEN}B, got ${priv.length}`);
  }
  const storageKey = _ownerPrivKey(groupId);
  await indexGroupKey(groupId);
  await SecureStore.setItemAsync(storageKey, bytesToBase64(priv), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

// ---------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------

/**
 * 그룹 관련 · 모든 · SecureStore 엔트리 삭제. 방 폭파 · 나가기 · signOut cleanup
 * 시 · 호출. master key 와 · owner priv 를 · 모두 · 지우므로 · 이후 · 해당 그룹
 * · blob 은 · 열지 못한다.
 */
export async function deleteGroupMasterKey(groupId: string): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(_masterKeyKey(groupId)),
    SecureStore.deleteItemAsync(_ownerPrivKey(groupId)),
  ]);
  await updateKeyIndex((ids) => ids.delete(groupId)).catch(() => undefined);
}

/**
 * 인덱스에 그룹 id 를 올리기만 한다 — 키는 건드리지 않는다.
 *
 * 인덱스는 이 기능 이후 저장분부터 쌓이므로, 그 전에 저장된 키는 인덱스에 없다. 로그아웃
 * 정리가 그때 알고 있는 그룹(서버 대화 목록 · 로컬 그룹 요약)을 여기 기록해 두면, 다음에
 * 다른 계정이 로그인할 때 `deleteAllGroupKeys` 가 찾아 지울 수 있다.
 */
export async function rememberGroupKeyIds(groupIds: Iterable<string>): Promise<void> {
  const ids = [...groupIds].filter((id) => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) return;
  await updateKeyIndex((index) => {
    for (const id of ids) index.add(id);
  });
}

/**
 * 계정 전환 wipe — 이 기기의 **모든** 그룹 마스터키와 방장 서명키를 지운다.
 *
 * 같은 계정이 다시 로그인할 때는 부르지 않는다(방장이 자기 그룹을 계속 관리해야 한다).
 * 인덱스(`KEY_INDEX_KEY`)에 있는 그룹과 호출부가 넘긴 그룹을 합쳐서 지운다.
 */
/** 로그아웃 정리가 적어 둔 그룹 id 들 (계정 전환 정리가 다른 그룹별 기록을 지울 때 쓴다). */
export async function rememberedGroupKeyIds(): Promise<string[]> {
  return readKeyIndex().catch(() => [] as string[]);
}

export async function deleteAllGroupKeys(knownGroupIds: Iterable<string> = []): Promise<void> {
  const ids = new Set<string>();
  for (const id of knownGroupIds) if (typeof id === 'string' && id.length > 0) ids.add(id);
  for (const id of await readKeyIndex().catch(() => [] as string[])) ids.add(id);
  for (const id of ids) {
    try {
      await deleteGroupMasterKey(id);
    } catch {
      // 한 그룹의 실패(형식이 틀린 id 등)가 나머지 그룹의 삭제를 막지 않게 한다.
    }
  }
  await updateKeyIndex((index) => index.clear());
}
