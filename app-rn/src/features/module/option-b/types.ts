/**
 * Option B · 하드웨어 모듈 클라이언트 · 키 타입.
 *
 * 정본: docs/PHASE2_KAUTHOR_PROTOCOL.md · docs/_TEAM_MSG_secret_chat_option_b.md.
 *
 * ## 2026-07-25 · K_author 리팩터
 *
 * 원 K_self_R (자기 로컬 봉인) + K_me (상대 로컬 봉인) → K_author 하나로 통합.
 * 원 lock_state → 제거 (K_author 배급 게이팅에 자연 흡수).
 * 상세 이유: docs/PHASE2_KAUTHOR_PROTOCOL.md § 2.
 *
 * ## 저장 위치 규약
 *
 * - **🔐 작성자 모듈 NVS** (영구, 폰 밖): `identity_priv` · `K_seal` ·
 *   `K_author` (방마다 하나 · K_seal 로 봉인).
 * - **📱 SQLCipher** (K_seal 로 잠김): `chain_state` per room · prekey ·
 *   SenderKey · 메시지 (K_author 로 봉인).
 * - **📱 앱 RAM** (세션 중만): K_seal · 활성 방의 K_author (자기 것 + 세션당
 *   상대 것) · chain_state · message_key (순간).
 *
 * ## 정적 vs 동적
 *
 * - **정적 (write-once)**: `K_seal` · `K_author` — 방 존재 동안 값 불변.
 * - **동적**: 세션당 ephemeral (`E_A`/`E_R`) · session_key — 매 KAUTHOR 왕복
 *   새로 파생.
 */

/** 32-byte symmetric key material. Callers must `.fill(0)` after use. */
export type SecretKey32 = Uint8Array;

/**
 * Room identifier.
 *
 * ⚠️ P2-CD Step 5 (2026-08-03) 이후 · **비밀 1:1 K_author 파이프라인은 RoomId 를
 * 쓰지 않는다** (peer 축으로 이관). 이 타입은 아직 남아 있는 곳:
 *   - 비밀 그룹 · 진짜 서버 방 id (Step 5 스코프 밖 · P2-E 에서 재배선 예정)
 *   - BLE wire byte 슬롯의 문자열 identifier (Step 7 에서 이름 정리)
 * 새 비밀 1:1 코드는 · `PeerId` 를 · 쓴다.
 */
export type RoomId = string;

/** Peer user identifier (the other party in a 1:1 relationship, from local view). */
export type PeerId = string;

/**
 * **K_author 축** — mint · get · destroy · relay · `room_active` 가 전부 같은 이
 * 값을 키로 쓴다. "이 작성자가 **이 대화**에서 쓰는 재봉인 키" 의 대화 자리다.
 *
 * ## 왜 `PeerId` 에서 이름을 갈랐나 (방장별 방 분리 · 5단계)
 *
 * P2-CD Step 5 에서 비밀 1:1 이 peer 축으로 재배선되면서 이 자리의 이름이
 * `peerId` 가 됐다. 그런데 실제 의미는 "상대" 가 아니라 **"어느 대화의 키인가"**
 * 였다 — 그 증거가 축의 비대칭이다: 내 메시지는 (author=나, 자리=상대), 상대
 * 메시지는 (author=상대, 자리=나) 로 저장돼, 같은 자리에 어떤 때는 상대가 어떤
 * 때는 내가 들어갔다. 이름이 `peerId` 라 이 비대칭이 버그처럼 읽혔고 실제로 두 번
 * 축을 뒤집는 사고가 났다 (`kauthor-relay-dispatcher` 의 revoke/restore 주석).
 *
 * 방 축으로 가면 양쪽 다 **같은 방 id** 를 쓰므로 비대칭이 사라지고, 그때
 * {@link deriveKAuthorConversationId} 는 항등함수로 줄어든다.
 *
 * ## 펌웨어는 안 바뀐다
 *
 * 모듈 NVS 슬롯 키는 **임의 문자열의 SHA-256** 이다 (firmware `k_author.c` ·
 * `peer_id_hash`). 즉 이 자리에 username 이 오든 `sd_`+hex64 방 id 가 오든 모듈은
 * 구분하지 않는다 — 다음 단계에서 값을 방 id 로 바꿔도 **펌웨어 변경이 필요 없다.**
 * BLE wire 슬롯 이름(`room_id`)과 서버 wire 필드(`peer_user_id`)도 그대로 둔다:
 * 계약을 바꾸지 않고 값만 갈아탈 수 있다는 것이 이 축을 고른 이유다.
 *
 * ⚠️ **이번 단계에서 값은 계속 peerUserId 다.** 이름만 정리했다.
 */
export type ConversationId = string;

/** Author (message sender) identifier. */
export type AuthorId = string;

/**
 * K_seal — SQLCipher master key. 32B AES-256.
 *
 * 세션 시작 시 · 모듈에서 · BLE 로 · 1회 배급 · 앱 RAM 에 · 캐시. 앱 완전 종료
 * 시 · RAM wipe · 재실행 시 · 모듈에 · 재요청.
 */
export interface KSeal {
  bytes: SecretKey32;
}

/**
 * K_author — 작성자 · 상대별 재봉인 키. 32B AES-256.
 *
 * 작성자 자신의 메시지를 어느 기기에서든 재봉인. 자기 폰 로컬 + 상대 폰 로컬
 * 모두 이 키로 봉인. **작성자 모듈에만 저장** · 상대는 세션마다 받아 RAM 에
 * 캐시.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 `roomId` 필드 → `peerId` → `conversationId`. 비밀 1:1 이 서버 방 개념 없이
 * peer 축으로 재구성됐고 (계획서 § P2-CD), 방장별 방 분리에서 다시 **대화 id 축**
 * 으로 이름을 통일했다 ({@link ConversationId}). K_author 는 "이 작성자가 이
 * 대화에서 쓰는 재봉인 키" 다. BLE wire 는 여전히 room_id 슬롯을 쓰지만 값은 앱이
 * 정하는 대화 식별자다 — 모듈은 그 문자열을 SHA-256 해 슬롯 키로 쓸 뿐이다.
 *
 * 원 K_self_R + K_me 통합. 상세: docs/PHASE2_KAUTHOR_PROTOCOL.md § 2.2.
 */
export interface KAuthor {
  /** 이 K_author 가 붙는 대화 (K_author 축 · {@link ConversationId}). */
  conversationId: ConversationId;
  /** 이 K_author 를 소유한 작성자. 내 것이면 내 userId, 상대 것이면 상대 userId. */
  authorId: AuthorId;
  bytes: SecretKey32;
}

/**
 * X3DH DH ECDH Offload · 요청/응답 (BLE Char 5).
 *
 * `identity_priv` (Ed25519 → XEdDSA 파생 X25519) 이 · 모듈 NVS 에 있으므로 ·
 * X3DH 의 DH 중 · IK 가 관여하는 DH (`DH2 = ECDH(IK_priv, EK_peer_pub)`) 를 ·
 * 모듈이 · 대신 · 계산. 세션 개설 시 · 1회 · 이후 매 메시지 · 모듈 개입 없음.
 *
 * Phase 1.5-a 로 · SPK_priv 도 · 모듈로 이관 시 · `key_id: 'SPK'` 도 · 요청 가
 * 능 (지금은 IK 만).
 */
export interface X3dhDhRequest {
  keyId: 'IK' | 'SPK';
  /** 32B X25519 peer public key. */
  peerPub: Uint8Array;
}

export interface X3dhDhResponse {
  /** 32B ECDH shared secret. Caller must `.fill(0)` after use. */
  sharedSecret: SecretKey32;
}

/**
 * ECDSA Sign (BLE Char 4) 요청/응답 — SPK rotation 시 · identity_priv 로 서명.
 */
export interface EcdsaSignRequest {
  /** 서명 대상 바이트 (통상 · SPK 공개키). */
  message: Uint8Array;
}

export interface EcdsaSignResponse {
  /** 64B Ed25519 signature. */
  signature: Uint8Array;
}

/**
 * KAUTHOR_INIT 응답 (R 측 · 요청 시작).
 *
 * 프로토콜: docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.3 Step 1.
 */
export interface KAuthorInitResponse {
  /** 32B X25519 ephemeral public key (E_R_pub). */
  ephemeralPub: Uint8Array;
  /** 16B random nonce. */
  nonce: Uint8Array;
  /** unix ms. */
  timestamp: number;
}

/**
 * KAUTHOR_SERVE 응답 (A 측 · K_author wrap 반환).
 */
export interface KAuthorServeResponse {
  /** 32B X25519 ephemeral public key (E_A_pub). */
  ephemeralPub: Uint8Array;
  /** AES-256-GCM wrapped K_author (48B = 32 plaintext + 16 tag). */
  wrapped: Uint8Array;
  /** 64B Ed25519 signature of (E_A_pub || E_R_pub || nonce || timestamp). */
  signature: Uint8Array;
}

/**
 * 모듈 상태 · 로컬 캐시가 · 사용하는 · 요약 도메인.
 */
export const OPTION_B_MODULE_STATUS = {
  disconnected: 'disconnected',
  connecting: 'connecting',
  ready: 'ready',
  error: 'error',
} as const;
export type OptionBModuleStatus =
  (typeof OPTION_B_MODULE_STATUS)[keyof typeof OPTION_B_MODULE_STATUS];

/**
 * 일반 재연결(`connect()`)이 지금 어디까지 왔는가 — 연결 시트가 "무엇을 하는 중인지"
 * 보여 주는 데만 쓴다. 등록 · 기기 인수 흐름에서는 나오지 않는다.
 *  - `linking`: 신뢰 모듈로 보이는 장치(저장된 장치 · 번호 힌트 일치)를 잡아 연결을 시작했다
 *  - `verifying`: 앵커 대조를 통과했다 — 상호 인증 마무리 · 키 수령 · 보관함 열기
 */
export const CONNECT_STAGE = {
  linking: 'linking',
  verifying: 'verifying',
} as const;
export type ConnectStage = (typeof CONNECT_STAGE)[keyof typeof CONNECT_STAGE];

/**
 * 모듈 요청 · 거부 사유. 앱 UI 가 · 잠금 표시 등에 · 활용.
 *
 * ⚠️ `locked` 는 2026-07-25 lock_state 제거로 미사용 · 값은 예약. K_author
 * 프로토콜에서는 작성자 모듈 부재 시 `authorOffline` 로 표시.
 */
export const OPTION_B_MODULE_ERROR = {
  /** BLE 연결 없음 · 자기 모듈 분리 · presence 감지 실패. */
  notConnected: 'not_connected',
  /** 원 lock_state 값 · 예약 · K_author 프로토콜에서는 미사용. */
  locked: 'locked',
  /** 상대 (작성자) 모듈이 붙어 있지 않아 K_author 배급 실패. */
  authorOffline: 'author_offline',
  /** 알려지지 않은 방 · NVS 에 · 관련 K_author 없음. */
  unknownRoom: 'unknown_room',
  /** 모듈 펌웨어 응답 · 형식 오류 (서명 검증 실패 포함). */
  malformed: 'malformed',
  /** 서명 검증 실패 · MITM 의심. */
  authFail: 'auth_fail',
  /** 타임아웃. */
  timeout: 'timeout',
  /**
   * TOFU (Trust On First Use) fingerprint 불일치.
   *
   * 최초 페어링 시 · 스캔한 · 첫 BINU 모듈의 pairing_fingerprint 를 · SecureStore
   * 에 저장하고 · 이후 스캔에서 · 저장된 fingerprint 와 · 다른 모듈이 · 발견되면
   * · 이 오류로 · 거부. 다른 사용자의 · BINU 모듈이 · 근처에서 · 광고 중일 때 ·
   * 실수로 · 연결되는 · 사고를 · 방지.
   *
   * 복구: 사용자가 · 명시적으로 · `forgetTrustedModule()` 로 · 저장된 fingerprint
   * 를 · 지우고 · 다시 · 페어링. (Phase 3 · UX 도입 예정.)
   */
  tofuMismatch: 'tofu_mismatch',

  // ── Phase 3 · 소유자 바인딩 (docs/PHASE3_MODULE_BINDING_FSM.md § 11) ──

  /**
   * 모듈이 아직 아무에게도 등록되지 않았다 (펌웨어 `NOT_BOUND` 0x07).
   * 앱은 최초 등록 흐름(`enrollOwner`)으로 유도해야 한다.
   */
  notBound: 'not_bound',
  /**
   * 이미 등록된 모듈에 등록을 시도했다 (펌웨어 `ALREADY_BOUND` 0x08).
   */
  alreadyBound: 'already_bound',
  /**
   * 인증은 됐지만 **이 폰은 이 모듈의 인가된 기기가 아니다** (펌웨어 `NOT_OWNER` 0x09).
   *
   * `authFail`(서명 검증 실패)과 구분하는 이유는 사용자에게 보여줄 화면이 다르기
   * 때문이다. 이쪽은 "다른 사람의 모듈입니다 / 기기 변경을 진행하시겠습니까?" 로
   * 안내해야 하고, authFail 은 "모듈 인증에 실패했습니다" 다.
   */
  notOwner: 'not_owner',
  /**
   * 기기 인가 서명이 맞지 않는다 (펌웨어 `CLAIM_REJECTED` 0x0A).
   * 옛 폰이 서명한 대상이 이 폰의 키가 아니거나 · 다른 모듈용 토큰이다.
   */
  claimRejected: 'claim_rejected',
  /**
   * 초기화 코드가 맞지 않는다 (펌웨어 `RESET_REJECTED` 0x0B). 재시도 가능.
   *
   * `malformed` 로 뭉개면 화면이 "코드가 틀렸습니다 / 다시 확인해 주세요" 와
   * "통신 오류" 를 구분할 수 없다.
   */
  resetRejected: 'reset_rejected',
  /**
   * 초기화 시도 횟수(5회)를 넘겼다 (펌웨어 `RESET_LOCKED` 0x0C). 자석을 뗐다 붙여
   * 모듈을 재부팅하기 전까지는 **맞는 코드도** 거부된다 — 화면은 "모듈을 뗐다가 다시
   * 붙인 뒤 시도하세요" 로 안내한다.
   *
   * `resetRejected` 와 나누는 이유 (2026-09-09): 모듈의 카운터는 RAM 이라 재부팅에
   * 0 이 되는데 앱은 재부팅 여부를 모른다. 앱 로컬 카운트로는 이 상황을 구분할 수
   * 없어 펌웨어가 따로 보낸다.
   */
  resetLocked: 'reset_locked',
  /**
   * 등록: 입력한 모듈 번호를 광고하는 모듈이 **둘 이상**이다 (번호 충돌 · 또는 위조
   * 광고). 어느 쪽인지 추측해 고르면 안 되므로 실패로 돌린다.
   *
   * `malformed` 와 나누는 이유: 화면이 "번호 형식 오류" 가 아니라 "주변의 다른 모듈을
   * 치우라" 고 안내해야 한다.
   */
  duplicateSerial: 'duplicate_serial',
} as const;
export type OptionBModuleError = (typeof OPTION_B_MODULE_ERROR)[keyof typeof OPTION_B_MODULE_ERROR];

// ─── Phase 3 · 소유자 바인딩 · peer_state (Char 1 · 0x11 응답) ──

/**
 * 0x11 AUTH_VERIFY 응답의 1 바이트 · **모듈이 이 폰을 어떻게 판정했는가.**
 *
 * 펌웨어 `opcodes.h` 의 `binu_ob_peer_state_t` 와 값이 일치해야 한다.
 * 앱은 이 값으로 등록 / 정상 / 기기인수 화면을 분기한다.
 *
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 9.2.
 */
export const PEER_STATE = {
  /** S4 · 인가된 기기 · 모든 op 사용 가능. */
  owner: 0x00,
  /** S3 · 모듈이 아직 아무에게도 등록되지 않음 · 최초 등록 흐름으로. */
  unbound: 0x01,
  /** S5 · 다른 폰에 인가된 모듈 · 기기 인수 흐름 또는 거부 안내. */
  stranger: 0x02,
} as const;
export type PeerState = (typeof PEER_STATE)[keyof typeof PEER_STATE];

/**
 * 기기 인수(폰 교체) ① 단계에서 **새 폰이 옛 폰에게** 건네는 값.
 *
 * 둘 다 공개값이라 QR 이 촬영되어도 무해하다 — 서명은 `newDevicePub` 에만 유효하고
 * `moduleIdentityPub` 로 모듈까지 한정된다. 실제 인코딩·서명은
 * `ownership-transfer.ts` 가 담당한다.
 *
 * (클라이언트와 전송 계층이 서로를 import 하지 않도록 타입은 여기에 둔다.)
 */
export interface OwnershipClaimRequest {
  /** 새 폰의 device 공개키 (32B). */
  newDevicePub: Uint8Array;
  /** 인수 대상 모듈의 Ed25519 identity 공개키 (32B). */
  moduleIdentityPub: Uint8Array;
}

export class SecretModuleRequestError extends Error {
  readonly kind: OptionBModuleError;
  /**
   * 모듈이 응답 헤더로 돌려준 STATUS 바이트 — 모듈이 **응답으로 거부**한 경우에만 있다.
   *
   * `kind` 만으로는 "모듈이 NOT_CONNECTED 로 거부했다" 와 "링크가 끊겨 응답을 못 받았다"
   * 가 같은 `not_connected` 로 뭉친다. 둘은 대처가 다르다 (앞쪽은 모듈이 자석 분리를
   * 처리하는 중이라는 뜻이라 잠시 뒤 같은 모듈에 다시 붙으면 된다).
   */
  readonly moduleStatus: number | undefined;

  constructor(kind: OptionBModuleError, detail?: string, moduleStatus?: number) {
    super(`SecretModuleRequestError(${kind})${detail ? ': ' + detail : ''}`);
    this.name = 'SecretModuleRequestError';
    this.kind = kind;
    this.moduleStatus = moduleStatus;
  }
}

// ─── Phase 2 · Liveness · Notify · (Char 6) ─────────────────────

export interface LivenessPingPayload {
  uptimeMs: number;
  status: 'healthy' | 'battery_low' | 'tamper_detected';
}

/** `disconnected` 이벤트가 밝히는 원인. `disconnect(reason)` 인자와 같은 집합. */
/**
 * 끊긴 이유 (로그용).
 * `session_lost` = 봉인 요청이 응답 없이 시간을 넘겼거나 응답 tag 검증에 실패해 세션을 버리고
 * 링크를 놓은 경우 (2026-11-15).
 */
export type LivenessDisconnectReason =
  | 'liveness_lost'
  | 'ble_disconnected'
  | 'adapter_off'
  | 'session_lost';

export type LivenessEvent =
  | { kind: 'ping'; payload: LivenessPingPayload }
  | { kind: 'disconnected'; reason: LivenessDisconnectReason }
  /**
   * 서명된 생존 증명 (Char 6 · op 0x62 · 30초 주기).
   *
   * `frame` = boot_counter(4B LE) ‖ uptime_ms(4B LE) ‖ Ed25519 sig(64B) · 총 72B.
   * 앱은 **해석하지 않고 그대로** 서버로 중계한다 — 검증은 받는 쪽이 모듈
   * identity pub 으로 하므로, 중간의 누구도(서버 포함) 위조할 수 없다.
   *
   * 이 신호가 끊기면 받는 쪽이 K_author 를 폐기한다 (fail-closed). 자석 뗌
   * 신호를 못 받거나 상대가 일부러 피해도 최대 90초면 잠긴다.
   */
  | { kind: 'attest'; frame: Uint8Array }
  /**
   * 자기 모듈 · 자석 뗌 · Hall 센서 감지 · 펌웨어 Char 6 · SessionAEAD 봉인 notify.
   * BLE supervision timeout (6s) 안 기다리고 · 100~200ms 안 · 앱 · 감지.
   *
   * 처리 · use-secret-module-bootstrap.ts 콜백 · 서버 WS · `author_offline` broadcast
   * 트리거 → 서버 → 상대 폰 · `revoke_kauthor` broadcast → 상대 · K_author flush.
   */
  | { kind: 'detach_imminent' };
