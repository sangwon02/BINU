/*
 * BINU · Option B · Session · AEAD · API.
 * Wire · Spec · § Char 1 · Mutual Auth · 이후 · payload · 봉인.
 */

#ifndef BINU_OB_SESSION_AEAD_H
#define BINU_OB_SESSION_AEAD_H

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

/**
 * Mutual Auth · Verify · 완료 · 시 · 호출 · session_key · 활성화.
 */
int binu_ob_session_activate(const uint8_t key[32]);

/**
 * 세션 · 비활성화 · key · zeroize.
 */
void binu_ob_session_deactivate(void);

bool binu_ob_session_is_active(void);

/* Recursive thread lock. Async operations retain the returned epoch and reject
 * work after disconnect/re-authentication. Never call from an ISR. */
uint64_t binu_ob_session_lock(void);
void binu_ob_session_unlock(void);
/* Invalidate queued work on ownership changes without resetting AEAD counters. */
void binu_ob_session_invalidate_pending(void);

/**
 * AES-256-GCM · 봉인 · direction=1 (모듈 → 앱).
 */
int binu_ob_session_encrypt(const uint8_t *plaintext, size_t plaintext_len,
                              const uint8_t *aad, size_t aad_len,
                              uint8_t *ciphertext_out, size_t ciphertext_max,
                              size_t *ciphertext_len);

/**
 * AES-256-GCM · 복호 · direction=0 (앱 → 모듈).
 */
int binu_ob_session_decrypt(const uint8_t *ciphertext, size_t ciphertext_len,
                              const uint8_t *aad, size_t aad_len,
                              uint8_t *plaintext_out, size_t plaintext_max,
                              size_t *plaintext_len);

#endif /* BINU_OB_SESSION_AEAD_H */
