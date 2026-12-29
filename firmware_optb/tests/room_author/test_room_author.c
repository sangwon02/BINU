#include "host.h"
#include <stdio.h>
#include "expected.h"

bool binu_ob_binding_is_bound(void) { return true; }

/* Compile the production implementations, including private failure paths. */
#include "../../src/room_author.c"
#include "../../src/session_aead.c"
#include "../../src/module_fsm.c"
#include "../../src/nvs_helpers.c"

static const uint8_t test_session_key[32] = {0x55};
static uint8_t request[224], result[32];
static size_t request_len;

static void make_request(const char *room, const char *author)
{
    request[0] = PROFILE;
    request[1] = PERSONAL;
    request_len = 2;
    const char *ids[] = {room, author};
    for (size_t i = 0; i < 2; i++) request_len += encode_label(request + request_len, ids[i]);
}

static void reset(void)
{
    host_reset();
    binu_ob_session_deactivate();
    binu_ob_fsm_init();
    binu_ob_fsm_on_link_up();
    binu_ob_fsm_on_auth_init();
    binu_ob_fsm_on_auth_verified(BINU_OB_S_READY_OWNER);
    assert(binu_ob_session_activate(test_session_key) == 0);
    uint8_t owner[32];
    assert(hash_bytes((const uint8_t *)"bob", 3, owner) == 0);
    assert(binu_ob_nvs_write_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH, owner) == 0);
    host_writes = 0;
    make_request("sd_test", "bob");
}

static void queue_request(void)
{
    uint8_t response[36];
    size_t len = 99;
    assert(binu_ob_dispatch_room_author(&host_conn, BINU_OB_OP_MINT_ROOM_AUTHOR,
                                       request, request_len, response, sizeof(response), &len) == 0);
    assert(len == 0 && host_conn.refs == 2);
}

static void test_author_storage(void)
{
    reset();
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_writes == 1 && host_random_next == 32);
    assert(!memcmp(result, expected_author, 32));
    assert(!memcmp(result, host_nvs[0x7000].data + AUTHOR_KEY, 32));
    uint8_t first[32];
    memcpy(first, result, 32);
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(first, result, 32) && host_writes == 1 && host_random_next == 32);
    binu_ob_session_deactivate();
    binu_ob_session_activate(test_session_key);
    make_request("sd_test", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(first, result, 32) && host_writes == 1);
    make_request("sd_missing", "bob");
    memset(result, 0xaa, 32);
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_UNKNOWN_ROOM);
    assert(!memcmp(result, (uint8_t[32]){0}, 32));
    make_request("sd_other", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(memcmp(first, result, 32) && host_writes == 2);
    make_request("sd_missing", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_UNKNOWN_ROOM);
    assert(host_writes == 2);
}

static void test_old_profile_rejected(void)
{
    reset();
    assert(PROFILE == 3);
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    const uint8_t ops[] = {BINU_OB_OP_GET_ROOM_AUTHOR, BINU_OB_OP_MINT_ROOM_AUTHOR,
                           BINU_OB_OP_DESTROY_ROOM_AUTHOR};
    for (size_t i = 0; i < sizeof(ops); i++) {
        for (uint8_t profile = 1; profile <= 2; profile++) {
            make_request("sd_test", "bob");
            request[0] = profile;
            memset(result, 0xaa, sizeof(result));
            assert(process_request(ops[i], request, request_len, result) == BINU_OB_STATUS_MALFORMED);
            assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
        }
        /* Even with profile 3, trailing fields from the previous wire format fail. */
        make_request("sd_test", "bob");
        memset(request + request_len, 0, 16);
        assert(process_request(ops[i], request, request_len + 16, result) == BINU_OB_STATUS_MALFORMED);
    }
    assert(host_writes == 1 && host_random_calls == 1 && host_nvs[0x7000].len);
    make_request("sd_test", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(expected_author, result, sizeof(result)));
}

static void test_independent_room_secrets(void)
{
    reset();
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_random_calls == 1);
    uint8_t first_record[BINU_OB_ROOM_AUTHOR_RECORD_LEN];
    memcpy(first_record, host_nvs[0x7000].data, sizeof(first_record));

    /* The next room must consume fresh CSPRNG output, not derive its root from the
     * first room, identity key, account secret, or room ID. */
    host_random_next = 128;
    make_request("sd_other", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_random_calls == 2);
    for (size_t i = 0; i < 32; i++) assert(host_nvs[0x7001].data[AUTHOR_KEY + i] == 128 + i);
    assert(!memcmp(first_record, host_nvs[0x7000].data, sizeof(first_record)));
    uint8_t other[32];
    memcpy(other, result, sizeof(other));

    /* Changing a valid record in room A cannot change room B's response. */
    host_nvs[0x7000].data[AUTHOR_KEY] ^= 1;
    assert(hash_bytes(host_nvs[0x7000].data, CHECKSUM,
                      host_nvs[0x7000].data + CHECKSUM) == 0);
    make_request("sd_other", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(other, result, sizeof(other)) && host_random_calls == 2);
    make_request("sd_other", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(other, result, sizeof(other)) && host_random_calls == 2);

    reset();
    host_random_fail_call = 1;
    memset(result, 0xaa, sizeof(result));
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_writes == 0 && !host_nvs[0x7000].len);
    assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
}

static void test_csprng_failure_cleanup(void)
{
    reset();
    uint8_t author_key[32];
    memset(author_key, 0xaa, sizeof(author_key));
    host_random_fail_call = 1;
    assert(generate_room_author(author_key) == -EIO);
    assert(host_random_calls == 1);
    assert(!memcmp(author_key, (uint8_t[32]){0}, sizeof(author_key)));

    reset();
    host_random_fail_call = 1;
    memset(result, 0xaa, sizeof(result));
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len,
                           result) == BINU_OB_STATUS_INTERNAL);
    assert(host_random_calls == 1 && host_writes == 0);
    assert(!host_nvs[0x7000].len);
    assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
}

static void test_destroy_room_author(void)
{
    reset();
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    uint8_t other_record[BINU_OB_ROOM_AUTHOR_RECORD_LEN];
    make_request("sd_other", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    memcpy(other_record, host_nvs[0x7001].data, sizeof(other_record));

    make_request("sd_test", "alice");
    assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len,
                           result) == BINU_OB_STATUS_NOT_OWNER);
    make_request("sd_test", "bob");
    host_delete_error = -EIO;
    assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len,
                           result) == BINU_OB_STATUS_INTERNAL);
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(result, expected_author, 32));
    host_delete_error = 0;

    /* Run deletion through the authenticated worker, checking the empty ACK. */
    uint8_t response[36];
    size_t len;
    assert(binu_ob_dispatch_room_author(&host_conn, BINU_OB_OP_DESTROY_ROOM_AUTHOR,
        request, request_len, response, sizeof(response), &len) == 0 && len == 0);
    host_run_work();
    assert(!host_nvs[0x7000].len && host_notification_len == 20);
    assert(host_notification[1] == BINU_OB_OP_DESTROY_ROOM_AUTHOR && host_notification[2] == 0);
    uint8_t nonce[12] = {1}, plaintext[32];
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    mbedtls_svc_key_id_t key;
    assert(psa_import_key(&attr, test_session_key, 32, &key) == 0);
    assert(psa_aead_decrypt(key, PSA_ALG_GCM, nonce, 12, host_notification, 4,
        host_notification + 4, 16, plaintext, sizeof(plaintext), &len) == 0 && len == 0);
    psa_destroy_key(key);
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len,
                           result) == BINU_OB_STATUS_UNKNOWN_ROOM);
    memset(result, 0xaa, sizeof(result));
    assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
    assert(host_random_calls == 2 && host_writes == 2);
    assert(!memcmp(other_record, host_nvs[0x7001].data, sizeof(other_record)));

    /* New rooms reuse freed slots, but room IDs themselves must not be reused. */
    make_request("sd_new", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_nvs[0x7000].len && memcmp(result, expected_author, 32));
    uint8_t new_record[BINU_OB_ROOM_AUTHOR_RECORD_LEN];
    memcpy(new_record, host_nvs[0x7000].data, sizeof(new_record));
    make_request("sd_test", "bob");
    assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!memcmp(new_record, host_nvs[0x7000].data, sizeof(new_record)));
    make_request("sd_new", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);

    /* A queued deletion must not execute in a replacement BLE session. */
    assert(binu_ob_dispatch_room_author(&host_conn, BINU_OB_OP_DESTROY_ROOM_AUTHOR,
        request, request_len, response, sizeof(response), &len) == 0 && len == 0);
    assert(binu_ob_session_activate(test_session_key) == 0);
    host_run_work();
    assert(host_nvs[0x7000].len && host_notifies == 1);
}

static void install_old_record(void)
{
    struct room_request parsed;
    uint8_t old[113] = {1};
    assert(parse_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, &parsed) == 0);
    assert(lookup_hash(&parsed, old + 1) == 0);
    memcpy(old + 33, expected_author, 32);
    memset(old + 65, 0x5a, 16);
    assert(hash_bytes(old, 81, old + 81) == 0);
    assert(nvs_write(&binu_ob_nvs, 0x7000, old, sizeof(old)) == sizeof(old));
    host_writes = 0;
}

static void test_record_migration(void)
{
    reset();
    install_old_record();
    host_write_error = -EIO;
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_nvs[0x7000].len == 113 && host_random_calls == 0);
    assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
    host_write_error = 0;
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_nvs[0x7000].len == 97 && host_nvs[0x7000].data[0] == 2);
    assert(!memcmp(result, expected_author, 32) && host_random_calls == 0);
    unsigned int writes = host_writes;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(host_writes == writes && host_random_calls == 0);

    reset();
    install_old_record();
    host_nvs[0x7000].data[65] ^= 1;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_writes == 0 && host_random_calls == 0 && host_nvs[0x7000].len == 113);

    reset();
    install_old_record();
    assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(!host_nvs[0x7000].len && host_writes == 0 && host_random_calls == 0);
}

static void test_damaged_slot_isolation(void)
{
    const uint8_t ops[] = {BINU_OB_OP_GET_ROOM_AUTHOR, BINU_OB_OP_MINT_ROOM_AUTHOR,
                           BINU_OB_OP_DESTROY_ROOM_AUTHOR};
    for (unsigned int fault = 0; fault < 7; fault++) {
        reset();
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
        if (fault == 4) install_old_record();
        struct host_record original = host_nvs[0x7000];
        make_request("sd_healthy", "bob");
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
        uint8_t healthy_key[32];
        memcpy(healthy_key, result, sizeof(healthy_key));
        /* Leave a genuinely empty slot before the damaged and healthy records. */
        host_nvs[0x7002] = host_nvs[0x7000];
        host_nvs[0x7003] = host_nvs[0x7001];
        host_nvs[0x7000].len = host_nvs[0x7001].len = 0;
        struct host_record *damaged = &host_nvs[0x7002];
        switch (fault) {
        case 0: damaged->len = 40; break;
        case 1: damaged->data[0] = 99; break;
        case 2: damaged->data[AUTHOR_KEY] ^= 1; break;
        case 3: damaged->data[LOOKUP] ^= 1; break;
        case 4: damaged->data[OLD_CHECKSUM] ^= 1; break;
        case 5: damaged->len = sizeof(damaged->data); break;
        case 6: host_read_error = -EIO; host_read_error_slot = 0x7002; break;
        }
        struct host_record preserved = *damaged;
        unsigned int writes = host_writes, random_calls = host_random_calls;

        assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
        assert(!memcmp(result, healthy_key, sizeof(result)));
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
        assert(!memcmp(result, healthy_key, sizeof(result)));

        const char *missing[] = {"sd_test", "sd_new"};
        for (size_t room = 0; room < ARRAY_SIZE(missing); room++) {
            make_request(missing[room], "bob");
            for (size_t op = 0; op < ARRAY_SIZE(ops); op++) {
                memset(result, 0xaa, sizeof(result));
                assert(process_request(ops[op], request, request_len, result) == BINU_OB_STATUS_INTERNAL);
                assert(!memcmp(result, (uint8_t[32]){0}, sizeof(result)));
            }
        }
        assert(host_writes == writes && host_random_calls == random_calls);
        assert(!host_nvs[0x7000].len && !host_nvs[0x7001].len);

        make_request("sd_healthy", "bob");
        assert(process_request(BINU_OB_OP_DESTROY_ROOM_AUTHOR, request, request_len, result) == 0);
        assert(!host_nvs[0x7003].len);
        assert(!memcmp(damaged, &preserved, sizeof(preserved)));

        /* Once reads are reliable again, the stored key and new-room creation work. */
        *damaged = original;
        host_read_error = 0;
        make_request("sd_test", "bob");
        assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
        assert(!memcmp(result, expected_author, sizeof(result)));
        make_request("sd_new", "bob");
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
        assert(host_nvs[0x7000].len == BINU_OB_ROOM_AUTHOR_RECORD_LEN);
    }
}

static void test_rejections_and_failures(void)
{
    reset();
    for (size_t len = 0; len < request_len; len++) {
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, len, result) == BINU_OB_STATUS_MALFORMED);
    }
    request[request_len] = 0;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len + 1, result) == BINU_OB_STATUS_MALFORMED);
    request[0] = 0xff;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_MALFORMED);
    request[0] = PROFILE; request[1] = 2;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_MALFORMED);
    make_request("sd_test", "alice");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_NOT_OWNER);
    make_request("sd_test", "bob");
    host_random_error = -EIO;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_writes == 0);
    host_random_error = 0; host_write_error = -ENOSPC;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_NVS_FULL);
    assert(host_nvs[0x7000].len == 0);
    host_write_error = -EIO;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    host_write_error = 0; host_read_error = -EIO;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    host_read_error = 0; host_crypto_error = -1;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    host_crypto_error = 0;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    unsigned int writes = host_writes;
    host_nvs[0x7000].data[AUTHOR_KEY] ^= 1;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_writes == writes);
    host_nvs[0x7000].len = 40;
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_INTERNAL);
    assert(host_writes == writes);

    /* The maximum supported IDs fit the reduced, generation-free payload. */
    reset();
    char room[97], author[97];
    memset(room, 'r', 96); room[96] = 0;
    memset(author, 'a', 96); author[96] = 0;
    uint8_t owner[32];
    assert(hash_bytes((const uint8_t *)author, 96, owner) == 0);
    assert(binu_ob_nvs_write_key(BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH, owner) == 0);
    make_request(room, author);
    assert(request_len == BINU_OB_ROOM_AUTHOR_REQUEST_MAX);
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == 0);
    request[request_len] = 0;
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len + 1, result) == BINU_OB_STATUS_MALFORMED);

    /* Arbitrary malformed bytes exercise the actual parser under ASan/UBSan. */
    uint32_t random = 7;
    struct room_request parsed;
    for (size_t len = 0; len <= sizeof(request); len++) {
        for (size_t i = 0; i < len; i++) {
            random = random * 1664525u + 1013904223u;
            request[i] = (uint8_t)(random >> 24);
        }
        parse_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, len, &parsed);
    }
    assert(!valid_utf8((uint8_t[]){0xc0, 0x80}, 2));
    assert(!valid_utf8((uint8_t[]){0xed, 0xa0, 0x80}, 3));
    assert(valid_utf8((const uint8_t *)"사용자", strlen("사용자")));
}

static void test_gate_and_async(void)
{
    reset();
    for (int power = 0; power < 3; power++) {
        for (int state = 0; state < BINU_OB_SESSION_STATE_COUNT; state++) {
            s_power = (binu_ob_power_state_t)power;
            s_session = (binu_ob_session_state_t)state;
            uint8_t status;
            bool expected = power == BINU_OB_P_ACTIVE && state == BINU_OB_S_READY_OWNER;
            assert(binu_ob_gate_allows(BINU_OB_OP_MINT_ROOM_AUTHOR, &status) == expected);
            assert(binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, &status) == expected);
            assert(binu_ob_gate_allows(BINU_OB_OP_DESTROY_ROOM_AUTHOR, &status) == expected);
        }
    }
    assert(binu_ob_gate_requires_aead(BINU_OB_OP_GET_ROOM_AUTHOR));
    assert(binu_ob_gate_requires_aead(BINU_OB_OP_DESTROY_ROOM_AUTHOR));
    reset();
    queue_request();
    uint8_t response[36];
    size_t len;
    assert(binu_ob_dispatch_room_author(&host_conn, BINU_OB_OP_MINT_ROOM_AUTHOR,
        request, request_len, response, sizeof(response), &len) == 0);
    assert(len == 4 && response[2] == BINU_OB_STATUS_INTERNAL);
    host_run_work();
    assert(host_notifies == 1 && host_notification_len == 52 && host_conn.refs == 1);
    assert(!memcmp(job.payload, (uint8_t[BINU_OB_ROOM_AUTHOR_REQUEST_MAX]){0}, sizeof(job.payload)));
    assert(host_notification[3] == 48);
    /* Verify encrypted response and authenticated header with independent AES-GCM. */
    uint8_t nonce[12] = {1}, plaintext[32];
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    mbedtls_svc_key_id_t key;
    assert(psa_import_key(&attr, test_session_key, 32, &key) == 0);
    assert(psa_aead_decrypt(key, PSA_ALG_GCM, nonce, 12, host_notification, 4,
        host_notification + 4, 48, plaintext, 32, &len) == 0);
    assert(len == 32 && !memcmp(plaintext, expected_author, 32));
    host_notification[2] ^= 1;
    assert(psa_aead_decrypt(key, PSA_ALG_GCM, nonce, 12, host_notification, 4,
        host_notification + 4, 48, plaintext, 32, &len) != 0);
    psa_destroy_key(key);

    for (int event = 0; event < 4; event++) {
        reset();
        queue_request();
        if (event == 0) binu_ob_session_deactivate();
        if (event == 1) binu_ob_session_activate(test_session_key);
        if (event == 2) binu_ob_session_invalidate_pending();
        if (event == 3) binu_ob_fsm_set_power(BINU_OB_P_DETACHING);
        host_run_work();
        assert(host_notifies == 0 && host_writes == 0 && host_conn.refs == 1);
    }
    reset(); host_detach_on_write = true;
    queue_request(); host_run_work();
    assert(host_notifies == 0 && host_writes == 1);
    reset(); host_notify_error = -ENOMEM;
    queue_request(); host_run_work();
    assert(!binu_ob_session_is_active() && binu_ob_fsm_session() == BINU_OB_S_LINKED);
    reset(); host_submit_error = -EIO;
    assert(binu_ob_dispatch_room_author(&host_conn, BINU_OB_OP_MINT_ROOM_AUTHOR,
        request, request_len, response, sizeof(response), &len) == 0);
    assert(response[2] == BINU_OB_STATUS_INTERNAL && !busy && host_conn.refs == 1);
}

static void test_capacity_and_reset(void)
{
    reset();
    char room[32];
    for (int i = 0; i < BINU_OB_ROOM_AUTHOR_SLOTS; i++) {
        snprintf(room, sizeof(room), "sd_%d", i);
        make_request(room, "bob");
        assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == 0);
    }
    make_request("sd_full", "bob");
    assert(process_request(BINU_OB_OP_MINT_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_NVS_FULL);
    assert(host_writes == BINU_OB_ROOM_AUTHOR_SLOTS);
    host_delete_error = -EIO;
    assert(binu_ob_nvs_wipe_conversation_keys() == -EIO);
    host_delete_error = 0;
    assert(binu_ob_nvs_wipe_conversation_keys() == 0);
    for (size_t i = 0; i < BINU_OB_ROOM_AUTHOR_SLOTS; i++) assert(!host_nvs[0x7000 + i].len);
    assert(host_nvs[BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH].len == 32);
    make_request("sd_test", "bob");
    assert(process_request(BINU_OB_OP_GET_ROOM_AUTHOR, request, request_len, result) == BINU_OB_STATUS_UNKNOWN_ROOM);
}

static uint8_t concurrent_ciphertexts[8][16][17];

static void *encrypt_worker(void *arg)
{
    size_t worker = *(size_t *)arg;
    for (size_t i = 0; i < 16; i++) {
        size_t len;
        assert(binu_ob_session_encrypt((const uint8_t *)"x", 1, NULL, 0,
            concurrent_ciphertexts[worker][i], 17, &len) == 0);
        assert(len == 17);
    }
    return NULL;
}

static void test_session_serialization(void)
{
    reset();
    pthread_t threads[8];
    size_t indices[8];
    for (size_t i = 0; i < 8; i++) {
        indices[i] = i;
        assert(pthread_create(&threads[i], NULL, encrypt_worker, &indices[i]) == 0);
    }
    for (size_t i = 0; i < 8; i++) assert(pthread_join(threads[i], NULL) == 0);
    assert(counter_m_to_a == 128);
    for (size_t i = 0; i < 128; i++) {
        for (size_t j = i + 1; j < 128; j++) {
            assert(memcmp(concurrent_ciphertexts[i / 16][i % 16],
                          concurrent_ciphertexts[j / 16][j % 16], 17));
        }
    }
    uint64_t epoch = binu_ob_session_lock();
    binu_ob_session_invalidate_pending();
    assert(session_epoch != epoch && counter_m_to_a == 128);
    counter_m_to_a = UINT64_MAX;
    size_t len;
    uint8_t ciphertext[17];
    assert(binu_ob_session_encrypt((const uint8_t *)"x", 1, NULL, 0,
                                   ciphertext, sizeof(ciphertext), &len) == -EOVERFLOW);
    binu_ob_session_unlock();
}

int main(void)
{
    test_author_storage();
    test_old_profile_rejected();
    test_independent_room_secrets();
    test_csprng_failure_cleanup();
    test_destroy_room_author();
    test_record_migration();
    test_damaged_slot_isolation();
    test_rejections_and_failures();
    test_gate_and_async();
    test_capacity_and_reset();
    test_session_serialization();
    puts("PASS: stored author key, profile rejection, record migration, damaged slot isolation, independent room CSPRNG, RNG failure cleanup, room deletion/retry/new-room isolation, persistence, isolation, parsing, errors, owner gate, async lifecycle, AEAD, capacity, reset and concurrent counters");
    return 0;
}
