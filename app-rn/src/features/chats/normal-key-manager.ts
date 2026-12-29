import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import * as SecureStore from 'expo-secure-store';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  deviceRegisterRequestSchema,
  deviceRegisterResponseSchema,
  devicePublicKeyResponseSchema,
} from '@/api/schemas/devices';
import { toBase64 } from '@/crypto/encoding';
import { devicePublicKeyToPoint, spkiFromUncompressedPoint } from '@/crypto/public-key-crypto';
import {
  generateRoomKey,
  isValidWrapBlob,
  unwrapRoomKey,
  wrapRoomKey,
} from '@/crypto/secret-room-key-crypto';
import { getOrCreateDeviceId } from '@/features/module/ble/module-binding';

import { useNormalKeyStore } from './normal-key-store';

/**
 * 일반채팅 E2E용 **모듈 없는 키 매니저** (always-on).
 *
 * 비밀채팅은 하드웨어 BLE 모듈(또는 __DEV__ 전용 `SoftwareModuleSession`)에서 방키를
 * unwrap 한다. 일반채팅은 모듈 없이 어디서나 열람돼야 하므로, 디바이스에 상주하는
 * 장기 P-256 enc 키쌍으로 직접 unwrap 한다 — `SoftwareModuleSession.hostUnwrapRoom`
 * (software-module-session.ts:161)과 동일한 순수 unwrap 을, 모듈 생명주기·게이팅·
 * heartbeat 없이 수행하는 최소 서비스.
 *
 * 개인키는 per-install 랜덤으로 expo-secure-store(Keychain/Keystore)에만 보관하며,
 * 비밀채팅 모듈 키(`binu.softmodule.enc.privkey.hex`)와 **별개 슬롯**을 쓴다 — 일반채팅
 * 키는 모듈 존재와 무관하게 항상 있어야 하기 때문. 서버엔 별도 `chat_enc_public_key`
 * 로 게시한다(등록 배선은 서버 필드가 생기는 Phase 8과 함께 활성 — 여기선 공개키
 * export 까지 준비).
 *
 * 위협모델(수용): forward-secrecy 없음(디바이스당 장기 키 1개), 대화당 단일 방키(D1).
 */

/** per-install SQLCipher/module 키와 구분되는 일반채팅 전용 enc 개인키 슬롯. */
const NORMAL_ENC_KEY_SLOT = 'binu.normalchat.enc.privkey.hex';

let encPrivateKey: Uint8Array | null = null;
let encPoint: Uint8Array | null = null; // 65B uncompressed SEC1

/**
 * per-install P-256 enc 키쌍을 SecureStore 에서 로드(없으면 생성·저장)하고 메모리에
 * 캐시한다. idempotent — 첫 호출만 SecureStore 를 친다. 로그인/부트스트랩에서 1회 호출.
 */
export async function ensureChatKey(): Promise<void> {
  if (encPrivateKey !== null) return;
  let hex = await SecureStore.getItemAsync(NORMAL_ENC_KEY_SLOT);
  if (hex === null) {
    hex = bytesToHex(p256.utils.randomSecretKey());
    await SecureStore.setItemAsync(NORMAL_ENC_KEY_SLOT, hex);
  }
  encPrivateKey = hexToBytes(hex);
  encPoint = p256.getPublicKey(encPrivateKey, false);
}

/** 내 일반채팅 공개키(65B uncompressed point). ensureChatKey 후에만 non-null. */
export async function getChatPublicKeyPoint(): Promise<Uint8Array | null> {
  await ensureChatKey();
  return encPoint;
}

/**
 * 서버 게시용 공개키 — SPKI DER 의 base64. 방키 wrap 수신을 위해 `chat_enc_public_key`
 * 로 `POST /devices/register` 에 실린다(Phase 8에서 배선).
 */
export async function getChatPublicKeyB64(): Promise<string | null> {
  const point = await getChatPublicKeyPoint();
  return point === null ? null : toBase64(spkiFromUncompressedPoint(point));
}

/**
 * ECIES-wrapped 방키를 내 개인키로 unwrap → 32B 평문 방키. 형식 불량·복호 실패 시
 * null(호출부는 fail-closed 로 locked 처리). `SoftwareModuleSession.hostUnwrapRoom` 미러.
 */
export async function unwrapToRoomKey(wrap: string): Promise<Uint8Array | null> {
  await ensureChatKey();
  if (!isValidWrapBlob(wrap) || encPrivateKey === null) return null;
  try {
    return unwrapRoomKey(wrap, encPrivateKey);
  } catch {
    return null;
  }
}

/**
 * 내 일반채팅 공개키를 서버에 게시(`POST /devices/register`, `chat_enc_public_key`).
 * 방키 wrap 을 받으려면 상대가 내 키를 조회할 수 있어야 하므로, 로그인/부트스트랩에서
 * 무조건 1회 호출한다. best-effort — 실패해도 앱 흐름을 막지 않는다(다음 로그인 재시도).
 *
 * NOTE: 서버가 `chat_enc_public_key` 를 저장·반환하도록 확장돼야 실효(Phase 8). 그 전엔
 * 구서버가 미지 필드를 strip 하므로 무해한 no-op.
 */
export async function registerChatKey(): Promise<void> {
  const pubB64 = await getChatPublicKeyB64();
  if (pubB64 === null) return;
  try {
    const deviceId = await getOrCreateDeviceId();
    await apiClient.request(endpoints.devicesRegister, {
      method: 'POST',
      body: deviceRegisterRequestSchema.parse({
        device_name: 'BINU 일반채팅 키',
        chat_enc_public_key: pubB64,
        device_id: deviceId,
      }),
      schema: deviceRegisterResponseSchema,
    });
  } catch (error) {
    console.warn('[normal-key] chat key registration failed:', (error as Error).message);
  }
}

/** 사용자의 일반채팅 공개키(65B point) 조회. 미등록/404 면 undefined(self-only fallback). */
export async function fetchChatPublicPoint(username: string): Promise<Uint8Array | undefined> {
  try {
    const res = await apiClient.request(endpoints.deviceKeyByUser(username), {
      schema: devicePublicKeyResponseSchema,
    });
    return res.chat_enc_public_key ? devicePublicKeyToPoint(res.chat_enc_public_key) : undefined;
  } catch {
    return undefined;
  }
}

/** 단일 공유 방키를 두 참가자 공개키로 각각 wrap 한 결과(D1: 1:1). */
export interface SharedRoomWraps {
  /** 방 생성자(me) 가 자기 키로 unwrap 하는 wrap. */
  wrappedForSender: string;
  /** 상대(recipient) 가 자기 키로 unwrap 하는 wrap. 상대 키 미공개 시 self-only. */
  wrappedForRecipient: string;
}

/**
 * 1:1 일반채팅 방키 배포용 wrap 쌍 생성. 비밀채팅의 dual-key(K_A/K_B)와 달리 **동일한
 * 단일 방키 K** 를 양쪽 공개키로 각각 ECIES wrap 한다(D1) — 양쪽이 unwrap 하면 같은 K.
 * 상대 공개키가 없으면 self-only(내 키로만 wrap)로 폴백한다. 순수 함수(테스트 대상).
 */
export function deriveSharedRoomWraps(
  roomKey: Uint8Array,
  myPoint: Uint8Array,
  peerPoint?: Uint8Array,
): SharedRoomWraps {
  const wrappedForSender = wrapRoomKey(roomKey, myPoint);
  const wrappedForRecipient = peerPoint ? wrapRoomKey(roomKey, peerPoint) : wrappedForSender;
  return { wrappedForSender, wrappedForRecipient };
}

/**
 * (방 생성자 측) 새 방키를 만들어 **내 로컬 key-store 에 넣고**, 상대에게 인밴드로
 * 보낼 wrap 을 돌려준다. 흐름: 방키 K 생성 → 상대 `chat_enc_public_key` 조회 →
 * K 를 상대 공개키로 ECIES wrap → 내 사본 K 는 store 가 소유(wipe 시 zeroize) →
 * `wrapForPeer` 반환(호출부가 `room_key` 시그널로 전송, 서버는 릴레이만·무저장).
 *
 * 상대가 아직 `chat_enc_public_key` 를 게시 안 했으면 null 반환 — 방키를 못 보내니
 * 상대가 등록한 뒤 재시도해야 한다(비밀채팅 self-only 폴백과 같은 규율). 내 사본은
 * 그래도 저장하지 않는다(상대가 못 받으면 반쪽 키라 무의미) — null 시 아무것도 안 함.
 */
export async function provisionRoomKey(
  conversationId: string,
  peerUsername: string,
): Promise<string | null> {
  const myPoint = await getChatPublicKeyPoint();
  if (myPoint === null) return null;
  const peerPoint = await fetchChatPublicPoint(peerUsername);
  if (peerPoint === undefined) return null; // 상대 chat 키 미등록 → 나중에 재프로비전
  const roomKey = generateRoomKey();
  const wrapForPeer = wrapRoomKey(roomKey, peerPoint);
  // 내 사본 K 는 store 가 소유 — 별도 zeroize 안 함(교체/로그아웃 시 store 가 처리).
  useNormalKeyStore.getState().putRoomKey(conversationId, roomKey);
  return wrapForPeer;
}

/**
 * (방 생성자 측, 재전송용) 상대에게 보낼 방키 wrap 을 만든다 — **기존 방키가 있으면
 * 재생성하지 않고 그 K 를 상대 공개키로 다시 wrap** 한다. `provisionRoomKey` 는 늘 새
 * K 를 만들지만, 이 함수는 재요청(`room_key_request`) 응답이나 재시도에서 이미 배포한
 * K 를 유지해야 할 때 쓴다 — 재생성하면 상대는 옛 K, 나는 새 K 로 갈려 서로 못 읽는다.
 *
 * 흐름: store 에 K 있으면 그 K, 없으면 새로 생성·저장 → 상대 `chat_enc_public_key`
 * 조회 → 상대용 wrap 반환. 상대가 아직 키 미등록이면 null(재시도 대기) — 이때 새 K 도
 * 저장하지 않아 "상대가 못 받는 반쪽 키" 를 남기지 않는다.
 */
export async function wrapRoomKeyForPeer(
  conversationId: string,
  peerUsername: string,
): Promise<string | null> {
  const peerPoint = await fetchChatPublicPoint(peerUsername);
  if (peerPoint === undefined) return null; // 상대 chat 키 미등록 → 나중에 재시도
  const existing = useNormalKeyStore.getState().getRoomKey(conversationId);
  if (existing !== null) return wrapRoomKey(existing, peerPoint);
  const roomKey = generateRoomKey();
  useNormalKeyStore.getState().putRoomKey(conversationId, roomKey);
  return wrapRoomKey(roomKey, peerPoint);
}

/**
 * **인밴드로 전달받은** 방키 wrap 을 수용한다: 내 개인키로 unwrap → `normal-key-store`
 * 에 주입. 서버는 이 wrap 을 저장하지 않고 릴레이만 한다(전달 즉시 삭제) — 방키는
 * `room_key` 시그널로 딱 1회 전달돼 여기서 로컬에만 남는다(사용자 지시: 서버 무저장).
 * 이미 방키가 있으면 no-op. 성공 여부 반환(false = unwrap 실패 → locked). idempotent.
 */
export async function acceptRoomKeyWrap(conversationId: string, wrap: string): Promise<boolean> {
  if (useNormalKeyStore.getState().getRoomKey(conversationId) !== null) return true;
  const key = await unwrapToRoomKey(wrap);
  if (key === null) return false;
  useNormalKeyStore.getState().putRoomKey(conversationId, key);
  return true;
}

/**
 * 테스트 전용 — 캐시된 키 상태를 초기화한다(개인키 zeroize 포함). 프로덕션 코드에서
 * 호출하지 말 것. SecureStore 슬롯은 건드리지 않는다(로그아웃 wipe 는 별도).
 */
export function __resetChatKeyForTest(): void {
  encPrivateKey?.fill(0);
  encPrivateKey = null;
  encPoint = null;
}
