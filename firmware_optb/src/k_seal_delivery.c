/*
 * BINU · Option B · Char 2 · K_seal · Delivery · 핸들러.
 *
 * Wire · Spec: docs/PHASE2_BLE_WIRE_SPEC.md § Char 2.
 *
 * 요청  · OP=0x20 · GetKSeal · payload=[] · 0 bytes
 * 응답  · OP=0x20 · GetKSeal · status=0x00 · payload=[K_seal(32)]
 *
 * ⚠️ Phase 1 · MVP · Session AEAD · 미적용 · 평문 · K_seal · 응답 · 팀 · 논의 · 후
 * · Mutual Auth · session_key · 로 · AES-GCM · 봉인 · 필수 (Wire Spec § Char 1 Note).
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/conn.h>
#include <string.h>

#include "opcodes.h"
#include "nvs_helpers.h"

LOG_MODULE_REGISTER(binu_ob_k_seal, LOG_LEVEL_INF);

int binu_ob_dispatch_k_seal(struct bt_conn *conn,
                             const uint8_t *payload, size_t len,
                             uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    ARG_UNUSED(conn);

    /* 요청 · header · [VER][OP][LEN_L][LEN_H] · = · 4 bytes · payload · 0 bytes. */
    if (len < 4) {
        LOG_WRN("K_SEAL · request too short (%zu)", len);
        goto malformed;
    }
    uint8_t ver = payload[0];
    uint8_t op  = payload[1];
    uint16_t payload_len = (uint16_t)payload[2] | ((uint16_t)payload[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("K_SEAL · unsupported version %u", ver);
        goto malformed;
    }
    if (op != BINU_OB_OP_GET_K_SEAL) {
        LOG_WRN("K_SEAL · unexpected op 0x%02x", op);
        goto malformed;
    }
    if (payload_len != 0) {
        LOG_WRN("K_SEAL · payload_len=%u · expected 0", payload_len);
        goto malformed;
    }

    /* NVS · 에서 · K_seal · 32B · 읽기. */
    uint8_t k_seal[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_K_SEAL, k_seal);
    if (err) {
        LOG_ERR("K_SEAL · NVS read failed (%d)", err);
        goto internal;
    }

    /* 응답 · header · [VER][OP][STATUS][LEN] · + · payload · [K_seal(32)]. */
    if (resp_max < 4 + 32) {
        LOG_ERR("K_SEAL · resp_max=%zu · too small", resp_max);
        memset(k_seal, 0, sizeof(k_seal));
        return -EINVAL;
    }
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_K_SEAL;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = 32;
    memcpy(resp_out + 4, k_seal, 32);
    *resp_len = 4 + 32;

    memset(k_seal, 0, sizeof(k_seal));  /* zeroize · 로컬 · 사본. */
    LOG_INF("K_SEAL · delivered · 32B");
    return 0;

malformed:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_K_SEAL;
    resp_out[2] = BINU_OB_STATUS_MALFORMED;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;

internal:
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_K_SEAL;
    resp_out[2] = BINU_OB_STATUS_INTERNAL;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}
