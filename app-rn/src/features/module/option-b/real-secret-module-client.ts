/**
 * Option B · 하드웨어 모듈 · 실 · BLE · 클라이언트 (react-native-ble-plx).
 *
 * 정본 · Wire · 계약: `docs/PHASE2_BLE_WIRE_SPEC.md`.
 * 인터페이스: `./secret-module-client.ts` · Mock · 참조: `./mock-secret-module-client.ts`.
 *
 * ## 구조
 *
 * - **1 Service · 6 Characteristic**:
 *   - Char 1 · Mutual Auth · (Write · Notify)
 *   - Char 2 · K_seal Delivery · (Write · Notify)
 *   - Char 3 · Room Key Delivery · (Write · Notify · chunk 가능)
 *   - Char 4 · ECDSA Sign · (Write · Notify)
 *   - Char 5 · X3DH DH ECDH Offload · (Write · Notify)
 *   - Char 6 · Liveness Ping · (Notify · 800ms · 주기)
 *
 * - **요청 · 응답 · 상관**: 각 · Char · 당 · 단발 · Write → Notify · 왕복. 동시성 ·
 *   은 · 호출자 · 상위 · queue · 로 · 직렬화 (Phase 2 · MVP · 는 · 순차 · 요청).
 *
 * - **Base64 · 인코딩**: react-native-ble-plx · 는 · characteristic · value · 를 ·
 *   base64 · 문자열 · 로 · 주고받음 · `base64-js` · 로 · Uint8Array · 변환.
 *
 * ## Fail-closed · 정책
 *
 * - Timeout · 초과 · `SecretModuleRequestError('timeout')`.
 * - status · byte · != · 0x00 · `statusToError` · 로 · 매핑.
 * - Liveness · 15초 · 미수신 · onLivenessEvent({kind:'disconnected', reason:'liveness_lost'}).
 *
 * ## Phase 3 · 남은 · 후속 · 작업
 *
 * - Room Key · 다중 · chunk · 재조립 · (peer · 수 · 다수 · 그룹 · 방 · 시나리오).
 *
 * (Mutual Auth · session_key · 협상 + Session AEAD · 봉인 · 강제 · 는 · 완료 · 2026-07-26.)
 */

import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
// ⚠️ ble-plx 는 **값과 타입을 섞어서** export 한다. `ScanMode` 는 런타임 객체이고
// `ScanOptions`·`Subscription` 은 타입 전용이다 — 타입을 값으로 import 하면 번들에서
// `undefined` 가 되고, 반대로 값을 잊으면 그걸 쓰는 모듈이 로드되는 순간 죽는다.
import { AppState, Platform } from 'react-native';
import {
  BleManager,
  Device,
  Characteristic,
  ConnectionPriority,
  ScanMode,
} from 'react-native-ble-plx';
import type { ScanOptions, Subscription } from 'react-native-ble-plx';
import { fromByteArray, toByteArray } from 'base64-js';

import { translate } from '@/features/i18n/language-store';

import { bleScanBudget } from '../ble/ble-scan-budget';

import type { GroupSecretModuleClient, GroupKAuthor, GroupId } from './group-kauthor-session-store';
import {
  clearStoredFingerprint,
  fingerprintsEqual,
  getStoredFingerprint,
  MODULE_FINGERPRINT_LEN,
  setStoredFingerprint,
} from './module-fingerprint-store';
import {
  clearStoredTrustedIdentityPub,
  getStoredTrustedIdentityPub,
  identityPubsEqual,
  MODULE_IDENTITY_PUB_LEN,
  setStoredTrustedIdentityPub,
} from './module-identity-pub-store';
import { markModuleRegistered } from './module-registration-history';
import { ensureBlePermissions } from '../ble/ble-permissions';
import { getDeviceKey, DEVICE_PUB_LEN } from './device-key';
import {
  serialBytesToText,
  serialEquals,
  serialFromManufacturerData,
  serialTextToBytes,
} from './module-serial';
import {
  clearStoredSerialHint,
  getStoredSerialHint,
  serialHintForAnchor,
  setStoredSerialHint,
} from './module-serial-hint-store';
import {
  clearStoredKnownDevice,
  getStoredKnownDevice,
  knownDeviceForAnchor,
  setStoredKnownDevice,
} from './module-known-device-store';
import { androidLinkCache } from './android-link-cache';
import { deriveResetVerifier, RESET_VERIFIER_LEN, validateResetCode } from './reset-code';
import { storeResetCode } from './reset-code-store';
import { SessionAead } from './session-aead';
import {
  ROOM_AUTHOR_OP,
  isRoomAuthorOp,
  encodeRoomAuthorRequest,
  validateRoomAuthorResponse,
} from './room-author-wire-format';
import { encodeFaultSeq, parseFaultLogPage, type ModuleFaultLogPage } from './module-fault-log';
import type { SecretModuleClient } from './secret-module-client';
import {
  CONNECT_STAGE,
  OPTION_B_MODULE_ERROR,
  OPTION_B_MODULE_STATUS,
  SecretModuleRequestError,
  type AuthorId,
  type ConnectStage,
  type EcdsaSignRequest,
  type EcdsaSignResponse,
  type KAuthor,
  type KAuthorInitResponse,
  type KAuthorServeResponse,
  type KSeal,
  type LivenessDisconnectReason,
  type LivenessEvent,
  type OptionBModuleStatus,
  type OwnershipClaimRequest,
  PEER_STATE,
  type PeerState,
  type ConversationId,
  type X3dhDhRequest,
  type X3dhDhResponse,
} from './types';

// ─── BLE · UUID · 상수 ─────────────────────────────────────────

const BINU_OB_SERVICE_UUID = 'a1b2c3d4-5e6f-7890-1234-567890abcdef';
const BINU_OB_CHAR_AUTH_UUID = 'a1b2c3d4-0001-7890-1234-567890abcdef';
const BINU_OB_CHAR_K_SEAL_UUID = 'a1b2c3d4-0002-7890-1234-567890abcdef';
const BINU_OB_CHAR_K_AUTHOR_UUID = 'a1b2c3d4-0003-7890-1234-567890abcdef';
const BINU_OB_CHAR_SIGN_UUID = 'a1b2c3d4-0004-7890-1234-567890abcdef';
const BINU_OB_CHAR_X3DH_UUID = 'a1b2c3d4-0005-7890-1234-567890abcdef';
const BINU_OB_CHAR_LIVENESS_UUID = 'a1b2c3d4-0006-7890-1234-567890abcdef';
/** Char 7 · Ownership (Phase 3 · 소유자 바인딩). 펌웨어 ble_uuids.h 정합. */
const BINU_OB_CHAR_OWNERSHIP_UUID = 'a1b2c3d4-0007-7890-1234-567890abcdef';

// ─── Op · Codes ────────────────────────────────────────────────

const OP_AUTH_INIT = 0x10;
const OP_AUTH_VERIFY = 0x11;
const OP_GET_K_SEAL = 0x20;
const OP_GET_KAUTHOR = 0x30;
const OP_MINT_KAUTHOR = 0x31;
const OP_DESTROY_KAUTHOR = 0x32;
const OP_GET_MODULE_IDENTITY_PUB = 0x33;
const OP_ECDSA_SIGN = 0x36;
const OP_X3DH_DH_ECDH = 0x37;
const OP_KAUTHOR_INIT = 0x40;
const OP_KAUTHOR_SERVE = 0x41;
const OP_KAUTHOR_ACCEPT = 0x42;
// P2-E · 비밀 그룹 K_author (Char 3 · 동일 · dispatcher · session AEAD 봉인).
// 펌웨어 firmware_optb/include/opcodes.h · 정합. 설계: docs/PHASE2E_GROUP_KAUTHOR.md § 5.
const OP_MINT_GKEK = 0x50;
const OP_WRAP_GKEK_FOR_PEER = 0x51;
const OP_INSTALL_GKEK = 0x52;
const OP_DESTROY_GKEK = 0x53;
const OP_MINT_GROUP_KAUTHOR = 0x54;
const OP_DESTROY_GROUP_KAUTHOR = 0x55;
const OP_SEAL_KAUTHOR_UNDER_GKEK = 0x56;
const OP_UNWRAP_KAUTHOR_UNDER_GKEK = 0x57;
/** 0x58 · GET_MY_GROUP_KAUTHOR · Alice raw K_author (§ 4.5 · SQLCipher 재봉인 재료). 1:1 · 0x30 · 정합. */
const OP_GET_MY_GROUP_KAUTHOR = 0x58;
const OP_LIVENESS_PING = 0x60;
/**
 * Char 6 · Detach Imminent · SessionAEAD 봉인 notify.
 * 펌웨어 · hall_sensor.c · notify_detach_imminent() · 자석 뗌 · Hall 인터럽트 · 발사.
 * Wire · [ver=0x01][op=0x61] · 2B plain → SessionAEAD wrap · 총 ~30B (16B tag + counter nonce).
 * 앱 · len > 5 · SessionAEAD unwrap 시도 · 성공 · 두 번째 바이트 · 0x61 · 확인.
 */
const OP_DETACH_IMMINENT = 0x61;
// OP_ERROR reserved for future explicit error reporting.
// const OP_ERROR = 0x7f;

const PROTO_VER = 0x01;

/**
 * 0x62 · 서명된 생존 증명 (Char 6 · notify · 30초 주기).
 *
 * 상대 폰이 **서버를 믿지 않고** "이 모듈이 지금 살아 있다" 를 확인하는 근거다.
 * 이 신호가 끊기면 상대는 K_author 를 폐기한다 (fail-closed) — 자석 뗌 신호를
 * 못 받거나 상대가 일부러 피해도 최대 90초면 잠긴다.
 */
const OP_LIVENESS_ATTEST = 0x62;

/** attest payload = boot_counter(4) + uptime_ms(4) + Ed25519 sig(64). */
const ATTEST_PAYLOAD_LEN = 72;

// ─── Char 7 · Ownership (Phase 3) ──────────────────────────────

const OP_ENROLL_OWNER = 0x70;
const OP_CLAIM_OWNER = 0x71;
const OP_GET_OWNER_INFO = 0x72;
const OP_RESET_MODULE = 0x73;
const OP_GET_FAULT_LOG = 0x74;
const OP_ACK_FAULT_LOG = 0x75;

/** 0x71 proof 모드. v1 은 PREV_DEVICE 만 (복구 비밀은 후속 §18.1). */
const CLAIM_MODE_PREV_DEVICE = 0x01;

/**
 * 앱 인증 서명 도메인. 펌웨어 mutual_auth.c `APP_AUTH_DOMAIN` 과 **바이트 일치**해야 한다.
 * 길이 19 (ASCII).
 */
const APP_AUTH_DOMAIN = 'binu_ob_app_auth_v1';

/**
 * 기기 인가 토큰 서명 도메인. 펌웨어 owner_binding.c `CLAIM_DOMAIN` 정합. 길이 16.
 */
const CLAIM_DOMAIN = 'binu_ob_claim_v1';

/**
 * 0x11 에서 앱이 서명할 바이트열.
 *
 *   domain(19) ‖ E_A_pub(32) ‖ E_M_pub(32) ‖ module_identity_pub(32)   = 115B
 *
 * - `E_M_pub` 는 모듈이 매 Init 마다 새로 만드는 값이라 **논스 역할**을 한다.
 *   따로 논스를 주고받을 필요가 없다.
 * - `module_identity_pub` 를 넣어 이 서명이 **다른 모듈에는 통하지 않게** 한다
 *   (한 모듈에 보낸 서명을 다른 모듈로 중계하는 relay 차단).
 *
 * ⚠️ 펌웨어 `mutual_auth.c` 의 조립 순서와 **바이트 단위로 같아야 한다.**
 */
export function buildAppAuthMsg(
  ephemeralAppPub: Uint8Array,
  ephemeralModulePub: Uint8Array,
  moduleIdentityPub: Uint8Array,
): Uint8Array {
  const domain = new TextEncoder().encode(APP_AUTH_DOMAIN);
  const out = new Uint8Array(domain.length + 32 + 32 + 32);
  let off = 0;
  out.set(domain, off);
  off += domain.length;
  out.set(ephemeralAppPub, off);
  off += 32;
  out.set(ephemeralModulePub, off);
  off += 32;
  out.set(moduleIdentityPub, off);
  return out;
}

/**
 * 0x71 mode 0x01 에서 **옛 폰이** 서명할 바이트열 (기기 인가 토큰).
 *
 *   domain(16) ‖ new_device_pub(32) ‖ module_identity_pub(32)   = 80B
 *
 * 새 기기 공개키를 넣어 그 키에만 유효하게 하고, 모듈 식별자를 넣어 한 모듈용
 * 토큰을 다른 모듈에 재사용할 수 없게 한다.
 *
 * ⚠️ 펌웨어 `owner_binding.c` 의 조립 순서와 바이트 일치.
 */
export function buildClaimMsg(newDevicePub: Uint8Array, moduleIdentityPub: Uint8Array): Uint8Array {
  const domain = new TextEncoder().encode(CLAIM_DOMAIN);
  const out = new Uint8Array(domain.length + 32 + 32);
  out.set(domain, 0);
  out.set(newDevicePub, domain.length);
  out.set(moduleIdentityPub, domain.length + 32);
  return out;
}

// ─── Status · Codes ────────────────────────────────────────────

const STATUS_OK = 0x00;
const STATUS_NOT_CONNECTED = 0x01;
// 0x02 · 원 STATUS_LOCKED · lock_state 제거 (2026-07-25) · 값 예약, 재사용 금지.
const STATUS_UNKNOWN_ROOM = 0x03;
const STATUS_MALFORMED = 0x04;
const STATUS_NVS_FULL = 0x05;
const STATUS_AUTH_FAIL = 0x06;
// Phase 3 · 소유자 바인딩 계열 (펌웨어 opcodes.h 정합).
const STATUS_NOT_BOUND = 0x07;
const STATUS_ALREADY_BOUND = 0x08;
const STATUS_NOT_OWNER = 0x09;
const STATUS_CLAIM_REJECTED = 0x0a;
const STATUS_RESET_REJECTED = 0x0b;
const STATUS_RESET_LOCKED = 0x0c;
// 0x0B RATE_LIMITED · 복구 비밀 도입 시 사용 · 후속 · 예약.
const STATUS_INTERNAL = 0xff;

/**
 * 주인이 아닌 세션(미등록 S3 · 남 S5)을 사용자 흐름 동안 붙잡아 둘 때 0x72 를 보내는 간격.
 *
 * 펌웨어는 하나뿐인 연결을 주인이 아닌 상대가 쥐고 있지 못하게, 게이트를 통과한 요청이
 * 15초(`LINK_NONOWNER_IDLE_MS`, ble_control_service.c) 동안 없으면 끊는다. 그런데 등록 ·
 * 초기화 · 인수 화면은 **연결한 채로 사용자를 기다린다** — 초기화 코드를 정하거나, 옛 코드를
 * 넣거나, QR 을 주고받는 동안. 그 사이 아무것도 안 보내면 모듈이 끊어 흐름이 깨진다.
 * 15초 안에 세 번 보내 한 번 늦어도 버틴다. 0x72 는 상태를 바꾸지 않는 조회라 부작용이 없다.
 */
const NON_OWNER_KEEPALIVE_MS = 5_000;

// ─── Timeout · 정책 · (Wire · Spec · § Timeout) ───────────────

const TIMEOUTS = {
  auth: 3000,
  getKSeal: 5000,
  getKAuthor: 5000,
  mintKAuthor: 3000,
  destroyKAuthor: 3000,
  kauthorInit: 2000,
  kauthorServe: 3000,
  kauthorAccept: 3000,
  sign: 2000,
  dhEcdh: 2000,
  getModuleIdentityPub: 1500,
  /** Char 7 · 소유권 · NVS 쓰기 + Ed25519 검증이 포함되어 여유를 둔다. */
  ownership: 3000,
  /**
   * `0x73 RESET_MODULE` 전용 — 다른 소유권 명령과 하는 일의 규모가 다르다.
   *
   * 초기화는 대화 키를 **전수 순회하며 지운다**(`binu_ob_nvs_wipe_conversation_keys`):
   * PEER_AUTHOR·GKEK·GROUP_AUTHOR·두 종류의 INDEX_ENTRY 를 각각 슬롯 상한까지 —
   * 지금 상한이 256 이라 1000건이 넘는 NVS 삭제가 플래시에 일어난다. 등록(0x70)이
   * 키 3개를 쓰는 것과는 비교가 안 되는데 같은 3초를 공유하고 있었다.
   *
   * 그 결과가 **최악의 실패 모양**이었다 — 모듈은 초기화를 끝내는데 앱만 먼저 포기해서,
   * 폰에는 앵커가 남고 모듈은 주인이 없는 어긋난 상태가 된다. 사용자에게는 "실패" 로
   * 보이지만 되돌릴 수도 없다 (2026-09-09 실기기: 3.0초에 정확히 timeout, 두 번 재현).
   *
   * ⚠️ **이 값은 `LIVENESS_TIMEOUT_MS`(15초)보다 크다 — 그게 무슨 뜻인지 분명히 해 둔다.**
   *
   * 워치독은 **마지막 liveness notify 를 받은 시각**만 본다(요청을 보낸 시각이 아니다).
   * 그래서 0x73 을 기다리는 동안에도 워치독 시계는 계속 간다. 15초가 지나도록 notify 가
   * 없으면 워치독이 먼저 링크를 끊고, 대기 중이던 요청은 `timeout` 이 아니라
   * `not_connected` 로 거절된다. 즉 **22초를 온전히 기다릴 수 있는 것은 모듈이 그동안
   * 핑을 계속 보내 줄 때뿐이다.**
   *
   * 펌웨어에서는 보내 준다. 0x73 핸들러는 BLE RX 스레드를 붙잡고 도는데, liveness 핑은
   * system workqueue(cooperative, 우선순위가 더 높다)에서 나가 그 스레드를 선점한다.
   * 그래서 정상적으로는 지우는 20초 내내 핑이 흐르고 워치독은 안 터진다.
   *
   * 반대로 **모듈이 조용해지는 상황**(플래시 GC 로 라디오가 굶거나, 자석이 떨어져
   * 재부팅)에서는 15초 천장이 먼저 닫힌다. 그건 타임아웃 값으로 풀 수 있는 문제가
   * 아니다 — 긴 명령 동안 워치독을 유예하는 장치가 따로 있어야 하고, 지금은 없다.
   *
   * 그래도 이 값을 올려 두는 이유는 "핑은 오는데 0x73 응답만 늦는" 경우가 실제로 흔한
   * 실패 모양이기 때문이다(슬롯 전수 삭제). 여기서 실패로 끝나 폰 정리를 못 해도,
   * **다음에 등록 화면에 들어올 때 앵커와 모듈 상태를 대조해 화해한다**
   * (`device-registration-screen.tsx` 의 `judged === unbound` + 앵커 일치 분기).
   */
  resetModule: 22000,
  // P2-E · 그룹 · async(TRNG+NVS) op 는 여유 · sync (get/destroy) 는 짧게.
  mintGkek: 4000,
  wrapGkekForPeer: 3000,
  installGkek: 3000,
  destroyGkek: 1500,
  mintGroupKAuthor: 4000,
  destroyGroupKAuthor: 1500,
  sealKAuthorUnderGkek: 3000,
  unwrapKAuthorUnderGkek: 3000,
  getMyGroupKAuthor: 3000,
} as const;

/** Liveness · 미수신 · 판정 · 임계 · (Wire · Spec · § Char 6 · 15초). */
const LIVENESS_TIMEOUT_MS = 15_000;

/** 스캔 · 최대 · 대기 · 시간 · advertisement · 발견 · 안 되면 · timeout. */
const SCAN_TIMEOUT_MS = 10_000;

/**
 * 연결에 실패한 장치를 다시 후보로 보기까지의 시간.
 *
 * 예전에는 그 connect() 가 끝날 때까지 건너뛰었다. 게이트 거부 재시도까지 더해 한
 * connect() 가 길어질 수 있으므로 시간으로 묶는다 — 인증 도중 자석을 뗐다 붙인 **내 모듈**이
 * 재부팅 뒤 같은 MAC 으로 광고하면 다시 받아들여야 한다.
 */
const SKIP_MAC_TTL_MS = 10_000;

/**
 * 장치 연결 시도의 시간 제한. 광고 중인 모듈이면 1초 안팎에 붙는다. 광고가 끊긴 장치에
 * 건 연결은 iOS 에서 시간 제한 없이 매달리고(안드로이드는 ~30초 뒤 133), 그동안 이
 * connect() 에 합류한 흐름(등록·인수)이 함께 멈춘다.
 *
 * 10초였다. 방금 광고를 본 장치이므로 4초면 넉넉하다 — 넘기면 매달린 시도를 끊고 같은
 * 모듈을 곧바로 다시 시도한다(`MAX_TRANSIENT_RETRIES`). 10초를 통째로 기다리던 것이
 * "가끔 연결이 10초까지 늘어짐" 의 한 경로였다.
 */
const CONNECT_TIMEOUT_MS = 4_000;

/**
 * 모듈이 "자석 분리 처리 중" 이라며 거부했을 때(전원 게이트 · NOT_CONNECTED) 같은 모듈을
 * 다시 시도하는 횟수와 간격. 진짜로 뗐다면 모듈이 곧 꺼져 광고가 끊기므로 다시 붙을
 * 때까지 기다리게 되고, 뗐다 바로 붙였다면(분리 절차 취소) 곧바로 다시 붙는다.
 * 횟수를 묶는 이유: 이 응답은 인증 전이라 위조할 수 있다 — 무한 재시도를 열어 주지 않는다.
 */
const MAX_GATE_RETRIES = 2;
const GATE_RETRY_DELAY_MS = 400;

/**
 * 연결이 링크·타이밍 문제로 실패했을 때(연결 끊김 · 응답 시간 초과 · BLE 스택 오류) 같은
 * 모듈을 건너뛰지 않고 곧바로 다시 시도하는 횟수와 간격.
 *
 * 예전에는 어떤 실패든 그 MAC 을 `SKIP_MAC_TTL_MS`(10초) 동안 건너뛰었다. 근처 모듈이 내 것
 * 하나뿐이면 일시적 실패 한 번에 10초 동안 아무것도 못 찾다가 TTL 이 풀린 뒤에야 다시
 * 붙었다 — "가끔 연결이 10초까지 늘어짐" 의 원인이다. 건너뛰기는 남의 모듈을 거르려는
 * 것이므로 서명 검증 실패(auth_fail) · 형식 오류(malformed) 처럼 그 모듈 자체가 의심스러운
 * 경우에만 남긴다. 횟수를 묶어 계속 실패하는 장치에 매달리지 않는다.
 *
 * 간격: 끊은 직후 같은 장치에 다시 연결하면 안드로이드 스택이 이전 링크를 정리하기 전이라
 * 133 으로 실패하기 쉽다. 모듈은 끊기는 즉시 다시 광고하므로 이 정도 쉬어도 손해가 없다.
 */
const MAX_TRANSIENT_RETRIES = 2;
const TRANSIENT_RETRY_DELAY_MS = 500;

/**
 * ready 뒤 이만큼 지나면 연결 우선순위를 BALANCED 로 되돌린다 (안드로이드 전용).
 *
 * 연결 직후에는 HIGH(간격 11.25~15ms)로 당겨 서비스 탐색·구독·인증·K_seal 왕복을
 * 줄인다. ready 직후에도 K_seal 수령과 신원 등록 같은 후속 요청이 바로 이어지므로 조금
 * 더 유지한 뒤 내린다. 계속 HIGH 로 두면 붙어 있는 내내 모듈(CR2032) 전류가 늘어난다.
 */
const RELAX_PRIORITY_AFTER_READY_MS = 3_000;

/**
 * 안드로이드에서 취소한 대기 연결을 한 번 더 거두기까지의 시간.
 *
 * ble-plx 는 안드로이드에서 `connectToDevice` 를 네이티브에 넘기기 전에 `isDeviceConnected` 를
 * 먼저 기다린다. 그 사이에 취소하면 거둘 요청이 아직 없어서, 뒤늦게 등록된 autoConnect 요청이
 * 시간 제한 없이 남는다. 그 확인은 네이티브 왕복 한 번이라 이 정도면 지나간다. 다음 connect() 는
 * 이 늦은 회수가 끝난 뒤에 시작한다 — 회수가 새 연결을 끊지 않게.
 */
const LATE_WITHDRAW_MS = 500;

/**
 * 광고 후보를 모으는 짧은 창.
 *
 * 일반 재연결은 이 창에서 가장 강한 광고를 고른다. 최초 등록은 같은 창에서
 * 사용자가 입력한 번호와 일치하는 광고만 세고, 같은 번호가 둘 이상이면 연결하지
 * 않는다.
 */
const SCAN_COLLECT_MS = 1_200;

/**
 * **번호로 지목해 찾을 때**의 창. 일반 재연결(`SCAN_COLLECT_MS`)보다 훨씬 길다.
 *
 * 1.2초로는 부족하다. 이 창이 끝나면 등록 경로는 곧바로 "찾지 못했습니다" 로
 * 던지는데(재시도 루프 **바깥**이라 `MAX_TOFU_ATTEMPTS` 의 보호도 못 받는다),
 * 광고 간격과 스캔 듀티가 어긋나면 **멀쩡한 모듈도 그냥 못 본다.** 사용자에게는
 * "번호가 틀렸나" 로 보이지만 번호는 맞다.
 *
 * 일반 재연결이 1.2초여도 되는 이유는 그쪽은 실패해도 10초짜리 대기 루프
 * (`awaitFirstAcceptableAdvertisement`)로 넘어가기 때문이다 — 등록 경로에는 그
 * 뒷받침이 없어서 이 창이 곧 전부다.
 */
const ENROLL_SCAN_COLLECT_MS = 6_000;

/**
 * 번호가 맞는 광고를 처음 본 뒤 **같은 번호가 하나 더 있는지** 확인하는 창.
 *
 * 이만큼만 더 듣고 끝낸다. 흔한 경우(모듈 하나)에는 전체 대기가 6초가 아니라
 * "발견까지 걸린 시간 + 0.8초" 로 끝나, 재시도가 쌓여도 스캔 예산을 덜 태운다.
 */
const ENROLL_CONFIRM_MS = 800;

/**
 * BLE 스캔 옵션 — **안드로이드 기본값을 쓰면 안 된다.**
 *
 * `startDeviceScan(uuids, null, cb)` 의 `null` 은 안드로이드에서
 * `SCAN_MODE_LOW_POWER` 를 뜻한다(ble-plx 가 0 을 그대로 넘긴다). 저전력 모드는
 * 대략 **5.12초 주기 중 0.512초만 실제로 듣는다(듀티 ~10%)**. 그래서 짧은 창으로
 * 찾으면 모듈이 바로 옆에 있어도 창 전체가 "안 듣는 구간" 에 빠질 수 있다.
 *
 * 등록·재연결 둘 다 **사용자가 화면을 보고 기다리는 동안**만 도는 전경 스캔이라,
 * 안드로이드 문서가 `LowLatency` 를 권하는 바로 그 상황이다. 배터리는 스캔이 도는
 * 몇 초 동안만 더 쓴다.
 */
const SCAN_OPTIONS: ScanOptions = { scanMode: ScanMode.LowLatency };

/**
 * 최초 등록 대상은 **사용자가 입력한 모듈 번호**로 정한다 (2026-08-29 개편).
 *
 * 이전에는 근접(RSSI 하한)으로 골랐다. 그런데 두 사람의 폰+모듈이 밀착하면 내
 * 모듈(~0.5cm)과 남의 모듈(~1cm)의 거리 차가 2배뿐이라 RSSI 차이가 약 6dB 인데,
 * BLE RSSI 노이즈가 ±5~10dB 라 **판별 자체가 불가능**했다. 게다가 2cm 이내는
 * 근접장이라 거리 제곱 법칙이 성립하지 않고 수신 포화까지 겹친다.
 *
 * 번호는 거리와 무관하게 하나를 지목하므로 그 구간이 사라진다. 부수 효과로
 * RSSI 기준값 현장 실측(기종·케이스·인체 차폐별)이 통째로 불필요해졌다.
 */

// ─── 유틸 · 함수 ───────────────────────────────────────────────

/** [VER][OP][LEN_L][LEN_H] · 4B · 요청 · 헤더. */
function buildReqHeader(op: number, payloadLen: number): Uint8Array {
  const header = new Uint8Array(4);
  header[0] = PROTO_VER;
  header[1] = op;
  header[2] = payloadLen & 0xff;
  header[3] = (payloadLen >> 8) & 0xff;
  return header;
}

/** [VER][OP][STATUS][LEN] · 4B · 응답 · 헤더 · 파싱. */
function parseRespHeader(bytes: Uint8Array): {
  ver: number;
  op: number;
  status: number;
  len: number;
} {
  if (bytes.length < 4) {
    throw new SecretModuleRequestError('malformed', `resp header too short: ${bytes.length}B`);
  }
  return {
    ver: bytes[0],
    op: bytes[1],
    status: bytes[2],
    len: bytes[3],
  };
}

/** UTF-8 · 문자열 · 인코딩. */
function encodeString(str: string): Uint8Array {
  // React Native · Hermes · TextEncoder · 사용 가능 · 없으면 · polyfill · 필요.
  return new TextEncoder().encode(str);
}

/** UTF-8 · 바이트 · 디코딩. */
function decodeString(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/**
 * peer_id_hash · SHA-256(대화 식별자) · 32B 고정.
 *
 * P2-CD Step 7 (2026-08-03) · 펌웨어 NVS + Char 3 · payload · 는 · 식별자를 가변
 * 길이 문자열 대신 · 이 hash 로 정규화한다. 앱은 wire 로 보내기 전에 반드시 이
 * 함수로 파생.
 *
 * ## 🔑 모듈 NVS 슬롯 키는 **임의 문자열의 SHA-256** 이다 (펌웨어 무변경 근거)
 *
 * 모듈은 이 32B 를 슬롯 키로 쓸 뿐 원문이 무엇인지 모른다 (firmware `k_author.c`).
 * 그래서 이 자리에 username 이 오든 `sd_`+hex64 방 id 가 오든 동작이 같다 —
 * **방장별 방 분리에서 K_author 축을 방 id 로 갈아타도 펌웨어를 고칠 필요가 없다.**
 * 슬롯이 새 키로 잡히므로 MINT 가 한 번 더 돌 뿐이고, MINT 는 멱등이다.
 * (같은 이유로 이 함수는 authorId 해싱에도 그대로 쓰인다 — 축이 아니라 정규화다.)
 */
function peerIdHashBytes(conversationId: string): Uint8Array {
  return sha256(encodeString(conversationId));
}

/**
 * group_id_hash · SHA-256(group_id) · 32B 고정. peerIdHashBytes 와 정합.
 * 펌웨어 · P2-E · § 5 · BINU_OB_GROUP_ID_HASH_LEN=32 · gid slot 조회 축.
 */
function groupIdHashBytes(groupId: string): Uint8Array {
  return sha256(encodeString(groupId));
}

/** Uint8Array · → · base64 (react-native-ble-plx · Write · 용). */
function bytesToBase64(bytes: Uint8Array): string {
  return fromByteArray(bytes);
}

/** base64 · → · Uint8Array (Notify · value · 파싱). */
function base64ToBytes(s: string): Uint8Array {
  return toByteArray(s);
}

/** 두 · Uint8Array · concat. */
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** 모듈의 전원 게이트가 "자석 분리 처리 중" 으로 거부한 응답인가 (`statusToError`). */
function isGateRejection(err: unknown): err is SecretModuleRequestError {
  return err instanceof SecretModuleRequestError && err.moduleStatus === STATUS_NOT_CONNECTED;
}

/**
 * 링크·타이밍 문제로 난 실패인가 — 같은 모듈을 곧바로 다시 시도해도 되는 경우
 * (`MAX_TRANSIENT_RETRIES`). 우리 오류 타입이 아닌 것은 BLE 스택이 던진 오류(연결 실패 ·
 * 끊김 · 작업 시간 초과)다. 서명 검증 실패 · 형식 오류는 여기 들지 않는다.
 */
function isTransientLinkFailure(err: unknown): boolean {
  if (!(err instanceof SecretModuleRequestError)) return true;
  // 모듈이 상태 코드로 답했다(게이트 거부 등) — 링크 문제가 아니다. 게이트 거부는 따로 묶인다.
  if (err.moduleStatus !== undefined) return false;
  return (
    err.kind === OPTION_B_MODULE_ERROR.timeout || err.kind === OPTION_B_MODULE_ERROR.notConnected
  );
}

/**
 * 이 폰의 device 공개키를 스캔과 겹쳐 미리 꺼낸다. **reject 하지 않는다.**
 *
 * 실패(네이티브 미링크 · Keystore 오류)는 여기서 삼키고 null 을 돌린다. 그러면 AUTH_VERIFY
 * 가 예전처럼 그 자리에서 다시 꺼내고, 같은 오류가 같은 경로(장치별 catch)로 던져진다.
 */
async function prefetchDevicePub(): Promise<Uint8Array | null> {
  try {
    return await getDeviceKey().publicKey();
  } catch (err) {
    console.warn('[option-b] device_pub 선조회 실패 · AUTH_VERIFY 에서 다시 꺼낸다', err);
    return null;
  }
}

/** status · byte · → · SecretModuleRequestError · 매핑. */
function statusToError(status: number, opTag: string): SecretModuleRequestError {
  switch (status) {
    case STATUS_NOT_CONNECTED:
      // 펌웨어가 이 상태를 쓰는 곳은 전원 축 게이트(자석 분리 처리 중 · module_fsm.c)
      // 하나뿐이다. 링크 오류와 구분할 수 있게 상태 바이트를 실어 보낸다.
      return new SecretModuleRequestError(
        'not_connected',
        `${opTag}: status=NOT_CONNECTED`,
        STATUS_NOT_CONNECTED,
      );
    case STATUS_UNKNOWN_ROOM:
      return new SecretModuleRequestError('unknown_room', `${opTag}: status=UNKNOWN_ROOM`);
    case STATUS_MALFORMED:
    case STATUS_NVS_FULL:
    case STATUS_INTERNAL:
      return new SecretModuleRequestError('malformed', `${opTag}: status=0x${status.toString(16)}`);
    case STATUS_AUTH_FAIL:
      return new SecretModuleRequestError('auth_fail', `${opTag}: status=AUTH_FAIL`);
    // ── Phase 3 · 소유자 바인딩 · 각각 다른 사용자 안내가 필요해 따로 매핑한다.
    case STATUS_NOT_BOUND:
      return new SecretModuleRequestError('not_bound', `${opTag}: status=NOT_BOUND`);
    case STATUS_ALREADY_BOUND:
      return new SecretModuleRequestError('already_bound', `${opTag}: status=ALREADY_BOUND`);
    case STATUS_NOT_OWNER:
      return new SecretModuleRequestError('not_owner', `${opTag}: status=NOT_OWNER`);
    case STATUS_CLAIM_REJECTED:
      return new SecretModuleRequestError('claim_rejected', `${opTag}: status=CLAIM_REJECTED`);
    case STATUS_RESET_REJECTED:
      // 코드 오입력 (재시도 가능). malformed 로 뭉개면 화면이 "코드 틀림" 과
      // "통신 오류" 를 구분할 수 없다.
      return new SecretModuleRequestError('reset_rejected', `${opTag}: status=RESET_REJECTED`);
    case STATUS_RESET_LOCKED:
      // 시도 초과(5회) · 자석을 뗐다 붙여 모듈을 재부팅하기 전까지는 맞는 코드도 거부.
      // 앱은 모듈이 재부팅됐는지 모르므로 REJECTED 와 로컬 카운트로는 구분할 수 없다 —
      // 펌웨어가 따로 보내 준다 (2026-09-09).
      return new SecretModuleRequestError('reset_locked', `${opTag}: status=RESET_LOCKED`);
    default:
      return new SecretModuleRequestError(
        'malformed',
        `${opTag}: unknown status=0x${status.toString(16)}`,
      );
  }
}

// ─── RealSecretModuleClient ────────────────────────────────────

/**
 * 실 · BLE · SecretModuleClient · 실장.
 *
 * 사용법:
 * ```ts
 * const client = new RealSecretModuleClient();
 * await client.connect();
 * const { bytes } = await client.getKSeal();
 * ```
 *
 * Mock · 과 · 동일 · 인터페이스 · Provider · 에서 · 스위치 · 가능.
 */
export class RealSecretModuleClient implements SecretModuleClient, GroupSecretModuleClient {
  private manager: BleManager;
  private device: Device | null = null;
  /**
   * 마지막 0x11 응답의 peer_state. 연결 전이거나 끊긴 뒤엔 null.
   * UI 가 "등록 필요 / 기기 인수 필요" 화면을 띄우는 근거.
   */
  private peerState_: PeerState | null = null;
  /**
   * 사용자가 **명시적으로 소유권 조작(인수·초기화)을 시작**했는지.
   *
   * 평소에는 남의 모듈(stranger)을 만나면 신뢰 앵커로 박지 않고 건너뛴다 —
   * 새로 설치한 앱이 남의 모듈을 "내 모듈"로 기억해버리는 사고를 막기 위해서다.
   * 그런데 인수와 초기화는 **바로 그 남의 모듈에 붙어야** 하는 흐름이라, 그 보호가
   * 두 경로를 모두 막아버린다. 그래서 사용자가 해당 화면에서 시작한 경우에만
   * 이 플래그로 예외를 연다.
   *
   * ⚠️ 초기화도 이 모드를 쓴다. 폰을 잃은 사용자는 새 폰(=stranger)에서 초기화해야
   * 하는데, S5 에서 막으면 폰 분실이 곧 모듈 폐기가 되기 때문이다.
   */
  private ownershipActionMode = false;
  /**
   * 등록 · 초기화 · 인수 흐름이 주인 아닌 세션을 붙잡고 있는 동안 도는 0x72 타이머
   * ({@link NON_OWNER_KEEPALIVE_MS}). 세션이 끝나거나(cleanup) 주인이 되면 멈춘다.
   */
  private nonOwnerKeepalive: ReturnType<typeof setInterval> | null = null;
  /** 직전 keepalive 가 아직 응답을 기다리는 중 — 겹쳐 보내지 않는다. */
  private nonOwnerKeepaliveInFlight = false;
  /**
   * 이번 `connect()` 시도에서 **인가되지 않은 모듈(S5)을 실제로 만났는지.**
   *
   * 이 신호가 없으면 결과가 "모듈 없음" 과 구분되지 않는다. 그런데 이 경로에 가장 흔히
   * 도달하는 사람은 공격자가 아니라 자기 모듈을 가진 본인이다 — 안드로이드에서 앱을
   * 재설치하거나 데이터를 지운 경우(Keystore 키가 사라짐), 새 폰, 또는 모듈을 다른 폰에
   * 넘겼는데 서버의 이 계정 기록이 아직 그 모듈을 가리키는 경우다. (iOS 는 device 키가
   * ThisDeviceOnly Keychain 이라 재설치해도 남아 owner 로 답한다.) 그에게 "모듈 없음" 은
   * 완전히 잘못된 안내다. UI 가 초기화·인수 화면으로 안내할 수 있도록 구분해 둔다.
   */
  private sawUnauthorizedModule = false;
  /**
   * 마지막 liveness 알림의 `uptime_ms` — 모듈이 부팅 후 지난 시간.
   *
   * 자석을 떼면 모듈이 완전히 꺼지므로, 다시 붙이면 0 부터 시작한다. 즉
   * **"방금 자석을 붙인 모듈"이면 이 값이 작다.** 최초 등록에서 옆 사람 모듈을
   * 잘못 잡는 것을 막는 안전장치로 쓴다 (AirTag 의 "탭을 방금 당긴 태그" 에 해당).
   */
  private lastUptimeMs: number | null = null;
  /** 연결한 모듈의 광고 RSSI (dBm). **진단·로그 전용** — 등록 판정에는 쓰지 않는다. */
  private lastRssi: number | null = null;
  /**
   * 최초 등록에서 찾을 **모듈 번호 4바이트.** null 이면 번호 필터를 쓰지 않는다.
   *
   * {@link connectForEnrollment} 호출 동안에만 설정된다. 평소 재연결까지 번호를
   * 요구하면, 이미 바인딩된 모듈에 붙을 때마다 사용자가 번호를 다시 입력해야 한다.
   */
  private enrollmentSerial: Uint8Array | null = null;
  /**
   * 진행 중인 `connect()`. 같은 BleManager 위에서 스캔 둘이 겹치면 `stopDeviceScan`
   * 이 서로를 끊으므로, 동시 호출은 **먼저 뜬 것에 합류**시킨다.
   */
  private connectInFlight: Promise<void> | null = null;
  /**
   * 마지막 등록 스캔에서 **번호가 일치한 모듈 수.**
   *
   * 정상은 1 이다. 2 이상이면 번호가 겹쳤거나(확률상 희박) 누군가 번호를 위조해
   * 광고하는 것이므로, 화면은 진행하지 말고 사용자에게 알려야 한다.
   */
  private enrollmentCandidates = 0;
  /**
   * 직전 스캔에서 모은 **나머지 후보들** (RSSI 내림차순).
   *
   * TOFU 재시도 루프는 실패한 MAC 을 skip set 에 넣고 다음 후보를 찾는다. 예전에는
   * 그때마다 스캔을 새로 시작했는데, 안드로이드는 `startScan` 을 30초에 5회로 막으므로
   * **한 번의 connect() 가 예산을 통째로 태웠다** (재연결 경로는 시도당 최대 2회 ×
   * 5시도 = 10회). 초과분은 조용히 무시되어 "그 뒤로 계속 못 찾음" 이 된다.
   *
   * 스캔 한 번에 본 후보를 여기 모아 두고 재시도는 여기서 꺼내 쓴다. 판정 로직
   * (skip set · 번호 일치 · TOFU)은 그대로다 — 라디오를 다시 켜지 않을 뿐이다.
   */
  private scanCandidates: Device[] = [];
  /**
   * 일반 재연결에서 **먼저 시도할 모듈 번호** — 현재 앵커의 모듈이 지난번에 광고한
   * 번호다 (`module-serial-hint-store.ts`). 이 번호의 광고를 보면 수집 창을 기다리지
   * 않고 바로 연결한다. 인증이 아니라 순서만 정하는 힌트다. connect() 마다 다시 읽는다.
   */
  private preferredSerial: Uint8Array | null = null;
  /** 지금 연결을 시도하는 장치가 광고에 실은 번호. 연결 성공 후 힌트로 저장한다. */
  private connectedAdvSerial: Uint8Array | null = null;
  /**
   * 대기 연결에 쓸 신뢰 모듈의 장치 식별자 (`module-known-device-store.ts`). 일반 재연결 ·
   * 현재 앵커의 모듈일 때만 있다. 안드로이드는 이번 블루투스 켜짐 동안 본 장치일 때만
   * (`android-link-cache.ts`). connect() 마다 다시 정한다.
   */
  private knownDeviceId: string | null = null;
  /** 인수 성공 후에 박을 TOFU 앵커 (인수 전에는 박지 않는다). */
  private pendingAnchor: { fingerprint: Uint8Array; identityPub: Uint8Array } | null = null;
  /** 이번 세션에서 확인한 모듈 identity 공개키. 인수 요청(QR) 조립에 쓴다. */
  private sessionModuleIdentityPub: Uint8Array | null = null;
  private chars: {
    auth: Characteristic | null;
    kSeal: Characteristic | null;
    kAuthor: Characteristic | null;
    sign: Characteristic | null;
    x3dh: Characteristic | null;
    liveness: Characteristic | null;
    /** Char 7 · Ownership (Phase 3). */
    ownership: Characteristic | null;
  } = {
    auth: null,
    kSeal: null,
    kAuthor: null,
    sign: null,
    x3dh: null,
    liveness: null,
    ownership: null,
  };
  private status_: OptionBModuleStatus = OPTION_B_MODULE_STATUS.disconnected;
  private readonly livenessHandlers = new Set<(event: LivenessEvent) => void>();
  /** 연결 단계 구독자. cleanup 이 지우지 않는다 — 구독은 연결 회차보다 오래 산다. */
  private readonly connectStageHandlers = new Set<(stage: ConnectStage) => void>();
  private livenessSub: Subscription | null = null;
  /**
   * Liveness · notify · 구독 세대. `subscribeLiveness` 와 `cleanup` 에서 증가.
   *
   * WHY · ble-plx 는 `subscription.remove()` 시 취소 오류로 콜백을 한 번 더 부를 수
   * 있다. 세대를 안 보면 (a) 이미 내려간 세션의 취소 오류가 방금 시작한 재연결을 다시
   * 죽이거나 · (b) 죽은 구독의 ping 이 `lastPingAt` 를 갱신해 watchdog 를 재우는
   * 일이 생긴다. 콜백은 자기 세대가 아직 현행일 때만 유효하다.
   */
  private livenessGeneration = 0;
  private lastPingAt: number = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  // 영구 · notify · subscription · 연결당 · 각 · Char · 하나 · 유지.
  // per-request · CCCD · toggle · 회피 · 응답을 · pendingResponses · 로 · 라우팅.
  private readonly notifySubs: Subscription[] = [];
  private readonly pendingResponses = new Map<
    string,
    (
      result: { ok: true; payload: Uint8Array } | { ok: false; error: SecretModuleRequestError },
    ) => void
  >();

  /**
   * Session AEAD · write · 직렬화 · queue. writeAndAwait · 는 · 이 · 체인 · 뒤에 ·
   * 붙어서 · 순차 · 실행 · 되도록 · 보장. 배경:
   *
   *   Session AEAD · counter · (sendCounter · recvCounter · 및 · firmware · 쪽 ·
   *   counter_a_to_m / counter_m_to_a) · 는 · 매 · 봉인/복호 · 마다 · 정확히 · 1 ·
   *   씩 · 증가해야 · 하며 · 순서 · 도 · 어긋나면 · GCM · tag · verify · 실패. 두 ·
   *   호출자 · (예: 앱 UI · flow · vs · WS · 트리거 · kauthorServe) · 가 · 동시 ·
   *   writeAndAwait · 를 · 호출 · 하면 · wrapRequestFrame · 사이 · 에는 · JS · 단일
   *   스레드 · 라 · race · 가 · 없지만 · char.writeWithoutResponse · 는 · 각각 ·
   *   async · 라 · BLE · 스택 · 에 · 도착 · 순서 · 가 · 뒤바뀔 · 위험 · (한 · 프레임
   *   대기 · 중 · flow · control · 지연 · 등). 결과: server · 가 · 예상 counter 값
   *   과 · 다른 · frame · 을 · 받아 · tag · verify · 실패 · 이후 · 모든 · 세션 · 요청
   *   실패. Char 2-5 · 어느 · Char · 이든 · 같은 · counter · 쌍 · 을 · 공유하므로 ·
   *   Char · 별 · 큐 · 가 · 아니라 · 클라 · 전체 · 하나 · queue.
   */
  private aeadWriteChain: Promise<unknown> = Promise.resolve();
  private negotiatedMtu: number | null = null;

  /**
   * TOFU · session-scoped skip set · 이번 · connect() · 호출 중에 · fingerprint
   * mismatch · 로 · 거부한 · 장치 · MAC (또는 · plx · id). 같은 · 스캔 세션에서
   * · 반복 · 재연결 · 방지. connect() · 매 호출마다 · 새로 · 시작 (연결 성공
   * 후엔 · 무의미) · 실패로 · 끝나도 · 다음 · connect() · 는 · fresh · 스캔.
   *
   * 값은 건너뛰기 시작한 시각(ms)이다. `SKIP_MAC_TTL_MS` 가 지나면 다시 후보로 본다 —
   * 한 connect() 가 모듈을 오래 기다릴 수 있게 된 뒤로, 영구히 건너뛰면 재부팅한 내 모듈을
   * 그 connect() 내내 놓친다. `size` 는 "이번 connect() 에서 거부한 장치가 있었는가" 로 쓴다.
   */
  private readonly tofuSkipMacs = new Map<string, number>();
  /** 오래 기다리는 스캔을 멈추는 함수 (기다리는 중일 때만 있다). {@link cancelSearch}. */
  private searchAbort: (() => void) | null = null;
  /**
   * 진행 중인 connect() 를 그만두라는 요청이 왔다 ({@link cancelSearch}). 스캔·연결·인증
   * 경계마다 확인해 `timeout` 으로 끝내고, ready 로 넘기지 않는다. connect() 가 새로
   * 시작될 때 내려간다.
   *
   * `searchAbort` 만으로는 부족하다 — 취소 요청이 수집 창(1.2초)·스캔 예산 대기·연결·인증
   * 중에 오면 그 순간엔 멈출 대기가 없고, 그대로 두면 오래 기다리는 스캔에 들어가거나
   * 고른 후보로 연결을 끝까지 이어 간다.
   */
  private searchCancelRequested = false;
  /**
   * 연결을 시작해 아직 ready 가 아닌 장치 (연결 · 서비스 탐색 · 구독 · 인증 단계).
   * 취소 시 이 장치의 연결을 끊어, 그 단계에서 걸려 있는 대기가 곧바로 실패하게 한다.
   */
  private connectingDeviceId: string | null = null;
  /** ready 뒤 연결 우선순위를 BALANCED 로 되돌리는 타이머 (안드로이드). */
  private relaxPriorityTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 서버에 **이 계정 이름으로** 올라간 모듈 identity_pub — 앵커가 없을 때(로그아웃 후
   * 재로그인) 찾은 모듈이 정말 이 계정의 모듈인지 대조하는 값. bootstrap 훅이 넣는다.
   * null 이면 앵커 없는 일반 재연결은 어떤 모듈도 받아들이지 않는다.
   */
  private accountModuleIdentityPub: Uint8Array | null = null;

  /**
   * Mutual Auth · 완료 · 후 · 세팅되는 · Session AEAD · 컨텍스트. Char 2-5 요청/
   * 응답 · payload · 봉인. disconnect / cleanup 시 · destroy() · 로 · key · zeroize.
   * null · = · 협상 · 미완료 · 이 상태에서 · 봉인 대상 · Char · write · 는 · 실패.
   */
  private sessionAead: SessionAead | null = null;

  /**
   * @param accountId 이 폰에 로그인된 계정 식별자. 미바인딩 모듈을 만났을 때
   *                  자동 등록(§13.1)에 쓰인다. 비어 있으면 자동 등록을 건너뛴다
   *                  (로그인 전에 등록하면 계정 해시가 빈 값으로 박힌다).
   */
  constructor(private readonly accountId: string = '') {
    this.manager = new BleManager();
  }

  // ─── Status ──────────────────────────────────────────────────

  status(): OptionBModuleStatus {
    return this.status_;
  }

  // ─── Connection · Lifecycle ──────────────────────────────────

  /**
   * BLE · 연결 · 흐름:
   * 1. Adapter · powered · on · 대기.
   * 2. Service · UUID · 필터 · 스캔 · advertisement · 수신 · (TOFU · skip set · 제외).
   * 3. Connect · Service · discover · 6 · Characteristic · 획득.
   * 4. Char 6 · Liveness · Notify · 구독 · 4 · Char · persistent · Notify · 구독.
   * 5. Mutual · Auth · Init · (op 0x10) · 왕복 · pairing_fingerprint · 획득.
   * 6. **TOFU · 검사** · 저장된 · fingerprint · 있으면 · 비교 · 없으면 · 최초로 저장.
   *    mismatch · disconnect · MAC · skip set · 등록 · 다시 · 스캔 · 재시도.
   * 7. Liveness · watchdog · 시작 · Mutual · Auth · 스텁 · status_ · = · ready.
   *
   * TOFU · 전체 · 예산 · scan · timeout · 30초 · 초과 · 시 · tofu_mismatch · 실패.
   */
  async connect(): Promise<void> {
    if (this.status_ === OPTION_B_MODULE_STATUS.ready) return;
    // 동시 호출 직렬화 — bootstrap 훅과 등록 화면이 같은 순간 connect() 를 부르는
    // 경우가 실제로 있다. 두 번째 호출은 새 스캔을 띄우지 않고 첫 번째에 합류한다.
    if (this.connectInFlight !== null) return this.connectInFlight;
    const run = this.connectImpl().finally(() => {
      this.connectInFlight = null;
    });
    this.connectInFlight = run;
    return run;
  }

  private async connectImpl(): Promise<void> {
    this.status_ = OPTION_B_MODULE_STATUS.connecting;
    // 앞선 connect() 에 걸렸던 취소 요청은 이 호출과 무관하다.
    this.searchCancelRequested = false;
    this.tofuSkipMacs.clear();
    // 이번 시도 기준으로 다시 센다 — 지난 시도의 관측이 남으면 UI 가 잘못 안내한다.
    this.sawUnauthorizedModule = false;
    // uptime 은 **모듈마다 다른 값**이라 연결 시도마다 버린다. 남겨두면 앞선 모듈의
    // 값으로 신선도를 판정해 엉뚱한 모듈을 등록할 수 있다.
    this.lastUptimeMs = null;
    this.lastRssi = null;
    this.enrollmentCandidates = 0;
    // 후보 목록도 세션 단위다. 지난 세션의 Device 핸들을 재사용하면 이미 끊긴 객체에
    // connect() 를 걸게 된다.
    this.scanCandidates.length = 0;
    // 번호 힌트는 아래에서 앵커와 함께 다시 읽는다 — 지난 connect() 의 값을 쓰지 않는다.
    this.preferredSerial = null;
    this.connectedAdvSerial = null;

    // 앞서 취소한 안드로이드 대기 연결의 늦은 회수가 끝난 뒤에 시작한다 — 회수가 이번 연결을
    // 끊지 않게. 기다리는 동안 온 취소는 아래 확인 지점들이 받는다.
    const withdrawing = androidLinkCache.pendingWithdrawal();
    if (withdrawing !== null) await withdrawing;
    // 블루투스 꺼짐을 놓치지 않게 스캔 · 연결보다 먼저 건다 — 여기서 본 장치를 기록하므로
    // (`android-link-cache.ts`) 그 기록이 틀려지는 순간도 지켜봐야 한다. 한 번만 걸린다.
    if (Platform.OS === 'android') androidLinkCache.watch(this.manager);

    try {
      // ── 모듈 응답과 무관한 준비는 먼저 시작해 두고, 필요한 자리에서 기다린다 ──
      //
      // 예전에는 권한 → 어댑터 → fingerprint 읽기 → identity_pub 읽기를 하나씩 기다렸고,
      // device 공개키는 AUTH_INIT 응답을 받은 뒤에야 꺼냈다 (안드로이드는 프로세스 첫
      // 호출이 StrongBox 복호를 거쳐 느리다). 순서와 판정은 그대로 두고 겹치기만 한다.
      //
      // - 앵커·힌트 읽기: 셋을 동시에 읽을 뿐이다. 실패하면 아래 await 자리에서 예전과
      //   같은 오류로 던져진다.
      // - device 공개키: 공개 값이라 미리 꺼내도 잃을 것이 없다. **서명은 미리 하지
      //   않는다** — 서명 대상에 모듈의 임시 공개키가 들어가 AUTH_INIT 응답 뒤에만 된다.
      const anchorsPromise = Promise.all([
        getStoredFingerprint(),
        getStoredTrustedIdentityPub(),
        getStoredSerialHint(),
        getStoredKnownDevice(),
      ]);
      // 권한 거부 등으로 await 전에 빠져나가도 미처리 rejection 이 되지 않게 한다.
      // await 하는 쪽은 여전히 원래 오류를 받는다.
      anchorsPromise.catch(() => undefined);
      const devicePubPromise = prefetchDevicePub();

      // ⚠️ Android 12+ 는 BLUETOOTH_SCAN / BLUETOOTH_CONNECT 가 **런타임** 권한이라
      // 매니페스트 선언만으로는 스캔이 안 되고 ble-plx 가
      // "Device is not authorized to use BluetoothLE" 로 실패한다. 레거시
      // ble-module-session.ts 는 이 게이트를 갖고 있었는데 Option B 이관 때
      // 함께 옮겨지지 않아, 실 BLE 를 켜도 모듈이 영영 연결되지 않았다.
      if (!(await ensureBlePermissions())) {
        // 게이트가 이 문장을 그대로 보여 준다 — 던지는 순간의 언어로 고른다.
        throw new SecretModuleRequestError(
          'not_connected',
          translate(
            'Bluetooth permission was denied (BLUETOOTH_SCAN · BLUETOOTH_CONNECT). Please allow it in Settings.',
            'BLE 권한이 거부되었습니다 (BLUETOOTH_SCAN · BLUETOOTH_CONNECT). 설정에서 허용해 주세요.',
          ),
        );
      }
      await this.waitForAdapterOn();

      // TOFU 페어링 · 정책 · 최초 접속이면 저장, 이후엔 검증.
      // Trusted · identity_pub · 도 · fingerprint 와 · 함께 · 검증.
      const [storedFingerprint, storedIdentityPub, serialHint, knownDevice] = await anchorsPromise;
      // 번호로 지목한 등록은 사용자가 입력한 번호로만 고른다 — 힌트를 섞지 않는다.
      this.preferredSerial =
        this.enrollmentSerial === null ? serialHintForAnchor(serialHint, storedFingerprint) : null;
      // 연결 시트의 "모듈에 연결 중" 판단용 — 아래 루프가 첫 시도 뒤 preferredSerial 을 지운다.
      const trustedSerial = this.preferredSerial;
      // 대기 연결 — 일반 재연결에서만. 등록·인수 흐름은 사용자가 고른 모듈을 찾아야 한다.
      this.knownDeviceId =
        this.enrollmentSerial === null && !this.ownershipActionMode
          ? this.pendingConnectTarget(knownDeviceForAnchor(knownDevice, storedFingerprint))
          : null;

      // 스캔 · 세션 · 전체 · 예산 · 3회까지 · 재시도 · (또는 · scan timeout · 도달).
      // 실무상 · mismatch · 방어는 · 근처 · BINU 광고 · 개수 · 유한 · 사고 방지가
      // 목적이라 · 세션당 · 몇 회면 · 충분. 무한 loop · 은 · 불필요.
      const MAX_TOFU_ATTEMPTS = 5;
      let lastError: SecretModuleRequestError | null = null;
      let gateRetries = 0;
      let transientRetries = 0;
      // 바로 앞 시도가 게이트 거부(모듈이 자석 분리 처리 중)였으면 힌트를 남긴다 — 같은
      // 모듈을 곧바로 다시 찾으려는 것이다 (횟수는 MAX_GATE_RETRIES 로 묶인다).
      let keepHint = false;
      // 바로 앞 시도가 일시적 링크 실패였으면 **그 장치**에 곧바로 다시 붙는다 — 스캔도 번호
      // 힌트도 거치지 않는다. 힌트를 살려 두면 내 번호를 위조 광고하는 장치가 실패할 때마다
      // 창을 바로 닫게 되므로(위 Codex 리뷰), 대상은 번호가 아니라 방금 실패한 장치 하나다.
      let retryDevice: Device | null = null;

      // 같은 장치 재시도(transientRetries)는 시도 예산에 넣지 않는다 — 따로 MAX_TRANSIENT_RETRIES
      // 로 묶여 있고, 넣으면 실패하는 위조 장치 하나가 진짜 모듈을 고를 기회를 깎아 먹는다.
      for (let attempt = 0; attempt < MAX_TOFU_ATTEMPTS + transientRetries; attempt += 1) {
        // 번호 힌트는 connect() 한 번에 **첫 시도에서만** 쓴다. 여기 다시 왔다는 것은 앞선
        // 후보가 실패했다는 뜻이므로(연결·인증·TOFU 무엇이든) 남은 시도는 예전처럼 창
        // 끝까지 모아 신호 세기로 고른다. 번호는 위조할 수 있어서, 매번 다른 ID 로 내
        // 번호를 광고하는 장치가 있으면 시도마다 창이 그 광고에서 바로 닫혀 진짜 모듈을
        // 고를 기회 없이 5회를 다 쓰게 된다 (2026-10-16 Codex 리뷰).
        if (attempt > 0 && !keepHint) this.preferredSerial = null;
        keepHint = false;

        // ── 대기 연결 (첫 시도) ──────────────────────────────────────────────
        //
        // 신뢰 모듈의 장치 식별자를 알면 스캔하지 않고 그 기기에 연결 요청을 걸어 둔다.
        // OS(블루투스 컨트롤러)가 모듈의 광고를 기다렸다가 붙는 순간 연결한다 — 자석을
        // 붙여 모듈이 켜지는 즉시 연결되고, 기다리는 동안 앱은 라디오를 켜 두지 않는다.
        // iOS 는 CoreBluetooth 연결 요청, 안드로이드는 autoConnect 연결이다.
        // OS 가 식별자를 모르거나 요청이 실패하면 예전처럼 스캔으로 찾는다.
        let preConnected: Device | null = null;
        if (attempt === 0 && this.knownDeviceId !== null) {
          preConnected = await this.connectWhenAdvertised(this.knownDeviceId);
          if (preConnected !== null && this.searchCancelRequested) {
            // 붙은 직후 취소가 왔다 — 아직 this.device 가 아니라 cleanup 이 못 끊는다.
            void Promise.resolve(preConnected.cancelConnection()).catch(() => undefined);
          }
          this.throwIfSearchCancelled();
        }
        const retryTarget: Device | null = retryDevice;
        retryDevice = null;
        // 쉬는 동안 취소가 왔으면 다시 붙지 않는다 (스캔 경로는 scanForDevice 가 확인한다).
        if (retryTarget !== null) this.throwIfSearchCancelled();
        const scanned: Device = preConnected ?? retryTarget ?? (await this.scanForDevice());
        // 이 장치가 광고에 실은 번호 — 내 모듈로 확인되면 다음 재연결 힌트가 된다.
        // (대기 연결로 붙은 장치는 광고를 거치지 않았으므로 번호가 없다 — 힌트는 그대로 둔다.)
        this.connectedAdvSerial =
          preConnected === null ? serialFromManufacturerData(scanned.manufacturerData) : null;
        // 화면에 "모듈에 연결 중" 을 띄워도 되는 후보만 알린다 — 신뢰 모듈의 장치 식별자로
        // 붙었거나(대기 연결) 신뢰 모듈의 번호를 광고한 장치. 근처 남의 모듈을 잡을 때마다
        // 시트가 뜨면 2026-08-31 의 "시도때도 없이 나타남" 이 돌아온다. 번호는 위조할 수
        // 있지만 여기서는 안내에만 쓰고, 신뢰 판단은 아래 앵커 대조가 한다.
        if (
          preConnected !== null ||
          (trustedSerial !== null &&
            this.connectedAdvSerial !== null &&
            serialEquals(this.connectedAdvSerial, trustedSerial))
        ) {
          this.emitConnectStage(CONNECT_STAGE.linking);
        }
        try {
          // 시간 제한을 둔다 — 광고가 끊긴 장치(그새 꺼진 모듈)에 건 연결은 iOS 에서 영영
          // 끝나지 않고, 그러면 이 connect() 에 합류한 등록·인수 흐름까지 멈춘다.
          //
          // 연결부터 ready 직전까지(서비스 탐색 · 구독 · 인증 포함) 취소가 오면
          // `cancelSearch` 가 이 장치의 연결을 끊어, 걸려 있는 대기가 곧바로 실패하게
          // 한다. 그래서 이 표시는 ready 직전이나 이 시도가 실패할 때 내린다.
          this.connectingDeviceId = scanned.id;
          this.device = preConnected ?? (await scanned.connect({ timeout: CONNECT_TIMEOUT_MS }));
          this.negotiatedMtu = null;
          // 붙었다 — 안드로이드 스택이 이 장치의 주소 종류를 안다. 다음 재연결은 대기 연결로.
          if (Platform.OS === 'android') androidLinkCache.note(this.device.id);
          this.throwIfSearchCancelled();
          // 연결 간격을 당겨 둔다(안드로이드 HIGH · 11.25~15ms). 아래 서비스 탐색 · 구독 ·
          // 인증 · K_seal 까지 수십 번의 왕복이 이 간격에 비례한다. ready 뒤에
          // BALANCED 로 되돌린다(`scheduleRelaxPriority`).
          this.requestPriority(this.device, 'high');
          await this.device.discoverAllServicesAndCharacteristics();
          await this.bindCharacteristics();
          this.subscribePersistentNotifications();

          // Op 0x10 · Mutual Auth Init · 실 세션 협상 (sig 검증 · session_key 파생).
          // fingerprint · identity_pub · 을 · 함께 · 반환.
          const initResult = await this.performMutualAuthInit();
          const { fingerprint, identityPub, sessionKey, ephemeralAppPub, ephemeralModulePub } =
            initResult;

          // ── TOFU · 판정 ──────────────────────────────────────────
          //
          // ⚠️ 저장(앵커 고정)은 여기서 하지 않고 **verify 로 peer_state 를 안 뒤로
          // 미룬다.** 이유(Codex P2): 새로 설치한 앱이 스캔에서 남의 이미-바인딩된
          // 모듈을 먼저 잡으면, 그 모듈을 TOFU 앵커로 박아버려 이후 자기 모듈을
          // mismatch 로 거부한다. peer_state=stranger 면 앵커로 고정하지 않는다 — 평소
          // 연결은 링크를 놓고 not_owner 로 끝내고, 등록 · 인수 흐름은 세션을 유지하되
          // 앵커를 보류한다 (아래 verify 후 분기).
          //
          // 반면 기존 앵커와 **다른** 모듈(mismatch)은 서명 검증까지 갈 필요 없이
          // 여기서 즉시 건너뛴다 — 이미 신뢰하는 모듈이 아니니까.
          //
          // 예외: **번호로 지목한 등록**(enrollmentSerial) 은 건너뛰지 않는다 (2026-09-09 ·
          // 모듈 교체 · §17 공백). 옛 모듈을 잃고 새 모듈을 등록하려는 사용자는 폰에 옛
          // 앵커가 있어 여기서 막히면 "못 찾음" 으로만 끝난다. 사용자가 각인 번호를 쳐서
          // 고른 모듈이므로 판정까지 가되, 앵커는 **덮어쓰지 않고 보류**한다(replacingAnchor
          // → pinNow=false). 화면이 "등록된 모듈과 다른 모듈" 임을 알리고 초기화 코드로
          // 확인을 받은 뒤 등록이 성공해야만 pendingAnchor 커밋으로 바뀐다. 취소하면 옛
          // 앵커가 그대로 남는다.
          let storeFingerprint = false;
          let storeIdentityPub = false;
          let replacingAnchor = false;

          if (storedFingerprint === null) {
            storeFingerprint = true; // 저장 보류 · verify 후 결정
          } else if (fingerprintsEqual(storedFingerprint, fingerprint)) {
            console.log('[option-b] TOFU match · pairing_fingerprint');
          } else if (this.enrollmentSerial !== null) {
            storeFingerprint = true; // 새 앵커 후보 · 보류
            replacingAnchor = true;
            console.warn(
              '[option-b] 번호 지목 등록 · 앵커와 다른 모듈(fingerprint) · 판정까지 진행 · 앵커 보류',
            );
          } else {
            const mac = scanned.id;
            console.warn(`[option-b] TOFU fingerprint mismatch · MAC=${mac}`);
            this.skipMac(mac);
            this.softDisconnectCurrentDevice();
            sessionKey.fill(0);
            lastError = new SecretModuleRequestError(
              'tofu_mismatch',
              `device MAC=${mac} · fingerprint mismatch`,
            );
            continue;
          }

          if (storedIdentityPub === null) {
            storeIdentityPub = true; // 저장 보류
          } else if (identityPubsEqual(storedIdentityPub, identityPub)) {
            console.log('[option-b] TOFU match · identity_pub');
          } else if (this.enrollmentSerial !== null) {
            storeIdentityPub = true; // 새 앵커 후보 · 보류
            replacingAnchor = true;
            console.warn(
              '[option-b] 번호 지목 등록 · 앵커와 다른 모듈(identity_pub) · 판정까지 진행 · 앵커 보류',
            );
          } else {
            const mac = scanned.id;
            console.warn(`[option-b] TOFU identity_pub mismatch · MAC=${mac}`);
            this.skipMac(mac);
            this.softDisconnectCurrentDevice();
            sessionKey.fill(0);
            lastError = new SecretModuleRequestError(
              'tofu_mismatch',
              `device MAC=${mac} · identity_pub mismatch`,
            );
            continue;
          }

          // ── 앵커가 하나도 없는 일반 재연결 · **이 계정의 모듈**인가 ──────────
          //
          // 로그아웃은 앵커를 지우지만 모듈은 여전히 이 폰(device 키)을 주인으로 안다. 그래서
          // 같은 계정이 다시 로그인하면 아래 첫 페어링 경로로 앵커를 다시 박아 복구한다.
          // 그런데 모듈이 기억하는 것은 **폰**이지 계정이 아니다 — 같은 폰에 **다른 계정**이
          // 로그인해도 앞 계정의 모듈은 owner 라고 답한다. 그대로 박으면 다른 계정이 남의
          // 모듈을 자기 것으로 삼는다.
          //
          // 그래서 이 경우는 서버에 **이 계정 이름으로** 올라간 모듈 공개키와 같은 모듈만
          // 이어 간다(`setAccountModuleIdentityPub` · bootstrap 훅이 넣어 준다). 번호로 지목한
          // 등록과 인수 흐름은 사용자가 직접 고른 대상이라 여기서 거르지 않는다.
          if (
            storedFingerprint === null &&
            storedIdentityPub === null &&
            this.enrollmentSerial === null &&
            !this.ownershipActionMode &&
            (this.accountModuleIdentityPub === null ||
              !identityPubsEqual(this.accountModuleIdentityPub, identityPub))
          ) {
            const mac = scanned.id;
            console.warn(`[option-b] 앵커 없음 · 이 계정에 등록된 모듈이 아님 · 건너뜀 MAC=${mac}`);
            this.skipMac(mac);
            this.softDisconnectCurrentDevice();
            sessionKey.fill(0);
            lastError = new SecretModuleRequestError(
              'tofu_mismatch',
              `device MAC=${mac} · not this account's module`,
            );
            continue;
          }

          // Verify · 왕복 · 이제 **앱도 자기 device 키로 서명**한다 (Phase 3 · V3 수정).
          // 응답의 peer_state 가 모듈이 이 폰을 어떻게 보는지 알려준다.
          // 앵커 대조(또는 이 계정의 모듈 확인)를 통과한 모듈이다 — 여기부터 "보안 확인 중".
          this.emitConnectStage(CONNECT_STAGE.verifying);
          const peerState = await this.performMutualAuthVerify(
            ephemeralAppPub,
            ephemeralModulePub,
            identityPub,
            devicePubPromise,
          );

          // ── 앵커를 아직 못 박은 폰이 stranger 를 받았을 때 (2026-11-15) ────────
          //
          // 예전에는 여기서 이 MAC 을 건너뛰고 다시 스캔했다(Codex P2: 남의 모듈을 앵커로
          // 박지 않으려고). 지금은 그러지 않고 아래 "평소 연결" 분기로 놓고 끝낸다:
          //   - 평소 연결에서 여기까지 오는 모듈은 **이 계정의 모듈뿐**이다. 남의 모듈은 VERIFY
          //     전에 걸러진다 — 앵커가 있으면 앵커 불일치로, 없으면 위의 계정 대조로.
          //   - 그러니 stranger 답은 "내 모듈이 다른 폰에 등록돼 있다" 는 뜻이다. 안드로이드
          //     재설치 · 데이터 삭제(Keystore 키가 사라짐), 새 폰, 또는 모듈을 넘겼는데 서버의
          //     이 계정 기록(덮어쓰기만 하고 지우지 않는다)이 아직 그 모듈을 가리키는 경우다.
          //   - 다시 스캔해도 받아 줄 다른 모듈은 없다. 같은 모듈을 ~10초마다 다시 잡아 시간당
          //     ~300번 인증(CR2032)하고, 주인 폰에 필요한 하나뿐인 연결을 그동안 쥘 뿐이다.
          // 앵커를 박지 않는 것(§19.2 ④)은 그대로다 — 아래 throw 가 pinNow 의 저장보다 앞이다.
          //
          // **이미 신뢰하던**(둘 다 match) 모듈의 stranger 는 기기 인수 시나리오지만, 평소
          // 연결에서는 이것도 아래에서 놓는다 — 인수는 connectForOwnershipAction 으로 다시 붙어
          // 진행한다. 세션을 유지하는 것은 번호로 지목한 등록(enrollmentSerial · 폰 분실 흐름)과
          // 인수 흐름(ownershipActionMode)뿐이다(아래 pinNow 에서 앵커는 보류). 번호는 비밀이
          // 아니므로 이것은 보안 근거가 아니라 "사용자가 명시적으로 고른 대상" 이라는 UX 근거다.

          // **평소 연결**(등록 · 인수 · 초기화 화면이 아님)에서 주인이 아니라는 답을 받았다 —
          // 링크를 놓고 끝낸다. 붙잡고 있으면 안 된다:
          //
          // 모듈은 연결을 하나만 받고, 연결돼 있는 동안 광고하지 않는다. 그래서 이 폰이
          // 쥐고 있으면 **진짜 주인 폰은 광고를 못 봐서 영영 못 붙는다.** 실기기에서 이렇게
          // 터졌다 — 예전에 이 모듈을 등록했던 폰은 앵커가 그대로 맞아(초기화해도 모듈 신원
          // 키는 그대로다) iOS 대기 연결로 재부팅한 모듈을 먼저 잡고, S5 라는 답을 받고도
          // 연결을 유지한 채 K_seal 을 NOT_OWNER 로 계속 거절당했다. 주인 폰은 "찾는 중" 에
          // 머물렀다 (2026-11-14 · "최초 등록 후 떼었다 붙이면 안 붙음 · 쓰다가 갑자기 안 붙음").
          //
          // 예전에 이 연결을 유지한 이유(이 세션 위에서 등록 · 인수)는 더 이상 이 경로의 일이
          // 아니다 — 등록 · 인수 · 초기화 화면은 먼저 끊고 connectForEnrollment /
          // connectForOwnershipAction 으로 다시 붙는다. 화면 안내는 errorKind(not_owner ·
          // not_bound)로 나간다 — 설정의 모듈 카드와 비밀 채팅 게이트가 안내 문장과 [모듈 등록]
          // 을 보이고, 레이아웃은 not_bound 일 때만 등록 화면을 연다. 부트스트랩은 이 둘에서
          // 자동 재시도를 멈춘다 —
          // 다시 붙어도 같은 답이고, 붙는 것만으로 주인의 연결을 가로막는다.
          //
          // 앵커가 없는 폰(서버의 이 계정 모듈 공개키로 대조 · setAccountModuleIdentityPub)과
          // 앵커가 하나만 있는 폰도 이 분기로 온다 (2026-11-15). 앵커를 박지 않는 규칙(§19.2 ④)은
          // 그대로다 — throw 가 setStoredFingerprint / setStoredTrustedIdentityPub 보다 앞이다.
          if (
            peerState !== PEER_STATE.owner &&
            !this.ownershipActionMode &&
            this.enrollmentSerial === null
          ) {
            const mac = scanned.id;
            const kind = peerState === PEER_STATE.stranger ? 'not_owner' : 'not_bound';
            console.warn(
              `[option-b] 주인 아닌 모듈(${kind}) · 평소 연결에서는 붙잡지 않고 놓는다 · MAC=${mac}`,
            );
            if (peerState === PEER_STATE.stranger) this.sawUnauthorizedModule = true;
            this.softDisconnectCurrentDevice();
            sessionKey.fill(0);
            throw new SecretModuleRequestError(kind, `released non-owner module · MAC=${mac}`);
          }

          // 여기 도달 = 앵커 후보: 내 모듈(owner) 이거나, 이미 신뢰하던 모듈이거나,
          // 등록·인수 대상이다.
          //
          // ⚠️ **아직 내 것이 아닌 모듈은 박지 않는다** (2026-08-25 Codex 리뷰 ④).
          //   - stranger (인수 모드): 인수가 성공해야 내 모듈이다
          //   - stranger (번호 지목 등록 · 폰 분실 흐름): 옛 코드로 초기화하고 **다시
          //     등록해야** 내 모듈이다. 옛 코드가 틀려 포기했을 때 남의 앵커가 남으면
          //     이후 진짜 내 모듈 등록이 tofu_mismatch 로 막힌다 (2026-09-09)
          //   - unbound: **등록이 성공해야** 내 모듈이다. 여기서 박으면, 등록 화면에서
          //     엉뚱한 후보가 잡혀 사용자가 [취소] 했을 때 남의 모듈이 신뢰 앵커로
          //     남아 — 이후 진짜 내 모듈 등록이 전부 tofu_mismatch 로 막힌다
          // 보류한 앵커는 enrollOwner / claimOwnerWithAuthorization 성공 시 박고,
          // 성공 없이 끊기면 cleanup() 이 버린다.
          //   - 앵커와 다른 모듈(replacingAnchor · 모듈 교체): owner 라고 답해도 지금 박지
          //     않는다. 옛 앵커를 새 모듈로 바꾸는 것은 사용자가 화면에서 확인하고 등록에
          //     성공했을 때만이다 — 번호를 안 남의 모듈이 "주인" 이라 답해 앵커를 가로채는
          //     길을 막는다
          const strangerForAction = this.ownershipActionMode || this.enrollmentSerial !== null;
          const pinNow =
            !replacingAnchor &&
            peerState !== PEER_STATE.unbound &&
            !(strangerForAction && peerState === PEER_STATE.stranger);
          if (storeFingerprint && pinNow) {
            await setStoredFingerprint(fingerprint);
            console.log('[option-b] TOFU first-pair · storing pairing_fingerprint');
          }
          if (storeIdentityPub && pinNow) {
            await setStoredTrustedIdentityPub(identityPub);
            // 실제 모듈이 이 폰에 등록됐다 — '모듈 없으면 가리기' 스위치를 열어 준다(2026-11-12).
            void markModuleRegistered();
            console.log('[option-b] TOFU first-pair · storing module identity_pub');
          }
          // 등록·인수 성공 시 뒤늦게 박기 위해 보관. 이미 박혀 있던 모듈이면
          // (storeFingerprint=false) 다시 박을 것도 없다.
          this.pendingAnchor =
            pinNow || (!storeFingerprint && !storeIdentityPub)
              ? null
              : { fingerprint, identityPub };

          // 지금 붙은 모듈이 **현재 앵커의 모듈**이면(앵커와 일치했거나 지금 막 박았다)
          // 그 광고 번호를 다음 재연결 힌트로 남긴다. 보류 중인 앵커는 등록·인수가
          // 성공해 커밋될 때 남긴다 — 아직 내 모듈이 아니다.
          if (!replacingAnchor && (!storeFingerprint || pinNow)) {
            this.rememberTrustedModule(fingerprint);
          }

          // 이 세션의 모듈 신원 — 인수 요청(QR) 조립에 필요하다.
          this.sessionModuleIdentityPub = identityPub;
          this.peerState_ = peerState;

          // Session AEAD · 컨텍스트 · 활성화.
          this.sessionAead?.destroy();
          this.sessionAead = new SessionAead(sessionKey);
          sessionKey.fill(0);

          // ⚠️ 등록 · 인수 · 초기화 흐름에서는 peer_state 가 owner 가 아니어도 **연결을 유지한다.**
          // (평소 연결은 위에서 이미 놓았다.)
          //
          // S3(미바인딩) 이면 최초 등록(enrollOwner)을, S5(비인가) 면 기기 인수
          // (claimOwnerWithAuthorization)를 해야 하는데, 둘 다 이 세션 위에서만
          // 가능하다. 여기서 끊으면 등록·인수 경로 자체가 사라진다. 사용자를 기다리는
          // 동안 모듈이 끊지 않게 화면 진입 함수가 keepalive 를 건다(startNonOwnerKeepalive).
          //
          // 대신 K_seal 등 실제 키 배급은 모듈 게이트가 막는다 (NOT_BOUND /
          // NOT_OWNER 응답). 즉 "연결은 되지만 아무것도 못 가져간다" 가 정상이다.
          // 통과 · 나머지 · 세팅 · 완료.
          // 인증하는 사이 취소가 왔으면 ready 로 넘기지 않는다 — 등록·인수 흐름은 이 연결을
          // 끊고 새로 붙을 참이다.
          this.throwIfSearchCancelled();
          await this.subscribeLiveness();
          this.throwIfSearchCancelled();
          // 여기부터는 연결이 완성된다 — 취소가 더는 이 링크를 끊지 않는다.
          this.connectingDeviceId = null;
          this.startLivenessWatchdog();
          this.status_ = OPTION_B_MODULE_STATUS.ready;
          this.scheduleRelaxPriority();

          // 소유권 상태 안내. **여기서 등록(0x70)을 보내지 않는다** (2026-09-04).
          //
          // 예전에는 미바인딩 모듈을 만나면 이 자리에서 자동 등록했다. 그 경로는 사용자가
          // 어느 모듈인지 지목한 적이 없어, 여러 모듈이 광고하는 자리(팝업스토어)에서
          // 남의 모듈에 등록될 수 있었다. 등록은 설정 → [기기 등록] 화면에서 **모듈
          // 번호를 입력한 뒤** connectForEnrollment → enrollOwner 로만 일어난다.
          if (peerState === PEER_STATE.unbound) {
            console.warn(
              '[option-b] 미바인딩 모듈 · 등록되지 않음 · 설정 → 기기 등록에서 모듈 번호 입력 필요',
            );
          } else if (peerState === PEER_STATE.stranger) {
            // 다른 폰에 인가된 모듈. 연결은 유지하되 키 배급은 모듈이 막는다
            // (NOT_OWNER). 기기 인수는 UI 에서 QR 흐름으로 진행해야 한다.
            console.warn(
              '[option-b] 이 모듈은 다른 기기에 인가되어 있습니다 · 기기 인수(claimOwner) 필요',
            );
          }
          return;
        } catch (perDeviceErr) {
          // 이 장치 · 어떤 이유로 실패 · 스캔 다시.
          const mac = scanned.id;
          this.connectingDeviceId = null;

          // 취소된 connect() 는 다음 후보로 넘어가지 않고 여기서 끝낸다.
          if (this.searchCancelRequested) {
            this.softDisconnectCurrentDevice();
            throw perDeviceErr instanceof SecretModuleRequestError
              ? perDeviceErr
              : new SecretModuleRequestError('timeout', 'connect cancelled');
          }

          // 신뢰하던 모듈이 "주인 아님" 이라고 답했다(위 평소 연결 분기) — 판정이 끝났다.
          // 다음 후보로 넘어가거나 같은 모듈을 다시 시도하지 않는다.
          if (
            perDeviceErr instanceof SecretModuleRequestError &&
            (perDeviceErr.kind === 'not_owner' || perDeviceErr.kind === 'not_bound')
          ) {
            throw perDeviceErr;
          }

          // 모듈이 "자석 분리 처리 중" 이라며 거부했다(전원 게이트 · module_fsm.c). 고장도
          // 남의 모듈도 아니므로 건너뛰지 않고 잠시 뒤 같은 모듈을 다시 찾는다. 뗐다 바로
          // 붙였다면 모듈이 분리 절차를 취소하고 곧바로 다시 광고하고, 정말 뗐다면 꺼져서
          // 광고가 끊기므로 다시 붙일 때까지 기다리게 된다. 예전에는 이 MAC 을 건너뛰어
          // 자석을 다시 붙여도 한동안 그 모듈을 보지 않았다.
          if (isGateRejection(perDeviceErr) && gateRetries < MAX_GATE_RETRIES) {
            gateRetries += 1;
            console.warn(
              `[option-b] connect attempt · MAC=${mac} · 모듈이 자석 분리 처리 중이라 거부 · ` +
                `${GATE_RETRY_DELAY_MS}ms 뒤 같은 모듈 재시도 (${gateRetries}/${MAX_GATE_RETRIES})`,
            );
            this.softDisconnectCurrentDevice();
            lastError = perDeviceErr;
            keepHint = true;
            await new Promise<void>((resolve) => setTimeout(resolve, GATE_RETRY_DELAY_MS));
            continue;
          }

          lastError =
            perDeviceErr instanceof SecretModuleRequestError
              ? perDeviceErr
              : new SecretModuleRequestError(
                  'not_connected',
                  `attempt failed: ${perDeviceErr instanceof Error ? perDeviceErr.message : String(perDeviceErr)}`,
                );

          // 연결 끊김 · 응답 시간 초과 같은 일시적 실패 — 이 모듈을 10초 동안 건너뛰지 않고
          // 잠시 뒤 같은 장치에 다시 붙는다 (`MAX_TRANSIENT_RETRIES` 주석).
          if (isTransientLinkFailure(perDeviceErr) && transientRetries < MAX_TRANSIENT_RETRIES) {
            transientRetries += 1;
            console.warn(
              `[option-b] connect attempt · MAC=${mac} · 일시적 실패 · 건너뛰지 않고 ` +
                `${TRANSIENT_RETRY_DELAY_MS}ms 뒤 같은 장치에 다시 (${transientRetries}/${MAX_TRANSIENT_RETRIES})`,
              perDeviceErr,
            );
            this.softDisconnectCurrentDevice();
            retryDevice = scanned;
            await new Promise<void>((resolve) => setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
            continue;
          }

          console.warn(`[option-b] connect attempt · MAC=${mac} · failed · retrying`, perDeviceErr);
          this.skipMac(mac);
          this.softDisconnectCurrentDevice();
          continue;
        }
      }

      // 모든 · 시도 · 소진.
      throw (
        lastError ??
        new SecretModuleRequestError('tofu_mismatch', 'no trusted module found in scan window')
      );
    } catch (err) {
      this.status_ = OPTION_B_MODULE_STATUS.error;
      this.cleanup();
      if (err instanceof SecretModuleRequestError) throw err;
      throw new SecretModuleRequestError(
        'not_connected',
        `connect failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * TOFU 리셋 · 저장된 · trusted · fingerprint · 및 · identity_pub 을 · SecureStore
   * 에서 · 제거.
   *
   * Phase 3 · UX · "믿은 모듈 잊기" · 버튼에서 · 호출 예정. 테스트에서도 · 상태
   * 리셋 · 용도로 · 사용. 이 함수는 · 현재 · BLE 연결에는 · 영향을 주지 않음 —
   * 다음 · connect() · 호출부터 · fresh · TOFU · 로 · 동작.
   */
  async forgetTrustedModule(): Promise<void> {
    await clearStoredFingerprint();
    await clearStoredTrustedIdentityPub();
    await clearStoredSerialHint();
    await clearStoredKnownDevice();
    console.log('[option-b] TOFU · trusted module forgotten (fp + identity_pub + serial hint)');
  }

  /**
   * 연결 우선순위를 요청한다 — **안드로이드 전용**(iOS 는 앱이 연결 간격을 정할 수 없다).
   *
   * 기다리지 않는다. RxAndroidBle 큐에 순서대로 들어가 뒤이은 서비스 탐색보다 먼저
   * 처리되고, 실패해도 연결 자체에는 영향이 없다(간격만 그대로다).
   */
  private requestPriority(device: Device, priority: 'high' | 'balanced'): void {
    if (Platform.OS !== 'android') return;
    const value = priority === 'high' ? ConnectionPriority.High : ConnectionPriority.Balanced;
    void device.requestConnectionPriority(value).catch((err: unknown) => {
      console.warn(`[option-b] connection priority ${priority} 요청 실패 · 무시`, err);
    });
  }

  /**
   * ready 뒤 `RELAX_PRIORITY_AFTER_READY_MS` 가 지나면 BALANCED 로 되돌린다.
   *
   * 되돌리지 않으면 모듈이 붙어 있는 내내 11.25~15ms 간격으로 깨어나 CR2032 를 더 쓴다.
   * (되돌리지 않더라도 펌웨어가 연결 5초 뒤 선호값 30~50ms 를 요청하지만, 그건 폰이
   * 받아 줄 때의 얘기라 앱이 직접 되돌린다.)
   */
  private scheduleRelaxPriority(): void {
    this.clearRelaxPriorityTimer();
    const device = this.device;
    if (Platform.OS !== 'android' || device === null) return;
    this.relaxPriorityTimer = setTimeout(() => {
      this.relaxPriorityTimer = null;
      // 그새 끊겼거나 다른 연결로 바뀌었으면 손대지 않는다.
      if (this.device !== device || this.status_ !== OPTION_B_MODULE_STATUS.ready) return;
      this.requestPriority(device, 'balanced');
    }, RELAX_PRIORITY_AFTER_READY_MS);
  }

  private clearRelaxPriorityTimer(): void {
    if (this.relaxPriorityTimer === null) return;
    clearTimeout(this.relaxPriorityTimer);
    this.relaxPriorityTimer = null;
  }

  /**
   * 지금 연결한 모듈의 광고 번호를 앵커 `fingerprint` 와 묶어 재연결 힌트로 남긴다.
   *
   * 기다리지 않는다 — 힌트 저장이 늦거나 실패해도 연결 완료를 늦출 이유가 없다
   * (`setStoredSerialHint` 는 오류를 삼킨다). 이번 연결이 이미 같은 번호의 힌트로
   * 잡혔다면 다시 쓰지 않는다.
   */
  private rememberTrustedModule(fingerprint: Uint8Array): void {
    this.rememberSerialHint(fingerprint);
    // 대기 연결에 쓸 장치 식별자 — 같은 값이면 다시 쓰지 않는다.
    const deviceId = this.device?.id ?? null;
    if (deviceId !== null && deviceId !== this.knownDeviceId) {
      this.knownDeviceId = deviceId;
      void setStoredKnownDevice(fingerprint, deviceId);
    }
  }

  private rememberSerialHint(fingerprint: Uint8Array): void {
    const serial = this.connectedAdvSerial;
    // 광고에 번호가 없던 모듈(펌웨어 번호 계산 실패) — 힌트 없이 신호 세기로 고른다.
    if (serial === null) return;
    if (this.preferredSerial !== null && serialEquals(this.preferredSerial, serial)) return;
    this.preferredSerial = serial;
    void setStoredSerialHint(fingerprint, serial);
  }

  /**
   * TOFU · retry loop 에서 · 개별 · 장치 · 정리. 전체 · cleanup() · 과 달리
   * pendingResponses · 는 · 최근 · attempt · Init · 요청 · 이미 · 해소되었으므로
   * 그대로 두고 · device · char · notify sub · 만 · 정리 · 다음 · scan 준비.
   */
  private softDisconnectCurrentDevice(): void {
    this.stopNonOwnerKeepalive();
    // Session AEAD · 폐기 · key · zeroize · counter · 초기화.
    this.destroySessionAead();
    for (const sub of this.notifySubs) sub.remove();
    this.notifySubs.length = 0;
    // 남은 · pending · (있으면) · reject · 안 되면 · 다음 attempt · 에서 · key
    // 재사용 · 시 · 이전 · 콜백이 · 잘못된 · 프레임 · 처리하지 않도록 · 초기화.
    for (const [, resolver] of this.pendingResponses) {
      resolver({
        ok: false,
        error: new SecretModuleRequestError('not_connected', 'device rejected by TOFU'),
      });
    }
    this.pendingResponses.clear();
    try {
      void this.device?.cancelConnection();
    } catch {
      // noop.
    }
    this.device = null;
    this.negotiatedMtu = null;
    this.chars = {
      auth: null,
      kSeal: null,
      kAuthor: null,
      sign: null,
      x3dh: null,
      liveness: null,
      ownership: null,
    };
  }

  /**
   * 모듈 · 분리 · 앱 · 종료 · 시 · 호출. 모든 · 임시 · 상태 · 폐기.
   */
  disconnect(reason: LivenessDisconnectReason = 'ble_disconnected'): void {
    // 모듈을 기다리며 듣고 있는 중이었다면 그 스캔도 멈춘다 — 끊으라는데 뒤에서 계속
    // 듣다가 나중에 붙어 버리면 안 된다.
    this.cancelSearch();
    this.status_ = OPTION_B_MODULE_STATUS.disconnected;
    this.cleanup();
    // 등록된 · 핸들러 · 에 · disconnected · 이벤트 · 발화 (Store · wipe · 트리거).
    this.emitLiveness({ kind: 'disconnected', reason });
  }

  private cleanup(): void {
    // 끊긴(또는 끊을) 세션을 붙잡으러 가지 않는다.
    this.stopNonOwnerKeepalive();
    // Session AEAD · 폐기 · key · zeroize · counter · 초기화.
    this.destroySessionAead();
    // 끊긴 링크에 우선순위를 되돌리러 가지 않는다.
    this.clearRelaxPriorityTimer();
    // 소유권 판정은 **세션 단위**다. 남겨두면 끊긴 뒤에도 UI 가 "인가됨" 으로
    // 보이고, 다음 연결이 다른 모듈일 수도 있다.
    this.peerState_ = null;
    this.sessionModuleIdentityPub = null;
    // 인수가 성사되지 않은 채 끊겼다면 앵커를 박으면 안 된다.
    this.pendingAnchor = null;
    // 끊긴 장치의 광고 번호다. 다음 연결이 다른 장치면 그 번호를 힌트로 남기면 안 된다.
    this.connectedAdvSerial = null;
    this.connectingDeviceId = null;
    // 보관해 둔 Device 핸들은 이 세션의 것이다. 다음 세션이 물려받으면 이미 끊긴
    // 객체에 connect() 를 걸게 된다.
    this.scanCandidates.length = 0;
    // 세대 증가 · remove() 가 유발하는 취소 오류 콜백이 다음 세션을 건드리지 못하게.
    this.livenessGeneration += 1;
    this.livenessSub?.remove();
    this.livenessSub = null;
    for (const sub of this.notifySubs) sub.remove();
    this.notifySubs.length = 0;
    // 대기 · 중 · pending · 응답 · 실패로 · reject.
    for (const [, resolver] of this.pendingResponses) {
      resolver({
        ok: false,
        error: new SecretModuleRequestError('not_connected', 'connection cleaned up'),
      });
    }
    this.pendingResponses.clear();
    if (this.watchdog !== null) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    try {
      // best-effort · 이미 · 끊긴 · 경우 · 예외 · 무시.
      void this.device?.cancelConnection();
    } catch {
      // noop.
    }
    this.device = null;
    this.negotiatedMtu = null;
    this.chars = {
      auth: null,
      kSeal: null,
      kAuthor: null,
      sign: null,
      x3dh: null,
      liveness: null,
      ownership: null,
    };
  }

  // ─── 연결 단계 (화면 안내 전용) ───────────────────────────────

  onConnectStage(handler: (stage: ConnectStage) => void): () => void {
    this.connectStageHandlers.add(handler);
    return () => {
      this.connectStageHandlers.delete(handler);
    };
  }

  private emitConnectStage(stage: ConnectStage): void {
    // 등록 · 기기 인수 흐름은 자기 화면이 진행을 보여 준다 — 전역 연결 시트와 겹치지 않게.
    if (this.enrollmentSerial !== null || this.ownershipActionMode) return;
    for (const handler of [...this.connectStageHandlers]) {
      try {
        handler(stage);
      } catch (err) {
        // 안내가 깨져도 연결은 계속된다.
        console.warn('[option-b] connect stage handler threw', err);
      }
    }
  }

  // ─── Liveness · 이벤트 ────────────────────────────────────────

  onLivenessEvent(handler: (event: LivenessEvent) => void): () => void {
    this.livenessHandlers.add(handler);
    return () => {
      this.livenessHandlers.delete(handler);
    };
  }

  private emitLiveness(event: LivenessEvent): void {
    for (const handler of this.livenessHandlers) {
      try {
        handler(event);
      } catch {
        // 다른 · 핸들러 · 발화 · 계속 · best-effort.
      }
    }
  }

  // ─── BLE · 초기화 · 헬퍼 ─────────────────────────────────────

  /** Adapter · PoweredOn · 대기 · (max 5s). */
  private async waitForAdapterOn(): Promise<void> {
    const current = await this.manager.state();
    if (current === 'PoweredOn') return;
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => {
        sub.remove();
        reject(
          new SecretModuleRequestError('not_connected', 'BLE adapter not PoweredOn (timeout)'),
        );
      }, 5000);
      const sub = this.manager.onStateChange((state) => {
        if (state === 'PoweredOn') {
          clearTimeout(to);
          sub.remove();
          // 블루투스를 껐다 켜면 안드로이드의 스캔 카운터도 리셋된다. 우리 기록만
          // 남겨 두면 쓸 수 있는 슬롯을 놀리게 되므로 같이 비운다. (사용자가 "안 되면
          // 블루투스 껐다 켜기" 로 푸는 그 동작이 실제로 즉시 먹히게 만든다)
          bleScanBudget.reset();
          resolve();
        }
      }, true);
    });
  }

  /**
   * BINU · Service · UUID · 필터 · 스캔 · TOFU · skip set · 에 없는 · 첫 · 장치
   * 반환. skip set · 에 있는 · MAC · 은 · 계속 · 무시하며 · 다른 · 장치 · 발견
   * 을 · 기다린다. Timeout · 시 · SecretModuleRequestError('tofu_mismatch') · 로
   * 반환 (skip set · 이 · 비었으면 · 그냥 · 광고 없음이지만 · 상위 · retry loop
   * 가 · attempt 소진 · 후 · 여기서 · 나온 · error · 를 · lastError · 로 · 삼음).
   */
  private async scanForDevice(): Promise<Device> {
    // 라디오를 켜기 전에 **직전 스캔에서 남은 후보**를 먼저 쓴다. TOFU 재시도는
    // 대개 "같은 스캔에서 본 다른 모듈" 을 원하는 것이므로 다시 스캔할 이유가 없다.
    // (안드로이드 스캔 예산은 30초에 5회뿐이다 — `ble-scan-budget.ts` 참고)
    this.throwIfSearchCancelled();
    const cached = this.takeCachedCandidate();
    if (cached !== null) {
      console.log(`[option-b] scan · 캐시 후보 사용 MAC=${cached.id} · 스캔 생략`);
      this.lastRssi = cached.rssi ?? null;
      return cached;
    }

    // ⚠️ 첫 광고를 그냥 채택하지 않는다 (2026-08-25).
    //
    // 예전에는 스캔 콜백에서 처음 잡힌 장치로 즉시 확정했다. 그런데 전자상가처럼
    // **여러 사람이 동시에 개봉·등록**하는 상황에서는 남의 모듈이 먼저 잡히고,
    // 그것이 미바인딩(=갓 개봉) 이라 그대로 등록까지 되어 버린다. 두 사람 모두
    // 막히고 원인도 알기 어렵다.
    //
    // 그래서 잠깐 모아서 **신호가 가장 강한 것**을 고른다. 다만 이것은 이미 신뢰
    // 하는 모듈에 재연결할 때의 보조 수단일 뿐이다 — 최초 등록에서는 사용자가
    // 입력한 **모듈 번호**가 후보를 하나로 확정하므로 신호 세기에 기대지 않는다.
    //
    // 번호로 지목한 등록은 창을 더 길게 잡는다(`ENROLL_SCAN_COLLECT_MS`). 여기서
    // 못 보면 곧바로 실패로 끝나고 재시도 루프도 안 타기 때문에, 1.2초는 광고를
    // 놓치기만 해도 "번호가 틀렸습니다" 라는 **틀린 안내**로 이어졌다.
    //
    // 예외 — 이미 신뢰하는 모듈의 번호를 알면(`preferredSerial`) 그 번호의 광고를 본
    // 즉시 창을 닫는다. 신호 세기로 고르는 이유가 "어느 것이 내 모듈인지 모른다" 였으니
    // 알면 기다릴 이유가 없다. 번호는 순서만 정하고 판정은 여전히 TOFU 가 한다.
    const best = await this.collectBestAdvertisement(
      this.enrollmentSerial !== null ? ENROLL_SCAN_COLLECT_MS : SCAN_COLLECT_MS,
    );
    // 수집 창이 도는 동안 취소가 왔으면 고른 후보가 있어도 연결하지 않는다.
    this.throwIfSearchCancelled();
    if (best !== null) return best;

    // 등록 화면에서는 **더 기다리지 않는다.** 그 번호를 광고하는 모듈이 없다는 것은
    // 아직 안 붙였거나 번호를 잘못 입력했다는 뜻이고, 둘 다 사용자가 할 일이 있다.
    // 10초를 말없이 기다리는 것보다 바로 안내하는 편이 낫다.
    if (this.enrollmentSerial !== null) {
      throw new SecretModuleRequestError(
        'timeout',
        `등록: 번호 ${serialBytesToText(this.enrollmentSerial)} 인 모듈을 찾지 못했습니다 ` +
          '(모듈을 폰에 붙였는지 · 번호를 정확히 입력했는지 확인)',
      );
    }

    // 수집 창에서 아무 것도 못 봤다 — 더 기다린다(모듈이 아직 부팅 중일 수 있다).
    return this.awaitFirstAcceptableAdvertisement();
  }

  /**
   * `windowMs` 동안 광고를 모아 장치를 고른다.
   *
   * 최초 등록 중({@link enrollmentSerial} 설정 시)이면 **광고에 실린 모듈 번호가
   * 일치하는 것만** 후보로 본다. 일치한 후보가 2 이상(번호 충돌·위조)이면
   * RSSI 로 하나를 고르지 않고 실패한다.
   *
   * 일반 재연결에서 {@link preferredSerial} 을 광고하는 장치를 보면 창을 즉시 닫고
   * 그 장치를 맨 앞에 둔다. 그때까지 본 다른 후보는 재시도용으로 남는다.
   *
   * @returns 후보가 하나도 없으면 null
   */
  private async collectBestAdvertisement(windowMs: number): Promise<Device | null> {
    // 라디오를 켜기 전에 예산을 받는다. 없으면 여기서 기다린다 — 쏴 봐야 안드로이드가
    // 조용히 버려서 "광고가 없다" 로 오인하게 된다 (`ble-scan-budget.ts`).
    // 기다리는 중 취소가 오면 슬롯을 쓰지 않고 빠진다 — 호출자가 취소로 끝낸다.
    const waited = await bleScanBudget.acquireUnless(() => this.searchCancelRequested);
    if (waited === null) return null;
    if (waited > 0) {
      console.log(`[option-b] scan · 예산 대기 ${waited}ms 후 스캔 시작`);
    }
    return new Promise<Device | null>((resolve, reject) => {
      const seen = new Map<string, { device: Device; rssi: number }>();
      let finished = false;
      /** 힌트 번호(`preferredSerial`)를 광고한 장치 — 보이면 신호 세기와 무관하게 맨 앞. */
      let preferredId: string | null = null;

      /** {@link cancelSearch} 가 수집 중에 왔다 — 후보를 고르지 않고 null 로 끝낸다. */
      let cancelled = false;

      const finish = (): void => {
        if (finished) return;
        finished = true;
        if (this.searchAbort === abortCollect) this.searchAbort = null;
        this.stopScan();
        if (cancelled) {
          this.scanCandidates = [];
          resolve(null);
          return;
        }
        this.enrollmentCandidates = this.enrollmentSerial !== null ? seen.size : 0;
        if (this.enrollmentSerial !== null && seen.size > 1) {
          // 전용 종류로 던진다 — malformed 면 화면이 "번호 형식 오류" 로 오안내한다
          // (2026-09-09 Codex · 화면의 후보 수 사후 검사는 여기서 먼저 던져 죽은 코드였다).
          reject(
            new SecretModuleRequestError(
              'duplicate_serial',
              `등록: 번호 ${serialBytesToText(this.enrollmentSerial)} 인 모듈 광고가 ` +
                `${seen.size}개 발견되었습니다`,
            ),
          );
          return;
        }
        // RSSI 내림차순으로 줄을 세운다. 맨 앞을 이번에 쓰고, 나머지는 재시도용으로
        // 남긴다 — 예전처럼 최고 하나만 남기고 버리면 다음 시도가 스캔을 또 켜야 한다.
        const ranked = [...seen.values()].sort((a, b) => b.rssi - a.rssi);
        if (preferredId !== null) {
          const idx = ranked.findIndex((entry) => entry.device.id === preferredId);
          if (idx > 0) ranked.unshift(...ranked.splice(idx, 1));
        }
        const best = ranked.length > 0 ? ranked[0] : null;
        this.scanCandidates = ranked.slice(1).map((entry) => entry.device);
        if (best !== null) {
          this.lastRssi = best.rssi;
          console.log(
            `[option-b] scan · 후보 ${seen.size}개 · 선택 MAC=${best.device.id} RSSI=${best.rssi}` +
              ` · 재시도용 ${this.scanCandidates.length}개 보관` +
              (this.enrollmentSerial !== null
                ? ` · 번호 ${serialBytesToText(this.enrollmentSerial)} 일치`
                : '') +
              (preferredId !== null ? ' · 신뢰 모듈 번호 일치 · 수집 창 조기 종료' : ''),
          );
        }
        resolve(best === null ? null : best.device);
      };

      let to = setTimeout(finish, windowMs);

      // 수집 중에도 취소를 받는다 — 안 그러면 취소 직후 창이 끝나며 고른 후보로 연결을
      // 이어 가 버린다 (2026-10-16 Codex 리뷰).
      const abortCollect = (): void => {
        if (finished) return;
        cancelled = true;
        clearTimeout(to);
        finish();
      };
      this.searchAbort = abortCollect;

      const fail = (err: unknown): void => {
        if (finished) return;
        finished = true;
        clearTimeout(to);
        if (this.searchAbort === abortCollect) this.searchAbort = null;
        this.stopScan();
        reject(err);
      };

      /**
       * 번호가 일치하는 광고를 처음 본 뒤에는 **창을 짧게 줄인다.**
       *
       * 창을 길게 잡은 이유는 광고를 놓치지 않기 위해서지, 이미 찾은 뒤에도 계속 듣기
       * 위해서가 아니다. 그런데 원래는 찾든 못 찾든 끝까지 기다렸다 — 300ms 에 잡혀도
       * 6초를 썼다. 연결 실패로 재시도가 돌면 그게 5번 쌓여 30초가 되고, 안드로이드가
       * 30초에 5회로 스캔을 막는 바로 그 예산을 **이 변경이 스스로 태우게** 된다.
       *
       * 그렇다고 첫 광고에서 즉시 끊으면 안 된다. 같은 번호를 광고하는 모듈이 둘이면
       * 연결하지 않고 물어봐야 하는데(`duplicate_serial`), 즉시 끊으면 둘째를 영영 못
       * 본다. 그래서 **처음 본 시점부터 짧은 확인 창**만 더 듣는다 — LowLatency 스캔은
       * 계속 듣고 있으므로 이 정도면 근처의 두 번째 광고는 잡힌다.
       */
      /**
       * ⚠️ **한 번만 건다.**
       *
       * 이 함수는 번호가 맞는 광고가 올 때마다 불린다. 그런데 모듈은 30~60ms 마다
       * 광고하고(`BT_LE_ADV_CONN_FAST_1`), 같은 모듈이 계속 잡히는 동안 `seen.size`
       * 는 1 그대로다. 그래서 `armed` 가드가 없으면 **광고가 올 때마다 800ms 타이머를
       * 취소하고 다시 걸어**, 800ms 가 지나기 전에 다음 광고가 오므로 `finish()` 가
       * 영원히 실행되지 않는다. 첫 광고에서 원래의 6초 안전망까지 지워지므로 빠져나갈
       * 구멍도 없다.
       *
       * 결과는 등록 화면이 "모듈을 찾는 중…" 에서 영영 멈추는 것이었다. **모듈이
       * 가까이서 잘 광고할수록 확실하게 멈춘다** — 광고가 끊겨야만 등록이 진행되는,
       * 정확히 반대로 동작하는 상태였다 (2026-09-27 실기기 실측: Start Scan 뒤
       * Stop Scan 이 5분 넘게 찍히지 않았다).
       */
      let confirmArmed = false;
      const shortenAfterFirstMatch = (): void => {
        if (finished || confirmArmed || seen.size !== 1) return;
        confirmArmed = true;
        clearTimeout(to);
        to = setTimeout(finish, ENROLL_CONFIRM_MS);
      };

      const onAdvertisement = (device: Device | null): void => {
        if (device === null) return;
        if (Platform.OS === 'android') androidLinkCache.note(device.id);
        if (!this.isAcceptableCandidate(device.id)) return;
        // 같은 장치가 여러 번 잡히면 더 강한 값으로 갱신한다.
        //
        // 최초 등록 — 광고의 모듈 번호가 사용자 입력과 다르면 후보가 아니다.
        // 연결해서 확인하지 않고 광고에서 거르는 이유: BLE 주변기기는 한 번에 한
        // 연결만 받으므로, 남의 모듈에 붙어 확인하는 동안 **그 사람이 자기 모듈에
        // 붙지 못한다.** 혼잡한 자리에서 서로를 막게 된다.
        if (this.enrollmentSerial !== null) {
          const adv = serialFromManufacturerData(device.manufacturerData);
          if (adv === null || !serialEquals(adv, this.enrollmentSerial)) return;
        }
        const rssi = device.rssi ?? -127;
        const prev = seen.get(device.id);
        if (prev === undefined || rssi > prev.rssi) seen.set(device.id, { device, rssi });
        // 번호로 지목한 등록 — 같은 번호가 둘인지 보려고 짧은 확인 창만 더 듣는다.
        if (this.enrollmentSerial !== null) {
          shortenAfterFirstMatch();
          return;
        }
        // 일반 재연결 — 신뢰하는 모듈의 번호를 알고 그 광고가 왔으면 바로 닫는다.
        // 모르면(힌트 없음 · 번호 불일치) 창이 끝날 때까지 모아 가장 강한 신호를 고른다.
        if (this.preferredSerial !== null) {
          const adv = serialFromManufacturerData(device.manufacturerData);
          if (adv !== null && serialEquals(adv, this.preferredSerial)) {
            preferredId = device.id;
            clearTimeout(to);
            finish();
          }
        }
      };

      const started = this.manager.startDeviceScan(
        [BINU_OB_SERVICE_UUID],
        SCAN_OPTIONS,
        (err, device) => {
          if (finished) return;
          if (err !== null) {
            fail(err);
            return;
          }
          onAdvertisement(device);
        },
      );
      // ble-plx 3.x 는 스캔 시작 실패를 콜백 없이 Promise 로만 알릴 수 있다.
      void Promise.resolve(started).catch(fail);
    });
  }

  /**
   * 수집 창에서 후보를 못 찾았을 때 · `SCAN_TIMEOUT_MS` 까지 첫 유효 광고를 기다린다.
   * {@link cancelSearch} 로 언제든 멈출 수 있다 (등록·인수 화면 진입, 연결 해제).
   */
  private async awaitFirstAcceptableAdvertisement(): Promise<Device> {
    // 수집 창이나 예산 대기 중에 취소가 왔으면 스캔을 다시 켜지 않는다.
    const waited = await bleScanBudget.acquireUnless(() => this.searchCancelRequested);
    this.throwIfSearchCancelled();
    if (waited !== null && waited > 0) {
      console.log(`[option-b] scan(long) · 예산 대기 ${waited}ms 후 스캔 시작`);
    }
    return new Promise<Device>((resolve, reject) => {
      let done = false;

      const noModuleError = (why: string): SecretModuleRequestError =>
        this.tofuSkipMacs.size > 0
          ? new SecretModuleRequestError('tofu_mismatch', `no trusted module found (${why})`)
          : new SecretModuleRequestError('timeout', `scan: no BINU device advertisement (${why})`);

      /** 스캔·타이머·구독을 정리한다. 이미 끝났으면 false. */
      const settle = (): boolean => {
        if (done) return false;
        done = true;
        clearTimeout(to);
        if (this.searchAbort === abort) this.searchAbort = null;
        this.stopScan();
        return true;
      };

      const to = setTimeout(() => {
        if (settle()) reject(noModuleError(`${SCAN_TIMEOUT_MS / 1000}s`));
      }, SCAN_TIMEOUT_MS);

      const abort = (): void => {
        if (settle()) {
          reject(new SecretModuleRequestError('timeout', 'scan: search cancelled'));
        }
      };
      this.searchAbort = abort;

      const started = this.manager.startDeviceScan(
        [BINU_OB_SERVICE_UUID],
        SCAN_OPTIONS,
        (err, device) => {
          if (done) return;
          if (err !== null) {
            if (settle()) reject(err);
            return;
          }
          if (device === null) return;
          if (Platform.OS === 'android') androidLinkCache.note(device.id);
          if (!this.isAcceptableCandidate(device.id)) return;
          if (!settle()) return;
          this.lastRssi = device.rssi ?? null;
          resolve(device);
        },
      );
      // ble-plx 3.x 는 스캔 시작 실패를 콜백 없이 Promise 로만 알릴 수 있다. 그대로 두면
      // 스캔은 안 도는데 타이머만 남아 헛기다린다.
      void Promise.resolve(started).catch((err: unknown) => {
        if (settle()) reject(err);
      });
    });
  }

  /**
   * 스캔을 멈춘다. ble-plx 3.x 는 Promise 를 돌려주므로 실패를 받아 둔다(미처리 rejection
   * 방지). 호출 자체는 동기로 둬서, 멈춘 직후 들어오는 콜백은 각 호출자의 완료 플래그가 거른다.
   */
  private stopScan(): void {
    try {
      void Promise.resolve(this.manager.stopDeviceScan()).catch((err: unknown) => {
        console.warn('[option-b] stopDeviceScan 실패 · 무시', err);
      });
    } catch (err) {
      console.warn('[option-b] stopDeviceScan 실패 · 무시', err);
    }
  }

  /**
   * 이 광고를 후보로 볼 것인가.
   *
   * 연결에 실패해 건너뛰기로 한 MAC 은 `SKIP_MAC_TTL_MS` 동안 제외한다. 그 뒤에는 다시
   * 후보다 — 재부팅한 내 모듈일 수 있다.
   */
  private isAcceptableCandidate(id: string): boolean {
    const since = this.tofuSkipMacs.get(id);
    return since === undefined || Date.now() - since >= SKIP_MAC_TTL_MS;
  }

  /** 이 MAC 을 당분간 후보에서 뺀다 ({@link isAcceptableCandidate}). */
  private skipMac(mac: string): void {
    this.tofuSkipMacs.set(mac, Date.now());
  }

  /**
   * 대기 연결을 걸 장치를 고른다. iOS 는 저장된 식별자 그대로, 안드로이드는 이번 블루투스
   * 켜짐 동안 스캔이나 연결로 본 장치일 때만 — 스택이 모듈의 static random 주소를 모르면
   * autoConnect 가 영영 붙지 않는다(`android-link-cache.ts`). 아니면 null(스캔으로 찾는다).
   */
  private pendingConnectTarget(knownDeviceId: string | null): string | null {
    if (knownDeviceId === null) return null;
    if (Platform.OS === 'ios') return knownDeviceId;
    if (Platform.OS !== 'android') return null;
    return androidLinkCache.has(knownDeviceId) ? knownDeviceId : null;
  }

  /**
   * 취소한 안드로이드 대기 연결을 `LATE_WITHDRAW_MS` 뒤에 한 번 더 거둔다. 다음 connect() 는
   * 이 회수가 끝나기를 기다린다(`androidLinkCache.pendingWithdrawal`).
   */
  private withdrawLate(deviceId: string): void {
    androidLinkCache.trackWithdrawal(
      new Promise<void>((resolve) => {
        setTimeout(() => {
          Promise.resolve(this.manager.cancelDeviceConnection(deviceId))
            .catch(() => undefined)
            .then(() => resolve());
        }, LATE_WITHDRAW_MS);
      }),
    );
  }

  /**
   * **대기 연결** — 전에 연결한 신뢰 모듈(`deviceId`)에 연결 요청을 걸어 두고, 모듈이
   * 광고하는 순간 OS 가 연결해 주기를 기다린다. 앱은 스캔하지 않는다.
   *
   * - iOS: CoreBluetooth 연결 요청. 시간 제한이 없다.
   * - 안드로이드: `connectGatt(autoConnect = true)`. 블루투스 스택이 모듈 광고를 기다렸다 붙고,
   *   역시 시간 제한이 없다(직접 연결의 ~30초 133 이 없다). 다만 스택이 광고를 듣는 주기가
   *   OS 에 달려 있어, 붙는 데 걸린 시간을 로그로 남겨 실기기에서 잰다.
   *
   * 자석을 붙이지 않은 동안에는 이 대기가 끝나지 않는다. {@link cancelSearch} 가 요청을 거둬
   * `timeout` 으로 끝낸다(등록·인수 진입 · 로그아웃 · 연결 해제).
   *
   * @returns 연결된 장치. OS 가 이 식별자를 모르거나 요청이 거절되면 null — 호출자가 스캔으로
   *          찾는다.
   */
  private connectWhenAdvertised(deviceId: string): Promise<Device | null> {
    // 준비(권한 · 어댑터 · 앵커 읽기) 중에 온 취소는 받을 abort 가 아직 없어서 깃발만 남는다.
    // 그대로 걸면 시간 제한 없는 요청이 취소 없이 남아, 이 connect() 를 기다리는 등록·인수
    // 흐름까지 멈춘다.
    if (this.searchCancelRequested) {
      return Promise.reject(
        new SecretModuleRequestError('timeout', 'pending connection cancelled'),
      );
    }
    const android = Platform.OS === 'android';
    return new Promise<Device | null>((resolve, reject) => {
      let done = false;
      const settle = (): boolean => {
        if (done) return false;
        done = true;
        if (this.searchAbort === abort) this.searchAbort = null;
        if (this.connectingDeviceId === deviceId) this.connectingDeviceId = null;
        return true;
      };
      const abort = (): void => {
        if (!settle()) return;
        // 안드로이드는 요청이 아직 네이티브에 안 들어갔을 수 있다 — 조금 뒤 한 번 더 거둔다.
        if (android) this.withdrawLate(deviceId);
        reject(new SecretModuleRequestError('timeout', 'pending connection cancelled'));
      };
      this.searchAbort = abort;
      // 취소 시 cancelSearch 가 이 요청을 OS 에서 거둔다(cancelDeviceConnection).
      this.connectingDeviceId = deviceId;
      const startedAt = Date.now();
      console.log(
        `[option-b] 대기 연결(${android ? 'Android autoConnect' : 'iOS'}) · 신뢰 모듈의 광고를 OS 가 기다림 · 앱 스캔 없음`,
      );

      let pending: Promise<Device>;
      try {
        pending = Promise.resolve(
          android
            ? this.manager.connectToDevice(deviceId, { autoConnect: true })
            : this.manager.connectToDevice(deviceId),
        );
      } catch (err) {
        pending = Promise.reject(err);
      }
      pending.then(
        (device) => {
          if (!settle()) {
            // 그새 취소됐다 — 붙은 링크를 남기지 않는다.
            void Promise.resolve(device.cancelConnection()).catch(() => undefined);
            return;
          }
          console.log(`[option-b] 대기 연결 성공 · ${Date.now() - startedAt}ms 기다림`);
          resolve(device);
        },
        (err: unknown) => {
          if (!settle()) return;
          // 안드로이드는 다음 시도를 스캔부터 한다 — 스택의 기억이 틀렸을 수 있다.
          if (android) androidLinkCache.forget(deviceId);
          console.warn('[option-b] 대기 연결 실패 · 스캔으로 찾는다', err);
          resolve(null);
        },
      );
    });
  }

  /**
   * 서버에 이 계정 이름으로 올라간 모듈 identity_pub 을 알려 준다 (없으면 null).
   * 앵커 없는 일반 재연결에서 찾은 모듈이 이 계정의 것인지 대조한다 (connectImpl).
   */
  setAccountModuleIdentityPub(pub: Uint8Array | null): void {
    this.accountModuleIdentityPub = pub === null ? null : pub.slice();
  }

  /**
   * 진행 중인 connect() 를 멈춘다. 스캔 · 연결 · 인증 어느 단계든 `timeout` 으로 끝난다.
   *
   * 등록·인수 흐름은 진행 중인 일반 connect() 가 끝나기를 기다린 뒤 시작하는데, 그동안
   * 그 connect() 가 다음 스캔·연결로 넘어가지 않게 먼저 부른다.
   */
  cancelSearch(): void {
    // 진행 중인 connect() 가 없으면 걸 대상이 없다 — 다음 connect() 가 시작하자마자
    // 취소되면 안 된다(시작 때 어차피 내리지만, 쓸데없는 상태를 남기지 않는다).
    if (this.connectInFlight !== null) this.searchCancelRequested = true;
    // 끊을 장치를 **먼저** 잡아 둔다 — 아래 abort 가 대기 연결을 정리하며 이 표시를 지운다.
    const connecting = this.connectingDeviceId;
    this.searchAbort?.();
    // 연결 시도 중이면(대기 연결 포함) 그 시도도 거둔다 — 응답 없는 장치에 매달린
    // connect() 를 기다리게 하지 않고, OS 에 걸어 둔 연결 요청도 남기지 않는다. 끊긴 시도는
    // 장치별 catch 에서 취소로 처리된다.
    if (connecting !== null) {
      try {
        void Promise.resolve(this.manager.cancelDeviceConnection(connecting)).catch(
          () => undefined,
        );
      } catch {
        // 이미 끊겼거나 연결 전 — 시간 제한(CONNECT_TIMEOUT_MS)이 마저 끝낸다.
      }
    }
  }

  private throwIfSearchCancelled(): void {
    if (this.searchCancelRequested) {
      throw new SecretModuleRequestError('timeout', 'scan: search cancelled');
    }
  }

  /**
   * 직전 스캔에서 남겨 둔 후보 중 **아직 건너뛰지 않은** 첫 번째를 꺼낸다.
   *
   * skip set 은 재시도가 돌면서 늘어나므로, 보관해 둔 뒤에 걸러진 후보가 있을 수
   * 있다. 꺼낼 때 다시 확인한다.
   */
  private takeCachedCandidate(): Device | null {
    while (this.scanCandidates.length > 0) {
      const next = this.scanCandidates.shift();
      if (next === undefined) break;
      if (this.isAcceptableCandidate(next.id)) return next;
    }
    return null;
  }

  /** Service · discover · 후 · 6 · Characteristic · 핸들 · 저장. */
  private async bindCharacteristics(): Promise<void> {
    if (this.device === null) {
      throw new SecretModuleRequestError('not_connected', 'bindCharacteristics: device is null');
    }
    const services = await this.device.services();
    const svc = services.find((s) => s.uuid.toLowerCase() === BINU_OB_SERVICE_UUID.toLowerCase());
    if (svc === undefined) {
      throw new SecretModuleRequestError(
        'malformed',
        `bindCharacteristics: service ${BINU_OB_SERVICE_UUID} not found`,
      );
    }
    const characteristics = await svc.characteristics();
    const byUuid = new Map<string, Characteristic>();
    for (const c of characteristics) byUuid.set(c.uuid.toLowerCase(), c);

    const pick = (uuid: string, label: string): Characteristic => {
      const c = byUuid.get(uuid.toLowerCase());
      if (c === undefined) {
        throw new SecretModuleRequestError(
          'malformed',
          `bindCharacteristics: ${label} (${uuid}) not found`,
        );
      }
      return c;
    };

    this.chars = {
      auth: pick(BINU_OB_CHAR_AUTH_UUID, 'auth'),
      kSeal: pick(BINU_OB_CHAR_K_SEAL_UUID, 'kSeal'),
      kAuthor: pick(BINU_OB_CHAR_K_AUTHOR_UUID, 'kAuthor'),
      sign: pick(BINU_OB_CHAR_SIGN_UUID, 'sign'),
      x3dh: pick(BINU_OB_CHAR_X3DH_UUID, 'x3dh'),
      liveness: pick(BINU_OB_CHAR_LIVENESS_UUID, 'liveness'),
      ownership: pick(BINU_OB_CHAR_OWNERSHIP_UUID, 'ownership'),
    };
  }

  /** Char 6 · Liveness · Notify · 구독 · 핸들러 · 등록. */
  private async subscribeLiveness(): Promise<void> {
    const liveness = this.chars.liveness;
    if (liveness === null) {
      throw new SecretModuleRequestError(
        'not_connected',
        'subscribeLiveness: liveness char not bound',
      );
    }
    this.lastPingAt = Date.now();
    const generation = (this.livenessGeneration += 1);
    this.livenessSub = liveness.monitor((err, notified) => {
      // 죽은 구독의 뒤늦은 콜백은 전부 무시 (세대 필드 docstring 참고).
      if (generation !== this.livenessGeneration) return;
      if (err !== null) {
        console.warn('[option-b] liveness · monitor error', err);
        // ⚠️ 여기서 `status_` 를 반드시 내려야 한다 (2026-07-29).
        //
        // 예전엔 `emitLiveness` 만 했다. 그러면 store 는 phase='idle' 로 내려가 재-
        // bootstrap 을 걸지만, `connect()` 첫 줄의 `if (status_ === ready) return;` 에
        // 걸려 **스캔을 아예 다시 안 한다**. 이어지는 GET_KSEAL 이 죽은 링크에서 5초
        // 타임아웃 → phase='error' → 재시도 → 또 early-return … 이 헛도는 루프가
        // liveness watchdog(15초)이 뒤늦게 `status_` 를 내려줄 때까지 계속됐다.
        // 그래서 "상대가 자석을 다시 붙였는데 15초 넘게 아무 일도 안 일어나는" 체감이
        // 났다 — 그쪽 폰이 그동안 모듈을 찾고 있지조차 않았다.
        //
        // `disconnect()` 는 status_ 를 내리고 · cleanup 하고 · 같은 이벤트를 발화한다.
        this.disconnect();
        return;
      }
      if (notified === null || notified.value === null || notified.value === undefined) return;
      const bytes = base64ToBytes(notified.value);
      // 로그 안 함 — 이 notify 는 0.8초마다 온다. 한 줄씩 찍으면 logcat 이 이걸로
      // 도배돼 **정작 필요한 사건(자석 뗌 · author_offline · revoke)이 버퍼에서
      // 밀려난다** (2026-08-06 실기기 · 회수 미동작을 진단하려는데 직전 로그가
      // 이미 사라져 있었다). 연결 상태는 disconnect/detach 전이에서만 찍는다 —
      // 진단에 필요한 건 "살아 있다" 가 아니라 "끊겼다" 이다.
      // Char 6 · payload · [uptime_ms(4B LE)] || [status(1B)] · 헤더 · 없음.
      // Wire · Spec · § Char 6 · 은 · header · 명세 · 없이 · payload · 만 · 기술.
      // 그러나 · 공통 · header · 규약 · 준수 · 라면 · [VER][OP][STATUS][LEN][payload].
      // 방어적 · 파싱 · 5B · (payload · 만) · 또는 · 9B · (header · +  payload) · 둘 다 · 수용.
      let payload: Uint8Array;
      if (bytes.length === 5) {
        payload = bytes;
      } else if (bytes.length === 9 && bytes[1] === OP_LIVENESS_PING) {
        // 길이를 9 로 못 박는다 (2026-11-15). 펌웨어 핑은 5B 뿐이다(liveness_ping.c
        // LIVENESS_PAYLOAD_SIZE). >= 9 로 두면 봉인된 DETACH_IMMINENT(18B = 암호문 2B + tag
        // 16B)의 둘째 바이트가 우연히 0x60 인 경우(약 1/256)를 핑으로 읽는다 — 분리 신호를
        // 놓치고, recvCounter 가 안 올라 다음 봉인 응답이 tag 검증에 실패하고, 임의 바이트를
        // 배터리 · 변조 상태로 읽는다.
        payload = bytes.slice(4);
      } else if (bytes.length === 4 + ATTEST_PAYLOAD_LEN && bytes[1] === OP_LIVENESS_ATTEST) {
        // 서명된 생존 증명 (30초마다). 평문이 맞다 — 비밀이 없고, 상대 폰이
        // **공개키로** 검증해야 하므로 봉인하면 오히려 못 쓴다.
        //
        // 앱은 내용을 해석하지 않고 그대로 상대에게 중계한다. 검증은 받는 쪽이
        // 모듈 identity pub 으로 한다 — 중간의 누구도(서버 포함) 위조할 수 없다.
        this.emitLiveness({ kind: 'attest', frame: bytes.slice(4) });
        return;
      } else {
        // 평문 · liveness · 아님. SessionAEAD 봉인 notify · 시도 (DETACH_IMMINENT · op 0x61).
        // 세션 · 없으면 · 봉인 프레임 · 있을 수 없음 · skip.
        if (this.sessionAead === null) {
          return;
        }
        // 펌웨어 · notify_detach_imminent · plain [ver][op=0x61] · 2B → SessionAEAD wrap
        // · 총 · 30B 정도. session-aead.unwrapResponseFrame · 4B header 유지 · payload 평문화.
        // 즉 · 봉인 wire 는 · [4B header][ct+tag+nonce] · header 형식이 우리 응답 · 프레임 규약.
        // 여기서 · notify · 는 · 4B header 없이 · wire · 이므로 · 별도 · unwrap 경로 필요.
        // 임시 · 방식 · session-aead 의 counter/key · 이용 · 직접 AES-GCM decrypt.
        const unwrapped = this.sessionAead.unwrapNotify(bytes);
        if (unwrapped === null) {
          // Tag verify fail · SessionAEAD counter · desync · 또는 · 다른 종류 · 프레임 · skip.
          console.warn('[option-b] liveness · unknown frame · unwrap failed · len=', bytes.length);
          return;
        }
        if (
          unwrapped.length >= 2 &&
          unwrapped[0] === PROTO_VER &&
          unwrapped[1] === OP_DETACH_IMMINENT
        ) {
          console.log('[option-b] 🚨 DETACH_IMMINENT · Hall 자석 뗌 감지 · 즉시 revocation 트리거');
          this.emitLiveness({ kind: 'detach_imminent' });
          return;
        }
        console.warn(
          '[option-b] liveness · unwrapped · unknown op · len=',
          unwrapped.length,
          'op=',
          unwrapped[1],
        );
        return;
      }
      if (payload.length < 5) return;
      const uptimeMs = payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24);
      const statusByte = payload[4];
      const pingStatus: 'healthy' | 'battery_low' | 'tamper_detected' =
        statusByte === 0x01 ? 'battery_low' : statusByte === 0x02 ? 'tamper_detected' : 'healthy';
      this.lastPingAt = Date.now();
      // 최초 등록 안전장치에 쓴다 — "방금 자석을 붙인 모듈" 판별 (§ 최초 등록 scheme).
      this.lastUptimeMs = uptimeMs >>> 0;
      this.emitLiveness({
        kind: 'ping',
        payload: { uptimeMs: uptimeMs >>> 0, status: pingStatus },
      });
    });
  }

  /**
   * K_seal · K_author · Sign · X3DH · 4 · Char · notify · 영구 · 구독.
   * 응답은 · pendingResponses[uuid] · 로 · 라우팅.
   * CCCD · 를 · 연결 · 시 · 한 번만 · 활성화 · 이후 · write 마다 · 재활성화 · 필요 없음.
   *
   * ⚠️ Char 2/3/4/5 (kSeal · kAuthor · sign · x3dh) · 응답 · payload · 는 · Mutual
   * Auth 이후 · session AEAD · 봉인 · 상태. sessionAead · 활성 · 시 · payload · 를
   * · unwrapResponseFrame · 으로 · 복호. Char 1 (auth) · 은 · 봉인 · 대상 · 아님.
   */
  private subscribePersistentNotifications(): void {
    const respChars: {
      char: Characteristic | null;
      label: string;
      applySessionAead: boolean;
    }[] = [
      { char: this.chars.auth, label: 'auth', applySessionAead: false },
      { char: this.chars.kSeal, label: 'kSeal', applySessionAead: true },
      { char: this.chars.kAuthor, label: 'kAuthor', applySessionAead: true },
      { char: this.chars.sign, label: 'sign', applySessionAead: true },
      { char: this.chars.x3dh, label: 'x3dh', applySessionAead: true },
      // ⚠️ Char 7 을 여기 빠뜨리면 0x70/0x71/0x72 응답 notify 가 아예 도착하지 않아
      // 모든 소유권 op 가 timeout 으로 죽는다.
      { char: this.chars.ownership, label: 'ownership', applySessionAead: true },
    ];
    for (const { char, label, applySessionAead } of respChars) {
      if (char === null) continue;
      const uuid = char.uuid.toLowerCase();
      const sub = char.monitor((err, notified) => {
        if (err !== null) {
          console.warn(`[option-b] notify ${label} · monitor error`, err);
          return;
        }
        if (notified === null || notified.value === null || notified.value === undefined) return;
        let bytes = base64ToBytes(notified.value);
        console.log(`[option-b] notify ${label} · bytes=${bytes.length}`);
        if (bytes.length < 4) return;

        // Session AEAD · unwrap · Char 2-5 · 이며 · 세션 · 활성 · 이면 · 반드시 · 매
        // notify · 를 · 복호 · 한다. firmware · handle_char_write / notify_kauthor_async
        // 는 · 세션 · 활성 · 이면 · OK / 에러 · 무관하게 · 응답 · payload · 를 · 봉인 ·
        // counter_m_to_a · 를 · 증가 · 시키므로 · 클라 · 도 · 동일하게 · recvCounter ·
        // 를 · 증가 · 시켜야 · 다음 · 응답 · 의 · nonce · 가 · 맞는다.
        //
        // (⚠️ 과거 · 구현 · 은 · status != OK · 시 · unwrap · 스킵 · → · recvCounter ·
        //  미증가 · → · 다음 · OK · 응답 · 에서 · tag · verify · 실패 · 로 · 세션 ·
        //  폐기 · 되던 · 버그 · 가 · 있었다. K_AUTHOR_SERVE · 오류 · 이후 · KAUTHOR_INIT
        //  실패 · 사례 · 참고 · 2026-07-26.)
        //
        // 실패 · 시 · session · 폐기 · pending · 콜백에는 · auth_fail · 상승.
        if (applySessionAead && this.sessionAead !== null) {
          const unwrapped = this.sessionAead.unwrapResponseFrame(bytes);
          if (unwrapped === null) {
            const key = `${uuid}::${bytes[1]}`;
            const resolver = this.pendingResponses.get(key);
            this.pendingResponses.delete(key);
            // 세션 오염 — 이 세션은 더 쓸 수 없다. 버리고 **링크도 놓아**(아래
            // dropLinkAfterSessionLoss) 평소 재연결 + 상호인증으로 새 세션을 세운다.
            this.destroySessionAead();
            if (resolver) {
              resolver({
                ok: false,
                error: new SecretModuleRequestError(
                  'auth_fail',
                  `sessionAEAD: tag verify failed on ${label}`,
                ),
              });
            } else {
              console.warn(`[option-b] notify ${label} · AEAD unwrap fail · no pending`);
            }
            this.dropLinkAfterSessionLoss(`sessionAEAD tag verify failed on ${label}`);
            return;
          }
          bytes = unwrapped;
        }

        const { ver, op, status, len } = parseRespHeader(bytes);
        const key = `${uuid}::${op}`;
        const resolver = this.pendingResponses.get(key);
        if (!resolver) {
          console.warn(`[option-b] notify ${label} · no pending for op=0x${op.toString(16)}`);
          return;
        }
        this.pendingResponses.delete(key);
        if (ver !== PROTO_VER) {
          resolver({
            ok: false,
            error: new SecretModuleRequestError('malformed', `${label}: bad ver`),
          });
          return;
        }
        if (status !== STATUS_OK) {
          // 모듈 에러 status 는 여기서만 관측 가능 — resolver 이후 상위 catch 들이
          // UI 만 바꾸고 로그를 안 남겨 · 실기기 진단이 안 됐다 (2026-08-06 MINT
          // NVS_FULL 건). status 원값을 반드시 남긴다.
          console.warn(
            `[option-b] notify ${label} · op=0x${op.toString(16)} · ERROR status=0x${status.toString(16)}`,
          );
          resolver({ ok: false, error: statusToError(status, `${label}:op=0x${op.toString(16)}`) });
          return;
        }
        const end = Math.min(4 + len, bytes.length);
        const payload = bytes.slice(4, end);
        if (isRoomAuthorOp(op)) bytes.fill(0);
        resolver({ ok: true, payload });
      });
      this.notifySubs.push(sub);
    }
  }

  /** sessionAead 파기 · 폐기 · zeroize. */
  private destroySessionAead(): void {
    if (this.sessionAead !== null) {
      this.sessionAead.destroy();
      this.sessionAead = null;
    }
  }

  /**
   * 세션을 잃었다(봉인 요청 timeout · 응답 tag 검증 실패) — 링크를 놓고 다시 연결하게 한다
   * (2026-11-15).
   *
   * 세션만 버리고 링크를 남기면 `status_` 가 ready 라 `connect()` 가 곧바로 돌아와 재협상이
   * 없다. 봉인 요청은 전부 not_connected 로 로컬에서 죽는데 평문 핑은 계속 와서 15초
   * 워치독도 안 터진다. 모듈은 연결이 하나뿐이라 광고도 안 하고, 주인(S4) 연결은 펌웨어
   * link guard 도 끊지 않는다. 그래서 자석을 뗐다 붙이거나 앱을 다시 켤 때까지 비밀 채팅이
   * 죽어 있었다 — 화면은 "연결됨" 인 채로. 끊어야 평소 재연결 + 상호인증(앵커 대조 · peer
   * 판정 포함)이 다시 돈다.
   *
   * 같은 링크에서 0x10/0x11 만 다시 돌리지 않는 이유: connectImpl 의 신뢰 판단(앵커 · 계정
   * 대조 · 주인 아닌 모듈 놓기 · 보류 앵커)을 두 벌로 갖게 된다.
   *
   * status 가 ready 가 아니면(연결 중 · 이미 끊음) 손대지 않는다 — 연결 중의 실패는
   * connectImpl 의 재시도 경로가 맡는다.
   */
  private dropLinkAfterSessionLoss(why: string): void {
    if (this.status_ !== OPTION_B_MODULE_STATUS.ready) return;
    console.warn(`[option-b] ${why} · 세션 잃음 · 링크를 놓고 다시 연결한다 (session_lost)`);
    this.disconnect('session_lost');
  }

  /** 15초 · 미수신 · 감시 · watchdog · 시작. */
  private startLivenessWatchdog(): void {
    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      const now = Date.now();
      if (now - this.lastPingAt > LIVENESS_TIMEOUT_MS) {
        // 한 · 번만 · 발화 · 후 · 재발화 · 방지 · lastPingAt · 갱신.
        this.lastPingAt = now;
        // ⚠️ 반드시 `disconnect()` 를 써야 한다 — status_ 만 내리면 안 된다 (2026-08-06).
        //
        // 예전엔 여기서 `status_` 만 내리고 `cleanup()` 을 안 했다. 그러면 BLE 링크와
        // liveness 구독이 **그대로 살아남는다.** 살아남은 구독이 `lastPingAt` 을 계속
        // 갱신하니 이 watchdog 은 두 번 다시 발화하지 않고, `status_` 는 영원히
        // `disconnected` 에 갇힌다. 겉으로는 모듈이 붙어 있는데 (notify 가 0.8초마다
        // 들어온다) 모든 요청은 `not_connected` 로 죽는 상태 — 앱을 껐다 켜기 전까지
        // 비밀채팅 발신도 · 시작도 안 됐다.
        //
        // 바로 위 monitor-error 경로는 이미 같은 교훈으로 `disconnect()` 를 쓴다.
        // 여기만 그 처리를 못 받았다. `disconnect()` 는 status_ 를 내리고 · cleanup
        // 으로 구독/링크를 끊고 · 같은 이벤트를 발화해 재-bootstrap 을 태운다.
        this.disconnect('liveness_lost');
      }
    }, 1000);
  }

  /**
   * OP=0x10 · Mutual Auth · Init · 실 · 세션 협상.
   *
   * ## Wire (docs/PHASE2_BLE_WIRE_SPEC.md · § Char 1 · Init)
   *
   * - Request  · [VER][OP=0x10][LEN=32][E_A_pub(32)]
   * - Response · [VER][OP=0x10][STATUS=0][LEN=144][
   *                 E_M_pub(32) ||
   *                 pairing_fingerprint(16) ||
   *                 module_identity_pub(32) ||
   *                 sig(64)   // Ed25519(identity_priv, E_M_pub || sha256(E_A_pub))
   *              ]
   *
   * ## 동작
   *
   * 1. X25519 · ephemeral · keypair · (E_A_priv · E_A_pub) · 생성.
   * 2. Op 0x10 · Init · 전송 · E_A_pub · payload.
   * 3. 응답 · 파싱 · (144B · 정확) · 필드 · 추출.
   * 4. sig · = · Ed25519.verify(identity_pub, E_M_pub||sha256(E_A_pub), sig)  · fail → auth_fail.
   * 5. ECDH · shared · = · x25519(E_A_priv, E_M_pub).
   * 6. session_key · = · HKDF-SHA256(shared, salt=0*32, info="binu_ob_session_v1", 32).
   *
   * TOFU · 판단 · (fingerprint · identity_pub · 캐시 · 비교) · 는 · 호출자 · 책임.
   *
   * ## Failure modes
   *
   * - Char 1 · 미바인딩 · → · not_connected.
   * - Timeout · → · timeout.
   * - 응답 · 길이 · != · 144 · → · not_connected · ("older firmware without real Mutual Auth?").
   * - sig 검증 실패 · → · auth_fail.
   * - status · != · OK · → · statusToError · 매핑.
   *
   * @returns · fingerprint · identityPub · sessionKey · ephemeralAppPub
   */
  private async performMutualAuthInit(): Promise<{
    fingerprint: Uint8Array;
    identityPub: Uint8Array;
    sessionKey: Uint8Array;
    ephemeralAppPub: Uint8Array;
    /** 모듈 임시 X25519 pub · 0x11 의 app_sig 대상에 들어간다 (논스 역할). */
    ephemeralModulePub: Uint8Array;
  }> {
    if (this.chars.auth === null) {
      throw new SecretModuleRequestError(
        'not_connected',
        'performMutualAuthInit: char 1 not bound',
      );
    }

    // 1. X25519 · ephemeral · keypair.
    const eAPriv = x25519.utils.randomSecretKey();
    const eAPub = x25519.getPublicKey(eAPriv);

    // 2. Init 요청.
    const req = this.buildReq(OP_AUTH_INIT, eAPub);
    let resp: Uint8Array;
    try {
      resp = await this.writeAndAwait(this.chars.auth, req, OP_AUTH_INIT, TIMEOUTS.auth);
    } catch (err) {
      eAPriv.fill(0);
      if (err instanceof SecretModuleRequestError) throw err;
      throw new SecretModuleRequestError(
        'not_connected',
        `AUTH_INIT failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const EXPECTED_LEN = 32 + MODULE_FINGERPRINT_LEN + MODULE_IDENTITY_PUB_LEN + 64;
    if (resp.length !== EXPECTED_LEN) {
      eAPriv.fill(0);
      throw new SecretModuleRequestError(
        'malformed',
        `AUTH_INIT: expected ${EXPECTED_LEN}B response, got ${resp.length}B (older firmware without real Mutual Auth?)`,
      );
    }

    // 3. 필드 추출.
    const eMPub = resp.slice(0, 32);
    const fingerprint = resp.slice(32, 32 + MODULE_FINGERPRINT_LEN);
    const identityPub = resp.slice(
      32 + MODULE_FINGERPRINT_LEN,
      32 + MODULE_FINGERPRINT_LEN + MODULE_IDENTITY_PUB_LEN,
    );
    const sig = resp.slice(32 + MODULE_FINGERPRINT_LEN + MODULE_IDENTITY_PUB_LEN, EXPECTED_LEN);

    // 4. sig 검증 · Ed25519(identity_pub, E_M_pub || sha256(E_A_pub), sig).
    const sigMsg = new Uint8Array(32 + 32);
    sigMsg.set(eMPub, 0);
    sigMsg.set(sha256(eAPub), 32);
    let sigOk = false;
    try {
      sigOk = ed25519.verify(sig, sigMsg, identityPub);
    } catch (err) {
      console.warn('[option-b] AUTH_INIT · ed25519.verify threw', err);
      sigOk = false;
    }
    if (!sigOk) {
      eAPriv.fill(0);
      throw new SecretModuleRequestError('auth_fail', 'mutual_auth: signature verify failed');
    }

    // 5. ECDH · shared · X25519.
    let shared: Uint8Array;
    try {
      shared = x25519.getSharedSecret(eAPriv, eMPub);
    } catch (err) {
      eAPriv.fill(0);
      throw new SecretModuleRequestError(
        'auth_fail',
        `mutual_auth: ECDH failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      // ECDH 이후 · priv · 는 · 더 · 필요 없음.
      eAPriv.fill(0);
    }

    // 6. HKDF-SHA256 · session_key · 파생. info · = · "binu_ob_session_v1" · firmware · 정합.
    const salt = new Uint8Array(32);
    const info = new TextEncoder().encode('binu_ob_session_v1');
    const sessionKey = hkdf(sha256, shared, salt, info, 32);
    shared.fill(0);

    console.log(`[option-b] AUTH_INIT · sig OK · session_key derived · resp_len=${resp.length}`);

    return {
      fingerprint,
      identityPub,
      sessionKey,
      ephemeralAppPub: eAPub,
      ephemeralModulePub: eMPub,
    };
  }

  /**
   * OP=0x11 · Mutual Auth · Verify · session · 확정 왕복.
   *
   * ## Wire
   *
   * - Request  · [VER][OP=0x11][LEN=32][E_A_pub(32)]  · Init 시 값 · echo (replay 방어).
   * - Response · [VER][OP=0x11][STATUS=0][LEN=0][]
   *
   * ⚠️ Char 1 · 은 · session AEAD · 봉인 · 대상 · 아님 (세션 협상 자체). writeAndAwait
   * · 는 · sessionAead · 가 · null · 상태로 · 호출되므로 · plain · 왕복.
   *
   * ## Failure modes
   *
   * - status · == · AUTH_FAIL · → · auth_fail (모듈이 · Init pending · 없음 또는 · E_A_pub · 불일치).
   * - 응답 · payload · 길이 · != · 0 · → · malformed.
   * - timeout · → · timeout.
   */
  private async performMutualAuthVerify(
    ephemeralAppPub: Uint8Array,
    ephemeralModulePub: Uint8Array,
    moduleIdentityPub: Uint8Array,
    devicePubPrefetch: Promise<Uint8Array | null>,
  ): Promise<PeerState> {
    if (this.chars.auth === null) {
      throw new SecretModuleRequestError(
        'not_connected',
        'performMutualAuthVerify: char 1 not bound',
      );
    }

    // 이 폰의 device 공개키 + 서명. 모듈은 이것으로 "이 폰이 누구인지" 를 판정한다.
    // 공개키는 connect() 시작 때 미리 꺼내 둔 값을 쓰고, 그게 실패했으면 여기서 다시
    // 꺼낸다. ⚠️ 공개키를 받은 **뒤에** 서명한다 — 첫 실행에서 키 생성(ensure)과 서명이
    // 겹치지 않게 순서를 지킨다.
    const deviceKey = getDeviceKey();
    const devicePub = (await devicePubPrefetch) ?? (await deviceKey.publicKey());
    if (devicePub.length !== DEVICE_PUB_LEN) {
      throw new SecretModuleRequestError(
        'auth_fail',
        `AUTH_VERIFY: device_pub must be ${DEVICE_PUB_LEN}B, got ${devicePub.length}`,
      );
    }

    const sigMsg = buildAppAuthMsg(ephemeralAppPub, ephemeralModulePub, moduleIdentityPub);
    const appSig = await deviceKey.sign(sigMsg);
    if (appSig.length !== 64) {
      throw new SecretModuleRequestError(
        'auth_fail',
        `AUTH_VERIFY: app_sig must be 64B, got ${appSig.length}`,
      );
    }

    // payload = E_A_pub(32) ‖ device_pub(32) ‖ app_sig(64) · 총 128B
    const payload = new Uint8Array(32 + DEVICE_PUB_LEN + 64);
    payload.set(ephemeralAppPub, 0);
    payload.set(devicePub, 32);
    payload.set(appSig, 32 + DEVICE_PUB_LEN);

    const req = this.buildReq(OP_AUTH_VERIFY, payload);
    const resp = await this.writeAndAwait(this.chars.auth, req, OP_AUTH_VERIFY, TIMEOUTS.auth);

    if (resp.length !== 1) {
      // 구펌웨어(빈 payload)에 새 앱이 붙으면 여기로 온다 — 양방향 fail-fast.
      throw new SecretModuleRequestError(
        'malformed',
        `AUTH_VERIFY: expected 1B peer_state, got ${resp.length}B ` +
          '(Phase 3 이전 펌웨어? 모듈 펌웨어를 갱신해야 합니다)',
      );
    }
    const peerState = resp[0];
    if (
      peerState !== PEER_STATE.owner &&
      peerState !== PEER_STATE.unbound &&
      peerState !== PEER_STATE.stranger
    ) {
      throw new SecretModuleRequestError(
        'malformed',
        `AUTH_VERIFY: unknown peer_state=0x${peerState.toString(16)}`,
      );
    }

    console.log(
      `[option-b] AUTH_VERIFY · success · AEAD active · peer_state=0x0${peerState} ` +
        `(${peerState === PEER_STATE.owner ? 'OWNER' : peerState === PEER_STATE.unbound ? 'UNBOUND' : 'STRANGER'})`,
    );
    return peerState as PeerState;
  }

  // ─── Char 7 · Ownership (Phase 3 · 소유자 바인딩) ─────────────

  /** 마지막 인증에서 모듈이 이 폰을 어떻게 봤는지. 연결 전이면 null. */
  peerState(): PeerState | null {
    return this.peerState_;
  }

  /**
   * 마지막 연결 시도에서 **인가되지 않은 모듈(stranger)을 만나 놓았는지.**
   *
   * `true` 면 "모듈 없음" 이 아니라 **"모듈은 있는데 이 기기가 인가되지 않았다"** 이므로,
   * 화면은 초기화·기기 인수를 안내해야 한다. 흔한 원인은 안드로이드 재설치 · 데이터 삭제
   * (device 키가 새로 생겨 자기 모듈이 자기를 몰라본다), 새 폰, 다른 폰에 넘긴 모듈이다.
   * iOS 는 device 키가 ThisDeviceOnly Keychain 이라 재설치해도 남는다.
   */
  unauthorizedModuleSeen(): boolean {
    return this.sawUnauthorizedModule;
  }

  /** 마지막으로 관측한 모듈 uptime(ms). 아직 알림을 못 받았으면 null. */
  moduleUptimeMs(): number | null {
    return this.lastUptimeMs;
  }

  /** 마지막 등록 스캔에서 **번호가 일치한 모듈 수.** 2 이상이면 화면이 진행을 멈춰야 한다. */
  enrollmentCandidateCount(): number {
    return this.enrollmentCandidates;
  }

  /** 연결한 모듈의 광고 RSSI(dBm). 값을 못 받았으면 null. */
  moduleRssi(): number | null {
    return this.lastRssi;
  }

  /**
   * 최초 등록 — **번호가 일치하는 모듈에 연결한다.** (등록은 하지 않는다)
   *
   * 사용자가 제품에 각인된 6자를 입력하면, 그 번호를 광고하는 모듈에만 연결한다.
   * 팝업스토어처럼 여러 모듈이 동시에 광고하는 자리에서 남의 모듈에 붙는 것을
   * 확정적으로 막는다 — 신호 세기와 달리 거리에 좌우되지 않는다.
   *
   * ⚠️ **여기서 `0x70` 을 보내지 않는다.** 등록은 사용자가 확인한 뒤 화면이
   * {@link enrollOwner} 를 불러서만 일어난다. 일반 `connect()` 도 등록하지 않는다 —
   * 번호 없는 자동 등록 경로는 2026-09-04 에 삭제됐다.
   *
   * 화면 순서 (설정 → "기기 등록" · v2 2026-09-09):
   *   1. "모듈을 폰에 붙여주세요" + "모듈 번호를 입력하세요"
   *   2. connectForEnrollment(번호)          ← 연결 중 표시 · 같은 번호 둘이면 duplicate_serial
   *   3. unbound  → 초기화 코드 정하기 → enrollOwner(hash, 코드) → 완료
   *      stranger → "다른 폰에 등록됨" → 옛 코드 → resetModuleAndCleanup() → 새 코드
   *                 → enrollOwner() → 완료  (폰 분실 · **같은 세션**에서)
   *      owner    → 이미 등록됨
   *
   * @param serialText 사용자가 입력한 모듈 번호 (형식 자유 · 내부에서 정규화)
   * @returns 연결한 모듈이 이 폰을 어떻게 봤는지 (unbound 여야 등록 대상이다)
   */
  async connectForEnrollment(serialText: string): Promise<PeerState> {
    // 입력 검증을 **연결 시도 전에** 끝낸다 — 잘못된 번호로 10초를 스캔한 뒤
    // "못 찾음" 이라고 하면 사용자는 원인이 오타인지 모듈인지 알 수 없다.
    const serial = serialTextToBytes(serialText);

    // bootstrap 훅이 띄운 connect() 가 도는 중이면 **끝날 때까지 기다린 뒤** 끊는다.
    // 도중에 끊으면 그쪽 스캔 타임아웃과 이쪽 스캔이 얽힌다. 결과는 어차피 버린다
    // (실패해도 무시) — 이 흐름이 번호 필터로 처음부터 다시 연결하기 때문이다.
    //
    // 끝나기를 기다리는 동안 그 connect() 가 다음 스캔·연결로 넘어가지 않게 먼저 멈춘다.
    this.cancelSearch();
    if (this.connectInFlight !== null) {
      await this.connectInFlight.catch(() => undefined);
    }

    this.disconnect();
    this.enrollmentSerial = serial;
    try {
      await this.connect();
    } finally {
      this.enrollmentSerial = null;
    }
    const st = this.peerState_;
    if (st === null) {
      throw new SecretModuleRequestError('not_connected', 'connectForEnrollment: 판정 실패');
    }
    // 미등록 → 초기화 코드 정하기, 남 → 옛 코드 입력: 화면이 사용자를 기다리는 동안 붙잡는다.
    this.startNonOwnerKeepalive();
    return st;
  }

  /**
   * **기기 인수 모드로 연결.** 사용자가 인수 화면에서 시작할 때만 부른다.
   *
   * 평소 `connect()` 는 남의 모듈을 만나면 건너뛰지만(신뢰 앵커 오염 방지),
   * **인수와 초기화는 그 남의 모듈에 붙어야** 하는 흐름이라 여기서만 예외를 연다.
   *
   * 초기화가 이 모드를 함께 쓰는 이유: 폰을 잃은 사용자는 새 폰(=stranger)에서
   * 초기화해야 한다. S5 에서 초기화를 못 하면 폰 분실이 곧 모듈 폐기가 된다.
   *
   * @returns 연결 후 판정된 `peer_state`. 인수·초기화는 `stranger` 에서 진행한다.
   */
  async connectForOwnershipAction(): Promise<PeerState> {
    // 일반 connect() 가 모듈을 기다리며 듣는 중이면 멈추고 끝나기를 기다린다. 안 그러면
    // 아래 connect() 가 그 진행 중인 호출에 합류해(`connectInFlight`) 인수 모드가 아닌
    // 연결을 돌려받는다.
    this.cancelSearch();
    if (this.connectInFlight !== null) {
      await this.connectInFlight.catch(() => undefined);
    }
    this.disconnect();
    this.ownershipActionMode = true;
    try {
      await this.connect();
    } finally {
      // 한 번의 시도에만 적용한다 — 켜둔 채로 남으면 이후 일반 연결에서도
      // 남의 모듈을 받아들이게 된다.
      this.ownershipActionMode = false;
    }
    const st = this.peerState_;
    if (st === null) {
      throw new SecretModuleRequestError('not_connected', 'connectForOwnershipAction: 판정 실패');
    }
    // 인수(QR 주고받기) · 폰 분실 초기화(옛 코드 입력): 화면이 사용자를 기다리는 동안 붙잡는다.
    this.startNonOwnerKeepalive();
    return st;
  }

  /**
   * 주인 아닌 세션을 붙잡는 0x72 keepalive 를 시작한다 (이미 주인이면 아무것도 안 한다).
   *
   * 화면이 흐름을 끝내거나 떠나면 `disconnect()` → `cleanup()` 이 멈춘다. 주인이 되면
   * (등록 · 인수 성공) 다음 틱에서 스스로 멈춘다 — 주인 연결은 펌웨어가 끊지 않는다.
   */
  private startNonOwnerKeepalive(): void {
    this.stopNonOwnerKeepalive();
    if (this.status_ !== OPTION_B_MODULE_STATUS.ready || this.peerState_ === PEER_STATE.owner) {
      return;
    }
    this.nonOwnerKeepalive = setInterval(() => {
      if (
        this.status_ !== OPTION_B_MODULE_STATUS.ready ||
        this.peerState_ === null ||
        this.peerState_ === PEER_STATE.owner
      ) {
        this.stopNonOwnerKeepalive();
        return;
      }
      // 직전 keepalive 가 아직이면 이번 틱은 건너뛴다 — 쌓아 두면 사용자의 0x70/0x73 이 그 뒤로
      // 밀린다. 사용자 명령과 겹치는 것은 괜찮다: AEAD 요청은 한 줄로 서고(aeadWriteChain),
      // 응답 시간 제한은 실제로 쓴 순간부터 센다 — 0x73 이 오래 걸려도 이 0x72 는 그 뒤에 나간다.
      if (this.nonOwnerKeepaliveInFlight) return;
      // 앱이 뒤에 있으면 붙잡지 않는다 — 펌웨어가 15초 뒤 놓아 원래 주인 폰이 연결할 수 있다.
      if (AppState.currentState === 'background') return;
      this.nonOwnerKeepaliveInFlight = true;
      this.getOwnerInfo()
        .catch((err: unknown) => {
          console.warn('[option-b] 비주인 세션 keepalive(0x72) 실패', err);
        })
        .finally(() => {
          this.nonOwnerKeepaliveInFlight = false;
        });
    }, NON_OWNER_KEEPALIVE_MS);
  }

  private stopNonOwnerKeepalive(): void {
    if (this.nonOwnerKeepalive !== null) {
      clearInterval(this.nonOwnerKeepalive);
      this.nonOwnerKeepalive = null;
    }
    // 끊긴 세션의 응답은 cleanup 이 곧바로 실패시킨다 — 다음 세션이 그걸 기다리지 않게 한다.
    this.nonOwnerKeepaliveInFlight = false;
  }

  /**
   * ① **새 폰**이 옛 폰에게 건넬 인수 요청을 만든다 (연결된 상태에서).
   *
   * 이 값을 {@link encodeClaimRequest} 로 문자열화해 QR 로 띄우면, 옛 폰이 찍어
   * {@link signOwnershipClaim} 으로 서명한다.
   */
  async buildOwnershipClaimRequest(): Promise<OwnershipClaimRequest> {
    this.requireReady();
    const moduleIdentityPub = this.sessionModuleIdentityPub;
    if (moduleIdentityPub === null) {
      throw new SecretModuleRequestError(
        'not_connected',
        'buildOwnershipClaimRequest: 이번 세션의 모듈 identity 를 알 수 없다',
      );
    }
    const newDevicePub = await getDeviceKey().publicKey();
    return { newDevicePub, moduleIdentityPub };
  }

  /**
   * OP=0x70 · ENROLL_OWNER · **최초 등록** (모듈이 미바인딩일 때만).
   *
   * Wire: Request [account_hash(32) ‖ reset_verifier(32)] · Response []
   *
   * `device_pub` 은 0x11 에서 이미 제시·검증되었으므로 다시 보내지 않는다.
   * 성공하면 모듈은 이 폰을 인가된 기기로 기록하고 세션이 S3 → S4 로 승격된다.
   *
   * 초기화 코드는 **필수**다 (v2 · 2026-09-09 · 사용자가 등록 화면에서 정한다).
   * 코드 없이 등록된 모듈은 verifier 슬롯이 비어 `0x73` 이 거부되므로 폰을 잃으면
   * 되살릴 수 없다. 32B 구 형식은 펌웨어가 호환용으로 받지만 앱은 더 이상 보내지 않는다.
   *
   * @param accountHash SHA-256(계정 식별자). 원문을 싣지 않는 것은 기존 peer_id
   *                    해싱 관례와 동일 — 모듈에 계정 원문을 남기지 않는다.
   * @param resetCode   사용자가 정한 초기화 코드 (`validateResetCode` 규칙 · 여기서
   *                    다시 검사한다)
   */
  async enrollOwner(accountHash: Uint8Array, resetCode: string): Promise<void> {
    this.requireReady();
    if (accountHash.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `enrollOwner: account_hash must be 32B, got ${accountHash.length}`,
      );
    }

    const code = validateResetCode(resetCode);
    const verifier = this.deriveResetVerifierForSession(code);
    // ⚠️ 코드 사본은 **0x70 을 보내기 전에** 저장한다 (2026-08-29 Codex ②).
    //
    // 순서를 뒤집으면(전송 → 저장) ACK 와 저장 사이에 앱이 죽었을 때 모듈에는
    // verifier 가 박혔는데 폰에는 사본이 없다. 사용자가 정한 코드라 기억에는 남지만,
    // 설정에서 확인하는 길이 사라진다. 저장이 먼저면 최악은 "저장됐는데 등록 실패"
    // 인데, 이 고아 레코드는 다음 성공이 덮어쓴다.
    //
    // 저장 실패 시 **등록을 중단**한다 (throw 전파).
    if (this.sessionModuleIdentityPub !== null) {
      await storeResetCode(code, this.sessionModuleIdentityPub);
    }
    const payload = new Uint8Array(32 + RESET_VERIFIER_LEN);
    payload.set(accountHash, 0);
    payload.set(verifier, 32);
    verifier.fill(0);

    const req = this.buildReq(OP_ENROLL_OWNER, payload);
    const resp = await this.writeAndAwait(
      this.chars.ownership,
      req,
      OP_ENROLL_OWNER,
      TIMEOUTS.ownership,
    );
    if (resp.length !== 0) {
      throw new SecretModuleRequestError(
        'malformed',
        `enrollOwner: expected empty payload, got ${resp.length}B`,
      );
    }
    this.peerState_ = PEER_STATE.owner;

    // 등록에 성공했으니 이제 내 모듈이다 — 보류했던 TOFU 앵커를 지금 박는다
    // (2026-08-25 Codex 리뷰 ④ · 인수 경로 claimOwnerWithAuthorization 과 동일 패턴).
    // 등록 전에 박으면, 잘못된 후보를 골라 사용자가 취소했을 때 남의 모듈이 신뢰
    // 앵커로 남아 이후 진짜 모듈 등록이 tofu_mismatch 로 막힌다.
    if (this.pendingAnchor !== null) {
      const { fingerprint, identityPub } = this.pendingAnchor;
      this.pendingAnchor = null;
      await setStoredFingerprint(fingerprint);
      await setStoredTrustedIdentityPub(identityPub);
      // 실제 모듈이 이 폰에 등록됐다 — '모듈 없으면 가리기' 스위치를 열어 준다(2026-11-12).
      void markModuleRegistered();
      this.rememberTrustedModule(fingerprint);
      console.log('[option-b] ENROLL_OWNER · 등록 성공 · TOFU 앵커 고정');
    }

    console.log(
      '[option-b] ENROLL_OWNER · 등록 완료 · 이 폰이 인가된 기기가 됨 · 초기화 코드 지문 등록됨',
    );
  }

  /**
   * OP=0x73 · RESET_MODULE · **모듈 초기화** — 사용자가 정한 초기화 코드를 제시한다.
   *
   * Wire: Request [reset_verifier(32)] · Response []
   *
   * ## 인수(0x71)와 무엇이 다른가
   *
   * 인수는 **주인은 그대로이고 폰만 바뀌는** 경우다. 모듈 안의 `K_seal` 이 유지되므로
   * 과거 데이터를 살릴 여지가 남는다. 초기화는 **주인이 바뀌거나 사라지는** 경우라
   * `K_seal` 을 새로 만든다 — 그 순간 옛 데이터는 영구히 열 수 없다.
   *
   * 그래서 인수는 옛 폰의 서명이 필요하고, 초기화는 초기화 코드가 필요하다. 폰을
   * 잃으면 서명을 만들 수 없으므로, **초기화가 유일한 출구**다.
   *
   * ## S5(비인가 기기)에서도 동작한다
   *
   * 폰을 잃은 사용자의 새 폰은 모듈에게 남의 기기로 보인다. 그 상태에서 초기화를
   * 막으면 폰 분실이 곧 모듈 폐기가 된다. 연결은 {@link connectForOwnershipAction}
   * 으로 시작해야 한다 — 평소 연결은 남의 모듈을 건너뛰기 때문이다.
   *
   * ## 실패 응답
   *
   * `reset_rejected` 코드 불일치(재시도 가능) · `reset_locked` 5회 초과(자석을 뗐다
   * 붙여 재부팅해야 함). 둘을 펌웨어가 나눠 보낸다 — 앱은 재부팅 여부를 모른다.
   *
   * ⚠️ 화면은 이 메서드를 직접 부르지 말고 `module-reset.ts` 의
   * `resetModuleAndCleanup()` 을 부른다. 모듈만 비우고 폰 쪽(신뢰 앵커 · 옛 K_seal 로
   * 봉인된 비밀 DB · RAM 의 K_author · 코드 사본)을 안 지우면 등록 화면이 "이미 등록됨"
   * 으로 오판하고 재등록 뒤 vault 가 옛 키로 남는다.
   *
   * @param resetCode 사용자가 입력한 코드 (앞뒤 공백만 제거 · 대소문자 구분)
   */
  async resetModule(resetCode: string): Promise<void> {
    this.requireReady();
    const verifier = this.deriveResetVerifierForSession(resetCode);
    const req = this.buildReq(OP_RESET_MODULE, verifier);
    verifier.fill(0);

    const resp = await this.writeAndAwait(
      this.chars.ownership,
      req,
      OP_RESET_MODULE,
      TIMEOUTS.resetModule,
    );
    if (resp.length !== 0) {
      throw new SecretModuleRequestError(
        'malformed',
        `resetModule: expected empty payload, got ${resp.length}B`,
      );
    }

    // 모듈은 이제 미바인딩(S3)이다. 이 폰은 더 이상 주인이 아니므로 상태를 맞춘다.
    // 연결 · AEAD · sessionModuleIdentityPub · pendingAnchor 는 **그대로 둔다** —
    // 폰 분실 흐름은 이 세션 위에서 곧바로 enrollOwner() 를 이어 간다.
    this.peerState_ = PEER_STATE.unbound;
    // 폰 쪽 정리(앵커 · 비밀 DB · K_author 캐시 · 코드 사본)는 여기서 하지 않는다 —
    // `module-reset.ts` 가 이 메서드 직후에 한다. 클라이언트가 채팅 저장소를 import
    // 하면 의존 방향이 뒤집힌다.
    console.log('[option-b] RESET_MODULE · 초기화 완료 · K_seal 회전됨 · 재등록 가능');
  }

  /**
   * 이번 세션의 모듈 공개키로 초기화 verifier 를 만든다.
   *
   * 모듈마다 값이 달라지므로, 한 모듈에서 얻은 verifier 로 다른 모듈을 초기화할 수
   * 없다. 연결 전에는 공개키를 모르므로 던진다.
   */
  private deriveResetVerifierForSession(resetCode: string): Uint8Array {
    if (this.sessionModuleIdentityPub === null) {
      throw new SecretModuleRequestError(
        'not_connected',
        'reset: 모듈 공개키를 아직 모른다 (연결·인증 후에 호출할 것)',
      );
    }
    return deriveResetVerifier(resetCode, this.sessionModuleIdentityPub);
  }

  /**
   * OP=0x71 · CLAIM_OWNER (mode 0x01) · **기기 인수** — 옛 폰의 인가 서명 제시.
   *
   * Wire: Request [mode(1)=0x01 ‖ sig(64)] · Response []
   *
   * 옛 폰이 {@link buildClaimMsg} 로 만든 메시지에 자기 device 키로 서명한 것을
   * 그대로 넘긴다 (QR 로 전달받은 값). 모듈은 저장된 이전 인가 공개키로 검증한다.
   *
   * 성공해도 **`K_seal` 과 계정 해시는 바뀌지 않는다** — 같은 소유자의 기기 변경
   * 이므로 K_seal 연속성이 유지된다.
   *
   * ⚠️ 복구 비밀(mode 0x02)은 v1 미지원 (후속 §18.1). 옛 폰이 없으면 인수 불가.
   */
  async claimOwnerWithAuthorization(previousDeviceSig: Uint8Array): Promise<void> {
    this.requireReady();
    if (previousDeviceSig.length !== 64) {
      throw new SecretModuleRequestError(
        'malformed',
        `claimOwner: signature must be 64B, got ${previousDeviceSig.length}`,
      );
    }
    const payload = new Uint8Array(1 + 64);
    payload[0] = CLAIM_MODE_PREV_DEVICE;
    payload.set(previousDeviceSig, 1);

    const req = this.buildReq(OP_CLAIM_OWNER, payload);
    const resp = await this.writeAndAwait(
      this.chars.ownership,
      req,
      OP_CLAIM_OWNER,
      TIMEOUTS.ownership,
    );
    if (resp.length !== 0) {
      throw new SecretModuleRequestError(
        'malformed',
        `claimOwner: expected empty payload, got ${resp.length}B`,
      );
    }
    this.peerState_ = PEER_STATE.owner;

    // 인수에 성공했으니 이제 이 모듈은 내 모듈이다 — 보류했던 TOFU 앵커를 지금 박는다.
    // (인수 전에 박으면 실패했을 때 남의 모듈을 신뢰 목록에 남기게 된다.)
    if (this.pendingAnchor !== null) {
      const { fingerprint, identityPub } = this.pendingAnchor;
      this.pendingAnchor = null;
      await setStoredFingerprint(fingerprint);
      await setStoredTrustedIdentityPub(identityPub);
      // 실제 모듈이 이 폰에 등록됐다 — '모듈 없으면 가리기' 스위치를 열어 준다(2026-11-12).
      void markModuleRegistered();
      this.rememberTrustedModule(fingerprint);
      console.log('[option-b] CLAIM_OWNER · 인수 성공 · TOFU 앵커 고정');
    }
    console.log('[option-b] CLAIM_OWNER · 인수 완료 · 이 폰이 인가된 기기가 됨');
  }

  /**
   * OP=0x72 · GET_OWNER_INFO · 모듈의 바인딩 상태 조회.
   *
   * Wire: Response [bound(1) ‖ owner_epoch(4 LE) (‖ account_hash(32))]
   * `account_hash` 는 인가된 기기(S4)에만 실린다.
   */
  async getOwnerInfo(): Promise<{
    bound: boolean;
    ownerEpoch: number;
    accountHash: Uint8Array | null;
  }> {
    this.requireReady();
    const req = this.buildReq(OP_GET_OWNER_INFO, new Uint8Array(0));
    const resp = await this.writeAndAwait(
      this.chars.ownership,
      req,
      OP_GET_OWNER_INFO,
      TIMEOUTS.ownership,
    );
    if (resp.length !== 5 && resp.length !== 5 + 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `getOwnerInfo: unexpected payload len=${resp.length} (want 5 or 37)`,
      );
    }
    const bound = resp[0] === 1;
    // uint32 LE · `>>> 0` 은 전체 식에 걸어야 한다 (resp[4] >= 0x80 이면 `<< 24` 가 음수).
    const ownerEpoch = (resp[1] | (resp[2] << 8) | (resp[3] << 16) | (resp[4] << 24)) >>> 0;
    const accountHash = resp.length === 5 + 32 ? resp.slice(5) : null;
    return { bound, ownerEpoch, accountHash };
  }

  /** OP=0x74 · GET_FAULT_LOG. 와이어는 `module-fault-log.ts` 가 해석한다. */
  async getFaultLog(afterSeq: number): Promise<ModuleFaultLogPage> {
    this.requireReady();
    const req = this.buildReq(OP_GET_FAULT_LOG, encodeFaultSeq(afterSeq));
    const resp = await this.writeAndAwait(
      this.chars.ownership,
      req,
      OP_GET_FAULT_LOG,
      TIMEOUTS.ownership,
    );
    return parseFaultLogPage(resp);
  }

  /** OP=0x75 · ACK_FAULT_LOG. */
  async ackFaultLog(upToSeq: number): Promise<void> {
    this.requireReady();
    const req = this.buildReq(OP_ACK_FAULT_LOG, encodeFaultSeq(upToSeq));
    await this.writeAndAwait(this.chars.ownership, req, OP_ACK_FAULT_LOG, TIMEOUTS.ownership);
  }

  // ─── Op · 실장 ────────────────────────────────────────────────

  async getKSeal(): Promise<KSeal> {
    this.requireReady();
    const req = this.buildReq(OP_GET_K_SEAL, new Uint8Array(0));
    const resp = await this.writeAndAwait(this.chars.kSeal, req, OP_GET_K_SEAL, TIMEOUTS.getKSeal);
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `getKSeal: unexpected payload len=${resp.length}`,
      );
    }
    return { bytes: resp };
  }

  // ─── K_author · 로컬 · Ops ────────────────────────────────────

  /**
   * OP=0x33 · GET_MODULE_IDENTITY_PUB · Wire · payload:
   * Request: (empty)
   * Response: [module_identity_pub(32)]
   *
   * 모듈 · Ed25519 · identity_pub · 32B · 획득. K_author 원거리 릴레이 (ACCEPT)
   * 서명 검증용. 서버에 등록해서 상대가 조회. public 값이므로 auth 게이트 없음.
   */
  async getModuleIdentityPub(): Promise<Uint8Array> {
    this.requireReady();
    const req = this.buildReq(OP_GET_MODULE_IDENTITY_PUB, new Uint8Array(0));
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_GET_MODULE_IDENTITY_PUB,
      TIMEOUTS.getModuleIdentityPub,
    );
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `getModuleIdentityPub: expected 32B pub, got ${resp.length}`,
      );
    }
    return resp;
  }

  async getRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array> {
    return this.requestRoomAuthor(ROOM_AUTHOR_OP.get, roomId, authorId);
  }

  async mintRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array> {
    return this.requestRoomAuthor(ROOM_AUTHOR_OP.mint, roomId, authorId);
  }

  async destroyRoomAuthor(roomId: string, authorId: string): Promise<void> {
    await this.requestRoomAuthor(ROOM_AUTHOR_OP.destroy, roomId, authorId);
  }

  private async requestRoomAuthor(
    op: number,
    roomId: string,
    authorId: string,
  ): Promise<Uint8Array> {
    this.requireReady();
    const payload = encodeRoomAuthorRequest(roomId, authorId);
    // No fragmentation is defined for room requests. Fail before consuming an AEAD nonce.
    // connect() 가 준 장치 정보의 mtu 는 협상 전 값이라, 방 키를 처음 쓸 때 한 번 물어본다.
    if (this.negotiatedMtu === null && this.device !== null) {
      const device = this.device;
      const { mtu } = await device.requestMTU(247);
      if (this.device === device) this.negotiatedMtu = mtu;
      this.requireReady();
    }
    if ((this.negotiatedMtu ?? 23) < payload.length + 23) {
      throw new SecretModuleRequestError(
        'malformed',
        'room author request exceeds negotiated ATT MTU',
      );
    }
    const response = await this.writeAndAwait(
      this.chars.kAuthor,
      this.buildReq(op, payload),
      op,
      TIMEOUTS.getKAuthor,
    );
    return validateRoomAuthorResponse(op, response);
  }

  /**
   * OP=0x30 · GET_KAUTHOR · Wire · payload:
   * Request: [peer_id_hash(32)]  ← P2-CD Step 7 (2026-08-03) · SHA-256(peer_user_id)
   * Response: [K_author(32)]  ← BLE Char 1 세션 AEAD 봉인 (Mutual Auth 활성화 후)
   *
   * ⚠️ Step 7 재배선 · 원 [id_len(1B)][id(N)] · 가변 · 문자열 → 32B hash 고정.
   * 펌웨어 NVS 도 peer_id_hash 축으로 슬롯 조회.
   */
  async getMyKAuthor(conversationId: ConversationId): Promise<KAuthor> {
    this.requireReady();
    const payload = peerIdHashBytes(conversationId);
    const req = this.buildReq(OP_GET_KAUTHOR, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_GET_KAUTHOR,
      TIMEOUTS.getKAuthor,
    );
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `getMyKAuthor: expected 32B K_author, got ${resp.length}`,
      );
    }
    // authorId · 는 · 자기 것 · 이므로 · 앱 · 상위 · 계층 · 이 · selfUserId · 로 · 채움.
    // 여기서는 · empty · 문자열 · 로 · 두고 · 호출자 · 가 · 세팅.
    return { conversationId, authorId: '', bytes: resp };
  }

  /**
   * OP=0x31 · MINT_KAUTHOR · Wire · payload:
   * Request: [peer_id_hash(32)]  ← P2-CD Step 7 · SHA-256(peer_user_id)
   * Response: (empty · OK 만)
   */
  async mintKAuthor(conversationId: ConversationId): Promise<void> {
    this.requireReady();
    const payload = peerIdHashBytes(conversationId);
    const req = this.buildReq(OP_MINT_KAUTHOR, payload);
    await this.writeAndAwait(this.chars.kAuthor, req, OP_MINT_KAUTHOR, TIMEOUTS.mintKAuthor);
  }

  /**
   * OP=0x32 · DESTROY_KAUTHOR · Wire · payload:
   * Request: [peer_id_hash(32)]  ← P2-CD Step 7 · SHA-256(peer_user_id)
   * Response: (empty · OK 만)
   */
  async destroyKAuthor(conversationId: ConversationId): Promise<void> {
    this.requireReady();
    const payload = peerIdHashBytes(conversationId);
    const req = this.buildReq(OP_DESTROY_KAUTHOR, payload);
    await this.writeAndAwait(this.chars.kAuthor, req, OP_DESTROY_KAUTHOR, TIMEOUTS.destroyKAuthor);
  }

  // ─── K_author · 원거리 · Delivery (서버 · 릴레이) ─────────────

  /**
   * OP=0x40 · KAUTHOR_INIT · R 측 · 요청 시작.
   * Request: [author_id_hash(32)][peer_id_hash(32)]  ← P2-CD Step 7 · 64B 고정
   * Response: [E_R_pub(32)][nonce(16)][timestamp(8B LE)]
   *
   * ⚠️ Step 7 재배선 · 원 [author_id_len(1B)][author_id(N)][peer_id_len(1B)][peer_id(M)]
   *    가변 → 32+32=64B 고정. 펌웨어 g_pending 세션 상태 · 도 · 두 hash · 로 · 저장.
   */
  async kauthorInit(
    authorId: AuthorId,
    conversationId: ConversationId,
  ): Promise<KAuthorInitResponse> {
    this.requireReady();
    const payload = concatBytes(peerIdHashBytes(authorId), peerIdHashBytes(conversationId));
    const req = this.buildReq(OP_KAUTHOR_INIT, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_KAUTHOR_INIT,
      TIMEOUTS.kauthorInit,
    );
    if (resp.length !== 32 + 16 + 8) {
      throw new SecretModuleRequestError(
        'malformed',
        `kauthorInit: expected 56B response, got ${resp.length}`,
      );
    }
    const ephemeralPub = resp.slice(0, 32);
    const nonce = resp.slice(32, 48);
    // timestamp · uint64 LE.
    let timestamp = 0;
    for (let i = 0; i < 8; i++) {
      timestamp += resp[48 + i] * Math.pow(2, 8 * i);
    }
    return { ephemeralPub, nonce, timestamp };
  }

  /**
   * OP=0x41 · KAUTHOR_SERVE · A 측 · 요청 처리.
   * Request: [peer_id_hash(32)][E_R_pub(32)][nonce(16)][timestamp(8B LE)]  ← P2-CD Step 7 · 88B 고정
   * Response: [E_A_pub(32)][wrapped(48)][sig(64)]  총 · 144B
   */
  async kauthorServe(params: {
    conversationId: ConversationId;
    remoteEphemeralPub: Uint8Array;
    nonce: Uint8Array;
    timestamp: number;
  }): Promise<KAuthorServeResponse> {
    this.requireReady();
    if (params.remoteEphemeralPub.length !== 32 || params.nonce.length !== 16) {
      throw new SecretModuleRequestError('malformed', 'kauthorServe: invalid pub/nonce length');
    }
    const tsBytes = new Uint8Array(8);
    let ts = params.timestamp;
    for (let i = 0; i < 8; i++) {
      tsBytes[i] = ts & 0xff;
      ts = Math.floor(ts / 256);
    }
    const payload = concatBytes(
      peerIdHashBytes(params.conversationId),
      params.remoteEphemeralPub,
      params.nonce,
      tsBytes,
    );
    const req = this.buildReq(OP_KAUTHOR_SERVE, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_KAUTHOR_SERVE,
      TIMEOUTS.kauthorServe,
    );
    if (resp.length !== 32 + 48 + 64) {
      throw new SecretModuleRequestError(
        'malformed',
        `kauthorServe: expected 144B response, got ${resp.length}`,
      );
    }
    return {
      ephemeralPub: resp.slice(0, 32),
      wrapped: resp.slice(32, 80),
      signature: resp.slice(80, 144),
    };
  }

  /**
   * OP=0x42 · KAUTHOR_ACCEPT · R 측 · 응답 처리.
   * Request: [E_A_pub(32)][wrapped(48)][sig(64)][author_ik_pub(32)]
   * Response: [K_author(32)]  ← BLE Char 1 세션 AEAD 봉인
   */
  async kauthorAccept(params: {
    authorId: AuthorId;
    conversationId: ConversationId;
    remoteEphemeralPub: Uint8Array;
    wrapped: Uint8Array;
    signature: Uint8Array;
    authorIkPub: Uint8Array;
  }): Promise<KAuthor> {
    this.requireReady();
    if (
      params.remoteEphemeralPub.length !== 32 ||
      params.wrapped.length !== 48 ||
      params.signature.length !== 64 ||
      params.authorIkPub.length !== 32
    ) {
      throw new SecretModuleRequestError('malformed', 'kauthorAccept: invalid input lengths');
    }
    const payload = concatBytes(
      params.remoteEphemeralPub,
      params.wrapped,
      params.signature,
      params.authorIkPub,
    );
    const req = this.buildReq(OP_KAUTHOR_ACCEPT, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_KAUTHOR_ACCEPT,
      TIMEOUTS.kauthorAccept,
    );
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `kauthorAccept: expected 32B K_author, got ${resp.length}`,
      );
    }
    return { conversationId: params.conversationId, authorId: params.authorId, bytes: resp };
  }

  async signWithIdentity(request: EcdsaSignRequest): Promise<EcdsaSignResponse> {
    this.requireReady();
    if (request.message.length > 65535) {
      throw new SecretModuleRequestError('malformed', 'signWithIdentity: message too long');
    }
    // Wire · Spec · Char 4 · payload: [message_len(2B LE)] || [message(N)].
    const lenBytes = new Uint8Array([
      request.message.length & 0xff,
      (request.message.length >> 8) & 0xff,
    ]);
    const payload = concatBytes(lenBytes, request.message);
    const req = this.buildReq(OP_ECDSA_SIGN, payload);
    const resp = await this.writeAndAwait(this.chars.sign, req, OP_ECDSA_SIGN, TIMEOUTS.sign);
    if (resp.length !== 64) {
      throw new SecretModuleRequestError(
        'malformed',
        `signWithIdentity: expected 64B signature, got ${resp.length}`,
      );
    }
    return { signature: resp };
  }

  async x3dhDhEcdh(request: X3dhDhRequest): Promise<X3dhDhResponse> {
    this.requireReady();
    if (request.peerPub.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `x3dhDhEcdh: peerPub must be 32B, got ${request.peerPub.length}`,
      );
    }
    // Wire · Spec · Char 5 · key_id: 0x01 = IK · 0x02 = SPK (Phase 1.5-a).
    let keyIdByte: number;
    if (request.keyId === 'IK') {
      keyIdByte = 0x01;
    } else if (request.keyId === 'SPK') {
      keyIdByte = 0x02;
    } else {
      throw new SecretModuleRequestError(
        'malformed',
        `x3dhDhEcdh: unknown keyId=${request.keyId as string}`,
      );
    }
    const payload = concatBytes(new Uint8Array([keyIdByte]), request.peerPub);
    const req = this.buildReq(OP_X3DH_DH_ECDH, payload);
    const resp = await this.writeAndAwait(this.chars.x3dh, req, OP_X3DH_DH_ECDH, TIMEOUTS.dhEcdh);
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `x3dhDhEcdh: expected 32B shared secret, got ${resp.length}`,
      );
    }
    return { sharedSecret: resp };
  }

  // destroyRoom · destroyKAuthor · 로 · 대체 (K_author 통합) · 2026-07-25.

  // ─── P2-E · 비밀 · 그룹 · K_author (Char 3 · 0x50-0x58) ───────
  //
  // GroupSecretModuleClient · 인터페이스 · 구현. Char 3 · 재사용 · session AEAD ·
  // aeadWriteChain · 재사용 · 1:1 · K_author · ops · 와 · counter · 공유. 별도 ·
  // 인스턴스 · 불필요 · bindGroupSecretModuleClient(this) · 로 · store · 배선.
  //
  // 설계: docs/PHASE2E_GROUP_KAUTHOR.md § 5. 펌웨어 · firmware_optb/src/group_kauthor.c.

  /**
   * OP=0x50 · MINT_GKEK · 방장 · 그룹 · 마스터 · GKEK · TRNG · 생성 · module NVS 저장.
   * Request: [group_id_hash(32)] · Response: (empty · async · TRNG+NVS · 100ms 초과 가능).
   * idempotent · 이미 · 있으면 · 기존 유지.
   */
  async mintGkek(groupId: GroupId): Promise<void> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_MINT_GKEK, payload);
    await this.writeAndAwait(this.chars.kAuthor, req, OP_MINT_GKEK, TIMEOUTS.mintGkek);
  }

  /**
   * OP=0x51 · WRAP_GKEK_FOR_PEER · Alice module 이 · 자기 GKEK 를 · Dave 만 풀 수
   * 있게 · 봉인. 초대 · 시 · 서버 · relay POST /groups/{gid}/gkek_wrap 재료.
   *
   * Request: [group_id_hash(32)][peer_x25519_pub(32)] · 64B
   * Response: [eph_x25519_pub(32)][nonce(12)][ct+tag(48)] · 92B
   *
   * peer_x25519_pub · 은 · 앱 · 층 · 이 · Ed25519 identity_pub · Option 2 birational
   * (@noble/curves · edwardsToMontgomeryPub) · 로 · 변환 후 · 전달.
   */
  async wrapGkekForPeer(groupId: GroupId, peerPubKey: Uint8Array): Promise<Uint8Array> {
    this.requireReady();
    if (peerPubKey.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `wrapGkekForPeer: peer_x25519_pub must be 32B, got ${peerPubKey.length}`,
      );
    }
    const payload = concatBytes(groupIdHashBytes(groupId), peerPubKey);
    const req = this.buildReq(OP_WRAP_GKEK_FOR_PEER, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_WRAP_GKEK_FOR_PEER,
      TIMEOUTS.wrapGkekForPeer,
    );
    if (resp.length !== 32 + 12 + 32 + 16) {
      throw new SecretModuleRequestError(
        'malformed',
        `wrapGkekForPeer: expected 92B wrap, got ${resp.length}`,
      );
    }
    return resp;
  }

  /**
   * OP=0x52 · INSTALL_GKEK · Dave · Alice 로부터 받은 · GKEK wrap · 자기 NVS 저장.
   *
   * Request: [group_id_hash(32)][wrap(92)] · 124B  (wrap 형식: WRAP_GKEK 응답 그대로)
   * Response: (empty · ack only)
   *
   * 크립토는 · 펌웨어 · 내부 · Ed25519 identity_priv 로부터 · X25519 scalar 파생 후 ·
   * ECDH → HKDF → AES-GCM decrypt. tag · 실패 · AUTH_FAIL (MITM · 방어).
   */
  async installGkek(groupId: GroupId, wrappedGkek: Uint8Array): Promise<void> {
    this.requireReady();
    if (wrappedGkek.length !== 32 + 12 + 32 + 16) {
      throw new SecretModuleRequestError(
        'malformed',
        `installGkek: expected 92B wrap, got ${wrappedGkek.length}`,
      );
    }
    const payload = concatBytes(groupIdHashBytes(groupId), wrappedGkek);
    const req = this.buildReq(OP_INSTALL_GKEK, payload);
    await this.writeAndAwait(this.chars.kAuthor, req, OP_INSTALL_GKEK, TIMEOUTS.installGkek);
  }

  /**
   * OP=0x53 · DESTROY_GKEK · GKEK · zeroize · (K_author · 는 · 유지). 방 나가기 ·
   * 방 폭파 · 시. idempotent · 없어도 · OK.
   */
  async destroyGkek(groupId: GroupId): Promise<void> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_DESTROY_GKEK, payload);
    await this.writeAndAwait(this.chars.kAuthor, req, OP_DESTROY_GKEK, TIMEOUTS.destroyGkek);
  }

  /**
   * OP=0x54 · MINT_GROUP_KAUTHOR · Alice · 자기 · per-group · K_author · TRNG · 생성.
   * Request: [group_id_hash(32)] · Response: (empty · async · TRNG+NVS).
   * idempotent · 이미 · 있으면 · 기존 · K_author · 유지 (자동 fetchMyGroupKAuthor 재-hydrate 안전).
   */
  async mintGroupKAuthor(groupId: GroupId): Promise<void> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_MINT_GROUP_KAUTHOR, payload);
    await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_MINT_GROUP_KAUTHOR,
      TIMEOUTS.mintGroupKAuthor,
    );
  }

  /**
   * OP=0x55 · DESTROY_GROUP_KAUTHOR · K_author · zeroize · (GKEK · 는 · 유지 · 방 유지).
   * 특정 · 그룹 · 자기 · K_author · 리셋. idempotent.
   */
  async destroyGroupKAuthor(groupId: GroupId): Promise<void> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_DESTROY_GROUP_KAUTHOR, payload);
    await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_DESTROY_GROUP_KAUTHOR,
      TIMEOUTS.destroyGroupKAuthor,
    );
  }

  /**
   * OP=0x56 · SEAL_KAUTHOR_UNDER_GKEK · 자기 · K_author · GKEK 로 · 봉인 · 60B wrap.
   * Request: [group_id_hash(32)] · Response: [wrap(60)] = [nonce(12)][ct(32)][tag(16)]
   *
   * 서버 · PUT /groups/{gid}/author_key body · 재료. 매 호출 · TRNG · nonce · 갱신
   * (GKEK · 장기 키 · nonce · 재사용 방지).
   */
  async sealGroupKAuthorUnderGkek(groupId: GroupId): Promise<Uint8Array> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_SEAL_KAUTHOR_UNDER_GKEK, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_SEAL_KAUTHOR_UNDER_GKEK,
      TIMEOUTS.sealKAuthorUnderGkek,
    );
    if (resp.length !== 12 + 32 + 16) {
      throw new SecretModuleRequestError(
        'malformed',
        `sealGroupKAuthorUnderGkek: expected 60B wrap, got ${resp.length}`,
      );
    }
    return resp;
  }

  /**
   * OP=0x57 · UNWRAP_KAUTHOR_UNDER_GKEK · 상대 · K_author wrap · 자기 · GKEK 로 · 복호.
   * Request: [group_id_hash(32)][wrap(60)] · 92B · Response: [k_author(32)]
   *
   * tag · 실패 · AUTH_FAIL · 상위 · 스토어 · fail-closed. 응답 · 32B · session AEAD ·
   * Char 3 · 층 · 봉인 · 앱-모듈 · 왕복 · 안전.
   */
  async unwrapGroupKAuthorUnderGkek(groupId: GroupId, wrap: Uint8Array): Promise<GroupKAuthor> {
    this.requireReady();
    if (wrap.length !== 12 + 32 + 16) {
      throw new SecretModuleRequestError(
        'malformed',
        `unwrapGroupKAuthorUnderGkek: expected 60B wrap, got ${wrap.length}`,
      );
    }
    const payload = concatBytes(groupIdHashBytes(groupId), wrap);
    const req = this.buildReq(OP_UNWRAP_KAUTHOR_UNDER_GKEK, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_UNWRAP_KAUTHOR_UNDER_GKEK,
      TIMEOUTS.unwrapKAuthorUnderGkek,
    );
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `unwrapGroupKAuthorUnderGkek: expected 32B K_author, got ${resp.length}`,
      );
    }
    // authorId · 는 · 상위 · 스토어 · fetchRemoteGroupKAuthor · 가 · normalize · 로 · 세팅.
    return { groupId, authorId: '', bytes: resp };
  }

  /**
   * OP=0x58 · GET_MY_GROUP_KAUTHOR · Alice · 자기 · K_author · raw 32B · 반환.
   * Request: [group_id_hash(32)] · Response: [k_author(32)] · session AEAD 봉인.
   *
   * 1:1 · GET_KAUTHOR (0x30) · 와 · 정합. § 4.5 · Alice · 로컬 · SQLCipher · 메시지
   * 재봉인 재료 · 획득 · 경로. 스토어 · fetchMyGroupKAuthor · UNKNOWN_ROOM · fallback:
   * MINT_GROUP_KAUTHOR · idempotent · 재-mint · 후 · 재시도.
   */
  async getMyGroupKAuthor(groupId: GroupId): Promise<GroupKAuthor> {
    this.requireReady();
    const payload = groupIdHashBytes(groupId);
    const req = this.buildReq(OP_GET_MY_GROUP_KAUTHOR, payload);
    const resp = await this.writeAndAwait(
      this.chars.kAuthor,
      req,
      OP_GET_MY_GROUP_KAUTHOR,
      TIMEOUTS.getMyGroupKAuthor,
    );
    if (resp.length !== 32) {
      throw new SecretModuleRequestError(
        'malformed',
        `getMyGroupKAuthor: expected 32B K_author, got ${resp.length}`,
      );
    }
    // authorId · 는 · 상위 · 스토어 · fetchMyGroupKAuthor · 가 · selfUserId · 로 · 세팅.
    return { groupId, authorId: '', bytes: resp };
  }

  // ─── 헬퍼 · 요청 · 조립 · 상관 ─────────────────────────────

  private buildReq(op: number, payload: Uint8Array): Uint8Array {
    const header = buildReqHeader(op, payload.length);
    return concatBytes(header, payload);
  }

  private requireReady(): void {
    if (this.status_ !== OPTION_B_MODULE_STATUS.ready) {
      throw new SecretModuleRequestError('not_connected', `current status=${this.status_}`);
    }
  }

  /**
   * Write · 하고 · 해당 · Char · 다음 · Notify · 를 · 기다려 · payload · 반환.
   *
   * - `timeoutMs` · 초과 · SecretModuleRequestError('timeout').
   * - status · != · OK · statusToError · 매핑 · 후 · reject.
   * - 반환 · payload · 는 · **4B · header · 이후** · 바이트.
   * - Char 1 (auth) · 이외의 · Char · 는 · sessionAead · 활성 · 시 · 요청 · payload · 를
   *   AES-256-GCM · 봉인해서 · 송신. 응답 · 복호는 · subscribePersistentNotifications
   *   내부 · 라우팅에서 · 수행.
   * - Session AEAD · 활성 · 인 · 요청 · 은 · aeadWriteChain · 에 · 붙여서 · 이전 ·
   *   AEAD · 왕복 · (wrap → BLE write → notify → unwrap) · 이 · 끝난 · 후에만 · 시작 ·
   *   되도록 · 직렬화. 다른 · Char · 에서 · 동시 · 호출 · 되더라도 · sendCounter /
   *   recvCounter · 가 · 뒤섞이지 · 않게 · 보장. Char 1 (auth) · 은 · counter · 미사용
   *   이므로 · 큐 · 우회.
   *
   * Phase 2 후속 · Chunking · 다중 · notification · 재조립 · 지원 · 실장.
   */
  private async writeAndAwait(
    char: Characteristic | null,
    request: Uint8Array,
    expectedOp: number,
    timeoutMs: number,
  ): Promise<Uint8Array> {
    if (char === null) {
      throw new SecretModuleRequestError('not_connected', 'writeAndAwait: char not available');
    }
    const uuid = char.uuid.toLowerCase();
    const isAuthChar = uuid === BINU_OB_CHAR_AUTH_UUID.toLowerCase();

    // Char 1 (auth) · 는 · session AEAD · 미대상 · 큐 · 우회 · 즉시 · 실행.
    if (isAuthChar) {
      return this.performWriteAndAwait(char, request, expectedOp, timeoutMs);
    }

    // Session AEAD · 대상 · Char · 는 · 하나의 · in-flight · 만 · 허용 · 이전 ·
    // AEAD · 요청 · 이 · 완료 (resolve/reject/timeout) · 된 · 후 · 다음 · 요청 · 이
    // wrapRequestFrame · 을 · 부르도록 · 체인.
    const prev = this.aeadWriteChain;
    // 실패 · 도 · queue 를 · 진행시키기 · 위해 · catch · 로 · 삼킴 · 이 결과는 ·
    // 다음 대기자에게 · 영향 · 주지 · 않음 (개별 · 요청 · 결과는 · run() · 반환 값).
    const run = async (): Promise<Uint8Array> => {
      await prev.catch(() => undefined);
      return this.performWriteAndAwait(char, request, expectedOp, timeoutMs);
    };
    const inflight = run();
    // Chain · 은 · 성공/실패 · 무관 · 다음 · 대기자 · 시작 · 시점 · 을 · 나타내므로
    // catch · 로 · 반환 · 값 · 을 · 흡수해 · 무한 · unhandled rejection · 을 · 방지.
    this.aeadWriteChain = inflight.catch(() => undefined);
    return inflight;
  }

  private async performWriteAndAwait(
    char: Characteristic,
    request: Uint8Array,
    expectedOp: number,
    timeoutMs: number,
  ): Promise<Uint8Array> {
    const opTag = `op=0x${expectedOp.toString(16)}`;
    const uuid = char.uuid.toLowerCase();
    const key = `${uuid}::${expectedOp}`;

    // Session AEAD · wrap · Char 1 · 이외 · session · 활성 · 이면.
    const isAuthChar = uuid === BINU_OB_CHAR_AUTH_UUID.toLowerCase();
    let wireRequest = request;
    // 이 요청에 counter 를 소비한 세션. write 가 확실히 실패하면 되돌려야 한다.
    const sealedBy = !isAuthChar ? this.sessionAead : null;
    if (!isAuthChar && this.sessionAead !== null) {
      try {
        wireRequest = this.sessionAead.wrapRequestFrame(request);
      } catch (err) {
        throw new SecretModuleRequestError(
          'auth_fail',
          `sessionAEAD: wrap failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (!isAuthChar && this.sessionAead === null) {
      // 세션 · 미협상 · 상태에서 · 봉인 대상 · Char · write · 시도. 방어적으로 · 실패.
      // (연결 flow · 는 · connect() · 내에서 · Mutual Auth · 완료 · 후에만 · ready · 로 승격.)
      throw new SecretModuleRequestError(
        'not_connected',
        `${opTag}: sessionAEAD not established yet`,
      );
    }

    return new Promise<Uint8Array>((resolve, reject) => {
      let done = false;
      const finish = (
        result:
          | { ok: true; payload: Uint8Array }
          | { ok: false; error: SecretModuleRequestError | Error },
      ): void => {
        if (done) return;
        done = true;
        clearTimeout(to);
        this.pendingResponses.delete(key);
        if (result.ok) resolve(result.payload);
        else reject(result.error);
      };

      const to = setTimeout(() => {
        // ⚠️ 타임아웃은 sendCounter 를 되돌리지 않는다 — 모듈이 프레임을 받아
        // 처리했는데 응답(notify)만 유실됐을 수 있고, 그 경우 되돌리면 같은
        // nonce 를 두 번 쓰게 되어 AES-GCM 이 무너진다. 대신 전송 여부가
        // 불확실해진 세션 자체를 폐기해 다음 요청이 Mutual Auth 를 다시 타게
        // 한다 (fail-closed). 안 그러면 counter 가 어긋난 채 남아 이후 모든
        // 요청이 tag verify 에 실패하는 "세션 영구 사망" 이 된다.
        // 링크도 놓는다(dropLinkAfterSessionLoss) — 그래야 부트스트랩이 다시 연결한다.
        // 등록 흐름 중이면 부트스트랩은 쉬고, 화면의 재시도가 다시 연결한다.
        let lost = false;
        if (sealedBy !== null && this.sessionAead === sealedBy) {
          console.warn(
            `[option-b] ${opTag} · timeout · counter 정합 불명 · session 폐기 · 링크를 놓는다`,
          );
          this.sessionAead = null;
          sealedBy.destroy();
          lost = true;
        }
        // 호출자는 timeout 을 받아야 한다 — 링크를 먼저 놓으면 cleanup() 이 이 요청까지
        // not_connected 로 끝낸다.
        finish({ ok: false, error: new SecretModuleRequestError('timeout', opTag) });
        if (lost) this.dropLinkAfterSessionLoss(opTag);
      }, timeoutMs);

      // 영구 · notify · 리스너에 · 응답 · 콜백 · 등록. subscribePersistentNotifications ·
      // 에서 · 각 · Char · CCCD · 를 · 이미 · 활성화 · 응답 도착 시 · 여기 · 콜백 · 실행.
      this.pendingResponses.set(key, (result) => {
        if (result.ok) finish({ ok: true, payload: result.payload });
        else finish({ ok: false, error: result.error });
      });

      console.log(
        `[option-b] ${opTag} · write start · bytes=${wireRequest.length}` +
          (wireRequest !== request ? ' (aead-wrapped)' : ''),
      );
      char
        .writeWithoutResponse(bytesToBase64(wireRequest))
        .then(() => {
          console.log(`[option-b] ${opTag} · write sent (no-resp)`);
        })
        .catch((writeErr: unknown) => {
          console.warn(`[option-b] ${opTag} · write FAILED`, writeErr);
          // write 가 실패했다 = 모듈은 이 프레임을 받지 못했다. 봉인하며 이미
          // +1 된 sendCounter 를 되돌려야 다음 요청의 nonce 가 모듈의
          // counter_a_to_m 과 다시 맞는다. 되돌리지 않으면 이 한 번의 write
          // 실패로 세션 전체가 영구히 tag verify 실패에 빠진다.
          // 응답이 먼저 왔으면 모듈은 받은 것이다 — 되돌리면 같은 nonce 를 두 번 쓴다.
          if (!done && sealedBy !== null && this.sessionAead === sealedBy) {
            sealedBy.rollbackSend();
          }
          finish({
            ok: false,
            error:
              writeErr instanceof Error
                ? writeErr
                : new SecretModuleRequestError('malformed', `${opTag}: write failed`),
          });
        });
    });
  }
}
