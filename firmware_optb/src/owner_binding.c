/*
 * BINU · Option B · 소유자 바인딩 · Char 7 · Ownership dispatcher.
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md § 5 · § 8 · § 10.
 *
 * ## 명령
 *
 *   0x70 ENROLL_OWNER   · S3 전용 · req [account_hash(32) ‖ reset_verifier(32)] · resp []
 *                        (32B 만 보내는 구 형식도 받지만 그 모듈은 초기화할 수 없다)
 *   0x71 CLAIM_OWNER    · S5 전용 · req [mode(1)‖proof(64)]     · resp []
 *   0x72 GET_OWNER_INFO · S3/S4/S5 · req []                     · resp [bound‖epoch(‖hash)]
 *   0x73 RESET_MODULE   · S4/S5 · req [reset_verifier(32)]      · resp []
 *                        실패: RESET_REJECTED(불일치) · RESET_LOCKED(시도 초과)
 *
 * 진입 상태 검사는 이 파일이 하지 않는다 — ble_control_service.c 의 게이트
 * (module_fsm.c)가 dispatcher 호출 **전에** 이미 걸렀다. 여기서는 payload 형식과
 * 암호 검증만 본다. (게이트를 두 곳에 흩뜨리면 표와 코드의 1:1 대응이 깨진다.)
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/device.h>
#include <zephyr/drivers/entropy.h>
#include <psa/crypto.h>
#include <string.h>
#include <errno.h>

#include "owner_binding.h"
#include "opcodes.h"
#include "session_aead.h"
#include "nvs_helpers.h"
#include "module_fsm.h"
#include "fault_log.h"

LOG_MODULE_REGISTER(binu_ob_owner, LOG_LEVEL_INF);

/* mutual_auth.c · 현재 세션에서 0x11 로 검증된 상대 device_pub. */
extern bool binu_ob_auth_current_device_pub(uint8_t out[BINU_OB_DEVICE_PUB_LEN]);

/* ─── 인가 토큰 서명 도메인 ────────────────────────────────────
 *
 * claim_msg = "binu_ob_claim_v1"(16B) ‖ new_device_pub(32) ‖ module_identity_pub(32)
 *
 * module_identity_pub 를 포함시켜 **한 모듈용 인가 토큰을 다른 모듈에 재사용할 수
 * 없게** 한다. 새 기기 공개키를 포함시켜 그 키에만 유효하게 한다.
 */
#define CLAIM_DOMAIN      "binu_ob_claim_v1"
#define CLAIM_DOMAIN_LEN  16
#define CLAIM_MSG_LEN     (CLAIM_DOMAIN_LEN + BINU_OB_DEVICE_PUB_LEN + 32)

/* ─── 바인딩 캐시 ────────────────────────────────────────────── */

static uint8_t s_device_pub[BINU_OB_DEVICE_PUB_LEN];
static bool    s_bound = false;

int binu_ob_binding_load(void)
{
    uint8_t buf[BINU_OB_KEY_LEN] = {0};
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB, buf);
    if (err == 0) {
        memcpy(s_device_pub, buf, BINU_OB_DEVICE_PUB_LEN);
        s_bound = true;
        LOG_INF("binding · loaded · BOUND · pub[0..3]=%02x%02x%02x%02x",
                s_device_pub[0], s_device_pub[1], s_device_pub[2], s_device_pub[3]);
    } else if (err == -ENOENT) {
        memset(s_device_pub, 0, sizeof(s_device_pub));
        s_bound = false;
        LOG_INF("binding · loaded · UNBOUND (슬롯 없음)");
    } else {
        /* A read failure is not proof that no owner exists. Preserve the cached
         * owner and stop startup before BLE can accept registration or key requests. */
        LOG_ERR("binding · NVS 읽기 오류 (%d) · 기존 등록 정보 유지 · 시작 중단", err);
    }
    memset(buf, 0, sizeof(buf));
    return err == -ENOENT ? 0 : err;
}

bool binu_ob_binding_is_bound(void) { return s_bound; }

const uint8_t *binu_ob_binding_device_pub(void)
{
    return s_bound ? s_device_pub : NULL;
}

/** 상수시간 비교 · 공개키라 타이밍이 치명적이진 않지만 크립토 위생상 통일. */
static int ct_memcmp(const uint8_t *a, const uint8_t *b, size_t len)
{
    uint8_t diff = 0;
    for (size_t i = 0; i < len; i++) diff |= a[i] ^ b[i];
    return diff;
}

bool binu_ob_binding_matches(const uint8_t device_pub[BINU_OB_DEVICE_PUB_LEN])
{
    if (!s_bound) return false;
    return ct_memcmp(s_device_pub, device_pub, BINU_OB_DEVICE_PUB_LEN) == 0;
}

/* ─── Ed25519 verify (PSA) ──────────────────────────────────── */

static int ed25519_verify(const uint8_t pub[32], const uint8_t *msg, size_t msg_len,
                           const uint8_t sig[64])
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_VERIFY_MESSAGE);

    mbedtls_svc_key_id_t key_id = MBEDTLS_SVC_KEY_ID_INIT;
    st = psa_import_key(&attr, pub, 32, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("owner · psa_import_key 실패 (%d)", (int)st);
        return -EIO;
    }
    st = psa_verify_message(key_id, PSA_ALG_PURE_EDDSA, msg, msg_len, sig, 64);
    psa_destroy_key(key_id);

    if (st == PSA_ERROR_INVALID_SIGNATURE) return -EACCES;
    if (st != PSA_SUCCESS) {
        LOG_ERR("owner · psa_verify_message 실패 (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/* ─── 응답 빌더 ──────────────────────────────────────────────── */

static int resp_status(uint8_t op, uint8_t status,
                        uint8_t *out, size_t max, size_t *out_len)
{
    if (max < 4) return -EINVAL;
    out[0] = BINU_OB_PROTO_VERSION;
    out[1] = op;
    out[2] = status;
    out[3] = 0;
    *out_len = 4;
    return 0;
}

/* ─── 0x70 · ENROLL_OWNER ───────────────────────────────────── */

static int handle_enroll_owner(const uint8_t *payload, size_t payload_len,
                                uint8_t *out, size_t max, size_t *out_len)
{
    /* payload 는 두 가지 길이를 받는다.
     *
     *   32B · [account_hash]                     · 초기화 코드 없이 등록 (구 형식)
     *   64B · [account_hash ‖ reset_verifier]    · 초기화 코드까지 등록 (권장)
     *
     * 길이로 버전을 구분한다. 32B 로 등록한 모듈은 verifier 슬롯이 비어 0x73 이
     * 거부되므로, **앱은 항상 64B 를 보내야 한다.** 32B 를 남겨 둔 것은 초기화 코드
     * 도입 이전에 등록된 모듈이 남아 있을 수 있어서다. */
    const bool with_verifier = (payload_len == BINU_OB_ACCOUNT_HASH_LEN + BINU_OB_KEY_LEN);
    if (payload_len != BINU_OB_ACCOUNT_HASH_LEN && !with_verifier) {
        LOG_WRN("ENROLL_OWNER · payload_len=%zu (기대 %d 또는 %d)",
                payload_len, BINU_OB_ACCOUNT_HASH_LEN,
                BINU_OB_ACCOUNT_HASH_LEN + BINU_OB_KEY_LEN);
        return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }

    /* 0x11 에서 검증된 상대 device_pub 을 그대로 인가 대상으로 삼는다.
     * 게이트가 S3 를 보장하므로 세션은 확정 상태이고 device_pub 이 존재한다. */
    uint8_t device_pub[BINU_OB_DEVICE_PUB_LEN];
    if (!binu_ob_auth_current_device_pub(device_pub)) {
        LOG_ERR("ENROLL_OWNER · 세션에 device_pub 없음 · 내부 오류");
        return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }

    /* 이중 안전장치 — 게이트가 이미 S3(미바인딩)를 보장하지만, 캐시와 NVS 가
     * 어긋난 경우 덮어쓰기를 막는다. */
    if (s_bound) {
        LOG_WRN("ENROLL_OWNER · 이미 바인딩됨 (게이트와 캐시 불일치)");
        memset(device_pub, 0, sizeof(device_pub));
        return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_ALREADY_BOUND,
                            out, max, out_len);
    }

    /* 쓰기 순서: account_hash 먼저 · device_pub 마지막.
     * device_pub 슬롯의 존재가 곧 바인딩 상태이므로 이것을 마지막에 써야
     * 중간 전원 차단 시 "바인딩됐는데 계정 해시가 없는" 상태가 생기지 않는다. */
    int err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH, payload);
    if (err) {
        LOG_ERR("ENROLL_OWNER · account_hash 기록 실패 (%d)", err);
        memset(device_pub, 0, sizeof(device_pub));
        return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }
    if (with_verifier) {
        err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_RESET_VERIFIER,
                                    payload + BINU_OB_ACCOUNT_HASH_LEN);
        if (err) {
            LOG_ERR("ENROLL_OWNER · reset_verifier 기록 실패 (%d)", err);
            memset(device_pub, 0, sizeof(device_pub));
            return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_NVS_FULL,
                                out, max, out_len);
        }
    } else {
        /* 고아 verifier 정리 — 초기화가 5~6 단계 사이에서 끊겼거나(§handle_reset_module),
         * 구형 32B 앱으로 재등록하는 경우다. 이전 주인의 verifier 가 남으면 **이전
         * 주인이 자기 코드로 새 주인의 모듈을 초기화(파괴)할 수 있다.** 실패는
         * 무시한다 — 없어서 -ENOENT 인 것이 보통이다. */
        (void)binu_ob_nvs_zeroize_key(BINU_OB_NVS_KEY_RESET_VERIFIER);
    }
    err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB, device_pub);
    if (err) {
        LOG_ERR("ENROLL_OWNER · device_pub 기록 실패 (%d) · UNBOUND 유지", err);
        memset(device_pub, 0, sizeof(device_pub));
        return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }

    memcpy(s_device_pub, device_pub, BINU_OB_DEVICE_PUB_LEN);
    s_bound = true;
    memset(device_pub, 0, sizeof(device_pub));

    binu_ob_fsm_set_binding(BINU_OB_B_BOUND);
    binu_ob_fsm_promote_to_owner();   /* S3 → S4 */

    LOG_INF("ENROLL_OWNER · 등록 완료 · pub[0..3]=%02x%02x%02x%02x · 초기화코드=%s",
            s_device_pub[0], s_device_pub[1], s_device_pub[2], s_device_pub[3],
            with_verifier ? "등록됨" : "없음(초기화 불가)");
    return resp_status(BINU_OB_OP_ENROLL_OWNER, BINU_OB_STATUS_OK, out, max, out_len);
}

/* ─── 0x71 · CLAIM_OWNER ────────────────────────────────────── */

static int handle_claim_owner(const uint8_t *payload, size_t payload_len,
                               uint8_t *out, size_t max, size_t *out_len)
{
    if (payload_len < 1) {
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }
    const uint8_t mode = payload[0];

    if (mode == BINU_OB_CLAIM_MODE_RECOVERY) {
        /* 후속 (§18.1) · v1 미구현. 와이어 포맷만 예약되어 있다. */
        LOG_WRN("CLAIM_OWNER · mode 0x02 (복구 비밀) 은 v1 미지원");
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }
    if (mode != BINU_OB_CLAIM_MODE_PREV_DEVICE) {
        LOG_WRN("CLAIM_OWNER · 알 수 없는 mode 0x%02x", mode);
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }
    if (payload_len != 1 + 64) {
        LOG_WRN("CLAIM_OWNER · mode 0x01 · payload_len=%zu (기대 65)", payload_len);
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }
    const uint8_t *sig = payload + 1;

    /* 게이트가 S5(바인딩됨 + 비인가 기기)를 보장한다. */
    if (!s_bound) {
        LOG_ERR("CLAIM_OWNER · 미바인딩 (게이트와 캐시 불일치)");
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_NOT_BOUND, out, max, out_len);
    }

    uint8_t new_pub[BINU_OB_DEVICE_PUB_LEN];
    if (!binu_ob_auth_current_device_pub(new_pub)) {
        LOG_ERR("CLAIM_OWNER · 세션에 device_pub 없음 · 내부 오류");
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }

    uint8_t module_pub[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PUB, module_pub);
    if (err) {
        LOG_ERR("CLAIM_OWNER · identity_pub 읽기 실패 (%d)", err);
        memset(new_pub, 0, sizeof(new_pub));
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }

    /* claim_msg = 도메인 ‖ new_device_pub ‖ module_identity_pub */
    uint8_t msg[CLAIM_MSG_LEN];
    memcpy(msg, CLAIM_DOMAIN, CLAIM_DOMAIN_LEN);
    memcpy(msg + CLAIM_DOMAIN_LEN, new_pub, BINU_OB_DEVICE_PUB_LEN);
    memcpy(msg + CLAIM_DOMAIN_LEN + BINU_OB_DEVICE_PUB_LEN, module_pub, 32);
    memset(module_pub, 0, sizeof(module_pub));

    /* 이전 인가 기기의 공개키로 검증한다. 이것이 "옛 폰이 새 폰을 인가했다" 의 증명. */
    err = ed25519_verify(s_device_pub, msg, sizeof(msg), sig);
    memset(msg, 0, sizeof(msg));
    if (err == -EACCES) {
        LOG_WRN("CLAIM_OWNER · 인가 서명 검증 실패");
        memset(new_pub, 0, sizeof(new_pub));
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_CLAIM_REJECTED,
                            out, max, out_len);
    }
    if (err) {
        memset(new_pub, 0, sizeof(new_pub));
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }

    /* 검증 통과 · 인가 기기 교체. account_hash 와 K_seal 은 건드리지 않는다 —
     * 같은 소유자의 기기 변경이므로 K_seal 연속성을 유지해야 한다. */
    err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB, new_pub);
    if (err) {
        LOG_ERR("CLAIM_OWNER · device_pub 기록 실패 (%d) · 기존 소유자 유지", err);
        memset(new_pub, 0, sizeof(new_pub));
        return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }

    memcpy(s_device_pub, new_pub, BINU_OB_DEVICE_PUB_LEN);
    s_bound = true;
    memset(new_pub, 0, sizeof(new_pub));

    binu_ob_fsm_promote_to_owner();   /* S5 → S4 */

    LOG_INF("CLAIM_OWNER · 인가 기기 교체 완료 · pub[0..3]=%02x%02x%02x%02x",
            s_device_pub[0], s_device_pub[1], s_device_pub[2], s_device_pub[3]);
    return resp_status(BINU_OB_OP_CLAIM_OWNER, BINU_OB_STATUS_OK, out, max, out_len);
}

/* ─── owner_epoch · 4B LE ────────────────────────────────────
 *
 * NVS 슬롯은 32B 고정이라 앞 4B 만 쓰고 나머지는 0 으로 채운다. 슬롯이 없으면 0.
 */

static uint32_t read_owner_epoch(void)
{
    uint8_t buf[BINU_OB_KEY_LEN];
    if (binu_ob_nvs_read_key(BINU_OB_NVS_KEY_OWNER_EPOCH, buf) != 0) return 0;
    return (uint32_t)buf[0] | ((uint32_t)buf[1] << 8) |
           ((uint32_t)buf[2] << 16) | ((uint32_t)buf[3] << 24);
}

static int write_owner_epoch(uint32_t v)
{
    uint8_t buf[BINU_OB_KEY_LEN];
    memset(buf, 0, sizeof(buf));
    buf[0] = (uint8_t)(v & 0xFF);
    buf[1] = (uint8_t)((v >> 8) & 0xFF);
    buf[2] = (uint8_t)((v >> 16) & 0xFF);
    buf[3] = (uint8_t)((v >> 24) & 0xFF);
    return binu_ob_nvs_write_key(BINU_OB_NVS_KEY_OWNER_EPOCH, buf);
}

/* ─── 0x73 · RESET_MODULE ───────────────────────────────────── */

/**
 * 초기화 코드 오입력 횟수 (RAM · 부팅 시 0).
 *
 * NVS 카운터를 쓰지 않는 이유: 초기화는 성공해도 **데이터를 파괴할 뿐 열지 못한다.**
 * 공격자가 코드를 맞혀 얻는 것은 DoS 이고, 그러려면 이미 모듈을 손에 넣어야 하는데
 * 그 상황에서는 그냥 부수는 편이 빠르다. 즉 방어 가치가 낮은 반면 NVS 카운터는
 * 매 시도마다 플래시를 마모시킨다.
 *
 * 그래도 실수로 반복 입력하는 것을 끊기 위해 RAM 카운터는 둔다. 자석을 뗐다 붙이면
 * 초기화되지만, 그 동작 자체가 사용자에게 "잠깐 멈춰라" 를 강제하는 효과가 있다.
 */
#define RESET_MAX_ATTEMPTS 5
static uint8_t s_reset_fail_count = 0;

/** TRNG · K_seal 회전용. module_identity.c 의 것과 같은 Entropy 드라이버. */
static int reset_trng_bytes(uint8_t *out, size_t len)
{
    const struct device *entropy = DEVICE_DT_GET(DT_CHOSEN(zephyr_entropy));
    if (!device_is_ready(entropy)) {
        LOG_ERR("RESET · Entropy driver not ready");
        return -ENODEV;
    }
    return entropy_get_entropy(entropy, out, len);
}

static int handle_reset_module(const uint8_t *payload, size_t payload_len,
                                uint8_t *out, size_t max, size_t *out_len)
{
    if (payload_len != BINU_OB_KEY_LEN) {
        LOG_WRN("RESET_MODULE · payload_len=%zu (기대 %d)", payload_len, BINU_OB_KEY_LEN);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_MALFORMED, out, max, out_len);
    }

    /* 게이트가 S4/S5 를 보장한다 = 바인딩된 모듈. */
    if (!s_bound) {
        LOG_WRN("RESET_MODULE · 미바인딩 (게이트와 캐시 불일치)");
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_NOT_BOUND, out, max, out_len);
    }

    if (s_reset_fail_count >= RESET_MAX_ATTEMPTS) {
        /* 코드를 대조하지도 않는다 — 맞는 코드라도 재부팅 전에는 거부. 앱이 이
         * 상태를 REJECTED 와 구분해야 "자석을 뗐다 붙여라" 를 안내할 수 있다. */
        LOG_WRN("RESET_MODULE · 시도 초과 (%u) · 자석을 뗐다 붙여야 재시도 가능",
                s_reset_fail_count);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_RESET_LOCKED,
                            out, max, out_len);
    }

    uint8_t stored[BINU_OB_KEY_LEN];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_RESET_VERIFIER, stored);
    if (err == -ENOENT) {
        /* 초기화 코드 없이 등록된 모듈 (구 32B ENROLL). 초기화 경로가 없다. */
        LOG_WRN("RESET_MODULE · verifier 슬롯 없음 · 이 모듈은 초기화할 수 없다");
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_NOT_BOUND, out, max, out_len);
    }
    if (err) {
        LOG_ERR("RESET_MODULE · verifier 읽기 실패 (%d)", err);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }

    const int match = ct_memcmp(stored, payload, BINU_OB_KEY_LEN);
    memset(stored, 0, sizeof(stored));
    if (match != 0) {
        s_reset_fail_count++;
        /* 한계에 닿은 바로 그 시도부터 LOCKED 로 답한다 — 사용자가 여섯 번째를 헛되이
         * 시도한 뒤에야 잠긴 것을 아는 것보다, 지금 "자석을 뗐다 붙여라" 가 낫다. */
        const bool locked = (s_reset_fail_count >= RESET_MAX_ATTEMPTS);
        LOG_WRN("RESET_MODULE · 코드 불일치 (%u/%u)%s", s_reset_fail_count, RESET_MAX_ATTEMPTS,
                locked ? " · 잠김 · 자석 재부착 필요" : "");
        return resp_status(BINU_OB_OP_RESET_MODULE,
                           locked ? BINU_OB_STATUS_RESET_LOCKED
                                  : BINU_OB_STATUS_RESET_REJECTED,
                           out, max, out_len);
    }

    /* ── 여기서부터 실제 초기화 ──────────────────────────────
     *
     * 자석을 떼면 그 자리에서 꺼지는 제품이라 **어느 지점에서 끊겨도 안전한 순서**
     * 여야 한다. 두 가지를 동시에 지켜야 한다:
     *
     *   (가) "미바인딩 + 옛 키" 조합 금지 — 아무나 붙어 옛 데이터 키를 가져간다
     *   (나) "바인딩됨 + verifier 없음" 조합 금지 — 초기화 재시도가 영영 막힌다
     *        (2026-08-25 Codex 리뷰 ② · 이전 구현은 verifier 를 먼저 지워 이 함정을 만들었다)
     *
     * 그래서: 키 파괴(1·2)가 먼저, 언바인딩(5)이 그다음, **verifier 삭제(6)가 맨 마지막**.
     * 1~5 사이 어디서 끊겨도 "바인딩됨 + verifier 있음" 이라 같은 코드로 재시도가 되고,
     * 5~6 사이에서 끊기면 "미바인딩 + verifier 잔존" 인데 이는 다음 ENROLL 이 덮어쓴다
     * (handle_enroll_owner 의 고아 verifier 정리 참조).
     */

    /* 1. K_seal 회전 — 옛 데이터 열쇠부터 무효화한다. */
    uint8_t new_k_seal[BINU_OB_KEY_LEN];
    err = reset_trng_bytes(new_k_seal, sizeof(new_k_seal));
    if (err) {
        LOG_ERR("RESET_MODULE · TRNG 실패 (%d) · 초기화 중단", err);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_INTERNAL, out, max, out_len);
    }
    err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_K_SEAL, new_k_seal);
    memset(new_k_seal, 0, sizeof(new_k_seal));
    if (err) {
        LOG_ERR("RESET_MODULE · K_seal 회전 실패 (%d) · 초기화 중단", err);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }

    /* 2. 대화 키 전체 삭제 — K_author · GKEK 는 회전이 없어 지워야만 한다.
     * 지우지 않으면 재등록한 새 주인이 S4 권한으로 이전 주인의 대화 키를 그대로
     * 꺼낼 수 있다 (2026-08-25 Codex 리뷰 ③). 실패하면 **여기서 중단** — 아직
     * 바인딩된 상태라 같은 코드로 재시도할 수 있고, 키가 남은 채 미바인딩이 되는
     * 것보다 훨씬 낫다. */
    err = binu_ob_nvs_wipe_conversation_keys();
    if (err) {
        LOG_ERR("RESET_MODULE · 대화 키 삭제 실패 (%d) · 초기화 중단 · 재시도 가능", err);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }

    /* 3. epoch 증가. 실패해도 계속한다 — epoch 은 표시용이다. */
    if (write_owner_epoch(read_owner_epoch() + 1) != 0) {
        LOG_WRN("RESET_MODULE · owner_epoch 증가 실패 · 계속 진행");
    }

    /* 4. 계정 이름표 삭제 (실패 무시 — 이름표일 뿐이다). */
    (void)binu_ob_nvs_zeroize_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH);

    /* 5. 언바인딩 — 이 슬롯의 부재가 곧 UNBOUND 다. 실패하면 바인딩 유지 + verifier
     * 유지 상태라 재시도가 된다. */
    err = binu_ob_nvs_zeroize_key(BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB);
    if (err) {
        LOG_ERR("RESET_MODULE · device_pub 삭제 실패 (%d) · 바인딩 유지 · 재시도 가능", err);
        return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_NVS_FULL, out, max, out_len);
    }

    /* 6. verifier 삭제 — **반드시 맨 마지막.** 언바인딩 전에 지우면 (나) 함정에
     * 빠진다. 실패해도 무시한다 — 미바인딩 상태의 고아 verifier 는 게이트가 0x73 을
     * NOT_BOUND 로 거부하므로 무해하고, 다음 ENROLL 이 덮어쓴다. */
    (void)binu_ob_nvs_zeroize_key(BINU_OB_NVS_KEY_RESET_VERIFIER);

    memset(s_device_pub, 0, sizeof(s_device_pub));
    s_bound = false;
    s_reset_fail_count = 0;

    binu_ob_fsm_set_binding(BINU_OB_B_UNBOUND);
    binu_ob_fsm_demote_to_unbound();   /* S4/S5 → S3 */

    LOG_INF("RESET_MODULE · 초기화 완료 · K_seal 회전 · epoch=%u · UNBOUND",
            read_owner_epoch());
    return resp_status(BINU_OB_OP_RESET_MODULE, BINU_OB_STATUS_OK, out, max, out_len);
}

/* ─── 0x72 · GET_OWNER_INFO ─────────────────────────────────── */

static int handle_get_owner_info(size_t payload_len,
                                  uint8_t *out, size_t max, size_t *out_len)
{
    if (payload_len != 0) {
        return resp_status(BINU_OB_OP_GET_OWNER_INFO, BINU_OB_STATUS_MALFORMED,
                            out, max, out_len);
    }

    const bool owner_session = (binu_ob_fsm_session() == BINU_OB_S_READY_OWNER);
    const uint32_t epoch = read_owner_epoch();

    size_t body = 1 + 4;
    if (owner_session) body += BINU_OB_ACCOUNT_HASH_LEN;
    if (max < 4 + body) return -EINVAL;

    out[0] = BINU_OB_PROTO_VERSION;
    out[1] = BINU_OB_OP_GET_OWNER_INFO;
    out[2] = BINU_OB_STATUS_OK;
    out[3] = (uint8_t)body;
    out[4] = s_bound ? 1 : 0;
    out[5] = (uint8_t)(epoch & 0xFF);
    out[6] = (uint8_t)((epoch >> 8) & 0xFF);
    out[7] = (uint8_t)((epoch >> 16) & 0xFF);
    out[8] = (uint8_t)((epoch >> 24) & 0xFF);

    if (owner_session) {
        /* 인가된 기기에만 계정 해시를 준다. S3/S5 에서는 생략 — 비인가 상대에게
         * 계정 정보를 노출하지 않는다. */
        uint8_t hash[BINU_OB_KEY_LEN];
        int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH, hash);
        if (err) {
            LOG_WRN("GET_OWNER_INFO · account_hash 읽기 실패 (%d) · 0 채움", err);
            memset(out + 9, 0, BINU_OB_ACCOUNT_HASH_LEN);
        } else {
            memcpy(out + 9, hash, BINU_OB_ACCOUNT_HASH_LEN);
        }
        memset(hash, 0, sizeof(hash));
    }

    *out_len = 4 + body;
    return 0;
}

/* ─── dispatcher ─────────────────────────────────────────────── */

static int dispatch_ownership(struct bt_conn *conn,
                                const uint8_t *payload, size_t len,
                                uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    ARG_UNUSED(conn);

    if (len < 4) {
        LOG_WRN("OWNERSHIP · 프레임 too short (%zu)", len);
        return -EINVAL;
    }
    const uint8_t  ver = payload[0];
    const uint8_t  op  = payload[1];
    const uint16_t pl  = (uint16_t)payload[2] | ((uint16_t)payload[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("OWNERSHIP · 버전 불일치 %u", ver);
        return -EINVAL;
    }
    if ((size_t)pl + 4 > len) {
        LOG_WRN("OWNERSHIP · 선언 길이 %u > 실제 잔여 %zu", pl, len - 4);
        return -EINVAL;
    }
    const uint8_t *body = payload + 4;

    switch (op) {
    case BINU_OB_OP_ENROLL_OWNER:
        return handle_enroll_owner(body, pl, resp_out, resp_max, resp_len);
    case BINU_OB_OP_CLAIM_OWNER:
        return handle_claim_owner(body, pl, resp_out, resp_max, resp_len);
    case BINU_OB_OP_GET_OWNER_INFO:
        return handle_get_owner_info(pl, resp_out, resp_max, resp_len);
    case BINU_OB_OP_RESET_MODULE:
        return handle_reset_module(body, pl, resp_out, resp_max, resp_len);
    case BINU_OB_OP_GET_FAULT_LOG:
        return binu_ob_fault_log_handle_get(body, pl, resp_out, resp_max, resp_len);
    case BINU_OB_OP_ACK_FAULT_LOG:
        return binu_ob_fault_log_handle_ack(body, pl, resp_out, resp_max, resp_len);
    default:
        LOG_WRN("OWNERSHIP · 예상 밖 op 0x%02x", op);
        return -EINVAL;
    }
}

/* Serialize ownership changes/reset with asynchronous room-key reads and writes. */
int binu_ob_dispatch_ownership(struct bt_conn *conn,
                               const uint8_t *payload, size_t len,
                               uint8_t *out, size_t max, size_t *out_len)
{
    binu_ob_session_lock();
    uint8_t status = BINU_OB_STATUS_AUTH_FAIL;
    int err;
    if (len < 4) {
        err = -EINVAL;
    } else if (!binu_ob_gate_allows(payload[1], &status) ||
               !binu_ob_session_is_active()) {
        err = resp_status(payload[1], status, out, max, out_len);
    } else {
        /* 소유권을 바꾸지 않는 명령은 진행 중인 방 키 작업을 무효로 만들 이유가 없다. */
        if (payload[1] != BINU_OB_OP_GET_OWNER_INFO &&
            payload[1] != BINU_OB_OP_GET_FAULT_LOG &&
            payload[1] != BINU_OB_OP_ACK_FAULT_LOG) {
            binu_ob_session_invalidate_pending();
        }
        err = dispatch_ownership(conn, payload, len, out, max, out_len);
    }
    binu_ob_session_unlock();
    return err;
}
