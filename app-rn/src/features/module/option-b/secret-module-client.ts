/**
 * Option B · 하드웨어 모듈 · BLE 클라이언트 인터페이스.
 *
 * 정본 참조:
 * - docs/PHASE2_KAUTHOR_PROTOCOL.md · K_author 프로토콜 (2026-07-25 리팩터)
 * - docs/_TEAM_MSG_secret_chat_option_b.md · Option B 아키텍처
 * - docs/PHASE2_BLE_WIRE_SPEC.md · BLE Char wire spec
 *
 * ## 2026-07-25 · K_author 리팩터
 *
 * 원 API 제거 및 대체:
 * - `getRoomKeys` · `mintRoomKeys` · `destroyRoom` → K_author API 로 통합
 * - `setLockState` · `getLockState` → 제거 (K_author 배급 게이팅으로 흡수)
 *
 * ## 2026-07-25 → 2026-08-03 · Fail-closed 사유
 *
 * `unknown_room` 이름은 · Step 7 · firmware 이름 정리까지 유지 · 값은 "알려지지 않은
 * peer" (mint 안 된 conversationId · MINT 자동 재시도 트리거).
 *
 * ## 스코프
 *
 * 이 인터페이스는 · 앱이 · nRF52840 모듈과 · 주고받는 · 요청/응답 을 · TS 수준
 * 으로 · 추상화한다. 실제 · GATT wire byte 포맷은 · docs/PHASE2_BLE_WIRE_SPEC.md
 * 정본 · `real-secret-module-client.ts` · 로 실장.
 *
 * ## 개입 지점 (매 메시지 개입 없음)
 *
 * 앱이 · 이 클라이언트를 · 부르는 · 순간 (docs/PHASE2_KAUTHOR_PROTOCOL.md § 3):
 * 1. **앱 시작/재실행**: `getKSeal()` · BLE 왕복 1회.
 * 2. **1:1 첫 대화**: `mintKAuthor(conversationId)` · TRNG 로 · 신규 K_author 생성 · idempotent.
 * 3. **자기 폰에서 자기 메시지 열기**: `getMyKAuthor(conversationId)` · BLE 왕복 1회 (세션당).
 * 4. **자기 폰에서 상대 메시지 열기**: `requestKAuthorFromRemote(...)` · 서버 릴레이 왕복 (세션당).
 * 5. **SPK rotation** (며칠~주): `signWithIdentity(spkPub)` · Ed25519 서명.
 * 6. **X3DH 세션 개설**: `x3dhDhEcdh(peerPub)` · IK_priv ECDH 오프로드.
 * 7. **관계 정리**: `destroyKAuthor(conversationId)` · 자기 K_author zeroize.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 `roomId` 파라미터 → `conversationId`. 비밀 1:1 이 서버 방 개념 없이 peer 축으로 재구성됐다
 * (계획서 § P2-CD). 이 파일은 앱 인터페이스 · 이름만 갱신 · BLE wire byte 슬롯 자체는
 * · Step 7 에서 · firmware 와 함께 · room_id → peer_id 로 · 이름 정리 예정. 값은 이미
 * peer 식별자로 흐른다.
 *
 * ## Fail-closed 규율
 *
 * - BLE 미연결 · 요청 거절 · `SecretModuleRequestError('not_connected')`.
 * - 작성자 모듈 부재 · `SecretModuleRequestError('author_offline')`.
 * - 알려지지 않은 방 · `SecretModuleRequestError('unknown_room')`.
 * - 서명 검증 실패 (MITM) · `SecretModuleRequestError('auth_fail')`.
 * - 타임아웃 · `SecretModuleRequestError('timeout')`.
 * - 모든 실패 · 앱은 · 로컬 저장 fail-closed (평문 저장 · 금지).
 *
 * ## Mock vs Real
 *
 * - `mock-secret-module-client.ts` — 로컬 dev · 테스트용 · in-memory 구현.
 * - `real-secret-module-client.ts` — Phase 2 실기기 · react-native-ble-plx 배선.
 */

import type { ModuleFaultLogPage } from './module-fault-log';
import type {
  AuthorId,
  EcdsaSignRequest,
  EcdsaSignResponse,
  KAuthor,
  KAuthorInitResponse,
  KAuthorServeResponse,
  ConnectStage,
  KSeal,
  LivenessEvent,
  OptionBModuleStatus,
  ConversationId,
  X3dhDhRequest,
  X3dhDhResponse,
  PeerState,
  OwnershipClaimRequest,
} from './types';

export interface SecretModuleClient {
  // ─── Connection lifecycle ──────────────────────────────────────

  connect(): Promise<void>;
  disconnect(): void;
  status(): OptionBModuleStatus;

  /**
   * 모듈을 기다리며 듣고 있는 스캔을 멈춘다. 진행 중인 connect() 는 `timeout` 으로 끝난다.
   * 실 BLE 클라이언트만 오래 기다리므로 선택 구현이다.
   */
  cancelSearch?(): void;

  /**
   * 일반 재연결의 진행 단계를 듣는다(`ConnectStage`). 반환값은 구독 해제.
   *
   * 화면 안내 전용이다 — 신호가 늦거나 빠져도 연결 · 인증에는 아무 영향이 없어야 하고,
   * 리스너가 던진 예외는 연결로 새지 않는다. 선택 구현이다.
   */
  onConnectStage?(handler: (stage: ConnectStage) => void): () => void;

  // ─── Liveness · 감지 (Char 6 · 800ms · Notify) ──────────────────

  onLivenessEvent(handler: (event: LivenessEvent) => void): () => void;

  // ─── BLE Char 2 · K_seal Delivery ───────────────────────────────

  getKSeal(): Promise<KSeal>;

  /** New 1:1 room profile. authorId is the enrolled account username, never a peer ID.
   * Returned raw K_author belongs to this phone only; caller must zeroize it after K_room derivation.
   * GET never creates a missing key. MINT is only for explicit first room setup.
   */
  getRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array>;
  mintRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array>;
  /** Resolves only after an authenticated empty success ACK; caller persists/retries pending deletion. */
  destroyRoomAuthor(roomId: string, authorId: string): Promise<void>;

  // ─── BLE Char 3 · K_author · 로컬 Ops ──────────────────────────

  /**
   * OP=0x33 · GET_MODULE_IDENTITY_PUB · 자기 모듈의 Ed25519 identity_pub (32B) 조회.
   *
   * K_author 원거리 릴레이 (KAUTHOR_ACCEPT) 서명 검증에는 저자 폰의 identity_pub 이
   * 아니라 저자 **모듈**의 identity_pub 이 필요하다. 이 값은 앱 층이 서버 module-identity
   * 엔드포인트에 등록 · 상대는 서버에서 조회 · KAUTHOR_ACCEPT 에 전달한다.
   *
   * 인증 게이트 없음 · public 값. Timeout 1500ms.
   */
  getModuleIdentityPub(): Promise<Uint8Array>;

  /**
   * OP=0x31 · MINT_KAUTHOR · 1:1 첫 대화 시 자기 모듈이 TRNG 로 신규 K_author 생성 ·
   * K_seal 로 봉인 후 NVS 저장. idempotent (이미 있으면 noop).
   *
   * Step 5 (2026-08-03): `roomId` → `conversationId`. 상대 · userId 를 · 그대로 · 넘긴다 ·
   * 로컬 관점의 · 다른 참여자. Wire byte 슬롯은 · 여전히 · "room_id" (Step 7 이름 정리).
   */
  mintKAuthor(conversationId: ConversationId): Promise<void>;

  /**
   * OP=0x32 · DESTROY_KAUTHOR · 관계 정리 시 자기 K_author zeroize · NVS 제거.
   * 자기 폰의 그 관계 로컬 메시지 · 상대 폰의 자기 메시지 모두 사후 복호 불가.
   */
  destroyKAuthor(conversationId: ConversationId): Promise<void>;

  /**
   * OP=0x30 · GET_KAUTHOR · 자기 폰에서 자기 K_author 조회 (자기 로컬 메시지 재봉인/복호용).
   * BLE Char 1 세션 AEAD 로 봉인되어 반환.
   */
  getMyKAuthor(conversationId: ConversationId): Promise<KAuthor>;

  // ─── BLE Char 3 · K_author · 원거리 Delivery (서버 릴레이) ─────

  /**
   * OP=0x40 · KAUTHOR_INIT · R 측 · 요청 시작.
   * R 모듈이 X25519 ephemeral keypair 생성, E_R_pub + nonce + timestamp 반환.
   * 반환 값은 서버 릴레이로 A 모듈에 전달.
   *
   * @param authorId  K_author 를 받고자 하는 상대 (=작성자) id
   * @param conversationId    이 K_author 가 붙는 1:1 상대 (로컬 관점 · = requester 의 자기 자신)
   */
  kauthorInit(authorId: AuthorId, conversationId: ConversationId): Promise<KAuthorInitResponse>;

  /**
   * OP=0x41 · KAUTHOR_SERVE · A 측 · 요청 처리.
   * A 모듈이 자기 K_author 를 X25519+HKDF+AES-GCM 으로 봉인, Ed25519 서명 후 반환.
   * 반환 값은 서버 릴레이로 R 모듈에 전달.
   */
  kauthorServe(params: {
    conversationId: ConversationId;
    remoteEphemeralPub: Uint8Array;
    nonce: Uint8Array;
    timestamp: number;
  }): Promise<KAuthorServeResponse>;

  /**
   * OP=0x42 · KAUTHOR_ACCEPT · R 측 · 응답 처리.
   * R 모듈이 서명 검증 후 X25519 ECDH · HKDF · AES-GCM 복호 · K_author 반환
   * (BLE Char 1 세션 AEAD 로 봉인).
   *
   * @param authorIkPub  작성자 identity Ed25519 pubkey (X3DH 에서 이미 획득)
   */
  kauthorAccept(params: {
    authorId: AuthorId;
    conversationId: ConversationId;
    remoteEphemeralPub: Uint8Array;
    wrapped: Uint8Array;
    signature: Uint8Array;
    authorIkPub: Uint8Array;
  }): Promise<KAuthor>;

  // ─── BLE Char 4 · ECDSA Sign ───────────────────────────────────

  signWithIdentity(request: EcdsaSignRequest): Promise<EcdsaSignResponse>;

  // ─── BLE Char 5 · X3DH DH ECDH Offload ─────────────────────────

  x3dhDhEcdh(request: X3dhDhRequest): Promise<X3dhDhResponse>;

  // ─── BLE Char 7 · Ownership (Phase 3 · 소유자 바인딩) ──────────
  //
  // 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.
  //
  // 이 세 메서드는 **모듈이 이 폰을 인가했는지** 를 다룬다. 나머지 모든 op 는
  // 인가된 기기(S4)에서만 동작하므로, 인가가 안 된 상태에서 할 수 있는 일은
  // 사실상 이것뿐이다.

  /**
   * 마지막 인증에서 모듈이 이 폰을 어떻게 판정했는지.
   *
   * - `0x00` owner    · 정상 · 모든 op 사용 가능
   * - `0x01` unbound  · 모듈이 아직 미등록 → {@link enrollOwner}
   * - `0x02` stranger · 다른 폰에 인가됨 → {@link claimOwnerWithAuthorization}
   * - `null`          · 아직 연결/인증 전
   */
  peerState(): PeerState | null;

  /**
   * 마지막 연결 시도에서 **인가되지 않은 모듈을 만나 건너뛰었는지.**
   *
   * `true` 면 "모듈 없음" 이 아니라 "모듈은 있는데 이 기기가 인가되지 않았다" 다.
   * 화면은 초기화 · 기기 인수를 안내해야 한다.
   */
  unauthorizedModuleSeen(): boolean;

  /**
   * 최초 등록 · 모듈이 미바인딩(peer_state=unbound)일 때만 성공한다.
   *
   * 초기화 코드는 **필수**다 (v2 · 2026-09-09). 코드 없이 등록된 모듈은 폰을 잃었을 때
   * 되살릴 방법이 없다. 코드는 사용자가 등록 화면에서 직접 정한다
   * (`reset-code.ts` 의 `validateResetCode` 규칙 · 영문·숫자 6자 이상 · 대소문자 구분).
   *
   * @param accountHash SHA-256(계정 식별자) · 32B
   * @param resetCode   사용자가 정한 초기화 코드
   */
  enrollOwner(accountHash: Uint8Array, resetCode: string): Promise<void>;

  /**
   * 모듈 초기화 · 사용자가 등록 때 정한 초기화 코드를 제시한다 (`0x73`).
   *
   * ## 기기 인수와의 차이
   *
   * | | 기기 인수 (`claimOwnerWithAuthorization`) | 초기화 (이 메서드) |
   * |---|---|---|
   * | 필요한 것 | **옛 폰의 서명** | **초기화 코드** |
   * | 옛 폰이 없으면 | 불가능 | 가능 |
   * | 모듈의 `K_seal` | **유지** | **회전 (옛 데이터 영구 소실)** |
   * | 쓰는 상황 | 같은 사람의 새 폰 | 폰 분실 · 양도 · 중고 판매 |
   *
   * 인수는 옛 폰이 살아 있어야만 되므로, 폰을 잃으면 초기화가 **유일한 출구**다.
   * 반대로 모듈을 남에게 넘길 때는 반드시 초기화해야 한다 — `K_seal` 이 남아 있으면
   * 새 주인이 옛 데이터를 열 수 있다.
   *
   * S4(주인)와 S5(비인가 기기) 모두에서 동작한다. S5 를 여는 것이 핵심이다 —
   * 폰을 잃은 사용자의 새 폰은 모듈에게 남의 기기로 보이기 때문이다.
   *
   * 실패: `reset_rejected`(코드 불일치 · 재시도 가능) · `reset_locked`(5회 초과 · 자석을
   * 뗐다 붙여야 함). 성공 후 **연결은 유지**되고 `peerState()` 가 `unbound` 가 된다 —
   * 같은 세션에서 {@link enrollOwner} 로 곧바로 재등록할 수 있다.
   *
   * ⚠️ 화면은 이 메서드를 직접 부르지 말고 `module-reset.ts` 의 `resetModuleAndCleanup()`
   * 을 부른다 — 모듈 초기화 뒤 폰 쪽 정리(신뢰 앵커 · 비밀 DB · K_author 캐시 · 코드
   * 사본)가 같이 가야 한다.
   */
  resetModule(resetCode: string): Promise<void>;

  /**
   * 기기 인수 · 옛 폰이 서명한 인가 토큰을 제시한다 (peer_state=stranger 일 때).
   *
   * 서명 대상은 `buildClaimMsg(newDevicePub, moduleIdentityPub)` 이며 옛 폰이
   * 자기 device 키로 서명한다. 전달은 QR 2회 교환 (§8.2).
   *
   * @param previousDeviceSig 64B Ed25519 서명
   */
  claimOwnerWithAuthorization(previousDeviceSig: Uint8Array): Promise<void>;

  /** 모듈의 바인딩 상태 조회. `accountHash` 는 인가된 기기에만 실린다. */
  getOwnerInfo(): Promise<{
    bound: boolean;
    ownerEpoch: number;
    accountHash: Uint8Array | null;
  }>;

  /** 고장 기록 한 쪽 — `afterSeq` 다음 번호부터. 소유자 세션 전용. */
  getFaultLog(afterSeq: number): Promise<ModuleFaultLogPage>;

  /** `upToSeq` 까지 서버에 저장됐다고 알린다. 모듈은 이 뒤에야 지운다. */
  ackFaultLog(upToSeq: number): Promise<void>;

  /**
   * **소유권 조작 모드**로 연결 (사용자가 인수·초기화 화면에서 시작할 때만).
   *
   * 평소 `connect()` 는 남의 모듈(stranger)을 만나면 신뢰 앵커 오염을 막으려
   * 건너뛴다. 그런데 **인수와 초기화는 바로 그 남의 모듈에 붙어야** 하는 흐름이라
   * 그 보호가 경로 자체를 막는다. 그래서 사용자가 명시적으로 시작한 경우에만
   * 여기서 예외를 연다.
   *
   * 초기화가 이 모드를 함께 쓰는 이유: **폰을 잃은 사용자는 새 폰(=stranger)에서
   * 초기화해야 한다.** S5 에서 초기화를 못 하면 폰 분실이 곧 모듈 폐기가 된다.
   */
  connectForOwnershipAction(): Promise<PeerState>;

  /**
   * 인수 요청 조립 (새 폰 · 연결된 상태에서).
   * `ownership-transfer.ts` 의 `encodeClaimRequest` 로 QR 문자열을 만든다.
   */
  buildOwnershipClaimRequest(): Promise<OwnershipClaimRequest>;

  // ---------------------------------------------------------------------------
  // 최초 등록 · 모듈 번호 기반 (§ 8.1a)
  // ---------------------------------------------------------------------------
  //
  // 팝업스토어처럼 여러 사람이 동시에 개봉·등록하면 여러 모듈이 함께 광고하고,
  // 갓 개봉한 모듈은 전부 '주인 없음' 이라 앱이 구분할 근거가 없다.
  //
  // 사용자가 **제품에 각인된 6자 번호**를 입력하면 그 번호를 광고하는 모듈에만
  // 연결한다. 이전에 쓰던 신호 세기(RSSI) 방식은 두 사람의 폰+모듈이 밀착하면
  // 거리 차가 2배뿐이라 RSSI 차이(~6dB)가 노이즈(±5~10dB)에 묻혀 **판별 자체가
  // 불가능**했다. 번호는 거리와 무관하다.
  //
  // 화면 순서 (설정 → "기기 등록" · v2 2026-09-09):
  //   "모듈을 폰에 붙여주세요" + 번호 입력
  //     → connectForEnrollment(번호)        ← 연결 중 표시 · 같은 번호 둘이면 duplicate_serial
  //     → unbound  : 초기화 코드 정하기 → enrollOwner(hash, 코드) → 완료
  //     → stranger : "다른 폰에 등록됨" → 옛 코드 → resetModuleAndCleanup()
  //                  → 새 코드 정하기 → enrollOwner() → 완료   (폰 분실 · 같은 세션)
  //     → owner    : 이미 등록됨

  /**
   * 최초 등록 — **번호가 일치하는 모듈에 연결한다.** (등록은 하지 않는다)
   *
   * ⚠️ **여기서 등록하지 않는다.** 등록은 사용자가 확인한 뒤 화면이
   * {@link SecretModuleClient.enrollOwner} 를 불러서만 일어난다. 일반 `connect()` 도
   * 등록하지 않는다 — 번호 없는 자동 등록 경로는 2026-09-04 에 삭제됐다.
   *
   * @param serialText 사용자가 입력한 모듈 번호 (형식 자유 · 내부에서 정규화)
   * @throws 번호 형식이 틀리면 즉시(`malformed`) · 해당 번호의 모듈을 못 찾으면 스캔 후
   *         (`timeout`) · 같은 번호가 둘 이상이면 `duplicate_serial`
   */
  connectForEnrollment(serialText: string): Promise<PeerState>;

  /**
   * 마지막 등록 스캔에서 **번호가 일치한 모듈 수.**
   *
   * 정상은 1 이다. 2 이상이면 번호가 겹쳤거나(희박) 누군가 번호를 위조해 광고하는
   * 것이므로, 화면은 진행하지 말고 사용자에게 알려야 한다.
   */
  enrollmentCandidateCount(): number;

  /** 마지막으로 관측한 모듈 uptime(ms). liveness 알림을 아직 못 받았으면 null. */
  moduleUptimeMs(): number | null;

  /** 연결한 모듈의 광고 RSSI(dBm). 값을 못 받았으면 null. 진단용. */
  moduleRssi(): number | null;
}
