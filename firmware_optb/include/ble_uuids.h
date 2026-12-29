/*
 * BINU · Option B · BLE · GATT · Service · Characteristic · UUIDs.
 *
 * 정본 참조: docs/PHASE2_BLE_WIRE_SPEC.md.
 *
 * ⚠️ 128-bit · UUID · Phase 1 · placeholder · 팀 · 논의 · 후 · 확정 · 필요.
 * 레거시 · firmware · UUID · 와 · 충돌 · 없이 · 별도 · 서비스 · 정의.
 */

#ifndef BINU_OB_BLE_UUIDS_H
#define BINU_OB_BLE_UUIDS_H

#include <zephyr/bluetooth/uuid.h>

/**
 * Primary · Service · UUID · BINU · Option B.
 * a1b2c3d4-5e6f-7890-1234-567890abcdef
 */
#define BINU_OB_SERVICE_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x5e6f, 0x7890, 0x1234, 0x567890abcdef)

extern const struct bt_uuid_128 binu_ob_service_uuid;

/* ─── Char 1 · Mutual Auth · session_key · 협상 ───────────────── */

#define BINU_OB_CHAR_AUTH_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0001, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_auth_uuid;

/* ─── Char 2 · K_seal Delivery ─────────────────────────────────── */

#define BINU_OB_CHAR_K_SEAL_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0002, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_k_seal_uuid;

/* ─── Char 3 · K_author Delivery + Local Ops (구 Room Key + Lock 통합) ───── */

#define BINU_OB_CHAR_K_AUTHOR_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0003, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_k_author_uuid;

/* ─── Char 4 · ECDSA · Ed25519 Sign ─────────────────────────────── */

#define BINU_OB_CHAR_SIGN_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0004, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_sign_uuid;

/* ─── Char 5 · X3DH DH ECDH Offload ────────────────────────────── */

#define BINU_OB_CHAR_X3DH_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0005, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_x3dh_uuid;

/* ─── Char 6 · Liveness Ping (Notify only · 800ms) ─────────────── */

#define BINU_OB_CHAR_LIVENESS_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0006, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_liveness_uuid;

/* ─── Char 7 · Ownership (Phase 3 · 소유자 바인딩) ──────────────
 *
 * 기존 명명 규칙 `a1b2c3d4-000N-7890-1234-567890abcdef` (N = Char 번호) 의 다음 번호.
 * session AEAD 봉인 대상 — 0x70·0x71·0x72 는 민감 payload 를 싣는다.
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.
 */

#define BINU_OB_CHAR_OWNERSHIP_UUID \
    BT_UUID_128_ENCODE(0xa1b2c3d4, 0x0007, 0x7890, 0x1234, 0x567890abcdef)
extern const struct bt_uuid_128 binu_ob_char_ownership_uuid;

#endif /* BINU_OB_BLE_UUIDS_H */
