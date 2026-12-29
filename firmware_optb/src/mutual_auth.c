/*
 * BINU · Option B · Char 1 · Mutual Authentication · session_key · 협상.
 *
 * ────────── Wire · Spec (Phase 3 개정 · docs/PHASE3_MODULE_BINDING_FSM.md § 9) ──────────
 *
 *   App → Module: OP=0x10 Init   payload = [E_A_pub(32)]
 *   Module → App: OP=0x10 Init   status=0x00 payload = [
 *                    E_M_pub(32)              // module 임시 X25519 pub
 *                    || pairing_fingerprint(16)
 *                    || module_identity_pub(32)  // Ed25519 · public
 *                    || sig(64)                   // Ed25519(identity_priv, E_M_pub || sha256(E_A_pub))
 *                 ]  (총 144B)
 *   App → Module: OP=0x11 Verify payload = [E_A_pub(32) || device_pub(32) || app_sig(64)]  (128B)
 *   Module → App: OP=0x11 Verify status=0x00 payload = [peer_state(1)]
 *
 * session_key · = · HKDF-SHA256(
 *   ecdh(app_ephem_priv, module_ephem_pub),
 *   salt = 0*32,
 *   info = "binu_ob_session_v1",
 *   32
 * )
 *
 * ────────── Phase 3 에서 무엇이 바뀌었나 ──────────
 *
 * 이전 0x11 은 E_A_pub 를 echo 하는 것이 전부였다. 즉 **앱은 아무것도 증명하지
 * 않았고**, 모듈은 연결한 상대가 누구인지 전혀 몰랐다. 파일 이름과 문서는
 * "Mutual" 이라 불렀지만 실제로는 모듈의 일방 인증 + 익명 ECDH 였다 (취약점 V3).
 *
 * 이제 앱도 자기 device 키로 서명한다:
 *
 *   app_sig_msg = "binu_ob_app_auth_v1"(19B)
 *               || E_A_pub(32)              // 이 세션
 *               || E_M_pub(32)              // 모듈이 방금 만든 값 = 논스 역할
 *               || module_identity_pub(32)  // 이 모듈에 한정 (relay 차단)
 *
 * E_M_pub 가 매 Init 마다 새로 생성되므로 별도 논스가 필요 없다.
 *
 * ────────── 검증과 판정을 분리하는 이유 ──────────
 *
 * app_sig 검증은 "제시한 device_pub 의 개인키를 갖고 있다" 만 증명한다.
 * "그게 인가된 기기인가" 는 그 다음 바인딩 비교가 판정한다. 두 단계를 분리해야
 * **미바인딩 모듈의 최초 등록**이 가능하다 (등록 전에는 비교할 대상이 없다).
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/conn.h>
#include <psa/crypto.h>
#include <string.h>

#include "opcodes.h"
#include "nvs_helpers.h"
#include "session_aead.h"
#include "module_fsm.h"
#include "owner_binding.h"
#include "ble_control_service.h"

LOG_MODULE_REGISTER(binu_ob_mutual_auth, LOG_LEVEL_INF);

/* HKDF · info 스트링. 2026-07-26 · 실 Mutual Auth · 실장에서 · "_v1" 접미 확정. */
#define HKDF_INFO_SESSION      "binu_ob_session_v1"
#define HKDF_INFO_SESSION_LEN  18

/* 앱 인증 서명 도메인 (Phase 3 · § 9.2). */
#define APP_AUTH_DOMAIN       "binu_ob_app_auth_v1"
#define APP_AUTH_DOMAIN_LEN   19
/* domain(19) || E_A_pub(32) || E_M_pub(32) || module_identity_pub(32) */
#define APP_AUTH_MSG_LEN      (APP_AUTH_DOMAIN_LEN + 32 + 32 + 32)

/* 0x11 요청 payload · E_A_pub(32) || device_pub(32) || app_sig(64). */
#define AUTH_VERIFY_PAYLOAD_LEN 128

/* Init · 이후 · Verify · 이전 · 임시 · 상태.
 * pending_session_key · Init 시 · 파생 · Verify · 시 · session_aead · 로 · 이관.
 * pending_e_a_pub     · Init 시 · 저장 · Verify · payload · 로 · 온 · 값과 · 대조.
 * pending_e_m_pub     · Init 시 · 저장 · app_sig 검증 대상 조립에 필요. */
static uint8_t pending_session_key[32];
static uint8_t pending_e_a_pub[32];
static uint8_t pending_e_m_pub[32];
static bool    pending_valid = false;

/* 세션 동안 유지되는 · 검증된 상대 device_pub.
 * owner_binding.c 가 ENROLL/CLAIM 에서 "지금 말하는 상대가 누구인지" 알기 위해 읽는다.
 * 0x11 성공 시 채워지고 · 연결 해제/재협상 시 지워진다. */
static uint8_t session_device_pub[32];
static bool    session_device_pub_valid = false;

/**
 * 현재 세션에서 0x11 로 검증된 상대 device_pub. owner_binding.c 에서 extern 사용.
 * (이 저장소 관례대로 헤더 없이 사용처에서 extern 선언.)
 */
bool binu_ob_auth_current_device_pub(uint8_t out[32])
{
    if (!session_device_pub_valid) return false;
    memcpy(out, session_device_pub, 32);
    return true;
}

/** 연결 해제 시 호출 · ble_control_service.c. */
void binu_ob_auth_session_reset(void)
{
    memset(session_device_pub, 0, sizeof(session_device_pub));
    session_device_pub_valid = false;
    memset(pending_session_key, 0, sizeof(pending_session_key));
    memset(pending_e_a_pub, 0, sizeof(pending_e_a_pub));
    memset(pending_e_m_pub, 0, sizeof(pending_e_m_pub));
    pending_valid = false;
}

/**
 * X25519 · keypair · 임시 · 생성.
 */
static int generate_ephem_x25519(uint8_t priv_out[32], uint8_t pub_out[32])
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE | PSA_KEY_USAGE_EXPORT);

    mbedtls_svc_key_id_t key_id;
    st = psa_generate_key(&attr, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("mutual_auth · generate_key · failed · (%d)", (int)st);
        return -EIO;
    }

    size_t out_len = 0;
    st = psa_export_key(key_id, priv_out, 32, &out_len);
    if (st != PSA_SUCCESS || out_len != 32) {
        psa_destroy_key(key_id);
        return -EIO;
    }
    st = psa_export_public_key(key_id, pub_out, 32, &out_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || out_len != 32) return -EIO;
    return 0;
}

/**
 * X25519 · ECDH · shared secret · 계산.
 */
static int x25519_ecdh(const uint8_t priv[32], const uint8_t peer_pub[32],
                        uint8_t out[32])
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, priv, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t out_len = 0;
    st = psa_raw_key_agreement(PSA_ALG_ECDH, key_id, peer_pub, 32,
                                out, 32, &out_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || out_len != 32) return -EIO;
    return 0;
}

/**
 * HKDF-SHA256 · 파생 · 32B.
 */
static int hkdf_sha256(const uint8_t *ikm, size_t ikm_len,
                        const uint8_t *salt, size_t salt_len,
                        const uint8_t *info, size_t info_len,
                        uint8_t *out, size_t out_len)
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_DERIVE);
    psa_set_key_algorithm(&attr, PSA_ALG_HKDF(PSA_ALG_SHA_256));
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);

    mbedtls_svc_key_id_t ikm_key;
    psa_status_t st = psa_import_key(&attr, ikm, ikm_len, &ikm_key);
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_derivation_operation_t op = PSA_KEY_DERIVATION_OPERATION_INIT;
    st = psa_key_derivation_setup(&op, PSA_ALG_HKDF(PSA_ALG_SHA_256));
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_bytes(&op, PSA_KEY_DERIVATION_INPUT_SALT,
                                         salt, salt_len);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_key(&op, PSA_KEY_DERIVATION_INPUT_SECRET, ikm_key);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_bytes(&op, PSA_KEY_DERIVATION_INPUT_INFO,
                                         info, info_len);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_output_bytes(&op, out, out_len);

cleanup:
    psa_key_derivation_abort(&op);
    psa_destroy_key(ikm_key);
    return (st == PSA_SUCCESS) ? 0 : -EIO;
}

/**
 * SHA-256 · 32B · 컴퓨트 (PSA).
 */
static int sha256_hash(const uint8_t *msg, size_t msg_len, uint8_t out[32])
{
    size_t hash_len = 0;
    psa_status_t st = psa_hash_compute(PSA_ALG_SHA_256, msg, msg_len,
                                        out, 32, &hash_len);
    if (st != PSA_SUCCESS || hash_len != 32) {
        LOG_ERR("mutual_auth · sha256 · failed · st=%d len=%zu", (int)st, hash_len);
        return -EIO;
    }
    return 0;
}

/**
 * Ed25519 · sign · identity_priv · (NVS 에서 로드) · 로 · 서명.
 * ecdsa_sign.c · 의 · PSA · 패턴 · 재사용.
 *
 * 원래 · static · 이었는데 · liveness attest (Char 6 · op 0x62) · 도 · 같은 · 키로
 * · 서명해야 · 해서 · 공개한다. 크립토 · 코드를 · 복사하면 · 한쪽만 · 고쳐지는 ·
 * 사본이 · 생긴다 — 서명 · 경로는 · 하나여야 · 한다.
 * (이 · 저장소 · 관례대로 · 헤더 · 없이 · 사용처에서 · extern · 선언.)
 */
int binu_ob_identity_sign(const uint8_t *msg, size_t msg_len,
                          uint8_t sig_out[64])
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) return -EIO;

    uint8_t identity_priv[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, identity_priv);
    if (err) {
        LOG_ERR("mutual_auth · sign · NVS read identity_priv failed (%d)", err);
        return -EIO;
    }

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);

    mbedtls_svc_key_id_t key_id = MBEDTLS_SVC_KEY_ID_INIT;
    st = psa_import_key(&attr, identity_priv, 32, &key_id);
    memset(identity_priv, 0, sizeof(identity_priv));
    if (st != PSA_SUCCESS) {
        LOG_ERR("mutual_auth · sign · psa_import_key failed (%d)", (int)st);
        return -EIO;
    }

    size_t sig_len = 0;
    st = psa_sign_message(key_id, PSA_ALG_PURE_EDDSA,
                           msg, msg_len,
                           sig_out, 64, &sig_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || sig_len != 64) {
        LOG_ERR("mutual_auth · sign · psa_sign_message failed st=%d len=%zu",
                (int)st, sig_len);
        memset(sig_out, 0, 64);
        return -EIO;
    }
    return 0;
}

/**
 * Constant-time · 메모리 · 비교 · timing side-channel · 방어.
 */
static int ct_memcmp(const uint8_t *a, const uint8_t *b, size_t len)
{
    uint8_t diff = 0;
    for (size_t i = 0; i < len; i++) diff |= a[i] ^ b[i];
    return diff;
}

/**
 * OP=0x10 · Init · 핸들러.
 *
 * 요청 · payload · [E_A_pub(32)]
 * 응답 · payload · [E_M_pub(32) || pairing_fingerprint(16) || module_identity_pub(32) || sig(64)]
 *                  (총 144B)
 * sig = Ed25519(module_identity_priv, E_M_pub || sha256(E_A_pub))
 */
static int handle_auth_init(const uint8_t *payload, size_t payload_len,
                              uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (payload_len != 32) {
        LOG_WRN("AUTH_INIT · unexpected payload len · %zu", payload_len);
        goto malformed;
    }

    /* 이전 세션 · pending · 상태 · 폐기 · 새 · 협상 · 시작.
     * 재협상이므로 이전에 확정된 device_pub 도 함께 버린다 — 안 그러면 새 상대가
     * 앞선 상대의 인가 상태를 물려받는다. */
    binu_ob_session_deactivate();
    binu_ob_auth_session_reset();

    /* 1. 모듈 · 임시 · X25519 · keypair · 생성. */
    uint8_t priv[32], pub[32];
    int err = generate_ephem_x25519(priv, pub);
    if (err) goto internal;

    /* 2. ECDH · shared secret. */
    uint8_t shared[32];
    err = x25519_ecdh(priv, payload, shared);
    memset(priv, 0, sizeof(priv));  /* priv · 즉시 · zeroize. */
    if (err) {
        memset(shared, 0, sizeof(shared));
        goto internal;
    }

    /* 3. HKDF · session_key · 파생. */
    static const uint8_t zero_salt[32] = {0};
    err = hkdf_sha256(shared, sizeof(shared),
                       zero_salt, sizeof(zero_salt),
                       (const uint8_t *)HKDF_INFO_SESSION, HKDF_INFO_SESSION_LEN,
                       pending_session_key, sizeof(pending_session_key));
    memset(shared, 0, sizeof(shared));
    if (err) goto internal;

    /* 3.5. Verify 시 · replay 방어 · E_A_pub · 저장.
     * E_M_pub 도 함께 저장 — 0x11 의 app_sig 검증 대상에 들어간다. */
    memcpy(pending_e_a_pub, payload, 32);
    memcpy(pending_e_m_pub, pub, 32);
    pending_valid = true;
    binu_ob_fsm_on_auth_init();

    /* 4. Pairing · fingerprint · NVS · 읽기. */
    uint8_t fp[BINU_OB_PAIRING_FP_LEN];
    err = binu_ob_nvs_read_pairing_fp(fp);
    if (err) {
        LOG_ERR("AUTH_INIT · read · pairing_fp · failed · (%d)", err);
        goto internal;
    }

    /* 5. module_identity_pub · NVS · 읽기. */
    uint8_t identity_pub[32];
    err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PUB, identity_pub);
    if (err) {
        LOG_ERR("AUTH_INIT · read · identity_pub · failed · (%d)", err);
        memset(fp, 0, sizeof(fp));
        goto internal;
    }

    /* 6. sig 대상 · sha256(E_A_pub) 계산 · sig_msg = E_M_pub(32) || sha256_e_a(32) = 64B. */
    uint8_t sha_e_a[32];
    err = sha256_hash(payload, 32, sha_e_a);
    if (err) {
        memset(fp, 0, sizeof(fp));
        memset(identity_pub, 0, sizeof(identity_pub));
        goto internal;
    }
    uint8_t sig_msg[64];
    memcpy(sig_msg, pub, 32);
    memcpy(sig_msg + 32, sha_e_a, 32);
    memset(sha_e_a, 0, sizeof(sha_e_a));

    /* 7. Ed25519 서명. */
    uint8_t sig[64];
    err = binu_ob_identity_sign(sig_msg, sizeof(sig_msg), sig);
    memset(sig_msg, 0, sizeof(sig_msg));
    if (err) {
        memset(fp, 0, sizeof(fp));
        memset(identity_pub, 0, sizeof(identity_pub));
        goto internal;
    }

    /* 8. 응답 · [VER][OP][STATUS][LEN=144] · payload · pub(32) || fp(16) || identity_pub(32) || sig(64). */
    const size_t body_len = 32 + BINU_OB_PAIRING_FP_LEN + 32 + 64;
    if (resp_max < 4 + body_len) {
        LOG_ERR("AUTH_INIT · resp_max=%zu too small · need=%zu", resp_max, 4 + body_len);
        memset(fp, 0, sizeof(fp));
        memset(identity_pub, 0, sizeof(identity_pub));
        memset(sig, 0, sizeof(sig));
        return -EINVAL;
    }
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_INIT;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, pub, 32);
    memcpy(resp_out + 4 + 32, fp, BINU_OB_PAIRING_FP_LEN);
    memcpy(resp_out + 4 + 32 + BINU_OB_PAIRING_FP_LEN, identity_pub, 32);
    memcpy(resp_out + 4 + 32 + BINU_OB_PAIRING_FP_LEN + 32, sig, 64);
    *resp_len = 4 + body_len;

    memset(fp, 0, sizeof(fp));
    memset(identity_pub, 0, sizeof(identity_pub));
    memset(sig, 0, sizeof(sig));
    LOG_INF("AUTH_INIT · session_key · derived · pending · Verify · resp_len=%zu", *resp_len);
    return 0;

malformed:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_INIT;
    resp_out[2] = BINU_OB_STATUS_MALFORMED;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

internal:
    binu_ob_auth_session_reset();
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_INIT;
    resp_out[2] = BINU_OB_STATUS_INTERNAL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}

/**
 * OP=0x11 · Verify · 핸들러.
 *
 * 요청 · payload · [E_A_pub(32)] · Init · 시 · 전달한 · 값과 · 동일 여부 · 확인.
 * 응답 · payload · [] · (성공 시 · empty · STATUS_OK).
 *
 * Init 시 · 앱은 · 서명 · 검증까지 · 완료한 상태. Verify 는 · 앱이 · 서명 검증
 * 후 · 세션 · 확정 · 신호. E_A_pub · echo · 는 · Init/Verify 사이 · replay ·
 * 방어 · (외부 · 공격자가 · 다른 · 세션의 · Verify · 를 · 이 세션에 · 재사용
 * 하려 · 해도 · E_A_pub · 값이 · 다르면 · reject).
 *
 * 성공 · 시 · session_aead · 활성화 · 이후 · 모든 · 요청/응답 · payload · 봉인 · 대상.
 */
/**
 * Ed25519 · 서명 · 검증 (앱 device_pub 로 app_sig 검증).
 * @return 0 성공 · -EACCES 서명 불일치 · <0 기타 오류
 */
static int ed25519_verify_app(const uint8_t pub[32], const uint8_t *msg, size_t msg_len,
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
        /* 곡선 위 점이 아닌 값 등 · 잘못된 공개키도 여기로 온다 → 인증 실패로 본다. */
        LOG_WRN("AUTH_VERIFY · device_pub import 실패 (%d) · 잘못된 공개키", (int)st);
        return -EACCES;
    }
    st = psa_verify_message(key_id, PSA_ALG_PURE_EDDSA, msg, msg_len, sig, 64);
    psa_destroy_key(key_id);

    if (st == PSA_ERROR_INVALID_SIGNATURE) return -EACCES;
    if (st != PSA_SUCCESS) {
        LOG_ERR("AUTH_VERIFY · psa_verify_message 실패 (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/**
 * OP=0x11 · Verify · 핸들러 (Phase 3 개정).
 *
 * 요청 payload · [E_A_pub(32) || device_pub(32) || app_sig(64)] · 총 128B
 * 응답 payload · [peer_state(1)]
 *
 * 검증 순서 (§9.3):
 *   1. 세션 축이 S2 인가?              아니면 → AUTH_FAIL   (게이트가 이미 봄)
 *   2. payload 길이 == 128 인가?       아니면 → MALFORMED
 *   3. E_A_pub 가 Init 때 값과 일치?   아니면 → AUTH_FAIL   (기존 replay 방어)
 *   4. app_sig 가 device_pub 로 검증?   아니면 → AUTH_FAIL   (신규 · 키 소유 증명)
 *   5. 세션 AEAD 활성화
 *   6. 바인딩 축 판정 → S3/S4/S5 · peer_state 회신
 */
static int handle_auth_verify(const uint8_t *payload, size_t payload_len,
                                uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    /* goto 가 선언을 건너뛰지 않도록 · 모든 지역 변수를 앞에서 선언한다. */
    uint8_t peer_state;
    const uint8_t *e_a_pub    = payload;
    const uint8_t *device_pub = payload + 32;
    const uint8_t *app_sig    = payload + 64;

    if (!pending_valid) {
        LOG_WRN("AUTH_VERIFY · Init · 미완료 · pending · 없음");
        goto auth_fail;
    }
    if (payload_len != AUTH_VERIFY_PAYLOAD_LEN) {
        /* 구앱(32B echo) 이 새 펌웨어에 붙으면 여기로 온다 — 양방향 fail-fast. */
        LOG_WRN("AUTH_VERIFY · payload len %zu (want %d) · 구버전 앱?",
                payload_len, AUTH_VERIFY_PAYLOAD_LEN);
        goto malformed;
    }

    /* 3. E_A_pub · 대조. Init 시 · 저장한 · 값과 · byte 일치. */
    if (ct_memcmp(pending_e_a_pub, e_a_pub, 32) != 0) {
        LOG_WRN("AUTH_VERIFY · E_A_pub · mismatch · potential · replay / MITM");
        goto auth_fail;
    }

    /* 4. app_sig 검증 · 앱이 device_priv 를 갖고 있음을 증명한다.
     *    서명 대상: domain || E_A_pub || E_M_pub || module_identity_pub
     *    E_M_pub 는 매 Init 마다 새로 생성되므로 논스 역할을 하고,
     *    module_identity_pub 는 다른 모듈로의 서명 전달(relay)을 차단한다. */
    {
        uint8_t module_pub[32];
        int rerr = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PUB, module_pub);
        if (rerr) {
            LOG_ERR("AUTH_VERIFY · identity_pub 읽기 실패 (%d)", rerr);
            goto internal;
        }

        uint8_t msg[APP_AUTH_MSG_LEN];
        size_t off = 0;
        memcpy(msg + off, APP_AUTH_DOMAIN, APP_AUTH_DOMAIN_LEN); off += APP_AUTH_DOMAIN_LEN;
        memcpy(msg + off, e_a_pub, 32);                          off += 32;
        memcpy(msg + off, pending_e_m_pub, 32);                  off += 32;
        memcpy(msg + off, module_pub, 32);                       off += 32;
        memset(module_pub, 0, sizeof(module_pub));

        int verr = ed25519_verify_app(device_pub, msg, sizeof(msg), app_sig);
        memset(msg, 0, sizeof(msg));
        if (verr == -EACCES) {
            LOG_WRN("AUTH_VERIFY · app_sig 검증 실패 · 키 소유 증명 없음");
            goto auth_fail;
        }
        if (verr) {
            goto internal;
        }
    }

    /* 5. Session · AEAD · 활성화. */
    {
        int err = binu_ob_session_activate(pending_session_key);
        if (err) {
            goto internal;
        }
    }

    /* 검증된 device_pub 을 세션 동안 보관 — ENROLL/CLAIM 이 "지금 말하는 상대" 로 쓴다. */
    memcpy(session_device_pub, device_pub, 32);
    session_device_pub_valid = true;

    memset(pending_session_key, 0, sizeof(pending_session_key));
    memset(pending_e_a_pub, 0, sizeof(pending_e_a_pub));
    memset(pending_e_m_pub, 0, sizeof(pending_e_m_pub));
    pending_valid = false;

    /* 6. 바인딩 축 판정.
     *
     *   미바인딩                      → S3 (ENROLL 만 허용)
     *   제시 키 == 인가된 기기 키      → S4 (전체 허용)
     *   그 외                          → S5 (CLAIM 만 허용)
     *
     * S5 가 반드시 필요하다 — 이게 없으면 새 폰이 모듈과 대화할 방법 자체가 없어
     * 기기 교체 경로가 막힌다. */
    if (!binu_ob_binding_is_bound()) {
        binu_ob_fsm_on_auth_verified(BINU_OB_S_READY_UNBOUND);
        peer_state = BINU_OB_PEER_STATE_UNBOUND;
    } else if (binu_ob_binding_matches(session_device_pub)) {
        binu_ob_fsm_on_auth_verified(BINU_OB_S_READY_OWNER);
        peer_state = BINU_OB_PEER_STATE_OWNER;
    } else {
        binu_ob_fsm_on_auth_verified(BINU_OB_S_READY_STRANGER);
        peer_state = BINU_OB_PEER_STATE_STRANGER;
    }

    /* 세션이 섰다 — 수립 동안 당겨 둔 연결 간격을 잠시 뒤 되돌린다(ble_control_service.c). */
    binu_ob_ble_on_session_established();

    /* 7. 응답 · [VER][OP][STATUS=OK][LEN=1][peer_state]. */
    if (resp_max < 5) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_VERIFY;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = 1;
    resp_out[4] = peer_state;
    *resp_len = 5;
    LOG_INF("AUTH_VERIFY · success · AEAD active · peer_state=0x%02x · session=%s",
            peer_state, binu_ob_fsm_session_name(binu_ob_fsm_session()));
    return 0;

malformed:
    binu_ob_auth_session_reset();
    binu_ob_fsm_on_auth_fail();
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_VERIFY;
    resp_out[2] = BINU_OB_STATUS_MALFORMED;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

auth_fail:
    binu_ob_auth_session_reset();
    binu_ob_fsm_on_auth_fail();
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_VERIFY;
    resp_out[2] = BINU_OB_STATUS_AUTH_FAIL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

internal:
    binu_ob_auth_session_reset();
    binu_ob_fsm_on_auth_fail();
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_AUTH_VERIFY;
    resp_out[2] = BINU_OB_STATUS_INTERNAL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}

/**
 * Char 1 · Mutual Auth · dispatcher · ble_control_service.c 에서 · 호출.
 *
 * ⚠️ Char 1 은 · session AEAD · 봉인 · 대상이 · 아님 (세션 협상 자체이므로).
 * ble_control_service.c 는 · Char 1 write · 는 · plain · 그대로 · 전달 · Char 1 응답
 * 도 · plain · notify.
 */
int binu_ob_dispatch_auth(struct bt_conn *conn,
                           const uint8_t *payload, size_t len,
                           uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    ARG_UNUSED(conn);

    if (len < 4) {
        LOG_WRN("AUTH · request too short (%zu)", len);
        return -EINVAL;
    }
    uint8_t ver = payload[0];
    uint8_t op  = payload[1];
    uint16_t payload_len = (uint16_t)payload[2] | ((uint16_t)payload[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("AUTH · unsupported version · %u", ver);
        return -EINVAL;
    }
    if (4 + payload_len > len) {
        LOG_WRN("AUTH · declared payload_len · %u · exceeds buffer · %zu", payload_len, len);
        return -EINVAL;
    }

    const uint8_t *body = payload + 4;

    switch (op) {
        case BINU_OB_OP_AUTH_INIT:
            return handle_auth_init(body, payload_len, resp_out, resp_max, resp_len);
        case BINU_OB_OP_AUTH_VERIFY:
            return handle_auth_verify(body, payload_len, resp_out, resp_max, resp_len);
        default:
            LOG_WRN("AUTH · unexpected op · 0x%02x", op);
            return -EINVAL;
    }
}
