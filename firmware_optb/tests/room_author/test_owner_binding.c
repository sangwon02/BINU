#include "host.h"
#include <stdio.h>

/* Compile the whole ownership source. These unrelated operations must never run
 * in binding-load tests; do not substitute a successful signature or entropy API. */
#define PSA_KEY_TYPE_ECC_PUBLIC_KEY(x) (200 + (x))
#define PSA_ECC_FAMILY_TWISTED_EDWARDS 1
#define PSA_ALG_PURE_EDDSA 10
#define PSA_KEY_USAGE_VERIFY_MESSAGE 11
#define MBEDTLS_SVC_KEY_ID_INIT 0
#define PSA_ERROR_INVALID_SIGNATURE (-149)

static psa_status_t psa_verify_message(mbedtls_svc_key_id_t key, int alg,
                                      const uint8_t *msg, size_t msg_len,
                                      const uint8_t *sig, size_t sig_len)
{
    (void)key; (void)alg; (void)msg; (void)msg_len; (void)sig; (void)sig_len;
    assert(false);
    return PSA_ERROR_INVALID_SIGNATURE;
}

static int entropy_get_entropy(const struct device *dev, void *out, size_t len)
{
    (void)dev; (void)out; (void)len;
    assert(false);
    return -EIO;
}

bool binu_ob_auth_current_device_pub(uint8_t out[32])
{
    (void)out;
    assert(false);
    return false;
}

#include "../../src/owner_binding.c"
#include "../../src/session_aead.c"
#include "../../src/module_fsm.c"
#include "../../src/nvs_helpers.c"

int main(void)
{
    const uint8_t owner[32] = {0x42, 0x17};
    host_reset();

    /* First boot: a read failure must report an error, not successful enrollment readiness. */
    host_read_error = -EIO;
    assert(binu_ob_binding_load() == -EIO);
    assert(host_writes == 0);
    host_read_error = 0;
    assert(binu_ob_binding_load() == 0);
    assert(!binu_ob_binding_is_bound());
    assert(binu_ob_binding_device_pub() == NULL);

    assert(binu_ob_nvs_write_key(BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB, owner) == 0);
    assert(binu_ob_binding_load() == 0);
    assert(binu_ob_binding_is_bound() && binu_ob_binding_matches(owner));
    const unsigned int writes = host_writes;

    /* Transient I/O failure preserves both the existing cache and persistent owner. */
    host_read_error = -EIO;
    assert(binu_ob_binding_load() == -EIO);
    assert(binu_ob_binding_is_bound() && binu_ob_binding_matches(owner));
    assert(!memcmp(host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].data, owner, 32));
    assert(host_writes == writes);
    host_read_error = 0;

    /* A short stored value must not partially replace the last known owner. */
    host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].len = 12;
    host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].data[0] ^= 1;
    assert(binu_ob_binding_load() == -EIO);
    assert(binu_ob_binding_is_bound() && binu_ob_binding_matches(owner));
    assert(host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].len == 12);
    assert(host_writes == writes);

    memcpy(host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].data, owner, 32);
    host_nvs[BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB].len = 32;
    assert(binu_ob_binding_load() == 0);
    assert(binu_ob_binding_matches(owner));

    /* Only actual absence permits the unbound state. No Flash writes during loading. */
    assert(nvs_delete(&binu_ob_nvs, BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB) == 0);
    assert(binu_ob_binding_load() == 0);
    assert(!binu_ob_binding_is_bound() && binu_ob_binding_device_pub() == NULL);
    assert(!memcmp(s_device_pub, (uint8_t[32]){0}, 32));
    assert(host_writes == writes);
    puts("PASS: owner load reports I/O/corruption errors, preserves existing registration, and recovers on read success");
    return 0;
}
