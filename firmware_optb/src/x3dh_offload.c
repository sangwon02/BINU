/*
 * BINU · Option B · Char 5 · X3DH · DH · ECDH · Offload · 핸들러.
 *
 * Wire · Spec: docs/PHASE2_BLE_WIRE_SPEC.md § Char 5.
 *
 * 요청  · [VER][OP=0x37][LEN_L][LEN_H][key_id(1B)][peer_pub(32)]
 * 응답  · [VER][OP=0x37][STATUS=0x00][LEN=32][shared_secret(32)]
 *
 * 목적 · Signal · X3DH · 세션 · 개설 · IK_priv · 관련 · DH · 오프로드.
 * 앱 · 은 · IK_priv · 를 · 절대 · 읽지 · 않고 · 모듈 · 이 · 공유 · 비밀 · 만 · 반환.
 *
 * ─── XEdDSA · Ed25519 · → · X25519 · priv · 변환 ────────────────
 * Signal · XEdDSA · 스펙 · https://signal.org/docs/specifications/xeddsa/xeddsa.pdf
 *
 *   hash          = SHA-512(identity_priv[32])
 *   x25519_priv   = hash[0..31]
 *   x25519_priv[0]  &= 0xF8   (하위 3비트 clear · 소인수 · 제거)
 *   x25519_priv[31] &= 0x7F   (최상위 비트 clear)
 *   x25519_priv[31] |= 0x40   (255번째 비트 set · Montgomery · order)
 *
 * ─── Phase 1 · 제한 ─────────────────────────────────────────────
 *   - key_id · = · 0x01 (IK) · 만 · 지원.
 *   - key_id · = · 0x02 (SPK) · 는 · Phase 1.5-a · 예약 · MALFORMED · 반환.
 *
 * 보안 · 노트
 *   - identity_priv · hash · x25519_priv · shared · 모두 · 응답 · 후 · zeroize.
 *   - PSA · key_id · 는 · psa_destroy_key · 필수.
 *   - peer_pub · 32B · 고정 · 미충족 · MALFORMED.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/conn.h>
#include <string.h>

#include <psa/crypto.h>
#include <psa/crypto_extra.h>

#include "opcodes.h"
#include "nvs_helpers.h"

LOG_MODULE_REGISTER(binu_ob_x3dh, LOG_LEVEL_INF);

/**
 * PSA · Crypto · 초기화 · idempotent · 헬퍼.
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
 * XEdDSA · 규칙 · 대로 · Ed25519 · seed · 32B · 를 · X25519 · scalar · 32B · 로 · 변환.
 *
 * @param ed_priv   · in  · Ed25519 · seed · (identity_priv)
 * @param x25519_priv · out · Montgomery · scalar · (clamped)
 * @return 0 · 성공 · <0 · SHA-512 · 실패
 */
static int xeddsa_convert_priv(const uint8_t ed_priv[32], uint8_t x25519_priv[32])
{
    uint8_t hash[64];
    size_t  hash_len = 0;

    psa_status_t st = psa_hash_compute(PSA_ALG_SHA_512,
                                       ed_priv, 32,
                                       hash, sizeof(hash), &hash_len);
    if (st != PSA_SUCCESS || hash_len != 64) {
        LOG_ERR("XEdDSA · psa_hash_compute(SHA-512) · failed · st=%d · len=%zu",
                (int)st, hash_len);
        memset(hash, 0, sizeof(hash));
        return -EIO;
    }

    /* hash[0..31] · = · X25519 · scalar · 소재 · · clamping · 적용. */
    memcpy(x25519_priv, hash, 32);
    x25519_priv[0]  &= 0xF8;
    x25519_priv[31] &= 0x7F;
    x25519_priv[31] |= 0x40;

    /* hash · 잔여 · 는 · nonce · 유도 · 재료 · 지만 · X3DH · 만 · 필요 · 하므로 · 소거. */
    memset(hash, 0, sizeof(hash));
    return 0;
}

/**
 * Char 5 · X3DH · 디스패처.
 *
 * @param conn      · BLE · 연결 · (사용 · 안 함)
 * @param payload   · [VER][OP][LEN_L][LEN_H][key_id][peer_pub(32)]
 * @param len       · payload · byte · 수
 * @param resp_out  · 응답 · 버퍼
 * @param resp_max  · 응답 · 버퍼 · 용량
 * @param resp_len  · 실제 · 응답 · byte · 수 · out
 *
 * @return 0 · 응답 · 프레임 · 생성 · (STATUS · OK 또는 · 오류) · <0 · 응답 · 불가.
 */
int binu_ob_dispatch_x3dh(struct bt_conn *conn,
                          const uint8_t *payload, size_t len,
                          uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    ARG_UNUSED(conn);

    /* 요청 · header 4B + key_id 1B + peer_pub 32B · = · 37 byte · 고정. */
    if (len < 4 + 1 + 32) {
        LOG_WRN("X3DH · request · too · short · len=%zu", len);
        goto malformed;
    }

    uint8_t  ver         = payload[0];
    uint8_t  op          = payload[1];
    uint16_t payload_len = (uint16_t)payload[2] | ((uint16_t)payload[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("X3DH · version · mismatch · got=0x%02x", ver);
        goto malformed;
    }
    if (op != BINU_OB_OP_X3DH_DH_ECDH) {
        LOG_WRN("X3DH · unexpected · op=0x%02x", op);
        goto malformed;
    }
    /* payload · = · [key_id(1B)][peer_pub(32B)] · = · 33 byte · 정확. */
    if (payload_len != 1 + 32) {
        LOG_WRN("X3DH · payload_len=%u · expected · 33", payload_len);
        goto malformed;
    }
    if ((size_t)payload_len + 4 > len) {
        LOG_WRN("X3DH · payload_len · exceeds · buf · len=%zu", len);
        goto malformed;
    }

    uint8_t        key_id_field = payload[4];
    const uint8_t *peer_pub     = payload + 5;

    /* Phase 1 · IK · 만 · 지원. SPK · 는 · Phase 1.5-a · 예약. */
    if (key_id_field == BINU_OB_KEYID_SPK) {
        LOG_WRN("X3DH · key_id=SPK (0x02) · Phase 1.5-a · 예약 · MALFORMED · 반환");
        goto malformed;
    }
    if (key_id_field != BINU_OB_KEYID_IK) {
        LOG_WRN("X3DH · unknown · key_id=0x%02x", key_id_field);
        goto malformed;
    }

    /* PSA · 초기화 · 방어적. */
    int rc = psa_init_once();
    if (rc) goto internal;

    /* 1) NVS · 에서 · identity_priv · 32B · (Ed25519 · seed). */
    uint8_t identity_priv[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, identity_priv);
    if (err) {
        LOG_ERR("X3DH · NVS · read · identity_priv · failed (%d)", err);
        goto internal;
    }

    /* 2) XEdDSA · Ed25519 · seed · → · X25519 · scalar · 변환. */
    uint8_t x25519_priv[32];
    rc = xeddsa_convert_priv(identity_priv, x25519_priv);
    memset(identity_priv, 0, sizeof(identity_priv));
    if (rc) {
        memset(x25519_priv, 0, sizeof(x25519_priv));
        goto internal;
    }

    /* 3) PSA · X25519 · key · import. */
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);

    mbedtls_svc_key_id_t x_key_id = MBEDTLS_SVC_KEY_ID_INIT;
    psa_status_t st = psa_import_key(&attr, x25519_priv, 32, &x_key_id);
    memset(x25519_priv, 0, sizeof(x25519_priv));
    if (st != PSA_SUCCESS) {
        LOG_ERR("X3DH · psa_import_key(X25519) · failed (%d)", (int)st);
        goto internal;
    }

    /* 4) ECDH · 실행 · peer_pub · 32B · → · shared · 32B. */
    uint8_t shared[32];
    size_t  shared_len = 0;
    st = psa_raw_key_agreement(PSA_ALG_ECDH, x_key_id,
                               peer_pub, 32,
                               shared, sizeof(shared), &shared_len);
    /* 키 · 파기 · 성공/실패 · 무관 · 항상 · 수행. */
    psa_destroy_key(x_key_id);

    if (st != PSA_SUCCESS || shared_len != 32) {
        LOG_ERR("X3DH · psa_raw_key_agreement · failed · st=%d · len=%zu",
                (int)st, shared_len);
        memset(shared, 0, sizeof(shared));
        goto internal;
    }

    /* 5) 응답 · [VER][OP][STATUS=0x00][LEN=32][shared(32)]. */
    if (resp_max < 4 + 32) {
        LOG_ERR("X3DH · resp_max=%zu · too · small", resp_max);
        memset(shared, 0, sizeof(shared));
        return -EINVAL;
    }
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_X3DH_DH_ECDH;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = 32;
    memcpy(resp_out + 4, shared, 32);
    *resp_len = 4 + 32;

    /* shared · 지역 · 사본 · zeroize · (응답 · 버퍼 · 는 · 상위 · 계층 · 소거 · 책임). */
    memset(shared, 0, sizeof(shared));

    LOG_INF("X3DH · ECDH · shared · 32B · delivered · key_id=IK");
    return 0;

malformed:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_X3DH_DH_ECDH;
    resp_out[2] = BINU_OB_STATUS_MALFORMED;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

internal:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_X3DH_DH_ECDH;
    resp_out[2] = BINU_OB_STATUS_INTERNAL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}
