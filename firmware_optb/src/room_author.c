/* Room key profile: security/design_security.md §1.1, ROOM_AUTHOR_PROTOCOL.md. */
#include <zephyr/kernel.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/random/random.h>
#include <zephyr/fs/nvs.h>
#include <zephyr/logging/log.h>
#include <zephyr/sys/atomic.h>
#include <psa/crypto.h>
#include <mbedtls/platform_util.h>
#include <errno.h>
#include <string.h>

#include "room_author.h"
#include "nvs_helpers.h"
#include "opcodes.h"
#include "session_aead.h"
#include "module_fsm.h"
#include "ble_control_service.h"

/* Reject insecure SDK configurations even when supplied by an extra .conf. */
#if defined(CONFIG_TEST_CSPRNG_GENERATOR)
#error "BINU forbids CONFIG_TEST_CSPRNG_GENERATOR"
#endif
#if !defined(CONFIG_CSPRNG_ENABLED)
#error "BINU requires CONFIG_CSPRNG_ENABLED"
#endif

LOG_MODULE_REGISTER(binu_ob_room_author, LOG_LEVEL_INF);

extern struct nvs_fs binu_ob_nvs;

/* Each (scope, room, author) owns an independent random K_author. There is no
 * module-wide author root. Fixed byte offsets avoid persistent struct padding. */
enum { RECORD_VERSION = 2, LOOKUP = 1, AUTHOR_KEY = 33, CHECKSUM = 65 };
/* Read existing records only to preserve their author key during format migration. */
enum { OLD_RECORD_LEN = 113, OLD_CHECKSUM = 81 };
/* Profile 3 identifies keys solely by scope, room and author. */
enum { PROFILE = 3, PERSONAL = 1, ID_MAX = 96 };

struct room_request {
    const uint8_t *context; /* scope || E(room_id) || E(author_id) */
    size_t context_len;
    const uint8_t *author;
    size_t author_len;
};

static bool valid_utf8(const uint8_t *s, size_t len)
{
    for (size_t i = 0; i < len;) {
        uint32_t cp = s[i++];
        unsigned int extra;
        uint32_t minimum;
        if (cp < 0x80) {
            if (cp < 0x20 || cp == 0x7f) return false;
            continue;
        }
        if (cp >= 0xc2 && cp <= 0xdf) {
            extra = 1; minimum = 0x80; cp &= 0x1f;
        } else if (cp >= 0xe0 && cp <= 0xef) {
            extra = 2; minimum = 0x800; cp &= 0x0f;
        } else if (cp >= 0xf0 && cp <= 0xf4) {
            extra = 3; minimum = 0x10000; cp &= 7;
        } else {
            return false;
        }
        if (extra > len - i) return false;
        while (extra--) {
            if ((s[i] & 0xc0) != 0x80) return false;
            cp = (cp << 6) | (s[i++] & 0x3f);
        }
        if (cp < minimum || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            return false;
        }
    }
    return true;
}

static int parse_request(uint8_t op, const uint8_t *p, size_t len,
                         struct room_request *req)
{
    if (len < 8 || len > BINU_OB_ROOM_AUTHOR_REQUEST_MAX ||
        p[0] != PROFILE || p[1] != PERSONAL) return -EINVAL;
    if (op != BINU_OB_OP_GET_ROOM_AUTHOR &&
        op != BINU_OB_OP_MINT_ROOM_AUTHOR &&
        op != BINU_OB_OP_DESTROY_ROOM_AUTHOR) return -EINVAL;

    size_t pos = 2;
    for (unsigned int id = 0; id < 2; id++) {
        if (len - pos < 2) return -EINVAL;
        size_t size = ((size_t)p[pos] << 8) | p[pos + 1];
        pos += 2;
        if (size == 0 || size > ID_MAX || size > len - pos ||
            !valid_utf8(p + pos, size)) return -EINVAL;
        if (id == 1) {
            req->author = p + pos;
            req->author_len = size;
        }
        pos += size;
    }
    req->context = p + 1;
    req->context_len = pos - 1;
    if (pos != len) return -EINVAL;
    return 0;
}

static int hash_bytes(const uint8_t *in, size_t len, uint8_t out[32])
{
    size_t actual = 0;
    psa_status_t st = psa_hash_compute(PSA_ALG_SHA_256, in, len, out, 32, &actual);
    return st == PSA_SUCCESS && actual == 32 ? 0 : -EIO;
}

static size_t encode_label(uint8_t *out, const char *label)
{
    size_t len = strlen(label);
    out[0] = (uint8_t)(len >> 8);
    out[1] = (uint8_t)len;
    memcpy(out + 2, label, len);
    return len + 2;
}

static int lookup_hash(const struct room_request *req, uint8_t out[32])
{
    uint8_t encoded[BINU_OB_ROOM_AUTHOR_REQUEST_MAX + 64];
    size_t len = encode_label(encoded, "BINU/ROOM-LOOKUP/v4-room");
    memcpy(encoded + len, req->context, req->context_len);
    len += req->context_len;
    return hash_bytes(encoded, len, out);
}

static int check_author(const struct room_request *req)
{
    uint8_t owner[32] = {0};
    uint8_t author[32] = {0};
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH, owner);
    if (!err) err = hash_bytes(req->author, req->author_len, author);
    if (!err && memcmp(owner, author, sizeof(owner))) err = -EACCES;
    mbedtls_platform_zeroize(owner, sizeof(owner));
    mbedtls_platform_zeroize(author, sizeof(author));
    return err;
}

/* Preserve unreadable records while allowing access to other valid rooms.
 * An incomplete scan cannot prove absence: never mint a replacement key or
 * acknowledge a missing-room deletion when an unidentified record remains. */
static int find_record(const uint8_t lookup[32], uint8_t *record, uint16_t *slot,
                       bool *old_format)
{
    int empty = -1;
    int err = -EIO;
    bool incomplete = false;
    uint8_t stored[OLD_RECORD_LEN] = {0};
    uint8_t digest[32] = {0};
    *old_format = false;
    for (uint16_t i = 0; i < BINU_OB_ROOM_AUTHOR_SLOTS; i++) {
        ssize_t n = nvs_read(&binu_ob_nvs, BINU_OB_NVS_KEY_ROOM_AUTHOR_BASE + i,
                             stored, sizeof(stored));
        if (n == -ENOENT) {
            if (empty < 0) empty = i;
            continue;
        }
        bool old = n == OLD_RECORD_LEN && stored[0] == 1;
        if (!old && (n != BINU_OB_ROOM_AUTHOR_RECORD_LEN || stored[0] != RECORD_VERSION)) {
            LOG_WRN("Room slot %u unreadable or invalid; preserving", (unsigned int)i);
            incomplete = true;
            continue;
        }
        size_t checksum = old ? OLD_CHECKSUM : CHECKSUM;
        /* A crypto-provider failure is not evidence of a damaged record. */
        if (hash_bytes(stored, checksum, digest)) goto done;
        if (memcmp(digest, stored + checksum, 32)) {
            LOG_WRN("Room slot %u checksum mismatch; preserving", (unsigned int)i);
            incomplete = true;
            continue;
        }
        if (!memcmp(stored + LOOKUP, lookup, 32)) {
            /* The lookup and author key occupy the same offsets in both formats. */
            memcpy(record, stored, CHECKSUM);
            record[0] = RECORD_VERSION;
            if (hash_bytes(record, CHECKSUM, record + CHECKSUM)) goto done;
            *slot = i;
            *old_format = old;
            err = 0;
            goto done;
        }
    }
    if (incomplete) goto done;
    err = empty < 0 ? -ENOSPC : -ENOENT;
    if (empty >= 0) *slot = (uint16_t)empty;
done:
    mbedtls_platform_zeroize(stored, sizeof(stored));
    mbedtls_platform_zeroize(digest, sizeof(digest));
    return err;
}

static int save_record(uint16_t slot, const uint8_t *record)
{
    ssize_t n = nvs_write(&binu_ob_nvs, BINU_OB_NVS_KEY_ROOM_AUTHOR_BASE + slot,
                          record, BINU_OB_ROOM_AUTHOR_RECORD_LEN);
    if (n == -ENOSPC) return -ENOSPC;
    return n == BINU_OB_ROOM_AUTHOR_RECORD_LEN || n == 0 ? 0 : -EIO;
}

static int generate_room_author(uint8_t author_key[32])
{
    /* Use the cryptographic random service rather than the raw entropy API.
     * Each room gets fresh output, independent of other rooms' author keys. */
    int err = sys_csrand_get(author_key, 32);
    if (err) {
        mbedtls_platform_zeroize(author_key, 32);
        return -EIO;
    }
    return 0;
}

static int mint_record(uint16_t slot, const uint8_t lookup[32], uint8_t *record)
{
    memset(record, 0, BINU_OB_ROOM_AUTHOR_RECORD_LEN);
    record[0] = RECORD_VERSION;
    memcpy(record + LOOKUP, lookup, 32);
    int err = generate_room_author(record + AUTHOR_KEY);
    if (!err) err = hash_bytes(record, CHECKSUM, record + CHECKSUM);
    if (err) return -EIO;

    /* Commit the room lookup and independent author key in one NVS write. */
    return save_record(slot, record);
}

/* Caller holds the session lock, also held by ownership changes/reset. */
static uint8_t process_request(uint8_t op, const uint8_t *payload, size_t len,
                               uint8_t result[32])
{
    struct room_request req = {0};
    uint8_t record[BINU_OB_ROOM_AUTHOR_RECORD_LEN] = {0};
    uint8_t lookup[32] = {0};
    uint16_t slot = 0;
    bool old_format = false;
    uint8_t status = BINU_OB_STATUS_INTERNAL;
    memset(result, 0, 32);
    if (parse_request(op, payload, len, &req)) {
        status = BINU_OB_STATUS_MALFORMED;
        goto done;
    }
    if (psa_crypto_init() != PSA_SUCCESS) goto done;
    int err = check_author(&req);
    if (err) {
        status = err == -EACCES ? BINU_OB_STATUS_NOT_OWNER : BINU_OB_STATUS_INTERNAL;
        goto done;
    }
    err = lookup_hash(&req, lookup);
    if (err) goto done;
    err = find_record(lookup, record, &slot, &old_format);
    if (op == BINU_OB_OP_DESTROY_ROOM_AUTHOR && (err == -ENOENT || err == -ENOSPC)) {
        /* An acknowledged deletion may be retried after its response was lost. */
        status = BINU_OB_STATUS_OK;
        goto done;
    }
    if (op == BINU_OB_OP_GET_ROOM_AUTHOR && (err == -ENOENT || err == -ENOSPC)) {
        status = BINU_OB_STATUS_UNKNOWN_ROOM;
        goto done;
    }
    if (err == -ENOENT && op == BINU_OB_OP_MINT_ROOM_AUTHOR) {
        err = mint_record(slot, lookup, record);
    }
    if (err) {
        status = err == -ENOSPC ? BINU_OB_STATUS_NVS_FULL : BINU_OB_STATUS_INTERNAL;
        goto done;
    }
    if (op == BINU_OB_OP_DESTROY_ROOM_AUTHOR) {
        /* Commit NVS deletion directly: a preceding zero-write would destroy
         * the lookup needed to retry if deletion then failed.
         * This removes API access, not historical bytes in flash sectors. */
        err = nvs_delete(&binu_ob_nvs, BINU_OB_NVS_KEY_ROOM_AUTHOR_BASE + slot);
        if (!err) status = BINU_OB_STATUS_OK;
        goto done;
    }
    if (old_format) {
        /* Preserve the existing key; persist the smaller record before returning it. */
        err = save_record(slot, record);
        if (err) {
            status = err == -ENOSPC ? BINU_OB_STATUS_NVS_FULL : BINU_OB_STATUS_INTERNAL;
            goto done;
        }
    }
    /* Only the authenticated owner receives this room's stored key.
     * notify_room_author seals the result with the current BLE session key. */
    memcpy(result, record + AUTHOR_KEY, 32);
    status = BINU_OB_STATUS_OK;
done:
    mbedtls_platform_zeroize(record, sizeof(record));
    mbedtls_platform_zeroize(lookup, sizeof(lookup));
    if (status != BINU_OB_STATUS_OK) mbedtls_platform_zeroize(result, 32);
    return status;
}

static int notify_room_author(struct bt_conn *conn, uint64_t epoch,
                              const uint8_t *frame, size_t len)
{
    uint8_t sealed[52] = {0};
    uint8_t status = BINU_OB_STATUS_AUTH_FAIL;
    uint64_t current = binu_ob_session_lock();
    int err = -EACCES;
    if (!conn || current != epoch ||
        !binu_ob_session_is_active()) goto done;
    if (len < 4 || len > 36 || len != (size_t)frame[3] + 4) {
        err = -EINVAL;
        goto done;
    }
    if ((frame[1] != BINU_OB_OP_GET_ROOM_AUTHOR &&
         frame[1] != BINU_OB_OP_MINT_ROOM_AUTHOR &&
         frame[1] != BINU_OB_OP_DESTROY_ROOM_AUTHOR) ||
        !binu_ob_gate_allows(frame[1], &status)) goto done;

    memcpy(sealed, frame, 4);
    sealed[3] = (uint8_t)(len - 4 + 16);
    size_t sealed_len = 0;
    err = binu_ob_session_encrypt(frame + 4, len - 4, sealed, 4,
                                  sealed + 4, sizeof(sealed) - 4, &sealed_len);
    if (err) goto done;
    sealed[3] = (uint8_t)sealed_len;
    /* No shared pending buffer: the old connection must never receive a new
     * session's response, and a missing session must never expose plaintext. */
    err = binu_ob_notify_room_author_ciphertext(conn, sealed, 4 + sealed_len);
    if (err) {
        /* The outbound counter was consumed. Require re-authentication rather
         * than allowing the app and module to continue with different counters. */
        binu_ob_session_deactivate();
        binu_ob_fsm_on_auth_fail();
    }
done:
    mbedtls_platform_zeroize(sealed, sizeof(sealed));
    binu_ob_session_unlock();
    return err;
}

static struct {
    struct bt_conn *conn;
    uint64_t epoch;
    uint8_t op;
    size_t len;
    uint8_t payload[BINU_OB_ROOM_AUTHOR_REQUEST_MAX];
} job;
static atomic_t busy;

static void room_author_work(struct k_work *work)
{
    ARG_UNUSED(work);
    uint8_t response[36] = { BINU_OB_PROTO_VERSION, job.op, BINU_OB_STATUS_INTERNAL, 0 };
    uint8_t reject = BINU_OB_STATUS_AUTH_FAIL;
    uint64_t epoch = binu_ob_session_lock();
    if (epoch == job.epoch && binu_ob_session_is_active() &&
        binu_ob_gate_allows(job.op, &reject)) {
        response[2] = process_request(job.op, job.payload, job.len, response + 4);
        response[3] = response[2] == BINU_OB_STATUS_OK &&
                      job.op != BINU_OB_OP_DESTROY_ROOM_AUTHOR ? 32 : 0;
        /* Hall detach may have changed the power state while NVS was busy. */
        if (binu_ob_gate_allows(job.op, &reject)) {
            int err = notify_room_author(job.conn, job.epoch,
                                                 response, 4 + response[3]);
            if (err) LOG_WRN("room author notify failed (%d)", err);
        }
    }
    mbedtls_platform_zeroize(response, sizeof(response));
    mbedtls_platform_zeroize(job.payload, sizeof(job.payload));
    bt_conn_unref(job.conn);
    job.conn = NULL;
    binu_ob_session_unlock();
    atomic_clear(&busy);
}

static K_WORK_DEFINE(room_work, room_author_work);

int binu_ob_dispatch_room_author(struct bt_conn *conn, uint8_t op,
                                const uint8_t *payload, size_t len,
                                uint8_t *out, size_t max, size_t *out_len)
{
    uint8_t status = BINU_OB_STATUS_AUTH_FAIL;
    uint64_t epoch = binu_ob_session_lock();
    struct room_request req;
    if (!conn || !binu_ob_gate_allows(op, &status) || !binu_ob_session_is_active()) {
        goto reject;
    }
    if (parse_request(op, payload, len, &req)) {
        status = BINU_OB_STATUS_MALFORMED;
        goto reject;
    }
    if (!atomic_cas(&busy, 0, 1)) {
        status = BINU_OB_STATUS_INTERNAL;
        goto reject;
    }
    job.conn = bt_conn_ref(conn);
    job.epoch = epoch;
    job.op = op;
    job.len = len;
    memcpy(job.payload, payload, len);
    int err = k_work_submit(&room_work);
    if (err < 0) {
        bt_conn_unref(job.conn);
        job.conn = NULL;
        mbedtls_platform_zeroize(job.payload, sizeof(job.payload));
        atomic_clear(&busy);
        status = BINU_OB_STATUS_INTERNAL;
        goto reject;
    }
    *out_len = 0;
    binu_ob_session_unlock();
    return 0;
reject:
    binu_ob_session_unlock();
    if (max < 4) return -EINVAL;
    out[0] = BINU_OB_PROTO_VERSION;
    out[1] = op;
    out[2] = status;
    out[3] = 0;
    *out_len = 4;
    return 0;
}
