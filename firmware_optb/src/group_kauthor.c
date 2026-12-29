/*
 * BINU · Option B · P2-E · 비밀 그룹 K_author · handler (Step 4-E: WRAP/INSTALL).
 *
 * Wire · Spec: docs/PHASE2E_GROUP_KAUTHOR.md § 5.
 * NVS Schema: docs/PHASE2E_GROUP_KAUTHOR.md § 6.
 * Golden vectors: docs/PHASE2_GOLDEN_VECTORS.md § P2-E.
 *
 * 옵코드:
 *   0x50 MINT_GKEK               req [gid(32)]                 resp []              · async (TRNG+2×NVS)
 *   0x51 WRAP_GKEK_FOR_PEER      req [gid(32)][peer_x25519(32)] resp [eph_pub(32)][nonce(12)][ct+tag(48)]
 *   0x52 INSTALL_GKEK            req [gid(32)][wrap(92)]        resp []
 *   0x53 DESTROY_GKEK            req [gid(32)]                  resp []              · sync
 *   0x54 MINT_GROUP_KAUTHOR      req [gid(32)]                  resp []              · async (TRNG+2×NVS)
 *   0x55 DESTROY_GROUP_KAUTHOR   req [gid(32)]                  resp []              · sync
 *   0x56 SEAL_KAUTHOR_UNDER_GKEK req [gid(32)]                  resp [wrap(60)] · TRNG nonce
 *   0x57 UNWRAP_KAUTHOR_UNDER_GKEK req [gid(32)][wrap(60)]      resp [k_author(32)]
 *   0x58 GET_MY_GROUP_KAUTHOR    req [gid(32)]                  resp [k_author(32)] · 1:1 0x30 정합
 *
 * NVS · slot 지시자 · peer_index 와 동일 패턴 (find_group / allocate_group).
 * K_seal 봉인은 후속 · 지금은 32B raw · binu_ob_nvs_read_key/write_key.
 *
 * MINT · async 이유 · k_author.c MINT_KAUTHOR (line 234-240) 참조 · TRNG + NVS 페이지
 * erase 2회 · 100ms 초과 · BLE RX thread 에서 동기 실행 시 실측 disconnect 관찰됨.
 * 단일 workqueue 슬롯 · op tag 로 GKEK/K_author 두 handler 공유.
 *
 * DESTROY · sync (NVS delete 만 · 짧음) · 인덱스 slot 은 남김 (Phase 3 · compaction).
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/drivers/entropy.h>
#include <zephyr/device.h>
#include <stdbool.h>
#include <string.h>
#include <errno.h>

#include <psa/crypto.h>
#include <psa/crypto_extra.h>

#include "opcodes.h"
#include "nvs_helpers.h"
#include "group_kauthor.h"

LOG_MODULE_REGISTER(binu_ob_group_kauthor, LOG_LEVEL_INF);

/* ble_control_service.c · Char 3 · async notify · 헬퍼 재사용. Group opcode 도 Char 3
 * 위 · 동일 · pn_kauthor · 슬롯 사용. session AEAD 도 자동 적용. */
extern int binu_ob_notify_kauthor_async(const uint8_t *buf, size_t len);

/* ─── 공용 · 응답 · 헬퍼 ─────────────────────────────────────── */

static int write_error_resp(uint8_t op, uint8_t status,
                             uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = op;
    resp_out[2] = status;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}

/**
 * NVS · Key ID · 계산 · slot_id → base + slot.
 */
static inline uint16_t key_gkek(uint16_t slot_id)
{
    return BINU_OB_NVS_KEY_GKEK_BASE + slot_id;
}

static inline uint16_t key_group_kauthor(uint16_t slot_id)
{
    return BINU_OB_NVS_KEY_GROUP_AUTHOR_BASE + slot_id;
}

/**
 * TRNG · 32B · 획득 · k_author.c · trng_read_32 · 와 · 동일.
 */
static int trng_read_32(uint8_t buf[BINU_OB_KEY_LEN])
{
    const struct device *entropy = DEVICE_DT_GET(DT_CHOSEN(zephyr_entropy));
    if (!device_is_ready(entropy)) {
        LOG_ERR("TRNG · entropy device · not ready");
        return -ENODEV;
    }
    int err = entropy_get_entropy(entropy, buf, BINU_OB_KEY_LEN);
    if (err) {
        LOG_ERR("TRNG · entropy_get_entropy failed (%d)", err);
        return err;
    }
    return 0;
}

/**
 * TRNG · N B · 획득 · nonce · 등 · 가변 · 길이.
 */
static int trng_read_bytes(uint8_t *buf, size_t len)
{
    const struct device *entropy = DEVICE_DT_GET(DT_CHOSEN(zephyr_entropy));
    if (!device_is_ready(entropy)) {
        LOG_ERR("TRNG · entropy device · not ready");
        return -ENODEV;
    }
    int err = entropy_get_entropy(entropy, buf, len);
    if (err) {
        LOG_ERR("TRNG · entropy_get_entropy(%zu) failed (%d)", len, err);
        return err;
    }
    return 0;
}

/* ─── AES-256-GCM · 가변 nonce · 헬퍼 ─────────────────────────────
 *
 * ⚠️ k_author.c · 의 · kauthor_aes_gcm_* · 는 · 세션 · 키 · (매 세션 · 새로 · 파생)
 * · 전제 · 로 · nonce=0*12 · 고정. GKEK · 는 · 장기 · 키 · (module NVS · 봉인) · 이므
 * 로 · 매 · SEAL · 마다 · TRNG · nonce · 로 · 갱신 · 필수. 여기서는 · nonce · 를
 * · 인자 · 로 · 받는 · 별도 · 헬퍼.
 */

static int group_psa_init_once(void)
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) {
        LOG_ERR("group_kauthor psa_crypto_init failed (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/**
 * AES-256-GCM encrypt · 가변 nonce · GKEK 처럼 장기 키에 · nonce 는 TRNG.
 */
static int group_aes_gcm_encrypt(const uint8_t key[32],
                                   const uint8_t *nonce, size_t nonce_len,
                                   const uint8_t *aad, size_t aad_len,
                                   const uint8_t *plaintext, size_t plaintext_len,
                                   uint8_t *out, size_t out_max, size_t *out_len)
{
    int rc = group_psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_ENCRYPT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, key, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t actual_len = 0;
    st = psa_aead_encrypt(key_id, PSA_ALG_GCM,
                           nonce, nonce_len,
                           aad, aad_len,
                           plaintext, plaintext_len,
                           out, out_max, &actual_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("group_kauthor aead_encrypt failed (%d)", (int)st);
        return -EIO;
    }
    *out_len = actual_len;
    return 0;
}

/**
 * AES-256-GCM decrypt · 가변 nonce · tag 불일치 · -EBADMSG.
 */
static int group_aes_gcm_decrypt(const uint8_t key[32],
                                   const uint8_t *nonce, size_t nonce_len,
                                   const uint8_t *aad, size_t aad_len,
                                   const uint8_t *ciphertext, size_t ciphertext_len,
                                   uint8_t *out, size_t out_max, size_t *out_len)
{
    int rc = group_psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DECRYPT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, key, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t actual_len = 0;
    st = psa_aead_decrypt(key_id, PSA_ALG_GCM,
                           nonce, nonce_len,
                           aad, aad_len,
                           ciphertext, ciphertext_len,
                           out, out_max, &actual_len);
    psa_destroy_key(key_id);
    if (st == PSA_ERROR_INVALID_SIGNATURE) {
        LOG_WRN("group_kauthor aead_decrypt tag mismatch");
        return -EBADMSG;
    }
    if (st != PSA_SUCCESS) {
        LOG_ERR("group_kauthor aead_decrypt failed (%d)", (int)st);
        return -EIO;
    }
    *out_len = actual_len;
    return 0;
}

/* ─── X25519 · HKDF · SHA-512 · Ed25519→X25519 · GKEK 배포용 헬퍼 ─── */

/**
 * X25519 · 임시 keypair · 생성.
 */
static int group_generate_ephem_x25519(uint8_t priv_out[32], uint8_t pub_out[32])
{
    int rc = group_psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE | PSA_KEY_USAGE_EXPORT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_generate_key(&attr, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("group generate_key failed (%d)", (int)st);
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
static int group_x25519_ecdh(const uint8_t priv[32], const uint8_t peer_pub[32],
                              uint8_t out[32])
{
    int rc = group_psa_init_once();
    if (rc) return rc;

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
static int group_hkdf_sha256(const uint8_t *ikm, size_t ikm_len,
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
 * SHA-512 · one-shot.
 */
static int group_sha512(const uint8_t *in, size_t in_len, uint8_t out[64])
{
    int rc = group_psa_init_once();
    if (rc) return rc;

    size_t out_len = 0;
    psa_status_t st = psa_hash_compute(PSA_ALG_SHA_512, in, in_len, out, 64, &out_len);
    if (st != PSA_SUCCESS || out_len != 64) {
        LOG_ERR("group_sha512 failed st=%d len=%zu", (int)st, out_len);
        return -EIO;
    }
    return 0;
}

/**
 * Ed25519 seed (32B · NVS identity_priv) → X25519 scalar (32B · clamped).
 *
 * 표준 · libsodium · crypto_sign_ed25519_sk_to_curve25519 · 등가.
 * 1. h = SHA-512(seed)
 * 2. x25519_scalar = h[0..32]
 * 3. Clamp per RFC 7748: bit 0..2 clear · bit 254 set · bit 255 clear.
 *
 * PSA · Montgomery · import · 는 · 이미 · clamped · scalar · 기대. clamp · 후 · import.
 */
static int group_ed25519_seed_to_x25519_scalar(const uint8_t seed[32],
                                                 uint8_t x25519_scalar_out[32])
{
    uint8_t h[64];
    int rc = group_sha512(seed, 32, h);
    if (rc) return rc;

    memcpy(x25519_scalar_out, h, 32);
    /* RFC 7748 · X25519 · scalar · clamping. */
    x25519_scalar_out[0]  &= 0xF8;
    x25519_scalar_out[31] &= 0x7F;
    x25519_scalar_out[31] |= 0x40;

    memset(h, 0, sizeof(h));
    return 0;
}

/**
 * group_id_hash · 로 · slot_id · 찾기. 미존재 · -1.
 */
static int find_group(const uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN],
                       uint16_t *out_slot)
{
    binu_ob_group_index_t idx;
    int err = binu_ob_nvs_group_index_read(&idx);
    if (err == -ENOENT) return -1;
    if (err) return err;
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        if (memcmp(idx.entries[i].group_id_hash, group_id_hash,
                   BINU_OB_GROUP_ID_HASH_LEN) == 0) {
            if (out_slot) *out_slot = idx.entries[i].slot_id;
            return 0;
        }
    }
    return -1;
}

/**
 * 신규 · group_id_hash · 등록 · slot_id · 할당.
 *
 * ⚠️ k_author.c · allocate_peer_slot · 과 · 동일 · 규칙 · 을 · 쓴다 (2026-08-10):
 * slot_id · = · 사용 중 · slot_id · 비트맵 · 의 · 최소 · 빈 자리. entry_count · 를 ·
 * 그대로 · slot_id · 로 · 쓰면 · index · 가 · 한 · 번 · 이라도 · compact · 되는 · 순간
 * (배열 · 위치 ≠ slot_id) · 같은 · slot_id · 가 · 두 · 그룹 · 에 · 배정 · 되어 · GKEK ·
 * K_author · 가 · 뒤섞인다 — peer 계 · 에서 · 실제로 · 터진 · 버그 · 다.
 *
 * 지금 · group index · 는 · 삭제 · 경로 · 가 · 없어 (DESTROY_GKEK / DESTROY_GROUP_KAUTHOR
 * 는 · 키 · 만 · zeroize · 하고 · 슬롯 · 은 · 남긴다) · 위치 · 와 · slot_id · 가 · 아직
 * 어긋나지 · 않지만 · 나중에 · compaction · 이 · 들어오면 (Phase 3 · 예정) · 곧바로 ·
 * 같은 · 사고 · 가 · 난다. 규칙 · 을 · 지금 · 맞춰 · 둔다 · 삭제 · 가 · 없는 · 동안 ·
 * 동작 · 은 · 옛 · 코드 · 와 · 완전히 · 동일 (0,1,2,... 순차 · 배정).
 */
static int allocate_group_slot(const uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN],
                                uint16_t *out_slot)
{
    binu_ob_group_index_t idx;
    int err = binu_ob_nvs_group_index_read(&idx);
    if (err == -ENOENT) {
        memset(&idx, 0, sizeof(idx));
    } else if (err) {
        return err;
    }
    if (idx.entry_count >= BINU_OB_MAX_GROUPS) {
        return -ENOSPC;
    }

    /* 사용 중 · slot_id · 비트맵 (256bit · 32B · 스택 · 부담 · 없음). */
    BUILD_ASSERT(BINU_OB_MAX_GROUPS % 8 == 0,
                 "MAX_GROUPS 가 8 의 배수가 아니면 비트맵이 짧아져 상위 슬롯이 안 잡힌다");
    uint8_t used[BINU_OB_MAX_GROUPS / 8];
    memset(used, 0, sizeof(used));
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        uint16_t s = idx.entries[i].slot_id;
        if (s >= BINU_OB_MAX_GROUPS) {
            LOG_ERR("group index · slot_id · 오염 · i=%u · slot_id=%u", i, s);
            return -EIO;
        }
        used[s >> 3] |= (uint8_t)(1u << (s & 7u));
    }

    uint16_t slot_id = BINU_OB_MAX_GROUPS;
    for (uint16_t s = 0; s < BINU_OB_MAX_GROUPS; s++) {
        if (!(used[s >> 3] & (uint8_t)(1u << (s & 7u)))) {
            slot_id = s;
            break;
        }
    }
    if (slot_id >= BINU_OB_MAX_GROUPS) {
        return -ENOSPC;  /* 도달 · 불가 · 방어. */
    }

    /* 신규 · entry · 는 · 배열 · 끝 (entry_count · 위치) · append. chunked · 저장 · 이
     * 배열 · 위치 · 를 · NVS · 키 · 로 · 쓰므로 · 위치 · 는 · 0..entry_count-1 · 연속. */
    binu_ob_group_index_entry_t *e = &idx.entries[idx.entry_count];
    memset(e, 0, sizeof(*e));
    memcpy(e->group_id_hash, group_id_hash, BINU_OB_GROUP_ID_HASH_LEN);
    e->slot_id = slot_id;
    idx.entry_count++;
    err = binu_ob_nvs_group_index_write(&idx);
    if (err) return err;
    *out_slot = slot_id;
    return 0;
}

/**
 * find-or-allocate · 반환 · slot_id · fresh · 는 · MINT · 로 · true.
 */
static int find_or_allocate_group_slot(const uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN],
                                         uint16_t *out_slot, bool *out_fresh)
{
    int rc = find_group(group_id_hash, out_slot);
    if (rc == 0) {
        if (out_fresh) *out_fresh = false;
        return 0;
    }
    if (rc != -1) return rc;
    rc = allocate_group_slot(group_id_hash, out_slot);
    if (rc) return rc;
    if (out_fresh) *out_fresh = true;
    return 0;
}

/* ─── Async · workqueue · MINT · GKEK / GROUP_KAUTHOR · 공유 ───── */

/* 두 · MINT · op · 는 · 같은 · workqueue · 슬롯 · 공유. op · 태그로 · 분기.
 * 상위 · 앱 · 계층 · 은 · MINT · 요청 · 을 · 직렬화 · 하는 · 전제 · (k_author.c
 * MINT_KAUTHOR · 와 · 동일 · 규율). */
typedef struct {
    uint8_t         op;   /* MINT_GKEK · MINT_GROUP_KAUTHOR */
    uint8_t         group_id_hash[BINU_OB_GROUP_ID_HASH_LEN];
    struct k_work   work;
} mint_group_job_t;

static void mint_group_work_handler(struct k_work *w);
static mint_group_job_t g_mint_group_job = {
    .work = Z_WORK_INITIALIZER(mint_group_work_handler),
};

/**
 * MINT · 응답 · 조립 · + · Char 3 · async · notify · 발화.
 */
static void mint_group_send_result(uint8_t op, uint8_t status)
{
    uint8_t resp[4];
    resp[0] = BINU_OB_PROTO_VERSION;
    resp[1] = op;
    resp[2] = status;
    resp[3] = 0;
    int err = binu_ob_notify_kauthor_async(resp, sizeof(resp));
    if (err) {
        LOG_WRN("MINT (op=0x%02X) · async notify · failed (%d)", op, err);
    }
}

static void mint_group_work_handler(struct k_work *w)
{
    mint_group_job_t *job = CONTAINER_OF(w, mint_group_job_t, work);
    uint8_t op = job->op;

    uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN];
    memcpy(group_id_hash, job->group_id_hash, BINU_OB_GROUP_ID_HASH_LEN);

    /* 1. slot · find-or-allocate. */
    uint16_t slot_id = 0;
    bool fresh = false;
    int err = find_or_allocate_group_slot(group_id_hash, &slot_id, &fresh);
    if (err == -ENOSPC) {
        LOG_ERR("MINT · async · NVS · group slots · full");
        mint_group_send_result(op, BINU_OB_STATUS_NVS_FULL);
        return;
    }
    if (err) {
        LOG_ERR("MINT · async · find_or_allocate_group_slot failed (%d)", err);
        mint_group_send_result(op, BINU_OB_STATUS_INTERNAL);
        return;
    }

    /* 2. 대상 · NVS Key ID. */
    uint16_t nvs_key = (op == BINU_OB_OP_MINT_GKEK)
                            ? key_gkek(slot_id)
                            : key_group_kauthor(slot_id);

    /* 3. 이미 · 존재 · idempotent · OK · TRNG · skip · (동일 · gid · 재-MINT · 안전).
     *    fresh 이면 · 무조건 · 새로 · TRNG · 생성. */
    if (!fresh) {
        uint8_t existing[BINU_OB_KEY_LEN];
        int rc = binu_ob_nvs_read_key(nvs_key, existing);
        if (rc == 0) {
            memset(existing, 0, sizeof(existing));
            LOG_INF("MINT (op=0x%02X) · async · existing key · slot=%u · idempotent OK",
                    op, slot_id);
            mint_group_send_result(op, BINU_OB_STATUS_OK);
            return;
        }
        /* rc == -ENOENT · fall through → · 새 · TRNG. */
    }

    /* 4. TRNG · 32B. */
    uint8_t new_key[BINU_OB_KEY_LEN];
    err = trng_read_32(new_key);
    if (err) {
        LOG_ERR("MINT · async · TRNG failed (%d)", err);
        mint_group_send_result(op, BINU_OB_STATUS_INTERNAL);
        return;
    }

    /* 5. NVS · write. */
    err = binu_ob_nvs_write_key(nvs_key, new_key);
    memset(new_key, 0, sizeof(new_key));
    if (err) {
        LOG_ERR("MINT · async · NVS write failed slot=%u nvs_key=0x%04X err=%d",
                slot_id, nvs_key, err);
        mint_group_send_result(op, BINU_OB_STATUS_INTERNAL);
        return;
    }

    LOG_INF("MINT (op=0x%02X) · async · slot=%u · nvs_key=0x%04X · minted",
            op, slot_id, nvs_key);
    mint_group_send_result(op, BINU_OB_STATUS_OK);
}

/**
 * MINT · 공용 · 진입점 · op 만 · 분기 · 나머지 · 동일.
 */
static int dispatch_mint_async(uint8_t op,
                                 const uint8_t *req_payload, size_t req_len,
                                 uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN) {
        LOG_WRN("MINT (op=0x%02X) · payload len mismatch · got=%zu expected=%d",
                op, req_len, BINU_OB_GROUP_ID_HASH_LEN);
        return write_error_resp(op, BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }

    if (k_work_is_pending(&g_mint_group_job.work)) {
        LOG_WRN("MINT (op=0x%02X) · previous · async · job · pending · busy", op);
        return write_error_resp(op, BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    g_mint_group_job.op = op;
    memcpy(g_mint_group_job.group_id_hash, req_payload, BINU_OB_GROUP_ID_HASH_LEN);

    int err = k_work_submit(&g_mint_group_job.work);
    if (err < 0) {
        LOG_ERR("MINT (op=0x%02X) · k_work_submit failed (%d)", op, err);
        return write_error_resp(op, BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    LOG_INF("MINT (op=0x%02X) · async · dispatched", op);
    /* resp_len=0 · signals · ble_control_service · to · skip · immediate · notify. */
    *resp_len = 0;
    return 0;
}

/* ─── Sub-Handlers ───────────────────────────────────────────── */

static int handle_mint_gkek(const uint8_t *p, size_t n,
                             uint8_t *r, size_t rm, size_t *rl)
{
    return dispatch_mint_async(BINU_OB_OP_MINT_GKEK, p, n, r, rm, rl);
}

/* HKDF · info · 문자열 · GKEK · 배포용 · 규약 v1 (2026-08-03 결정 · Option 2). */
#define HKDF_INFO_GKEK_WRAP     "P2E_GKEK_WRAP_v1"
#define HKDF_INFO_GKEK_WRAP_LEN 16

/**
 * OP=0x51 · WRAP_GKEK_FOR_PEER · Alice module → Dave · GKEK · 배포용 봉인.
 *
 * 요청 payload = [group_id_hash(32)][peer_x25519_pub(32)]  · 64B
 * 응답 payload = [eph_x25519_pub(32)][nonce(12)][ct(32)][tag(16)]  · 92B (+4 header = 96B)
 *
 * peer_x25519_pub · 은 · 앱 · 층 · 에서 · 이미 · Ed25519 → X25519 · 변환 · 완료 · 후 ·
 * 전달 (birational). module · 은 · 이 · 32B · X25519 · pub · 로 · 직접 · ECDH.
 *
 * 크립토:
 *   eph_priv, eph_pub = X25519 keygen
 *   shared = X25519_ECDH(eph_priv, peer_x25519_pub)
 *   session_key = HKDF-SHA256(secret=shared, salt=zero32, info="P2E_GKEK_WRAP_v1") · 32B
 *   nonce = TRNG 12B
 *   ct||tag = AES-256-GCM(session_key, nonce, aad=empty).encrypt(GKEK)
 *   response = eph_pub || nonce || ct || tag
 */
static int handle_wrap_gkek_for_peer(const uint8_t *req_payload, size_t req_len,
                                       uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN + 32) {
        LOG_WRN("WRAP_GKEK · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_GROUP_ID_HASH_LEN + 32);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash        = req_payload;
    const uint8_t *peer_x25519_pub = req_payload + BINU_OB_GROUP_ID_HASH_LEN;

    const size_t body_len = 32 + 12 + BINU_OB_KEY_LEN + 16;  /* 92 */
    if (resp_max < 4 + body_len) {
        LOG_ERR("WRAP_GKEK · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 1. group slot · 조회. */
    uint16_t slot_id = 0;
    int err = find_group(gid_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("WRAP_GKEK · unknown group");
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("WRAP_GKEK · find_group failed (%d)", err);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 2. GKEK · 로드. */
    uint8_t gkek[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_gkek(slot_id), gkek);
    if (err) {
        LOG_ERR("WRAP_GKEK · NVS read GKEK failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }

    /* 3. Ephemeral · X25519 keypair. */
    uint8_t eph_priv[32];
    uint8_t eph_pub[32];
    err = group_generate_ephem_x25519(eph_priv, eph_pub);
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        LOG_ERR("WRAP_GKEK · X25519 keygen failed (%d)", err);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 4. ECDH(eph_priv, peer_x25519_pub) → shared secret. */
    uint8_t shared[32];
    err = group_x25519_ecdh(eph_priv, peer_x25519_pub, shared);
    memset(eph_priv, 0, sizeof(eph_priv));
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        memset(shared, 0, sizeof(shared));
        LOG_ERR("WRAP_GKEK · X25519 ECDH failed (%d)", err);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 5. HKDF-SHA256 · session_key 32B. */
    static const uint8_t zero_salt[32] = {0};
    uint8_t session_key[32];
    err = group_hkdf_sha256(shared, sizeof(shared),
                              zero_salt, sizeof(zero_salt),
                              (const uint8_t *)HKDF_INFO_GKEK_WRAP,
                              HKDF_INFO_GKEK_WRAP_LEN,
                              session_key, sizeof(session_key));
    memset(shared, 0, sizeof(shared));
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        memset(session_key, 0, sizeof(session_key));
        LOG_ERR("WRAP_GKEK · HKDF failed (%d)", err);
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 6. TRNG · 12B · nonce. */
    uint8_t nonce[12];
    err = trng_read_bytes(nonce, sizeof(nonce));
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        memset(session_key, 0, sizeof(session_key));
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 7. AES-256-GCM encrypt · GKEK · AAD 없음. */
    uint8_t ct_tag[BINU_OB_KEY_LEN + 16];
    size_t ct_tag_len = 0;
    err = group_aes_gcm_encrypt(session_key, nonce, sizeof(nonce),
                                  NULL, 0,
                                  gkek, BINU_OB_KEY_LEN,
                                  ct_tag, sizeof(ct_tag), &ct_tag_len);
    memset(gkek, 0, sizeof(gkek));
    memset(session_key, 0, sizeof(session_key));
    if (err || ct_tag_len != sizeof(ct_tag)) {
        LOG_ERR("WRAP_GKEK · gcm encrypt failed err=%d len=%zu", err, ct_tag_len);
        memset(ct_tag, 0, sizeof(ct_tag));
        return write_error_resp(BINU_OB_OP_WRAP_GKEK_FOR_PEER,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 8. 응답 · [eph_pub(32) | nonce(12) | ct(32) | tag(16)]. */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_WRAP_GKEK_FOR_PEER;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, eph_pub, 32);
    memcpy(resp_out + 4 + 32, nonce, 12);
    memcpy(resp_out + 4 + 32 + 12, ct_tag, sizeof(ct_tag));
    *resp_len = 4 + body_len;

    memset(nonce, 0, sizeof(nonce));
    memset(ct_tag, 0, sizeof(ct_tag));

    LOG_INF("WRAP_GKEK · slot=%u · 92B wrap · delivered · for peer", slot_id);
    return 0;
}

/**
 * OP=0x52 · INSTALL_GKEK · Dave module · Alice 로부터 받은 GKEK wrap · 자기 NVS 저장.
 *
 * 요청 payload = [group_id_hash(32)][wrap(92)]  · 총 124B
 *   wrap = [eph_x25519_pub(32)][nonce(12)][ct(32)][tag(16)]
 * 응답 payload = (없음 · ack only)
 *
 * 크립토:
 *   my_x25519_scalar = SHA-512(identity_priv_seed)[0..32] clamped (RFC 7748)
 *   shared = X25519_ECDH(my_x25519_scalar, eph_pub)
 *   session_key = HKDF-SHA256(secret=shared, salt=zero32, info="P2E_GKEK_WRAP_v1")
 *   gkek = AES-256-GCM(session_key, nonce, aad=empty).decrypt(ct||tag)
 *   → NVS 저장 · slot · find-or-allocate · key_gkek(slot).
 *
 * tag 실패 · AUTH_FAIL · MITM 방어. group_id 는 앱 계층에서 이미 signature 검증 완료
 * 라는 전제. wrap · 자체 · signature 는 wire 에 포함되지 않음 (신뢰: Alice 서명은
 * 서버 라우터가 검증하고 pass · MVP · Phase 3 에서 원격 검증 옵션).
 */
static int handle_install_gkek(const uint8_t *req_payload, size_t req_len,
                                 uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    const size_t wrap_len = 32 + 12 + BINU_OB_KEY_LEN + 16;  /* 92 */
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN + wrap_len) {
        LOG_WRN("INSTALL_GKEK · payload len mismatch · got=%zu expected=%zu",
                req_len, BINU_OB_GROUP_ID_HASH_LEN + wrap_len);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash    = req_payload;
    const uint8_t *wrap_start  = req_payload + BINU_OB_GROUP_ID_HASH_LEN;
    const uint8_t *eph_pub     = wrap_start;
    const uint8_t *wrap_nonce  = wrap_start + 32;
    const uint8_t *wrap_ct_tag = wrap_start + 32 + 12;
    const size_t   ct_tag_len  = BINU_OB_KEY_LEN + 16;

    /* 1. identity_priv seed · 로드 · X25519 scalar 파생. */
    uint8_t identity_seed[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, identity_seed);
    if (err) {
        LOG_ERR("INSTALL_GKEK · NVS read identity_priv failed (%d)", err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    uint8_t my_x25519_scalar[32];
    err = group_ed25519_seed_to_x25519_scalar(identity_seed, my_x25519_scalar);
    memset(identity_seed, 0, sizeof(identity_seed));
    if (err) {
        memset(my_x25519_scalar, 0, sizeof(my_x25519_scalar));
        LOG_ERR("INSTALL_GKEK · ed25519→x25519 scalar failed (%d)", err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 2. ECDH · 자기 X25519 scalar · × · eph_pub → shared secret. */
    uint8_t shared[32];
    err = group_x25519_ecdh(my_x25519_scalar, eph_pub, shared);
    memset(my_x25519_scalar, 0, sizeof(my_x25519_scalar));
    if (err) {
        memset(shared, 0, sizeof(shared));
        LOG_ERR("INSTALL_GKEK · X25519 ECDH failed (%d)", err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 3. HKDF-SHA256 · session_key 32B · WRAP · 와 · 대칭 · 계산. */
    static const uint8_t zero_salt[32] = {0};
    uint8_t session_key[32];
    err = group_hkdf_sha256(shared, sizeof(shared),
                              zero_salt, sizeof(zero_salt),
                              (const uint8_t *)HKDF_INFO_GKEK_WRAP,
                              HKDF_INFO_GKEK_WRAP_LEN,
                              session_key, sizeof(session_key));
    memset(shared, 0, sizeof(shared));
    if (err) {
        memset(session_key, 0, sizeof(session_key));
        LOG_ERR("INSTALL_GKEK · HKDF failed (%d)", err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 4. AES-256-GCM decrypt · GKEK 32B · tag 실패 · AUTH_FAIL. */
    uint8_t gkek[BINU_OB_KEY_LEN];
    size_t pt_len = 0;
    err = group_aes_gcm_decrypt(session_key, wrap_nonce, 12,
                                  NULL, 0,
                                  wrap_ct_tag, ct_tag_len,
                                  gkek, sizeof(gkek), &pt_len);
    memset(session_key, 0, sizeof(session_key));
    if (err == -EBADMSG || (err == 0 && pt_len != BINU_OB_KEY_LEN)) {
        LOG_WRN("INSTALL_GKEK · GCM decrypt tag mismatch · MITM or wrong peer");
        memset(gkek, 0, sizeof(gkek));
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_AUTH_FAIL, resp_out, resp_max, resp_len);
    }
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 5. group slot · find-or-allocate · GKEK · NVS 저장.
     *    이미 있으면 · 덮어씀 · (rotated / re-issued · 시나리오). */
    uint16_t slot_id = 0;
    bool fresh = false;
    err = find_or_allocate_group_slot(gid_hash, &slot_id, &fresh);
    if (err == -ENOSPC) {
        memset(gkek, 0, sizeof(gkek));
        LOG_ERR("INSTALL_GKEK · NVS · group slots · full");
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_NVS_FULL, resp_out, resp_max, resp_len);
    }
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        LOG_ERR("INSTALL_GKEK · find_or_allocate_group_slot failed (%d)", err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    err = binu_ob_nvs_write_key(key_gkek(slot_id), gkek);
    memset(gkek, 0, sizeof(gkek));
    if (err) {
        LOG_ERR("INSTALL_GKEK · NVS write GKEK failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_INSTALL_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    LOG_INF("INSTALL_GKEK · slot=%u · fresh=%d · GKEK · stored", slot_id, fresh);
    return write_error_resp(BINU_OB_OP_INSTALL_GKEK, BINU_OB_STATUS_OK,
                             resp_out, resp_max, resp_len);
}

/**
 * OP=0x53 · DESTROY_GKEK · GKEK · zeroize · (K_author · 는 · 유지 · 그룹 · 재활성 · 대비).
 * OP=0x55 · DESTROY_GROUP_KAUTHOR · K_author · zeroize · (GKEK · 는 · 유지).
 * 둘 · 다 · 없어도 · idempotent · OK.
 * slot · 자체 · 는 · index · 에 · 남김 · (Phase 3 · compaction · 대상).
 */
static int handle_destroy_common(uint8_t op,
                                    const uint8_t *req_payload, size_t req_len,
                                    uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN) {
        LOG_WRN("DESTROY (op=0x%02X) · payload len mismatch · got=%zu expected=%d",
                op, req_len, BINU_OB_GROUP_ID_HASH_LEN);
        return write_error_resp(op, BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash = req_payload;

    uint16_t slot_id = 0;
    int err = find_group(gid_hash, &slot_id);
    if (err == -1) {
        /* 없어도 · idempotent · OK. */
        LOG_INF("DESTROY (op=0x%02X) · group · not · found · noop", op);
        return write_error_resp(op, BINU_OB_STATUS_OK, resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("DESTROY (op=0x%02X) · find_group failed (%d)", op, err);
        return write_error_resp(op, BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    uint16_t nvs_key = (op == BINU_OB_OP_DESTROY_GKEK)
                            ? key_gkek(slot_id)
                            : key_group_kauthor(slot_id);
    /* zeroize · 실패 · 를 · 삼키고 · OK · 를 · 주면 · 앱 · 은 · 폭파 · 됐다고 · 믿는데
     * 키 · 는 · 살아 · 있다. 폭파 · op · 에서 · 가장 · 나쁜 · 거짓말 · 이라 · 전파한다. */
    err = binu_ob_nvs_zeroize_key(nvs_key);
    if (err) {
        LOG_ERR("DESTROY (op=0x%02X) · zeroize 실패 · nvs_key=0x%04X (%d)", op, nvs_key, err);
        return write_error_resp(op, BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    LOG_INF("DESTROY (op=0x%02X) · slot=%u · nvs_key=0x%04X · zeroized",
            op, slot_id, nvs_key);
    return write_error_resp(op, BINU_OB_STATUS_OK, resp_out, resp_max, resp_len);
}

static int handle_destroy_gkek(const uint8_t *p, size_t n,
                                 uint8_t *r, size_t rm, size_t *rl)
{
    return handle_destroy_common(BINU_OB_OP_DESTROY_GKEK, p, n, r, rm, rl);
}

static int handle_mint_group_kauthor(const uint8_t *p, size_t n,
                                       uint8_t *r, size_t rm, size_t *rl)
{
    return dispatch_mint_async(BINU_OB_OP_MINT_GROUP_KAUTHOR, p, n, r, rm, rl);
}

static int handle_destroy_group_kauthor(const uint8_t *p, size_t n,
                                           uint8_t *r, size_t rm, size_t *rl)
{
    return handle_destroy_common(BINU_OB_OP_DESTROY_GROUP_KAUTHOR, p, n, r, rm, rl);
}

/**
 * OP=0x56 · SEAL_KAUTHOR_UNDER_GKEK · 자기 K_author 를 GKEK 로 봉인 · 서버 저장용.
 *
 * 요청 payload = [group_id_hash(32)]                       · 32B
 * 응답 payload = [nonce(12) || ciphertext(32) || tag(16)]  · 60B (wrap)
 *
 * TRNG · 12B · nonce · 매 · 호출 · 새로 · 생성 · (GKEK · 장기 키 · nonce 재사용 방지).
 * AAD · 없음 · docs/PHASE2_GOLDEN_VECTORS.md § P2-E · 규약.
 * K_seal 봉인 · TBD · 지금은 · NVS raw · GKEK / K_author · 읽기 · (session AEAD · Char 3
 * 층 · 이미 · 봉인 · 앱-모듈 · 왕복 · 은 · 안전).
 */
static int handle_seal_kauthor_under_gkek(const uint8_t *req_payload, size_t req_len,
                                             uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN) {
        LOG_WRN("SEAL_KAUTHOR · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_GROUP_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash = req_payload;

    /* wrap · 60B · = · nonce(12) + ct(32) + tag(16). */
    const size_t body_len = 12 + BINU_OB_KEY_LEN + 16;
    if (resp_max < 4 + body_len) {
        LOG_ERR("SEAL_KAUTHOR · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 1. group slot · 조회. */
    uint16_t slot_id = 0;
    int err = find_group(gid_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("SEAL_KAUTHOR · unknown group");
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("SEAL_KAUTHOR · find_group failed (%d)", err);
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 2. GKEK · 로드. */
    uint8_t gkek[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_gkek(slot_id), gkek);
    if (err) {
        LOG_ERR("SEAL_KAUTHOR · NVS read GKEK failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }

    /* 3. K_author · (per-group) · 로드. */
    uint8_t k_author[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_group_kauthor(slot_id), k_author);
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        LOG_ERR("SEAL_KAUTHOR · NVS read K_author failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }

    /* 4. TRNG · 12B · nonce · 매 호출 새로. */
    uint8_t nonce[12];
    err = trng_read_bytes(nonce, sizeof(nonce));
    if (err) {
        memset(gkek, 0, sizeof(gkek));
        memset(k_author, 0, sizeof(k_author));
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 5. AES-256-GCM · encrypt · AAD 없음 · ct||tag = 48B · resp[16..64] 위치. */
    uint8_t ct_tag[BINU_OB_KEY_LEN + 16];
    size_t ct_tag_len = 0;
    err = group_aes_gcm_encrypt(gkek, nonce, sizeof(nonce),
                                  NULL, 0,
                                  k_author, BINU_OB_KEY_LEN,
                                  ct_tag, sizeof(ct_tag), &ct_tag_len);
    memset(gkek, 0, sizeof(gkek));
    memset(k_author, 0, sizeof(k_author));
    if (err || ct_tag_len != sizeof(ct_tag)) {
        LOG_ERR("SEAL_KAUTHOR · gcm encrypt failed err=%d len=%zu", err, ct_tag_len);
        return write_error_resp(BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 6. 응답 · [nonce(12) || ct(32) || tag(16)]. */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, nonce, 12);
    memcpy(resp_out + 4 + 12, ct_tag, sizeof(ct_tag));
    *resp_len = 4 + body_len;

    memset(nonce, 0, sizeof(nonce));
    memset(ct_tag, 0, sizeof(ct_tag));

    LOG_INF("SEAL_KAUTHOR · slot=%u · 60B wrap · delivered", slot_id);
    return 0;
}

/**
 * OP=0x57 · UNWRAP_KAUTHOR_UNDER_GKEK · 상대 K_author wrap 을 자기 GKEK 로 복호.
 *
 * 요청 payload = [group_id_hash(32)][wrap(60)]  · 총 92B
 * 응답 payload = [k_author(32)]                 · 32B
 *
 * wrap · 앞 · 12B · = · nonce · 나머지 · 48B · = · ciphertext||tag.
 * tag 실패 · AUTH_FAIL · 앱 · fail-closed.
 */
static int handle_unwrap_kauthor_under_gkek(const uint8_t *req_payload, size_t req_len,
                                               uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    const size_t wrap_len = 12 + BINU_OB_KEY_LEN + 16;  /* 60 */
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN + wrap_len) {
        LOG_WRN("UNWRAP_KAUTHOR · payload len mismatch · got=%zu expected=%zu",
                req_len, BINU_OB_GROUP_ID_HASH_LEN + wrap_len);
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash    = req_payload;
    const uint8_t *wrap_nonce  = req_payload + BINU_OB_GROUP_ID_HASH_LEN;
    const uint8_t *wrap_ct_tag = wrap_nonce + 12;
    const size_t   ct_tag_len  = BINU_OB_KEY_LEN + 16;

    const size_t body_len = BINU_OB_KEY_LEN;
    if (resp_max < 4 + body_len) {
        LOG_ERR("UNWRAP_KAUTHOR · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 1. group slot · 조회. */
    uint16_t slot_id = 0;
    int err = find_group(gid_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("UNWRAP_KAUTHOR · unknown group");
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("UNWRAP_KAUTHOR · find_group failed (%d)", err);
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 2. GKEK · 로드. */
    uint8_t gkek[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_gkek(slot_id), gkek);
    if (err) {
        LOG_ERR("UNWRAP_KAUTHOR · NVS read GKEK failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }

    /* 3. AES-256-GCM decrypt · AAD 없음. */
    uint8_t k_author[BINU_OB_KEY_LEN];
    size_t pt_len = 0;
    err = group_aes_gcm_decrypt(gkek, wrap_nonce, 12,
                                  NULL, 0,
                                  wrap_ct_tag, ct_tag_len,
                                  k_author, sizeof(k_author), &pt_len);
    memset(gkek, 0, sizeof(gkek));
    if (err == -EBADMSG || (err == 0 && pt_len != BINU_OB_KEY_LEN)) {
        LOG_WRN("UNWRAP_KAUTHOR · GCM decrypt failed · tag mismatch");
        memset(k_author, 0, sizeof(k_author));
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_AUTH_FAIL, resp_out, resp_max, resp_len);
    }
    if (err) {
        memset(k_author, 0, sizeof(k_author));
        return write_error_resp(BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    /* 4. 응답 · [k_author(32)]. session AEAD · Char 3 층에서 봉인. */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, k_author, BINU_OB_KEY_LEN);
    *resp_len = 4 + body_len;

    memset(k_author, 0, sizeof(k_author));

    LOG_INF("UNWRAP_KAUTHOR · slot=%u · K_author · delivered", slot_id);
    return 0;
}

/**
 * OP=0x58 · GET_MY_GROUP_KAUTHOR · Alice 자기 K_author raw 32B 반환.
 *
 * 요청 payload = [group_id_hash(32)]  · 32B
 * 응답 payload = [k_author(32)]       · 32B
 *
 * 1:1 · GET_KAUTHOR (0x30 · k_author.c handle_get_kauthor) 와 · 완전 · 정합.
 * Alice · SQLCipher · 메시지 · 재봉인 (§ 4.5) · 재료 · 획득 · 경로. session AEAD
 * (Char 3 · 층) · 이 · 32B · 를 · 앱-모듈 · 왕복 · 봉인 · plaintext · 노출 · 없음.
 */
static int handle_get_my_group_kauthor(const uint8_t *req_payload, size_t req_len,
                                          uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_GROUP_ID_HASH_LEN) {
        LOG_WRN("GET_MY_GROUP_KAUTHOR · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_GROUP_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_GET_MY_GROUP_KAUTHOR,
                                 BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
    const uint8_t *gid_hash = req_payload;

    if (resp_max < 4 + BINU_OB_KEY_LEN) {
        LOG_ERR("GET_MY_GROUP_KAUTHOR · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    uint16_t slot_id = 0;
    int err = find_group(gid_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("GET_MY_GROUP_KAUTHOR · unknown group");
        return write_error_resp(BINU_OB_OP_GET_MY_GROUP_KAUTHOR,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("GET_MY_GROUP_KAUTHOR · find_group failed (%d)", err);
        return write_error_resp(BINU_OB_OP_GET_MY_GROUP_KAUTHOR,
                                 BINU_OB_STATUS_INTERNAL, resp_out, resp_max, resp_len);
    }

    uint8_t k_author[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_group_kauthor(slot_id), k_author);
    if (err) {
        LOG_ERR("GET_MY_GROUP_KAUTHOR · NVS read K_author failed slot=%u err=%d",
                slot_id, err);
        return write_error_resp(BINU_OB_OP_GET_MY_GROUP_KAUTHOR,
                                 BINU_OB_STATUS_UNKNOWN_ROOM, resp_out, resp_max, resp_len);
    }

    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_MY_GROUP_KAUTHOR;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = BINU_OB_KEY_LEN;
    memcpy(resp_out + 4, k_author, BINU_OB_KEY_LEN);
    *resp_len = 4 + BINU_OB_KEY_LEN;

    memset(k_author, 0, sizeof(k_author));

    LOG_INF("GET_MY_GROUP_KAUTHOR · slot=%u · K_author · delivered", slot_id);
    return 0;
}

/* ─── Public · Dispatcher ───────────────────────────────────────── */

int binu_ob_dispatch_group_kauthor(struct bt_conn *conn, uint8_t op,
                                    const uint8_t *req_payload, size_t req_len,
                                    uint8_t *resp_out, size_t resp_max,
                                    size_t *resp_len)
{
    (void)conn;
    switch (op) {
    case BINU_OB_OP_MINT_GKEK:
        return handle_mint_gkek(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_WRAP_GKEK_FOR_PEER:
        return handle_wrap_gkek_for_peer(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_INSTALL_GKEK:
        return handle_install_gkek(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_DESTROY_GKEK:
        return handle_destroy_gkek(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_MINT_GROUP_KAUTHOR:
        return handle_mint_group_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_DESTROY_GROUP_KAUTHOR:
        return handle_destroy_group_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK:
        return handle_seal_kauthor_under_gkek(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK:
        return handle_unwrap_kauthor_under_gkek(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_GET_MY_GROUP_KAUTHOR:
        return handle_get_my_group_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    default:
        LOG_WRN("group_kauthor · dispatch · unknown · op=0x%02X", op);
        return write_error_resp(op, BINU_OB_STATUS_MALFORMED, resp_out, resp_max, resp_len);
    }
}
