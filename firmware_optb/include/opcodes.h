/*
 * BINU · Option B · firmware · opcode · 정의.
 *
 * 정본 참조: 팀원버전/docs/BINU_FINAL_ARCHITECTURE.md § 5.
 * BLE Wire Spec: docs/PHASE2_BLE_WIRE_SPEC.md.
 *
 * 레거시 · firmware/include/opcodes.h · BINU3_OPCODE_* · 와 · 네임스페이스 · 분리.
 * Option B · 전용 · 옵코드 · `BINU_OB_OP_*` · prefix.
 */

#ifndef BINU_OB_OPCODES_H
#define BINU_OB_OPCODES_H

#include <stdint.h>

/**
 * 프로토콜 · 버전.
 * VER · 0x01 · Phase 1 · MVP.
 */
#define BINU_OB_PROTO_VERSION 0x01

/**
 * Option B · 옵코드 · 0x10 - 0x7F · 범위.
 *
 * 0x10 · 0x11 · Mutual Auth · session_key · 협상 · (Wire Spec § Char 1).
 * 0x20 · K_seal · Delivery · (Wire Spec § Char 2).
 * 0x30-0x32 · K_author · 로컬 · Ops · (Wire Spec § Char 3).
 *   ⚠️ 원 K_recv/K_self_R + lock_state 계획 → K_author 프로토콜로 통합 대체
 *   (2026-07-25 결정 · 상세: docs/PHASE2_KAUTHOR_PROTOCOL.md).
 *   SET_LOCK · GET_LOCK · 제거 · K_author 배급 게이팅에 자연 흡수.
 *   P2-CD Step 7 (2026-08-03): 방 개념 폐기 · payload 는 room_id 문자열 대신
 *   peer_id_hash(SHA-256, 32B) 고정 길이 · length prefix 제거.
 * 0x36 · Ed25519 · Sign · (Wire Spec § Char 4).
 * 0x37 · X3DH · DhEcdh · (Wire Spec § Char 5).
 * 0x40 · 0x41 · K_author · Delivery · Request/Response · (원거리 세션 왕복).
 * 0x50-0x58 · 비밀 그룹 K_author (P2-E · docs/PHASE2E_GROUP_KAUTHOR.md § 5).
 *   Char 3 위 · session AEAD 봉인 · 동일 · dispatcher · 확장.
 *   Ed25519 identity → X25519 birational · GKEK 배포 · Option 2 (2026-08-03 결정).
 *   0x58 GET_MY_GROUP_KAUTHOR · Alice 자기 K_author raw 32B · 1:1 0x30 정합.
 * 0x60 · Liveness · Ping (Notify only) · (Wire Spec § Char 6).
 * 0x7F · ERROR · 응답 · 공용.
 */
typedef enum {
    /* Char 1 · Mutual Authentication (session_key · 협상) */
    BINU_OB_OP_AUTH_INIT       = 0x10,
    BINU_OB_OP_AUTH_VERIFY     = 0x11,

    /* Char 2 · K_seal Delivery */
    BINU_OB_OP_GET_K_SEAL      = 0x20,

    /* Char 3 · K_author 로컬 Ops (자기 폰 ↔ 자기 모듈)
     * GET_KAUTHOR    · 자기 폰이 자기 K_author 조회 (자기 로컬 저장 재봉인 용).
     * MINT_KAUTHOR   · 방 개설 시 TRNG 로 K_author 생성 · NVS 봉인.
     * DESTROY_KAUTHOR · 방 폭파 시 K_author 삭제 · 자기+상대 모두 사후 복호 불가. */
    BINU_OB_OP_GET_KAUTHOR     = 0x30,
    BINU_OB_OP_MINT_KAUTHOR    = 0x31,
    BINU_OB_OP_DESTROY_KAUTHOR = 0x32,

    /* 0x33 · GET_MODULE_IDENTITY_PUB · 모듈 · Ed25519 · identity_pub · 반환.
     * 서버 · module-identity · 등록 · 파이프라인 · K_author · 원거리 · 릴레이 · 서명
     * 검증 · 용. 인증 · 게이트 · 없음 · public · pub. Response · [VER][OP][STATUS][LEN=32][32B pub]. */
    BINU_OB_OP_GET_MODULE_IDENTITY_PUB = 0x33,

    /* Char 4 · ECDSA Sign · Ed25519 · identity_priv */
    BINU_OB_OP_ECDSA_SIGN      = 0x36,

    /* Char 5 · X3DH DH ECDH Offload */
    BINU_OB_OP_X3DH_DH_ECDH    = 0x37,

    /* Char 3 · K_author Delivery (원거리 · 서버 릴레이 · 3 단계)
     * INIT   · R phone → R module · E_R keypair 생성 · pub+nonce 반환.
     * SERVE  · A phone → A module · 받은 E_R_pub 로 wrap · sig · 반환.
     * ACCEPT · R phone → R module · 받은 응답 처리 · K_author 반환 (BLE Char 1 세션 AEAD).
     * 프로토콜: PHASE2_KAUTHOR_PROTOCOL.md § 3.3. */
    BINU_OB_OP_KAUTHOR_INIT     = 0x40,
    BINU_OB_OP_KAUTHOR_SERVE    = 0x41,
    BINU_OB_OP_KAUTHOR_ACCEPT   = 0x42,

    /* Char 3 · stored room/author key returned via session AEAD; profile 3. */
    BINU_OB_OP_GET_ROOM_AUTHOR = 0x43,
    BINU_OB_OP_MINT_ROOM_AUTHOR     = 0x44,
    BINU_OB_OP_DESTROY_ROOM_AUTHOR  = 0x45,

    /* Char 3 · 비밀 그룹 K_author (P2-E · § 5). group_id_hash · SHA-256(gid), 32B.
     * MINT/DESTROY_GKEK · 방장 그룹 마스터 GKEK · module NVS 만.
     * WRAP/INSTALL_GKEK_FOR_PEER · X25519(Ed25519 birational) ECDH + HKDF + AES-GCM.
     * MINT/DESTROY_GROUP_KAUTHOR · Alice 자기 K_author · per-group.
     * SEAL/UNWRAP_KAUTHOR_UNDER_GKEK · GKEK 로 K_author 봉인/언봉 (서버 저장 blob).
     * HKDF info · WRAP · "P2E_GKEK_WRAP_v1". SEAL · AES-GCM · AAD 없음 · nonce 12B TRNG. */
    BINU_OB_OP_MINT_GKEK                = 0x50,
    BINU_OB_OP_WRAP_GKEK_FOR_PEER       = 0x51,
    BINU_OB_OP_INSTALL_GKEK             = 0x52,
    BINU_OB_OP_DESTROY_GKEK             = 0x53,
    BINU_OB_OP_MINT_GROUP_KAUTHOR       = 0x54,
    BINU_OB_OP_DESTROY_GROUP_KAUTHOR    = 0x55,
    BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK  = 0x56,
    BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK = 0x57,
    /* 0x58 · GET_MY_GROUP_KAUTHOR · Alice 자기 K_author raw 32B 반환.
     * 1:1 GET_KAUTHOR(0x30) 과 정합 · SQLCipher 재봉인 재료 (§ 4.5) 획득 경로.
     * req [gid(32)] · resp [k_author(32)] · session AEAD Char 3 층 봉인. */
    BINU_OB_OP_GET_MY_GROUP_KAUTHOR      = 0x58,

    /* Char 6 · Liveness · Ping (Notify only · 800ms) */
    BINU_OB_OP_LIVENESS_PING   = 0x60,

    /* Char 6 · Detach Imminent (Notify only · SessionAEAD 봉인).
     * Hall 센서 · 자석 뗌 감지 · 즉시 · disconnect 전 · 앱에게 · 발신.
     * BLE supervision timeout(6s) + 앱 debounce · 안 기다림 → K_author 즉시 revocation
     * broadcast · 트리거. session_key 없으면 · skip (평문 fallback 없음).
     * Wire · SessionAEAD wrap · [ver][op=0x61][... AEAD 봉인 뭉치].
     * 앱 · notify 수신 시 · len==5 · 평문 liveness · len>5 · unwrap 시도. */
    BINU_OB_OP_DETACH_IMMINENT = 0x61,

    /**
     * 0x62 · Liveness · Attest (Notify only) · Char 6.
     *
     * 30초마다 · 평문 · ping · 대신 · **서명된** · 생존 증명을 · 보낸다. 상대 폰이
     * "이 모듈이 지금 살아 있다" 를 · 서버를 · 믿지 않고 · 확인하는 · 근거다.
     *
     * Wire · [VER][OP=0x62][STATUS=0][LEN=72][boot_counter(4B LE)][uptime_ms(4B LE)][sig(64B)]
     *   sig = Ed25519(identity_priv, "binu/module-alive/v1" || boot_counter || uptime)
     *
     * 재생 방어 · (boot_counter, uptime) · 쌍은 · 모듈 · 일생 동안 · 엄격히 · 증가
     * 한다 (boot_counter · NVS · 부팅마다 +1 · uptime · 부팅 후 단조). 수신자는 ·
     * 마지막으로 · 본 · 쌍보다 · 큰 · 것만 · 받아들이므로 · 적대적 · 서버가 · 옛
     * 프레임을 · 다시 · 틀어도 · 통과하지 · 못한다. 모듈에 · 시계가 · 없어 · 절대
     * 시각 · 대신 · 이 · 단조 · 쌍을 · 쓴다.
     */
    BINU_OB_OP_LIVENESS_ATTEST = 0x62,

    /* ── Char 7 · Ownership (Phase 3 · docs/PHASE3_MODULE_BINDING_FSM.md § 8) ──
     *
     * 소유자 바인딩 계열. Char 1(비봉인)에 둘 수 없어 전용 Char 를 신설했다 —
     * account_hash · 인가 서명 같은 민감 payload 를 실으므로 session AEAD 봉인이
     * 필수다.
     *
     * 0x70 ENROLL_OWNER   · S3(미바인딩) 전용 · req [account_hash(32) ‖ reset_verifier(32)] · resp []
     *      (32B 구 형식도 받지만 그 모듈은 초기화할 수 없다 — 앱은 항상 64B 를 보낸다)
     *      device_pub 은 0x11 에서 이미 제시·검증되었으므로 다시 보내지 않는다.
     * 0x71 CLAIM_OWNER    · S5(비인가 기기) 전용 · req [mode(1)‖proof(..)] · resp []
     *      v1 은 mode 0x01 (이전 기기 Ed25519 인가 서명) 만. mode 0x02(복구 비밀)는
     *      후속 (§18.1) · 그때 와이어를 바꾸지 않도록 mode 필드를 지금 둔다.
     * 0x72 GET_OWNER_INFO · S3/S4/S5 · req [] · resp [bound(1)‖epoch(4LE)(‖hash(32))]
     *      account_hash 는 S4 에서만 실린다 (비인가 상대에게 계정 정보 미노출).
     * 0x73 RESET_MODULE   · S4/S5 · req [reset_verifier(32)] · resp []
     *      사용자가 등록 때 직접 정한 초기화 코드로부터 앱이 파생한 값
     *      (SHA-256 · 모듈 공개키 포함 · 앱 reset-code.ts). 실패 응답은 두 가지 —
     *      RESET_REJECTED(불일치 · 재시도 가능) · RESET_LOCKED(5회 초과 · 자석 재부착).
     *      **S5 에서도 허용한다** — 폰을 잃은 사용자는 새 폰(=비인가 기기)에서
     *      초기화해야 한다. 여기서 막으면 폰 분실이 곧 모듈 폐기가 된다.
     *      성공 시 owner_epoch++ · K_seal 회전 · 인가 기기/계정/verifier 삭제.
     */
    BINU_OB_OP_ENROLL_OWNER    = 0x70,
    BINU_OB_OP_CLAIM_OWNER     = 0x71,
    BINU_OB_OP_GET_OWNER_INFO  = 0x72,
    BINU_OB_OP_RESET_MODULE    = 0x73,

    /* Char 7 · 현장 고장 기록 (소유자 전용 · session AEAD · fault_log.c).
     *
     * 0x74 GET_FAULT_LOG · req [after_seq(4)] · resp [format(1)‖fw_version(4)‖boot(4)‖
     *      serial(4)‖dropped(2)‖more(1)‖n(1)‖records(n×24)] · n ≤ 5 · after_seq 초과 · 오름차순
     *      record = [seq(4)‖boot(4)‖uptime_ms(4)‖detail(4)‖detail2(4)‖code(1)‖sub(1)‖count(1)‖rsv(1)]
     * 0x75 ACK_FAULT_LOG · req [up_to_seq(4)] · resp [] · 서버 저장 확인 뒤에만 보낸다 */
    BINU_OB_OP_GET_FAULT_LOG   = 0x74,
    BINU_OB_OP_ACK_FAULT_LOG   = 0x75,

    /* Error · 응답 · 공용 */
    BINU_OB_OP_ERROR           = 0x7F
} binu_ob_opcode_t;

/**
 * 0x71 CLAIM_OWNER · proof 모드.
 *
 * v1 은 PREV_DEVICE 만 유효하다. RECOVERY 는 값만 예약하고 처리하지 않는다
 * (MALFORMED 반환) — 후속에서 활성화할 때 와이어 포맷을 바꾸지 않기 위함.
 */
typedef enum {
    BINU_OB_CLAIM_MODE_PREV_DEVICE = 0x01,  /* v1 · Ed25519 서명 64B */
    BINU_OB_CLAIM_MODE_RECOVERY    = 0x02   /* 후속 (§18.1) · 미구현 */
} binu_ob_claim_mode_t;

/**
 * 0x11 AUTH_VERIFY 응답 payload 의 peer_state byte.
 *
 * 앱이 등록/변경/거부 화면을 분기하는 데 쓴다. 미바인딩 여부가 노출되지만,
 * 공격자는 등록을 시도해 보면 어차피 알 수 있으므로 실질 손실이 없다.
 */
typedef enum {
    BINU_OB_PEER_STATE_OWNER    = 0x00,  /* S4 · 인가된 기기 */
    BINU_OB_PEER_STATE_UNBOUND  = 0x01,  /* S3 · 모듈 미바인딩 */
    BINU_OB_PEER_STATE_STRANGER = 0x02   /* S5 · 인가되지 않음 */
} binu_ob_peer_state_t;

/**
 * Wire · Spec · § Error Status Codes.
 * 응답 · STATUS · byte · 값.
 */
typedef enum {
    BINU_OB_STATUS_OK               = 0x00,
    BINU_OB_STATUS_NOT_CONNECTED    = 0x01,
    /* 0x02 · 원 LOCKED · lock_state 제거로 사용 안 함 · 값 예약 · 재사용 금지. */
    BINU_OB_STATUS_UNKNOWN_ROOM     = 0x03,
    BINU_OB_STATUS_MALFORMED        = 0x04,
    BINU_OB_STATUS_NVS_FULL         = 0x05,
    BINU_OB_STATUS_AUTH_FAIL        = 0x06,

    /* ── Phase 3 · 바인딩 계열 (docs/PHASE3_MODULE_BINDING_FSM.md § 11) ──
     *
     * NOT_OWNER 를 AUTH_FAIL 과 구분하는 이유: 앱이 "인증 자체가 실패" 와
     * "인증은 됐지만 내 모듈이 아님" 을 다른 화면으로 안내해야 한다. */
    BINU_OB_STATUS_NOT_BOUND        = 0x07,  /* 인가 필요 명령인데 미바인딩 */
    BINU_OB_STATUS_ALREADY_BOUND    = 0x08,  /* 이미 바인딩된 모듈에 ENROLL */
    BINU_OB_STATUS_NOT_OWNER        = 0x09,  /* 소유자 전용 명령을 비인가 기기가 */
    BINU_OB_STATUS_CLAIM_REJECTED   = 0x0A,  /* 인가 서명 불일치 */
    BINU_OB_STATUS_RESET_REJECTED   = 0x0B,  /* 초기화 코드 불일치 · 재시도 가능 */
    /* LOCKED 를 REJECTED 와 나누는 이유 (2026-09-09 Codex): 시도 제한 카운터는 RAM 이라
     * 자석을 뗐다 붙이면 0 이 되는데, 앱은 모듈이 재부팅됐는지 알 수 없다. 같은
     * status 로 보내면 앱이 "코드가 틀렸다" 와 "자석을 뗐다 붙여라" 를 구분해
     * 안내할 방법이 없다. 카운터가 한계에 닿는 바로 그 시도부터 LOCKED 다. */
    BINU_OB_STATUS_RESET_LOCKED     = 0x0C,  /* 초기화 시도 초과 · 자석 재부착 전까지 거부 */
    /* 0x0D~ · RATE_LIMITED(복구 비밀 mode 0x02) 도입 시 사용 · 후속 (§18.1) · 예약. */

    BINU_OB_STATUS_INTERNAL         = 0xFF
} binu_ob_status_t;

/**
 * Wire · Spec · § Char 5 · X3DH DhEcdh · key_id · 필드.
 */
typedef enum {
    BINU_OB_KEYID_IK  = 0x01,  /* Phase 1 · 지원 */
    BINU_OB_KEYID_SPK = 0x02   /* Phase 1.5-a · 예약 · 지금은 · malformed · 반환 */
} binu_ob_keyid_t;

/**
 * Wire · Spec · § Char 6 · Liveness · status · 필드.
 */
typedef enum {
    BINU_OB_LIVENESS_HEALTHY         = 0x00,
    BINU_OB_LIVENESS_BATTERY_LOW     = 0x01,
    BINU_OB_LIVENESS_TAMPER_DETECTED = 0x02
} binu_ob_liveness_status_t;

/**
 * 공통 · Header · 구조체.
 *
 * 요청 · [VER][OP][LEN_L][LEN_H][payload...]
 * 응답 · [VER][OP][STATUS][LEN][payload...]
 *
 * ⚠️ 요청 · LEN · uint16 LE · 응답 · LEN · uint8 · Wire Spec · 정확 준수.
 */
#pragma pack(push, 1)

typedef struct {
    uint8_t  ver;
    uint8_t  op;
    uint16_t len;   /* little-endian */
} binu_ob_req_header_t;

typedef struct {
    uint8_t ver;
    uint8_t op;
    uint8_t status;
    uint8_t len;
} binu_ob_resp_header_t;

/* Chunking · 다중 · notification · Room Key · 재조립 · Wire Spec § Chunking. */
typedef struct {
    uint8_t seq;
    uint8_t total;
} binu_ob_chunk_header_t;

#pragma pack(pop)

/**
 * 최대 · payload · MTU 247 · header 3 · byte · 잔여 · 244 · byte.
 * 응답 · header · 4B · 잔여 · 243B · Chunk header · 2B · 실 · payload · 241B.
 */
#define BINU_OB_MAX_PAYLOAD      244
#define BINU_OB_MAX_CHUNK_PAYLOAD 241

#endif /* BINU_OB_OPCODES_H */
