#include "host.h"
#include <openssl/evp.h>
#include "module_fsm.h"
#include "ble_control_service.h"
#include "fault_log.h"

struct device host_device;
struct bt_conn host_conn = {1};
struct host_record host_nvs[65536];
unsigned int host_writes, host_random_next, host_notifies;
unsigned int host_random_calls, host_random_fail_call;
int host_write_error, host_read_error, host_delete_error, host_random_error;
int host_read_error_slot = -1;
int host_write_error_slot = -1;
int host_crypto_error, host_notify_error, host_submit_error;
bool host_detach_on_write;
uint8_t host_notification[52];
size_t host_notification_len;
static struct k_work *pending;
static uint8_t imported_key[32];

void host_log(const char *format, ...) { (void)format; }

/* 고장 기록은 test_fault_log.c 가 실제 구현으로 검증한다.  다른 테스트에는 호출 자리만 있으면 된다. */
__attribute__((weak)) bool binu_ob_fault_log_add(uint8_t code, uint8_t sub, uint32_t detail,
                                                 uint32_t detail2)
{ (void)code; (void)sub; (void)detail; (void)detail2; return false; }
__attribute__((weak)) void binu_ob_fault_log_flush(void) {}
__attribute__((weak)) bool binu_ob_fault_log_woke_from_off(void) { return false; }
__attribute__((weak)) int binu_ob_fault_log_handle_get(const uint8_t *body, size_t body_len,
                                                       uint8_t *out, size_t max, size_t *out_len)
{ (void)body; (void)body_len; (void)out; (void)max; (void)out_len; return -EINVAL; }
__attribute__((weak)) int binu_ob_fault_log_handle_ack(const uint8_t *body, size_t body_len,
                                                       uint8_t *out, size_t max, size_t *out_len)
{ (void)body; (void)body_len; (void)out; (void)max; (void)out_len; return -EINVAL; }

int k_mutex_lock(struct k_mutex *m, int timeout)
{
    (void)timeout;
    static pthread_mutex_t init_mutex = PTHREAD_MUTEX_INITIALIZER;
    pthread_mutex_lock(&init_mutex);
    if (!m->initialized) {
        pthread_mutexattr_t attr;
        pthread_mutexattr_init(&attr);
        pthread_mutexattr_settype(&attr, PTHREAD_MUTEX_RECURSIVE);
        pthread_mutex_init(&m->mutex, &attr);
        pthread_mutexattr_destroy(&attr);
        m->initialized = true;
    }
    pthread_mutex_unlock(&init_mutex);
    return pthread_mutex_lock(&m->mutex);
}
void k_mutex_unlock(struct k_mutex *m) { assert(pthread_mutex_unlock(&m->mutex) == 0); }
int k_work_submit(struct k_work *w)
{
    if (host_submit_error) return host_submit_error;
    assert(!pending);
    pending = w;
    return 1;
}
void host_run_work(void)
{
    assert(pending);
    struct k_work *w = pending;
    pending = NULL;
    w->handler(w);
}
struct bt_conn *bt_conn_ref(struct bt_conn *c) { c->refs++; return c; }
void bt_conn_unref(struct bt_conn *c) { assert(c->refs > 1); c->refs--; }
bool device_is_ready(const struct device *d) { (void)d; return true; }
int sys_csrand_get(void *p, size_t len)
{
    host_random_calls++;
    if (host_random_fail_call == host_random_calls) {
        /* A provider may modify the destination before reporting failure. */
        memset(p, 0xa5, len / 2);
        return -EIO;
    }
    if (host_random_error) return host_random_error;
    for (size_t i = 0; i < len; i++) ((uint8_t *)p)[i] = (uint8_t)host_random_next++;
    return 0;
}
ssize_t nvs_read(struct nvs_fs *f, uint16_t id, void *out, size_t len)
{
    (void)f;
    if (host_read_error && (host_read_error_slot < 0 || host_read_error_slot == id)) {
        return host_read_error;
    }
    if (!host_nvs[id].len) return -ENOENT;
    memcpy(out, host_nvs[id].data, len < host_nvs[id].len ? len : host_nvs[id].len);
    return (ssize_t)host_nvs[id].len;
}
ssize_t nvs_write(struct nvs_fs *f, uint16_t id, const void *in, size_t len)
{
    (void)f;
    host_writes++;
    if (host_write_error && (host_write_error_slot < 0 || host_write_error_slot == id)) {
        return host_write_error;
    }
    assert(len <= sizeof(host_nvs[id].data));
    memcpy(host_nvs[id].data, in, len);
    host_nvs[id].len = len;
    if (host_detach_on_write) binu_ob_fsm_set_power(BINU_OB_P_DETACHING);
    return (ssize_t)len;
}
int nvs_delete(struct nvs_fs *f, uint16_t id)
{
    (void)f;
    if (host_delete_error) return host_delete_error;
    host_nvs[id].len = 0;
    return 0;
}
int nvs_mount(struct nvs_fs *f) { (void)f; return 0; }
int flash_area_open(int id, const struct flash_area **a)
{
    (void)id;
    static const struct flash_area area = {0, 32768};
    *a = &area;
    return 0;
}
const struct device *flash_area_get_device(const struct flash_area *a)
{ (void)a; return &host_device; }
int flash_get_page_info_by_offs(const struct device *d, size_t off, struct flash_pages_info *i)
{ (void)d; (void)off; i->size = 4096; return 0; }
void mbedtls_platform_zeroize(void *p, size_t len) { OPENSSL_cleanse(p, len); }
psa_status_t psa_crypto_init(void) { return host_crypto_error; }
psa_status_t psa_hash_compute(int alg, const uint8_t *in, size_t len,
                            uint8_t *out, size_t max, size_t *actual)
{
    assert(alg == PSA_ALG_SHA_256 && max >= 32);
    if (host_crypto_error) return host_crypto_error;
    unsigned int n;
    assert(EVP_Digest(in, len, out, &n, EVP_sha256(), NULL));
    *actual = n;
    return 0;
}
#define ATTRIBUTE_SETTER(name) void name(psa_key_attributes_t *a, int v) { (void)a; (void)v; }
ATTRIBUTE_SETTER(psa_set_key_type)
ATTRIBUTE_SETTER(psa_set_key_bits)
ATTRIBUTE_SETTER(psa_set_key_algorithm)
ATTRIBUTE_SETTER(psa_set_key_usage_flags)
psa_status_t psa_import_key(const psa_key_attributes_t *a, const uint8_t *p,
                          size_t len, mbedtls_svc_key_id_t *key)
{ (void)a; assert(len == 32); memcpy(imported_key, p, 32); *key = 1; return host_crypto_error; }
psa_status_t psa_destroy_key(mbedtls_svc_key_id_t key)
{ assert(key == 1); OPENSSL_cleanse(imported_key, 32); return 0; }
psa_status_t psa_aead_encrypt(AEAD_ARGS)
{
    assert(key == 1 && alg == PSA_ALG_GCM && nonce_len == 12 && max >= len + 16);
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    int n = 0, last = 0;
    assert(EVP_EncryptInit_ex(ctx, EVP_aes_256_gcm(), NULL, imported_key, nonce));
    if (aad_len) assert(EVP_EncryptUpdate(ctx, NULL, &n, aad, (int)aad_len));
    assert(EVP_EncryptUpdate(ctx, out, &n, in, (int)len));
    assert(EVP_EncryptFinal_ex(ctx, out + n, &last));
    assert(EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, 16, out + n + last));
    *actual = (size_t)(n + last + 16);
    EVP_CIPHER_CTX_free(ctx);
    return host_crypto_error;
}
psa_status_t psa_aead_decrypt(AEAD_ARGS)
{
    assert(key == 1 && alg == PSA_ALG_GCM && nonce_len == 12 && len >= 16 && max >= len - 16);
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    int n = 0, last = 0;
    assert(EVP_DecryptInit_ex(ctx, EVP_aes_256_gcm(), NULL, imported_key, nonce));
    if (aad_len) assert(EVP_DecryptUpdate(ctx, NULL, &n, aad, (int)aad_len));
    assert(EVP_DecryptUpdate(ctx, out, &n, in, (int)(len - 16)));
    assert(EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, 16, (void *)(in + len - 16)));
    int ok = EVP_DecryptFinal_ex(ctx, out + n, &last);
    *actual = (size_t)(n + last);
    EVP_CIPHER_CTX_free(ctx);
    return ok && !host_crypto_error ? 0 : -1;
}
int binu_ob_notify_room_author_ciphertext(struct bt_conn *conn, const uint8_t *frame, size_t len)
{
    assert(conn == &host_conn && len <= sizeof(host_notification));
    host_notifies++;
    memcpy(host_notification, frame, len);
    host_notification_len = len;
    return host_notify_error;
}
void host_reset(void)
{
    assert(!pending && host_conn.refs == 1);
    memset(host_nvs, 0, sizeof(host_nvs));
    host_writes = host_random_next = host_notifies = 0;
    host_random_calls = host_random_fail_call = 0;
    host_write_error = host_read_error = host_delete_error = host_random_error = 0;
    host_read_error_slot = -1;
    host_write_error_slot = -1;
    host_crypto_error = host_notify_error = host_submit_error = 0;
    host_detach_on_write = false;
}
