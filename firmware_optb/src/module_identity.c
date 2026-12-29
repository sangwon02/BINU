/*
 * BINU · Option B · Module · Identity · Bootstrap.
 *
 * 첫 부팅 시 PSA 키 생성 및 Zephyr 암호용 난수 API로:
 *   - Ed25519 · identity_priv (32B) · + · identity_pub (32B)
 *   - K_seal (32B · AES-256)
 *   - pairing_fingerprint (16B · TOFU)
 * 를 생성해 NVS에 저장한다. 매 부팅 시 전체 값을 확인하고 중단된 저장을 완료한다.
 *
 * 정본: 팀원버전/docs/BINU_FINAL_ARCHITECTURE.md § 6.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/random/random.h>
#include <mbedtls/platform_util.h>
#include <errno.h>
#include <string.h>

#include <psa/crypto.h>
#include <psa/crypto_extra.h>

#include "opcodes.h"
#include "nvs_helpers.h"

LOG_MODULE_REGISTER(binu_ob_identity, LOG_LEVEL_INF);

/**
 * PSA · Crypto · 초기화 · 성공 여부.
 * mbedtls · PSA · API · Ed25519 · Twisted Edwards255 · CryptoCell · 백엔드.
 */
static bool psa_initialized = false;

static int psa_init_once(void)
{
    if (psa_initialized) return 0;
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) {
        LOG_ERR("psa_crypto_init failed (%d)", (int)st);
        return -EIO;
    }
    psa_initialized = true;
    return 0;
}

/**
 * Ed25519 · keypair · PSA · Twisted Edwards255 · 생성.
 * @param out_priv  32B · raw · Ed25519 · private key
 * @param out_pub   32B · raw · Ed25519 · public key
 */
static int generate_ed25519_keypair(uint8_t out_priv[32], uint8_t out_pub[32])
{
    int rc = psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE | PSA_KEY_USAGE_EXPORT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_generate_key(&attr, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("psa_generate_key(Ed25519) failed (%d)", (int)st);
        return -EIO;
    }

    size_t out_len = 0;
    st = psa_export_key(key_id, out_priv, 32, &out_len);
    if (st != PSA_SUCCESS || out_len != 32) {
        LOG_ERR("psa_export_key(priv) failed st=%d len=%zu", (int)st, out_len);
        psa_destroy_key(key_id);
        return -EIO;
    }

    st = psa_export_public_key(key_id, out_pub, 32, &out_len);
    if (st != PSA_SUCCESS || out_len != 32) {
        LOG_ERR("psa_export_public_key failed st=%d len=%zu", (int)st, out_len);
        psa_destroy_key(key_id);
        return -EIO;
    }

    psa_destroy_key(key_id);
    return 0;
}

/* Recover the public key from the stored private key without changing identity. */
static int identity_public_from_private(const uint8_t priv[32], uint8_t pub[32])
{
    int err = psa_init_once();
    if (err) return err;
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);
    mbedtls_svc_key_id_t key_id;
    if (psa_import_key(&attr, priv, 32, &key_id) != PSA_SUCCESS) return -EIO;
    size_t len = 0;
    psa_status_t st = psa_export_public_key(key_id, pub, 32, &len);
    psa_destroy_key(key_id);
    return st == PSA_SUCCESS && len == 32 ? 0 : -EIO;
}

/* Read every item before writing anything. Only actual absence is recoverable;
 * I/O errors and malformed lengths must not trigger replacement of stored keys. */
int binu_ob_module_identity_bootstrap(void)
{
    uint8_t priv[32] = {0}, pub[32] = {0}, derived_pub[32] = {0};
    uint8_t k_seal[32] = {0}, fp[BINU_OB_PAIRING_FP_LEN] = {0};
    int reads[] = {
        binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, priv),
        binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PUB, pub),
        binu_ob_nvs_read_key(BINU_OB_NVS_KEY_K_SEAL, k_seal),
        binu_ob_nvs_read_pairing_fp(fp),
    };
    int err = 0;
    for (size_t i = 0; i < ARRAY_SIZE(reads); i++) {
        if (reads[i] != 0 && reads[i] != -ENOENT) {
            LOG_ERR("Identity bootstrap item %u read failed (%d)", (unsigned int)i, reads[i]);
            err = reads[i];
            goto cleanup;
        }
    }

    if (reads[0] == -ENOENT) {
        /* Private key is committed first. Other existing items without it are
         * not an interrupted first boot; generating a new identity is unsafe. */
        if (reads[1] == 0 || reads[2] == 0 || reads[3] == 0) {
            LOG_ERR("Identity private key missing while other bootstrap items exist");
            err = -EIO;
            goto cleanup;
        }
        err = generate_ed25519_keypair(priv, pub);
        if (err) goto cleanup;
        err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, priv);
        if (err) goto cleanup;
    } else {
        err = identity_public_from_private(priv, derived_pub);
        if (err) goto cleanup;
        if (reads[1] == 0 && memcmp(pub, derived_pub, sizeof(pub))) {
            LOG_ERR("Stored identity public/private keys do not match");
            err = -EIO;
            goto cleanup;
        }
        memcpy(pub, derived_pub, sizeof(pub));
    }

    if (reads[1] == -ENOENT) {
        err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_IDENTITY_PUB, pub);
        if (err) goto cleanup;
    }
    if (reads[2] == -ENOENT) {
        err = sys_csrand_get(k_seal, sizeof(k_seal));
        if (err) goto cleanup;
        err = binu_ob_nvs_write_key(BINU_OB_NVS_KEY_K_SEAL, k_seal);
        if (err) goto cleanup;
    }
    if (reads[3] == -ENOENT) {
        err = sys_csrand_get(fp, sizeof(fp));
        if (err) goto cleanup;
        err = binu_ob_nvs_write_pairing_fp(fp);
        if (err) goto cleanup;
    }
    LOG_INF("Module identity bootstrap complete; all items checked");

cleanup:
    mbedtls_platform_zeroize(priv, sizeof(priv));
    mbedtls_platform_zeroize(pub, sizeof(pub));
    mbedtls_platform_zeroize(derived_pub, sizeof(derived_pub));
    mbedtls_platform_zeroize(k_seal, sizeof(k_seal));
    mbedtls_platform_zeroize(fp, sizeof(fp));
    return err;
}
