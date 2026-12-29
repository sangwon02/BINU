/**
 * 그룹 마스터 키 배포 · X3DH 1:1 fanout · P2-B Step 2 · 2026-08-03.
 *
 * ## 무엇을 · 왜
 *
 * 봉인 GroupState blob 은 · 그룹 마스터 키 (32B) 로 · 봉인된다. 이 키를 · 각
 * 멤버 · 폰이 · 안전하게 · 가져야 · blob 을 · 열 수 있다. 배포 방식:
 *
 *   1. Owner 폰이 · `generateGroupMasterKey()` 로 · 키를 만든다.
 *   2. 각 · 초기 · 멤버에게 · X3DH 1:1 세션으로 · 이 키를 · 개별 봉인.
 *   3. `POST /groups/{gid}/master_key_dist` 에 · 봉투 배열을 · fanout.
 *   4. 서버는 · MessageQueue 에 · opaque · 저장 · 온라인 recipient 에게 · WS
 *      push · 오프라인은 · 다음 · 부팅 · pull.
 *   5. 수신 폰은 · X3DH 를 · 완주해 · plaintext master key 를 · 얻고 ·
 *      `saveGroupMasterKey(gid, key)` 로 · SecureStore 에 · 저장.
 *
 * ## Payload 스키마
 *
 * plaintext (X3DH 봉투 안 · 실린 · 실제 · 바이트):
 *   ```
 *   version: 1  (1 byte)
 *   gid_len: 1 byte
 *   gid: gid_len bytes (utf8, 최대 128)
 *   master_key: 32 bytes
 *   ```
 *
 * ## 관계
 *
 * SKDM (`sender_key_dist`) 와 · 대칭 · 구조 · 봉투는 · X3DH 1:1 로 · 개별 봉인 ·
 * fanout · 서버는 · opaque · relay. payload 만 · 다르다 (SKDM 은 Sender Chain
 * seed · 이 파일은 · master key).
 */

import { apiClient } from '@/api/client';
import { base64ToBytes, bytesToBase64 } from '@/crypto/normal/prekeys';

import { GROUP_MASTER_KEY_LEN } from './group-state-crypto';

/**
 * 봉투 payload 바이트열 만들기 · Owner 폰. 결과는 · X3DH 1:1 봉투 · plaintext
 * 로 · 사용.
 */
export function encodeGroupMasterKeyPayload(groupId: string, masterKey: Uint8Array): Uint8Array {
  if (masterKey.length !== GROUP_MASTER_KEY_LEN) {
    throw new Error(`master key must be ${GROUP_MASTER_KEY_LEN}B, got ${masterKey.length}`);
  }
  const gidBytes = new TextEncoder().encode(groupId);
  if (gidBytes.length === 0 || gidBytes.length > 255) {
    throw new Error(`group id byte length out of range: ${gidBytes.length}`);
  }
  const out = new Uint8Array(1 + 1 + gidBytes.length + GROUP_MASTER_KEY_LEN);
  out[0] = 1; // version
  out[1] = gidBytes.length;
  out.set(gidBytes, 2);
  out.set(masterKey, 2 + gidBytes.length);
  return out;
}

export interface DecodedGroupMasterKeyPayload {
  groupId: string;
  masterKey: Uint8Array;
}

/**
 * 수신 폰 · X3DH 봉투 · 열린 plaintext 를 · 파싱. malformed · null.
 *
 * 반환 · masterKey 는 · SecureStore 저장 · 후 · 호출자가 · `.fill(0)` 로 ·
 * zeroize 해야 · 한다.
 */
export function decodeGroupMasterKeyPayload(
  bytes: Uint8Array,
): DecodedGroupMasterKeyPayload | null {
  if (bytes.length < 2) return null;
  if (bytes[0] !== 1) return null;
  const gidLen = bytes[1] as number;
  if (gidLen === 0 || bytes.length !== 2 + gidLen + GROUP_MASTER_KEY_LEN) return null;
  const groupId = new TextDecoder().decode(bytes.subarray(2, 2 + gidLen));
  const masterKey = new Uint8Array(bytes.subarray(2 + gidLen, 2 + gidLen + GROUP_MASTER_KEY_LEN));
  return { groupId, masterKey };
}

// ---------------------------------------------------------------------------
// server API
// ---------------------------------------------------------------------------

export interface MasterKeyDistEnvelope {
  recipientId: string;
  /** X3DH · Sealed Sender · OuterEnvelope · wire · bytes (봉투 안 · plaintext = payload). */
  envelope: Uint8Array;
}

/**
 * `POST /groups/{gid}/master_key_dist` — 봉투 fanout. 서버 응답 · delivered 배열.
 * 이 client 는 · 봉투 자체를 · 만들지 않는다 — X3DH · lifecycle 층
 * (`normal-group-lifecycle-client.sealSenderKeyDistributionFor` 와 · 동일한
 * · 계약) 에서 · 사전 봉인 후 · 배열로 · 넘긴다.
 */
export async function postMasterKeyDist(
  groupId: string,
  envelopes: MasterKeyDistEnvelope[],
): Promise<{ delivered: string[] }> {
  if (envelopes.length === 0) return { delivered: [] };
  const body = {
    envelopes: envelopes.map((e) => ({
      recipient_id: e.recipientId,
      envelope_base64: bytesToBase64(e.envelope),
    })),
  };
  const resp = await apiClient.request<{ status: string; delivered: string[] }>(
    `/groups/${encodeURIComponent(groupId)}/master_key_dist`,
    { method: 'POST', body },
  );
  return { delivered: resp.delivered };
}

/**
 * WS 수신 · MessageQueue drain 시 · 봉투 · base64 를 · Uint8Array 로 · 변환.
 * (여기가 · 있어야 · 상위 · dispatcher 가 · 이 · 모듈의 · payload 파서를 · 부를 수 있음.)
 */
export function decodeMasterKeyEnvelopeBase64(b64: string): Uint8Array {
  return base64ToBytes(b64);
}
