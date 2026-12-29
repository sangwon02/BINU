/* 현장 고장 기록 — 실제 fault_log.c 를 시뮬레이션한 NVS · 리셋 원인 위에서 돌린다. */
#include "host.h"
#include <setjmp.h>
#include <stdio.h>

#define RESET_PIN            (1u << 0)
#define RESET_SOFTWARE       (1u << 1)
#define RESET_WATCHDOG       (1u << 3)
#define RESET_CPU_LOCKUP     (1u << 8)
#define RESET_LOW_POWER_WAKE (1u << 10)
#define APPVERSION 0x00010000u

struct arch_esf { struct { uint32_t pc, lr; } basic; };

struct device host_device;
struct nvs_fs;

static uint8_t stored[512];
static ssize_t stored_len = -ENOENT;
static uint32_t stored_boot;
static bool boot_present;
static unsigned int nvs_writes;
static int nvs_write_error;
static uint32_t reset_cause;
static int reset_cause_error;
static unsigned int reset_clears;
static uint32_t uptime = 1000;
static jmp_buf rebooted;

void host_log(const char *format, ...) { (void)format; }
static uint32_t k_uptime_get_32(void) { return uptime; }
static int hwinfo_get_reset_cause(uint32_t *cause)
{ *cause = reset_cause; return reset_cause_error; }
static int hwinfo_clear_reset_cause(void) { reset_clears++; return 0; }
void sys_arch_reboot(int type) { (void)type; longjmp(rebooted, 1); }

static uint32_t crc32_ieee(const uint8_t *data, size_t len)
{
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
    return ~crc;
}

#include "nvs_helpers.h"

ssize_t nvs_read(struct nvs_fs *fs, uint16_t id, void *out, size_t len)
{
    (void)fs;
    if (id == BINU_OB_NVS_KEY_BOOT_COUNTER) {
        if (!boot_present) return -ENOENT;
        memcpy(out, &stored_boot, sizeof(stored_boot));
        return sizeof(stored_boot);
    }
    assert(id == BINU_OB_NVS_KEY_FAULT_LOG);
    if (stored_len < 0) return stored_len;
    memcpy(out, stored, len < (size_t)stored_len ? len : (size_t)stored_len);
    return stored_len;
}

ssize_t nvs_write(struct nvs_fs *fs, uint16_t id, const void *in, size_t len)
{
    (void)fs;
    assert(id == BINU_OB_NVS_KEY_FAULT_LOG);
    assert(len <= sizeof(stored));
    nvs_writes++;
    if (nvs_write_error) return nvs_write_error;
    memcpy(stored, in, len);
    stored_len = (ssize_t)len;
    return (ssize_t)len;
}

#include "module_serial.h"
static uint8_t serial[BINU_OB_SERIAL_BIN_LEN] = {0xDE, 0xAD, 0xBE, 0xEF};
const uint8_t *binu_ob_module_serial_bin(void) { return serial; }

struct nvs_fs binu_ob_nvs;
#include "../../src/opcode_dispatch.c"
#include "../../src/fault_log.c"

#define HDR 4
#define FIXED FAULT_PAGE_FIXED
#define WIRE FAULT_RECORD_WIRE

static uint32_t le32(const uint8_t *p) { return get_le32(p); }

/* RAM 이 사라지는 리셋(전원 차단 · System OFF)과 남는 리셋(소프트)을 구분해 흉내 낸다. */
static void boot(uint32_t cause, bool ram_survives)
{
    if (!ram_survives) {
        memset(&s_image, 0xA5, sizeof(s_image));
        memset(&s_crash, 0xA5, sizeof(s_crash));
    }
    s_ready = false;
    reset_cause = cause;
    binu_ob_fault_log_init();
}

static void factory(void)
{
    stored_len = -ENOENT;
    boot_present = false;
    nvs_writes = 0;
    nvs_write_error = 0;
    reset_cause_error = 0;
    memset(&s_image, 0, sizeof(s_image));
    memset(&s_crash, 0, sizeof(s_crash));
}

struct page { uint8_t status, n, more; uint16_t dropped; uint32_t first, last; uint8_t raw[256]; };

static struct page get_page(uint32_t after)
{
    struct page pg;
    uint8_t body[4];
    size_t len = 0;

    memset(&pg, 0, sizeof(pg));
    put_le32(body, after);
    assert(binu_ob_fault_log_handle_get(body, 4, pg.raw, sizeof(pg.raw), &len) == 0);
    pg.status = pg.raw[2];
    if (pg.status != BINU_OB_STATUS_OK) return pg;
    assert(pg.raw[0] == BINU_OB_PROTO_VERSION && pg.raw[1] == BINU_OB_OP_GET_FAULT_LOG);
    const uint8_t *p = pg.raw + HDR;
    pg.dropped = (uint16_t)(p[13] | (p[14] << 8));
    pg.more = p[15];
    pg.n = p[16];
    assert(len == HDR + FIXED + (size_t)pg.n * WIRE);
    assert(pg.raw[3] == FIXED + pg.n * WIRE);
    if (pg.n > 0) {
        pg.first = le32(p + FIXED);
        pg.last = le32(p + FIXED + (size_t)(pg.n - 1) * WIRE);
    }
    return pg;
}

static uint8_t ack(uint32_t up_to)
{
    uint8_t body[4], out[32];
    size_t len = 0;

    put_le32(body, up_to);
    assert(binu_ob_fault_log_handle_ack(body, 4, out, sizeof(out), &len) == 0);
    return out[2];
}

static void test_power_on_recorded_and_persisted(void)
{
    factory();
    boot(0, false);
    assert(nvs_writes == 1 && stored_len == (ssize_t)sizeof(struct fault_image));
    assert(reset_clears > 0);
    struct page pg = get_page(0);
    assert(pg.status == BINU_OB_STATUS_OK && pg.n == 1 && pg.first == 1);
    const uint8_t *r = pg.raw + HDR + FIXED;
    assert(r[20] == BINU_OB_FAULT_POWER_ON && r[22] == 1);
    assert(le32(pg.raw + HDR + 1) == APPVERSION);
    assert(memcmp(pg.raw + HDR + 9, serial, sizeof(serial)) == 0);
}

static void test_normal_wake_is_not_a_fault(void)
{
    factory();
    boot(RESET_LOW_POWER_WAKE, false);
    assert(binu_ob_fault_log_woke_from_off());
    assert(nvs_writes == 0);
    assert(get_page(0).n == 0);
    binu_ob_fault_log_flush();
    assert(nvs_writes == 0);
}

static void test_reset_causes(void)
{
    factory();
    boot(RESET_WATCHDOG, false);
    assert(get_page(0).n == 1 && s_image.recs[0].code == BINU_OB_FAULT_WATCHDOG);
    assert(!binu_ob_fault_log_woke_from_off());

    factory();
    boot(RESET_CPU_LOCKUP, false);
    assert(s_image.recs[0].code == BINU_OB_FAULT_LOCKUP);

    factory();
    boot(RESET_PIN, false);
    assert(get_page(0).n == 0);

    factory();
    reset_cause_error = -ENOTSUP;
    boot(0, false);
    assert(get_page(0).n == 0);
}

static void test_boot_id_follows_counter(void)
{
    factory();
    stored_boot = 41;
    boot_present = true;
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0, 5, 0));
    assert(s_image.recs[0].boot == 42);
}

static void test_runtime_add_stays_out_of_flash_until_flush(void)
{
    factory();
    boot(RESET_PIN, false);
    nvs_writes = 0;
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 9, 0));
    assert(nvs_writes == 0);
    binu_ob_fault_log_flush();
    assert(nvs_writes == 1);
    binu_ob_fault_log_flush();
    assert(nvs_writes == 1);
}

static void test_failed_flush_is_retried(void)
{
    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 9, 0));
    nvs_write_error = -EIO;
    binu_ob_fault_log_flush();
    nvs_write_error = 0;
    nvs_writes = 0;
    binu_ob_fault_log_flush();
    assert(nvs_writes == 1);
}

static void test_repeats_coalesce(void)
{
    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0, 5, 0));
    uptime = 2000;
    for (int i = 0; i < 300; i++) {
        assert(!binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0, 5, 0));
    }
    assert(s_image.used == 1 && s_image.recs[0].count == UINT8_MAX);
    assert(s_image.recs[0].uptime_ms == 2000);
    /* 내용이 다르면 새 칸. */
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0, 6, 0));
    assert(s_image.used == 2);
}

static void test_acked_record_is_not_coalesced(void)
{
    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_FLAP, 0, 0, 0));
    assert(ack(1) == BINU_OB_STATUS_OK);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_FLAP, 0, 0, 0));
    struct page pg = get_page(0);
    assert(pg.n == 1 && pg.first == 2);
}

static void test_paging(void)
{
    factory();
    boot(RESET_PIN, false);
    for (uint32_t i = 0; i < 12; i++) {
        assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, i, 0));
    }
    struct page a = get_page(0);
    assert(a.n == FAULT_PAGE_RECORDS && a.more == 1 && a.first == 1 && a.last == 5);
    struct page b = get_page(a.last);
    assert(b.n == FAULT_PAGE_RECORDS && b.more == 1 && b.first == 6 && b.last == 10);
    struct page c = get_page(b.last);
    assert(c.n == 2 && c.more == 0 && c.first == 11 && c.last == 12);
    /* iOS 의 흔한 notify 한도 안에 들어가는가 (AEAD 태그 16B 포함). */
    assert(HDR + FIXED + FAULT_PAGE_RECORDS * WIRE + 16 <= 182);
}

static void test_overflow_counts_unread_loss_only(void)
{
    factory();
    boot(RESET_PIN, false);
    for (uint32_t i = 0; i < FAULT_LOG_CAPACITY; i++) {
        assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, i, 0));
    }
    assert(s_image.dropped == 0);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 100, 0));
    assert(s_image.dropped == 1);
    struct page pg = get_page(0);
    assert(pg.first == 2 && pg.dropped == 1);

    /* 확인된 기록을 덮는 것은 유실이 아니다. */
    assert(ack(FAULT_LOG_CAPACITY + 1) == BINU_OB_STATUS_OK);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 101, 0));
    assert(s_image.dropped == 1);
}

static void test_ack_bounds(void)
{
    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 1, 0));
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 2, 0));
    assert(ack(99) == BINU_OB_STATUS_MALFORMED);
    assert(s_image.acked_seq == 0);
    assert(ack(1) == BINU_OB_STATUS_OK);
    assert(get_page(0).first == 2);
    /* 뒤로 돌아가지 않는다. */
    assert(ack(0) == BINU_OB_STATUS_OK);
    assert(s_image.acked_seq == 1);
}

static void test_malformed_requests(void)
{
    uint8_t out[64];
    size_t len = 0;

    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_handle_get(out, 3, out, sizeof(out), &len) == 0);
    assert(out[2] == BINU_OB_STATUS_MALFORMED);
    assert(binu_ob_fault_log_handle_ack(out, 5, out, sizeof(out), &len) == 0);
    assert(out[2] == BINU_OB_STATUS_MALFORMED);
}

static void crash(uint32_t reason, uint32_t pc, uint32_t lr)
{
    struct arch_esf esf = { .basic = { pc, lr } };

    if (setjmp(rebooted) == 0) {
        k_sys_fatal_error_handler(reason, &esf);
        assert(false);
    }
}

static void test_crash_survives_soft_reset(void)
{
    factory();
    stored_boot = 6;
    boot_present = true;
    boot(RESET_PIN, false);
    uptime = 7777;
    /* 플래시에 아직 안 간 런타임 기록도 함께 살아남아야 한다. */
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0, 5, 0));
    crash(3, 0x1234, 0x5678);

    stored_boot = 7;
    uptime = 10;
    boot(RESET_SOFTWARE, true);
    struct page pg = get_page(0);
    assert(pg.n == 2);
    const uint8_t *r = pg.raw + HDR + FIXED;
    assert(r[20] == BINU_OB_FAULT_HALL_READ);
    r += WIRE;
    assert(r[20] == BINU_OB_FAULT_CRASH && r[21] == 3);
    assert(le32(r + 4) == 7 && le32(r + 8) == 7777);
    assert(le32(r + 12) == 0x1234 && le32(r + 16) == 0x5678);
    /* 크래시 기록은 부팅 직후 플래시까지 간다. */
    assert(stored_len == (ssize_t)sizeof(struct fault_image));

    /* 같은 크래시를 두 번 세지 않는다. */
    boot(RESET_SOFTWARE, true);
    assert(get_page(0).n == 2);
}

static void test_crash_without_esf(void)
{
    factory();
    boot(RESET_PIN, false);
    if (setjmp(rebooted) == 0) {
        k_sys_fatal_error_handler(4, NULL);
        assert(false);
    }
    boot(RESET_SOFTWARE, true);
    assert(s_image.recs[0].code == BINU_OB_FAULT_CRASH && s_image.recs[0].detail == 0);
}

static void test_ram_loss_falls_back_to_flash(void)
{
    factory();
    boot(RESET_PIN, false);
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_BATTERY_LOW, 0, 2500, 0));
    binu_ob_fault_log_flush();
    assert(binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 9, 0)); /* 반영 전이라 사라진다. */

    boot(RESET_LOW_POWER_WAKE, false);
    struct page pg = get_page(0);
    assert(pg.n == 1 && s_image.recs[0].code == BINU_OB_FAULT_BATTERY_LOW);
    assert(s_image.next_seq == 2);
}

static void test_corrupt_flash_starts_over(void)
{
    factory();
    boot(0, false);
    stored[20] ^= 0xFF;
    boot(RESET_LOW_POWER_WAKE, false);
    assert(get_page(0).n == 0 && s_image.next_seq == 1);

    /* 길이가 맞지 않는 옛 형식도 같다. */
    factory();
    stored_len = 8;
    boot(RESET_LOW_POWER_WAKE, false);
    assert(get_page(0).n == 0);
}

static void test_add_before_init_is_ignored(void)
{
    factory();
    s_ready = false;
    assert(!binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0, 1, 0));
    binu_ob_fault_log_flush();
    assert(nvs_writes == 0);
}

int main(void)
{
    assert(sizeof(struct fault_image) == 404);
    assert(sizeof(fault_record_t) == WIRE);
    test_add_before_init_is_ignored();
    test_power_on_recorded_and_persisted();
    test_normal_wake_is_not_a_fault();
    test_reset_causes();
    test_boot_id_follows_counter();
    test_runtime_add_stays_out_of_flash_until_flush();
    test_failed_flush_is_retried();
    test_repeats_coalesce();
    test_acked_record_is_not_coalesced();
    test_paging();
    test_overflow_counts_unread_loss_only();
    test_ack_bounds();
    test_malformed_requests();
    test_crash_survives_soft_reset();
    test_crash_without_esf();
    test_ram_loss_falls_back_to_flash();
    test_corrupt_flash_starts_over();
    puts("PASS: fault log");
    return 0;
}
