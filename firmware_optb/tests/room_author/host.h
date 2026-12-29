/* Host adapters: real OpenSSL SHA-256/AES-GCM; simulated Zephyr I/O. */
#ifndef BINU_TEST_HOST_H
#define BINU_TEST_HOST_H
#include <assert.h>
#include <errno.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <pthread.h>

#define ARG_UNUSED(x) (void)(x)
#define ARRAY_SIZE(x) (sizeof(x) / sizeof((x)[0]))
#define LOG_MODULE_REGISTER(...)
#define LOG_LEVEL_INF 0
#define LOG_INF(...) host_log(__VA_ARGS__)
#define LOG_ERR(...) host_log(__VA_ARGS__)
#define LOG_WRN(...) host_log(__VA_ARGS__)
#define LOG_PANIC() ((void)0)
void host_log(const char *format, ...);
#define K_FOREVER 0
#define __noinit
#define CODE_UNREACHABLE __builtin_unreachable()
struct k_spinlock { int unused; };
typedef int k_spinlock_key_t;
static inline k_spinlock_key_t k_spin_lock(struct k_spinlock *l) { (void)l; return 0; }
static inline void k_spin_unlock(struct k_spinlock *l, k_spinlock_key_t k) { (void)l; (void)k; }
struct k_mutex { pthread_mutex_t mutex; bool initialized; };
#define K_MUTEX_DEFINE(name) struct k_mutex name
int k_mutex_lock(struct k_mutex *mutex, int timeout);
void k_mutex_unlock(struct k_mutex *mutex);
struct k_work { void (*handler)(struct k_work *); };
#define K_WORK_DEFINE(name, fn) struct k_work name = { fn }
int k_work_submit(struct k_work *work);
void host_run_work(void);
typedef int atomic_t;
static inline bool atomic_cas(atomic_t *v, int old, int next)
{ return __atomic_compare_exchange_n(v, &old, next, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); }
static inline void atomic_clear(atomic_t *v) { __atomic_store_n(v, 0, __ATOMIC_SEQ_CST); }

struct bt_conn { unsigned int refs; };
struct bt_conn *bt_conn_ref(struct bt_conn *conn);
void bt_conn_unref(struct bt_conn *conn);
struct device { int unused; };
extern struct device host_device;
#define DT_CHOSEN(x) 0
#define DEVICE_DT_GET(x) (&host_device)
bool device_is_ready(const struct device *device);
int sys_csrand_get(void *out, size_t len);
struct nvs_fs { const struct device *flash_device; size_t offset, sector_size, sector_count; };
ssize_t nvs_read(struct nvs_fs *fs, uint16_t id, void *out, size_t len);
ssize_t nvs_write(struct nvs_fs *fs, uint16_t id, const void *in, size_t len);
int nvs_delete(struct nvs_fs *fs, uint16_t id);
int nvs_mount(struct nvs_fs *fs);
struct flash_area { size_t fa_off, fa_size; };
struct flash_pages_info { size_t size; };
#define FIXED_PARTITION_ID(x) 0
int flash_area_open(int id, const struct flash_area **area);
const struct device *flash_area_get_device(const struct flash_area *area);
int flash_get_page_info_by_offs(const struct device *device, size_t off,
                              struct flash_pages_info *info);
void mbedtls_platform_zeroize(void *p, size_t len);

typedef int psa_status_t;
typedef unsigned int mbedtls_svc_key_id_t;
typedef struct { int unused; } psa_key_attributes_t;
#define PSA_KEY_ATTRIBUTES_INIT {0}
#define PSA_SUCCESS 0
#define PSA_ALG_SHA_256 1
#define PSA_ALG_GCM 2
#define PSA_KEY_TYPE_AES 3
#define PSA_KEY_USAGE_ENCRYPT 4
#define PSA_KEY_USAGE_DECRYPT 5
psa_status_t psa_crypto_init(void);
psa_status_t psa_hash_compute(int alg, const uint8_t *in, size_t len,
                            uint8_t *out, size_t max, size_t *actual);
void psa_set_key_type(psa_key_attributes_t *a, int value);
void psa_set_key_bits(psa_key_attributes_t *a, int value);
void psa_set_key_algorithm(psa_key_attributes_t *a, int value);
void psa_set_key_usage_flags(psa_key_attributes_t *a, int value);
psa_status_t psa_import_key(const psa_key_attributes_t *a, const uint8_t *p,
                          size_t len, mbedtls_svc_key_id_t *key);
psa_status_t psa_destroy_key(mbedtls_svc_key_id_t key);
#define AEAD_ARGS mbedtls_svc_key_id_t key, int alg, const uint8_t *nonce, size_t nonce_len, \
    const uint8_t *aad, size_t aad_len, const uint8_t *in, size_t len, \
    uint8_t *out, size_t max, size_t *actual
psa_status_t psa_aead_encrypt(AEAD_ARGS);
psa_status_t psa_aead_decrypt(AEAD_ARGS);

struct host_record { size_t len; uint8_t data[128]; };
extern struct host_record host_nvs[65536];
extern unsigned int host_writes, host_random_next, host_notifies;
extern unsigned int host_random_calls, host_random_fail_call;
extern int host_write_error, host_read_error, host_delete_error, host_random_error;
extern int host_read_error_slot; /* -1 applies host_read_error to every NVS item. */
extern int host_write_error_slot; /* -1 applies host_write_error to every NVS item. */
extern int host_crypto_error, host_notify_error, host_submit_error;
extern bool host_detach_on_write;
extern uint8_t host_notification[52];
extern size_t host_notification_len;
extern struct bt_conn host_conn;
void host_reset(void);
#endif
