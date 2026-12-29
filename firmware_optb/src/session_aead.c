/*
 * BINU · Option B · Session · AEAD · Mutual Auth · 이후 · 요청/응답 · 봉인.
 *
 * Wire · Spec · § Char 1 · Mutual Auth · 이후 · 모든 · 요청/응답 · payload · 는
 * · session_key · AES-256-GCM · 로 · 봉인.
 *
 * session_key · = · HKDF-SHA256(
 *     IKM  · = · X25519(app_ephem_priv, module_ephem_pub),
 *     salt · = · 0x00 × 32,
 *     info · = · "binu_ob_session",
 *     L    · = · 32
 * )
 *
 * Nonce · 12B · = · [direction(1B: 0=A→M, 1=M→A)][counter(11B LE)]
 * counter · 매 · notification · 증가.
 *
 * ⚠️ Phase 1 · MVP · 초기 · session AEAD · 비활성 · 팀 · 논의 · 후 · 활성화.
 * 이 · 파일 · 은 · 활성화 · 대비 · API · 골격 · 제공.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <psa/crypto.h>
#include <string.h>
#include <mbedtls/platform_util.h>

#include "opcodes.h"
#include "session_aead.h"

LOG_MODULE_REGISTER(binu_ob_session_aead, LOG_LEVEL_INF);

/* 세션 · 활성화 · 여부 · Mutual Auth · 완료 · 후 · true. */
K_MUTEX_DEFINE(session_mutex);
static uint64_t session_epoch;

uint64_t binu_ob_session_lock(void)
{
    k_mutex_lock(&session_mutex, K_FOREVER);
    return session_epoch;
}

void binu_ob_session_unlock(void)
{
    k_mutex_unlock(&session_mutex);
}

static bool session_active = false;
static uint8_t session_key[32];      /* AES-256 · 세션 · 키 */
static uint64_t counter_a_to_m = 0;  /* 앱 → 모듈 · counter */
static uint64_t counter_m_to_a = 0;  /* 모듈 → 앱 · counter */

/**
 * session_key · 세팅 · Mutual Auth · Verify · 완료 · 시 · 호출.
 * @param key · 32B · HKDF · 파생 · session key
 */
int binu_ob_session_activate(const uint8_t key[32])
{
    binu_ob_session_lock();
    if (session_epoch == UINT64_MAX) {
        binu_ob_session_unlock();
        return -EOVERFLOW;
    }
    session_epoch++;
    memcpy(session_key, key, 32);
    counter_a_to_m = 0;
    counter_m_to_a = 0;
    session_active = true;
    binu_ob_session_unlock();
    LOG_INF("Session · AEAD · activated · counter · reset");
    return 0;
}

/**
 * Session · 비활성화 · 재연결 · 로그아웃 · 시 · 호출.
 */
void binu_ob_session_deactivate(void)
{
    binu_ob_session_lock();
    if (session_epoch != UINT64_MAX) session_epoch++;
    mbedtls_platform_zeroize(session_key, sizeof(session_key));
    counter_a_to_m = 0;
    counter_m_to_a = 0;
    session_active = false;
    binu_ob_session_unlock();
    LOG_INF("Session · AEAD · deactivated · key · zeroized");
}

bool binu_ob_session_is_active(void)
{
    binu_ob_session_lock();
    bool active = session_active;
    binu_ob_session_unlock();
    return active;
}

void binu_ob_session_invalidate_pending(void)
{
    binu_ob_session_lock();
    if (session_epoch == UINT64_MAX) {
        binu_ob_session_deactivate();
    } else {
        session_epoch++;
    }
    binu_ob_session_unlock();
}

/**
 * 12B · nonce · 조립 · [direction(1B)][counter(11B LE)].
 */
static void build_nonce(uint8_t out[12], uint8_t direction, uint64_t counter)
{
    out[0] = direction;
    /* counter · 11 byte · LE · uint64 · 최대 · 값 · 감내. */
    for (int i = 0; i < 8; i++) {
        out[1 + i] = (uint8_t)((counter >> (8 * i)) & 0xFF);
    }
    /* 상위 · 3 byte · 0 · counter · uint64 · 감내. */
    out[9]  = 0;
    out[10] = 0;
    out[11] = 0;
}

/**
 * AES-GCM · 봉인 (모듈 · → · 앱 · direction=1).
 *
 * @param plaintext       · 입력 · 원문
 * @param plaintext_len   · 원문 · 길이
 * @param aad             · Associated data · NULL · 허용
 * @param aad_len         · AAD · 길이
 * @param ciphertext_out  · 출력 · 봉인 (plaintext_len + 16 · tag · 크기 · 필요)
 * @param ciphertext_max  · 출력 · 버퍼 · 최대
 * @param ciphertext_len  · 실 · 출력 · 길이 · (plaintext_len + 16)
 */
static int session_encrypt(const uint8_t *plaintext, size_t plaintext_len,
                              const uint8_t *aad, size_t aad_len,
                              uint8_t *ciphertext_out, size_t ciphertext_max,
                              size_t *ciphertext_len)
{
    if (!session_active) {
        LOG_ERR("session_encrypt · session · not · active");
        return -EACCES;
    }
    if (ciphertext_max < plaintext_len + 16) {
        LOG_ERR("session_encrypt · buffer · too · small");
        return -EINVAL;
    }

    if (counter_m_to_a == UINT64_MAX) return -EOVERFLOW;

    uint8_t nonce[12];
    build_nonce(nonce, 0x01, counter_m_to_a);

    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_ENCRYPT);

    mbedtls_svc_key_id_t key_id;
    st = psa_import_key(&attr, session_key, 32, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("session_encrypt · psa_import_key · failed · (%d)", (int)st);
        return -EIO;
    }

    size_t out_len = 0;
    st = psa_aead_encrypt(key_id, PSA_ALG_GCM,
                           nonce, sizeof(nonce),
                           aad, aad_len,
                           plaintext, plaintext_len,
                           ciphertext_out, ciphertext_max, &out_len);
    psa_destroy_key(key_id);

    if (st != PSA_SUCCESS) {
        LOG_ERR("session_encrypt · psa_aead_encrypt · failed · (%d)", (int)st);
        return -EIO;
    }

    *ciphertext_len = out_len;
    counter_m_to_a++;
    return 0;
}

/**
 * AES-GCM · 복호 (앱 · → · 모듈 · direction=0).
 */
static int session_decrypt(const uint8_t *ciphertext, size_t ciphertext_len,
                              const uint8_t *aad, size_t aad_len,
                              uint8_t *plaintext_out, size_t plaintext_max,
                              size_t *plaintext_len)
{
    if (!session_active) {
        LOG_ERR("session_decrypt · session · not · active");
        return -EACCES;
    }
    if (ciphertext_len < 16) {
        LOG_ERR("session_decrypt · ciphertext · too · short · (< 16 byte tag)");
        return -EINVAL;
    }

    if (counter_a_to_m == UINT64_MAX) return -EOVERFLOW;

    uint8_t nonce[12];
    build_nonce(nonce, 0x00, counter_a_to_m);

    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DECRYPT);

    mbedtls_svc_key_id_t key_id;
    st = psa_import_key(&attr, session_key, 32, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("session_decrypt · psa_import_key · failed · (%d)", (int)st);
        return -EIO;
    }

    size_t out_len = 0;
    st = psa_aead_decrypt(key_id, PSA_ALG_GCM,
                           nonce, sizeof(nonce),
                           aad, aad_len,
                           ciphertext, ciphertext_len,
                           plaintext_out, plaintext_max, &out_len);
    psa_destroy_key(key_id);

    if (st != PSA_SUCCESS) {
        LOG_ERR("session_decrypt · psa_aead_decrypt · failed · (%d) · tag · fail · 또는 · nonce · reuse", (int)st);
        return -EIO;
    }

    *plaintext_len = out_len;
    counter_a_to_m++;
    return 0;
}

int binu_ob_session_encrypt(const uint8_t *input, size_t input_len,
                             const uint8_t *aad, size_t aad_len,
                             uint8_t *output, size_t output_max, size_t *output_len)
{
    binu_ob_session_lock();
    int err = session_encrypt(input, input_len, aad, aad_len,
                              output, output_max, output_len);
    binu_ob_session_unlock();
    return err;
}

int binu_ob_session_decrypt(const uint8_t *input, size_t input_len,
                             const uint8_t *aad, size_t aad_len,
                             uint8_t *output, size_t output_max, size_t *output_len)
{
    binu_ob_session_lock();
    int err = session_decrypt(input, input_len, aad, aad_len,
                              output, output_max, output_len);
    binu_ob_session_unlock();
    return err;
}
