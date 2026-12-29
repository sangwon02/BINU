/*
 * BINU · Option B · Char 4 · ECDSA Sign · 핸들러.
 *
 * Wire · Spec: docs/PHASE2_BLE_WIRE_SPEC.md § Char 4.
 *
 * 요청  · [VER][OP=0x36][LEN_L][LEN_H][message_len(2B LE)][message(N)]
 * 응답  · [VER][OP=0x36][STATUS=0x00][LEN=64][signature(64)]
 *
 * 목적 · Signal · SPK · rotation · 등 · identity_priv · Ed25519 · 서명 · 오프로드.
 * 앱 · 은 · identity_priv · 를 · 절대 · 읽지 · 않고 · 모듈 · 에게 · 위임한다.
 *
 * 알고리즘 · Ed25519 · PureEdDSA · PSA · TwistedEdwards255 · CryptoCell · 백엔드.
 * (module_identity.c · 의 · keypair · 생성 · 과 · 동일한 · PSA · 파라미터.)
 *
 * 보안 · 노트
 *   - identity_priv · 지역 · 버퍼 · 는 · 응답 · 후 · 즉시 · zeroize.
 *   - PSA · key_id · 는 · 세션 · 종료 · 전 · psa_destroy_key · 로 · 파기.
 *   - message_len · 은 · 요청 · 잔여 · payload · 를 · 초과 · 하면 · MALFORMED.
 *   - 응답 · payload · 는 · 64B · Ed25519 · 시그니처 · 로 · 고정.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/conn.h>
#include <string.h>

#include <psa/crypto.h>
#include <psa/crypto_extra.h>

#include "opcodes.h"
#include "nvs_helpers.h"

LOG_MODULE_REGISTER(binu_ob_sign, LOG_LEVEL_INF);

/**
 * PSA · Crypto · 초기화 · idempotent · 헬퍼.
 * module_identity.c · 부팅 · 시 · 이미 · 초기화 · 되지만 · 방어적으로 · 재호출.
 * psa_crypto_init · 은 · 두 번째 · 호출 · 시 · PSA_SUCCESS · 반환.
 */
static int psa_init_once(void)
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) {
        LOG_ERR("psa_crypto_init · failed (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/**
 * Char 4 · Sign · 디스패처.
 *
 * @param conn      · BLE · 연결 · (사용 · 안 함 · ARG_UNUSED)
 * @param payload   · 요청 · 원본 · [VER][OP][LEN_L][LEN_H][message_len][message]
 * @param len       · payload · byte · 수
 * @param resp_out  · 응답 · 버퍼 · [VER][OP][STATUS][LEN][signature]
 * @param resp_max  · resp_out · 용량
 * @param resp_len  · 실제 · 응답 · byte · 수 · out
 *
 * @return 0 · 응답 · 프레임 · 생성 · (STATUS · OK 또는 · 오류) · <0 · 응답 · 불가.
 */
int binu_ob_dispatch_sign(struct bt_conn *conn,
                          const uint8_t *payload, size_t len,
                          uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    ARG_UNUSED(conn);

    /* 요청 · 최소 · 크기 · header 4B + message_len 2B · = · 6 byte. */
    if (len < 6) {
        LOG_WRN("SIGN · request · too · short · len=%zu", len);
        goto malformed;
    }

    uint8_t  ver         = payload[0];
    uint8_t  op          = payload[1];
    uint16_t payload_len = (uint16_t)payload[2] | ((uint16_t)payload[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("SIGN · version · mismatch · got=0x%02x", ver);
        goto malformed;
    }
    if (op != BINU_OB_OP_ECDSA_SIGN) {
        LOG_WRN("SIGN · unexpected · op=0x%02x", op);
        goto malformed;
    }

    /* 요청 · payload · 는 · [message_len(2B)][message(N)] · 크기 · = · 2 + N. */
    if ((size_t)payload_len + 4 > len) {
        LOG_WRN("SIGN · payload_len=%u · exceeds · buf · len=%zu", payload_len, len);
        goto malformed;
    }
    if (payload_len < 2) {
        LOG_WRN("SIGN · payload_len=%u · < · 2 · (message_len · missing)", payload_len);
        goto malformed;
    }

    uint16_t message_len =
        (uint16_t)payload[4] | ((uint16_t)payload[5] << 8);

    if ((size_t)message_len + 2 != payload_len) {
        LOG_WRN("SIGN · message_len=%u · != · payload_len-2=%u",
                message_len, payload_len - 2);
        goto malformed;
    }
    /* 메시지 · 상한 · 방어 · N ≤ 128 · Wire · Spec · 권장. */
    if (message_len > 128) {
        LOG_WRN("SIGN · message_len=%u · exceeds · 128 · limit", message_len);
        goto malformed;
    }

    const uint8_t *message = payload + 6;

    /* PSA · 초기화 · 방어적 · 재호출. */
    int rc = psa_init_once();
    if (rc) goto internal;

    /* NVS · 에서 · identity_priv · 32B · 로드. */
    uint8_t identity_priv[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, identity_priv);
    if (err) {
        LOG_ERR("SIGN · NVS · read · identity_priv · failed (%d)", err);
        goto internal;
    }

    /* PSA · Ed25519 · 키 · import. */
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);

    mbedtls_svc_key_id_t key_id = MBEDTLS_SVC_KEY_ID_INIT;
    psa_status_t st = psa_import_key(&attr, identity_priv, 32, &key_id);
    /* zeroize · identity_priv · 지역 · 사본 · 사용 · 직후. */
    memset(identity_priv, 0, sizeof(identity_priv));
    if (st != PSA_SUCCESS) {
        LOG_ERR("SIGN · psa_import_key(Ed25519) · failed (%d)", (int)st);
        goto internal;
    }

    /* 서명 · 생성. */
    uint8_t signature[64];
    size_t  sig_len = 0;
    st = psa_sign_message(key_id, PSA_ALG_PURE_EDDSA,
                          message, message_len,
                          signature, sizeof(signature), &sig_len);
    /* 키 · 파기 · 결과 · 와 · 무관하게 · 항상 · 수행. */
    psa_destroy_key(key_id);

    if (st != PSA_SUCCESS || sig_len != 64) {
        LOG_ERR("SIGN · psa_sign_message · failed · st=%d · sig_len=%zu",
                (int)st, sig_len);
        memset(signature, 0, sizeof(signature));
        goto internal;
    }

    /* 응답 · header · 4B · + · signature · 64B · = · 68B. */
    if (resp_max < 4 + 64) {
        LOG_ERR("SIGN · resp_max=%zu · too · small", resp_max);
        memset(signature, 0, sizeof(signature));
        return -EINVAL;
    }
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_ECDSA_SIGN;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = 64;
    memcpy(resp_out + 4, signature, 64);
    *resp_len = 4 + 64;

    /* 시그니처 · 자체 · 는 · 공개 · 값 · 이지만 · 위생 · 상 · 지역 · 사본 · 소거. */
    memset(signature, 0, sizeof(signature));

    LOG_INF("SIGN · Ed25519 · signature · delivered · msg_len=%u", message_len);
    return 0;

malformed:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_ECDSA_SIGN;
    resp_out[2] = BINU_OB_STATUS_MALFORMED;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

internal:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_ECDSA_SIGN;
    resp_out[2] = BINU_OB_STATUS_INTERNAL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}
