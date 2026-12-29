/* Exercise production bootstrap with real OpenSSL Ed25519 public-key derivation. */
#include "host.h"
#include <openssl/evp.h>
#include <stdio.h>

#define PSA_ECC_FAMILY_TWISTED_EDWARDS 1
#define PSA_KEY_TYPE_ECC_KEY_PAIR(family) (100 + (family))
#define PSA_ALG_PURE_EDDSA 101
#define PSA_KEY_USAGE_SIGN_MESSAGE 8
#define PSA_KEY_USAGE_EXPORT 16
static EVP_PKEY *identity_key;
static unsigned int generated;
static int identity_failure;

static psa_status_t identity_generate(const psa_key_attributes_t *attr,
                                     mbedtls_svc_key_id_t *key)
{
    (void)attr;
    assert(!identity_key);
    if (identity_failure == 1) return -1;
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(EVP_PKEY_ED25519, NULL);
    assert(ctx && EVP_PKEY_keygen_init(ctx) == 1);
    assert(EVP_PKEY_keygen(ctx, &identity_key) == 1);
    EVP_PKEY_CTX_free(ctx);
    generated++;
    *key = 99;
    return PSA_SUCCESS;
}
static psa_status_t identity_import(const psa_key_attributes_t *attr,
    const uint8_t *raw, size_t len, mbedtls_svc_key_id_t *key)
{
    (void)attr;
    assert(!identity_key && len == 32);
    if (identity_failure == 2) return -1;
    identity_key = EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, NULL, raw, len);
    assert(identity_key);
    *key = 99;
    return PSA_SUCCESS;
}
static psa_status_t identity_export_private(mbedtls_svc_key_id_t key,
    uint8_t *out, size_t max, size_t *actual)
{
    assert(key == 99 && identity_key && max == 32);
    if (identity_failure == 3) return -1;
    *actual = max;
    return EVP_PKEY_get_raw_private_key(identity_key, out, actual) == 1 ? 0 : -1;
}
static psa_status_t identity_export_public(mbedtls_svc_key_id_t key,
    uint8_t *out, size_t max, size_t *actual)
{
    assert(key == 99 && identity_key && max == 32);
    if (identity_failure == 4) return -1;
    *actual = max;
    return EVP_PKEY_get_raw_public_key(identity_key, out, actual) == 1 ? 0 : -1;
}
static psa_status_t identity_destroy(mbedtls_svc_key_id_t key)
{
    assert(key == 99 && identity_key);
    EVP_PKEY_free(identity_key);
    identity_key = NULL;
    return PSA_SUCCESS;
}

#define psa_generate_key identity_generate
#define psa_import_key identity_import
#define psa_export_key identity_export_private
#define psa_export_public_key identity_export_public
#define psa_destroy_key identity_destroy
#include "../../src/module_identity.c"
#undef psa_generate_key
#undef psa_import_key
#undef psa_export_key
#undef psa_export_public_key
#undef psa_destroy_key
#include "../../src/nvs_helpers.c"
#include "../../src/module_fsm.c"
bool binu_ob_binding_is_bound(void) { return false; }

static const uint16_t items[] = {BINU_OB_NVS_KEY_IDENTITY_PRIV,
    BINU_OB_NVS_KEY_IDENTITY_PUB, BINU_OB_NVS_KEY_K_SEAL,
    BINU_OB_NVS_KEY_PAIRING_FINGERPRINT};
static struct host_record saved[4];

static void reset_fixture(void)
{
    assert(!identity_key);
    host_reset();
    psa_initialized = false;
    generated = 0;
    identity_failure = 0;
}
static void snapshot(void)
{
    for (size_t i = 0; i < ARRAY_SIZE(items); i++) saved[i] = host_nvs[items[i]];
}
static void assert_preserved(void)
{
    for (size_t i = 0; i < ARRAY_SIZE(items); i++) {
        if (saved[i].len) assert(!memcmp(&saved[i], &host_nvs[items[i]], sizeof(saved[i])));
    }
}
static void assert_complete(void)
{
    for (size_t i = 0; i < ARRAY_SIZE(items); i++) {
        assert(host_nvs[items[i]].len == (i == 3 ? 16 : 32));
    }
    uint8_t pub[32];
    assert(identity_public_from_private(host_nvs[items[0]].data, pub) == 0);
    assert(!memcmp(pub, host_nvs[items[1]].data, sizeof(pub)));
    snapshot();
    unsigned int writes = host_writes, rng = host_random_calls, pairs = generated;
    assert(binu_ob_module_identity_bootstrap() == 0);
    assert(host_writes == writes && host_random_calls == rng && generated == pairs);
    assert_preserved();
    assert(!identity_key);
}

static void test_interrupted_writes(void)
{
    for (size_t cut = 0; cut < ARRAY_SIZE(items); cut++) {
        reset_fixture();
        host_write_error = -EIO;
        host_write_error_slot = items[cut];
        assert(binu_ob_module_identity_bootstrap() == -EIO);
        for (size_t i = 0; i < ARRAY_SIZE(items); i++) {
            assert((host_nvs[items[i]].len != 0) == (i < cut));
        }
        snapshot();
        host_write_error = 0;
        psa_initialized = false; /* reboot, keeping only persisted records */
        unsigned int pairs = generated;
        assert(binu_ob_module_identity_bootstrap() == 0);
        assert(generated == pairs + (cut == 0 ? 1 : 0));
        assert_preserved();
        assert_complete();
    }
}

static void test_existing_items(void)
{
    /* Independently missing recoverable items must not rotate the other values. */
    for (size_t missing = 1; missing < ARRAY_SIZE(items); missing++) {
        reset_fixture();
        assert(binu_ob_module_identity_bootstrap() == 0);
        uint8_t original_pub[32];
        memcpy(original_pub, host_nvs[items[1]].data, sizeof(original_pub));
        host_nvs[items[missing]].len = 0;
        snapshot();
        assert(binu_ob_module_identity_bootstrap() == 0);
        assert_preserved();
        assert(generated == 1);
        assert(!memcmp(original_pub, host_nvs[items[1]].data, sizeof(original_pub)));
        assert_complete();
    }
    /* No replacement identity if the private key is lost or the pair disagrees. */
    for (unsigned int fault = 0; fault < 2; fault++) {
        reset_fixture();
        assert(binu_ob_module_identity_bootstrap() == 0);
        if (fault == 0) host_nvs[items[0]].len = 0;
        else host_nvs[items[1]].data[0] ^= 1;
        snapshot();
        unsigned int writes = host_writes;
        assert(binu_ob_module_identity_bootstrap() == -EIO);
        assert(host_writes == writes && generated == 1);
        assert_preserved();
    }
}

static void test_read_and_crypto_errors(void)
{
    for (size_t item = 0; item < ARRAY_SIZE(items); item++) {
        /* Even on an empty module, a later read error must prevent all writes. */
        reset_fixture();
        host_read_error = -EIO;
        host_read_error_slot = items[item];
        assert(binu_ob_module_identity_bootstrap() == -EIO);
        assert(!host_writes && !generated && !host_random_calls);
        for (unsigned int fault = 0; fault < 3; fault++) {
            reset_fixture();
            assert(binu_ob_module_identity_bootstrap() == 0);
            if (fault == 0) {
                host_read_error = -EIO;
                host_read_error_slot = items[item];
            } else {
                host_nvs[items[item]].len = fault == 1 ? 7 : 40;
            }
            snapshot();
            unsigned int writes = host_writes, rng = host_random_calls;
            assert(binu_ob_module_identity_bootstrap() == -EIO);
            assert(host_writes == writes && host_random_calls == rng && generated == 1);
            assert_preserved();
        }
    }
    for (int fault = 1; fault <= 4; fault++) {
        reset_fixture();
        if (fault == 2) assert(binu_ob_module_identity_bootstrap() == 0);
        snapshot();
        unsigned int writes = host_writes;
        identity_failure = fault;
        assert(binu_ob_module_identity_bootstrap() == -EIO);
        assert(host_writes == writes && !identity_key);
        assert_preserved();
        identity_failure = 0;
        assert(binu_ob_module_identity_bootstrap() == 0);
        assert_complete();
    }
    for (unsigned int call = 1; call <= 2; call++) {
        reset_fixture();
        host_random_fail_call = call;
        assert(binu_ob_module_identity_bootstrap() == -EIO);
        snapshot();
        assert(!host_nvs[call == 1 ? items[2] : items[3]].len);
        host_random_fail_call = 0;
        assert(binu_ob_module_identity_bootstrap() == 0);
        assert_preserved();
        assert_complete();
    }
    reset_fixture();
    host_write_error = 7; /* A short fingerprint write must not report success. */
    host_write_error_slot = items[3];
    assert(binu_ob_module_identity_bootstrap() == -EIO);
    assert(!host_nvs[items[3]].len);
    snapshot();
    host_write_error = 0;
    assert(binu_ob_module_identity_bootstrap() == 0);
    assert_preserved();
    assert_complete();
}

int main(void)
{
    test_interrupted_writes();
    test_existing_items();
    test_read_and_crypto_errors();
    puts("PASS: identity bootstrap resumes every interrupted write, preserves existing keys, validates Ed25519 pair, rejects malformed storage and handles RNG/crypto errors");
    return 0;
}
