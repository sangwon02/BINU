/*
 * BINU · Option B · firmware · 현장 고장 기록.
 *
 * ## 플래시를 언제 쓰는가
 *
 * 광고 중 NVS 쓰기가 MPSL 어서트를 낸 적이 있고(main.c 5단계), 크래시 핸들러에서는 애초에
 * 플래시 드라이버를 믿을 수 없다.  그래서 런타임에는 RAM 만 고치고, 플래시 반영은 라디오가
 * 멈춘 두 시점(부팅 직후 · System OFF 직전)에서만 한다.
 *
 * RAM 사본은 .noinit 에 둔다.  소프트 리셋(크래시 후 재부팅)을 지나도 내용이 남으므로 아직
 * 플래시에 못 쓴 기록도 잃지 않는다.  전원이 끊기거나 System OFF 를 지나면 CRC 가 깨져
 * 플래시 사본으로 돌아간다.  워치독 리셋은 RAM 보존이 보장되지 않지만, 그 사실 자체는 리셋
 * 원인 레지스터에 남는다.
 *
 * 크래시는 별도 슬롯에 적는다.  사본을 고치던 도중에 죽어도 크래시 기록은 온전해야 한다.
 *
 * ## 언제 지워지는가
 *
 * 앱이 서버 저장을 확인한 뒤에 0x75 로 번호를 알려 줄 때만 지운다.  그 사이에 끊기면 다음
 * 연결에서 다시 올라가고, 서버는 (serial, seq) 로 중복을 합친다.
 *
 * 저장되는 것은 코드 · 시각 · 오류값 · PC 뿐이다.  초기화(0x73)가 지우지 않는 이유도 이것이다 —
 * 대화나 사용자 정보가 아니라 이 하드웨어의 이력이다.
 */

#include "fault_log.h"

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/logging/log_ctrl.h>
#include <zephyr/fatal.h>
#include <zephyr/fs/nvs.h>
#include <zephyr/drivers/hwinfo.h>
#include <zephyr/sys/crc.h>
#include <app_version.h>
#include <string.h>
#include <errno.h>

#include "module_serial.h"
#include "nvs_helpers.h"
#include "opcodes.h"

LOG_MODULE_REGISTER(binu_ob_fault, LOG_LEVEL_INF);

extern struct nvs_fs binu_ob_nvs;
extern int binu_ob_build_ok_response(uint8_t op, uint8_t *resp_out, size_t resp_max,
                                     size_t *resp_len, const uint8_t *payload,
                                     size_t payload_len);
extern int binu_ob_build_error_response(uint8_t op, uint8_t status, uint8_t *resp_out,
                                        size_t resp_max, size_t *resp_len);
extern void sys_arch_reboot(int type);

#define FAULT_LOG_CAPACITY 16
/* 구조가 바뀌면 값을 올린다 — 옛 사본을 새 구조로 읽지 않게 한다. */
#define FAULT_IMAGE_MAGIC  0x464C4F31u /* "FLO1" */
#define FAULT_CRASH_MAGIC  0x43525348u /* "CRSH" */

/* 응답 한 프레임의 기록 수.  헤더 4 + 고정부 17 + 24×5 + 태그 16 = 157B 로, iOS 의 흔한
 * ATT MTU 185 (notify 182B) 안에 들어간다. */
#define FAULT_PAGE_RECORDS 5
#define FAULT_PAGE_FORMAT  1
#define FAULT_PAGE_FIXED   17
#define FAULT_RECORD_WIRE  24

typedef struct {
    uint32_t seq;
    uint32_t boot;
    uint32_t uptime_ms;
    uint32_t detail;
    uint32_t detail2;
    uint8_t  code;
    uint8_t  sub;
    uint8_t  count;
    uint8_t  reserved;
} fault_record_t;

/* 이 구조 그대로 NVS 한 항목에 저장한다 (404B · NVS 쓰기 한 번이 곧 원자적 교체다). */
struct fault_image {
    uint32_t magic;
    uint32_t next_seq;
    uint32_t acked_seq;
    uint16_t dropped;
    uint8_t  head;
    uint8_t  used;
    fault_record_t recs[FAULT_LOG_CAPACITY];
    uint32_t crc;
};

struct crash_slot {
    uint32_t magic;
    uint32_t reason;
    uint32_t pc;
    uint32_t lr;
    uint32_t boot;
    uint32_t uptime_ms;
    uint32_t crc;
};

static __noinit struct fault_image s_image;
static __noinit struct crash_slot s_crash;

static struct k_spinlock s_lock;
static bool s_ready;
static bool s_dirty;
static bool s_woke_from_off;
static uint32_t s_boot;

static uint32_t image_crc(const struct fault_image *img)
{
    return crc32_ieee((const uint8_t *)img, offsetof(struct fault_image, crc));
}

static uint32_t crash_crc(const struct crash_slot *slot)
{
    return crc32_ieee((const uint8_t *)slot, offsetof(struct crash_slot, crc));
}

static bool image_valid(const struct fault_image *img)
{
    return img->magic == FAULT_IMAGE_MAGIC &&
           img->crc == image_crc(img) &&
           img->used <= FAULT_LOG_CAPACITY &&
           img->head < FAULT_LOG_CAPACITY &&
           img->next_seq >= 1U;
}

static void image_reset(struct fault_image *img)
{
    memset(img, 0, sizeof(*img));
    img->magic = FAULT_IMAGE_MAGIC;
    img->next_seq = 1U;
    img->crc = image_crc(img);
}

/* i 번째로 오래된 기록 (0 = 가장 오래됨). */
static fault_record_t *record_at(unsigned int i)
{
    unsigned int oldest = (s_image.head + FAULT_LOG_CAPACITY - s_image.used) % FAULT_LOG_CAPACITY;

    return &s_image.recs[(oldest + i) % FAULT_LOG_CAPACITY];
}

/* s_lock 안에서 부른다. */
static bool append_locked(uint8_t code, uint8_t sub, uint32_t detail, uint32_t detail2,
                          uint32_t boot, uint32_t uptime_ms)
{
    bool created = false;
    fault_record_t *last = s_image.used > 0U ? record_at(s_image.used - 1U) : NULL;

    if (last != NULL && last->seq > s_image.acked_seq && last->code == code &&
        last->sub == sub && last->detail == detail && last->detail2 == detail2) {
        /* 부팅 루프나 반복 오류가 칸을 다 먹지 않게 합친다.  시각은 마지막 발생으로 둔다. */
        if (last->count < UINT8_MAX) {
            last->count++;
        }
        last->boot = boot;
        last->uptime_ms = uptime_ms;
    } else {
        fault_record_t *slot = &s_image.recs[s_image.head];

        if (s_image.used == FAULT_LOG_CAPACITY) {
            if (slot->seq > s_image.acked_seq && s_image.dropped < UINT16_MAX) {
                s_image.dropped++;
            }
        } else {
            s_image.used++;
        }
        slot->seq = s_image.next_seq++;
        slot->boot = boot;
        slot->uptime_ms = uptime_ms;
        slot->detail = detail;
        slot->detail2 = detail2;
        slot->code = code;
        slot->sub = sub;
        slot->count = 1U;
        slot->reserved = 0U;
        s_image.head = (uint8_t)((s_image.head + 1U) % FAULT_LOG_CAPACITY);
        created = true;
    }

    s_image.crc = image_crc(&s_image);
    s_dirty = true;
    return created;
}

bool binu_ob_fault_log_add(uint8_t code, uint8_t sub, uint32_t detail, uint32_t detail2)
{
    if (!s_ready) {
        return false;
    }

    uint32_t now = k_uptime_get_32();
    k_spinlock_key_t key = k_spin_lock(&s_lock);
    bool created = append_locked(code, sub, detail, detail2, s_boot, now);

    k_spin_unlock(&s_lock, key);
    return created;
}

void binu_ob_fault_log_flush(void)
{
    if (!s_ready) {
        return;
    }

    /* 쓰는 동안 RAM 사본이 바뀌지 않게 복사본을 쓴다.  실패해도 RAM 사본과 dirty 는 남는다. */
    static struct fault_image snapshot;
    k_spinlock_key_t key = k_spin_lock(&s_lock);

    if (!s_dirty) {
        k_spin_unlock(&s_lock, key);
        return;
    }
    snapshot = s_image;
    s_dirty = false;
    k_spin_unlock(&s_lock, key);

    ssize_t n = nvs_write(&binu_ob_nvs, BINU_OB_NVS_KEY_FAULT_LOG, &snapshot, sizeof(snapshot));

    if (n < 0) {
        LOG_WRN("고장 기록 · 플래시 반영 실패 (%zd)", n);
        key = k_spin_lock(&s_lock);
        s_dirty = true;
        k_spin_unlock(&s_lock, key);
    }
}

bool binu_ob_fault_log_woke_from_off(void)
{
    return s_woke_from_off;
}

static void image_load(void)
{
    if (image_valid(&s_image)) {
        /* 소프트 리셋 · 플래시에 못 쓴 기록이 있을 수 있다.  같으면 NVS 가 쓰기를 건너뛴다. */
        s_dirty = true;
        return;
    }

    ssize_t n = nvs_read(&binu_ob_nvs, BINU_OB_NVS_KEY_FAULT_LOG, &s_image, sizeof(s_image));

    if (n != (ssize_t)sizeof(s_image) || !image_valid(&s_image)) {
        if (n > 0) {
            LOG_WRN("고장 기록 · 저장본 손상 (%zd) · 새로 시작", n);
        }
        image_reset(&s_image);
    }
}

static void boot_id_load(void)
{
    uint32_t stored = 0U;
    ssize_t n = nvs_read(&binu_ob_nvs, BINU_OB_NVS_KEY_BOOT_COUNTER, &stored, sizeof(stored));

    /* liveness_ping.c 가 이어서 올릴 값과 같다.  자석 없이 바로 꺼지는 부팅은 올리지 않는다. */
    s_boot = (n == (ssize_t)sizeof(stored) ? stored : 0U) + 1U;
}

static void note_crash(void)
{
    if (s_crash.magic == FAULT_CRASH_MAGIC && s_crash.crc == crash_crc(&s_crash)) {
        LOG_WRN("고장 기록 · 직전 크래시 reason=%u pc=0x%08x lr=0x%08x",
                s_crash.reason, s_crash.pc, s_crash.lr);
        (void)append_locked(BINU_OB_FAULT_CRASH, (uint8_t)s_crash.reason, s_crash.pc,
                            s_crash.lr, s_crash.boot, s_crash.uptime_ms);
    }
    memset(&s_crash, 0, sizeof(s_crash));
}

static void note_reset_cause(void)
{
    uint32_t cause = 0U;
    int err = hwinfo_get_reset_cause(&cause);

    (void)hwinfo_clear_reset_cause();
    if (err) {
        LOG_WRN("고장 기록 · 리셋 원인 읽기 실패 (%d)", err);
        return;
    }

    LOG_INF("고장 기록 · 리셋 원인 0x%08x", cause);
    s_woke_from_off = (cause & RESET_LOW_POWER_WAKE) != 0U;

    if (cause & RESET_WATCHDOG) {
        (void)append_locked(BINU_OB_FAULT_WATCHDOG, 0U, cause, 0U, s_boot, 0U);
    }
    if (cause & RESET_CPU_LOCKUP) {
        (void)append_locked(BINU_OB_FAULT_LOCKUP, 0U, cause, 0U, s_boot, 0U);
    }
    /* nRF52 는 전원 인가 · BOR 때 원인 비트가 모두 0 이다. */
    if (cause == 0U) {
        (void)append_locked(BINU_OB_FAULT_POWER_ON, 0U, 0U, 0U, s_boot, 0U);
    }
}

void binu_ob_fault_log_init(void)
{
    s_dirty = false;
    s_woke_from_off = false;
    image_load();
    boot_id_load();
    note_crash();
    note_reset_cause();
    s_ready = true;
    /* 아직 라디오를 켜기 전이다. */
    binu_ob_fault_log_flush();
    LOG_INF("고장 기록 · 준비 · 다음 seq=%u · 확인 seq=%u · 유실=%u",
            s_image.next_seq, s_image.acked_seq, s_image.dropped);
}

/* 강한 심볼 — Zephyr 기본 구현(정지)을 대신한다.  CONFIG_RESET_ON_FATAL_ERROR 와 함께 켜면
 * NCS 의 같은 심볼과 충돌하므로 prj.conf 에서 꺼 두었다.  동작은 그쪽과 같이 재부팅이다. */
void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf)
{
    s_crash.reason = reason;
    s_crash.pc = esf != NULL ? esf->basic.pc : 0U;
    s_crash.lr = esf != NULL ? esf->basic.lr : 0U;
    s_crash.boot = s_boot;
    s_crash.uptime_ms = k_uptime_get_32();
    s_crash.magic = FAULT_CRASH_MAGIC;
    s_crash.crc = crash_crc(&s_crash);

    LOG_PANIC();
    LOG_ERR("Resetting system");
    sys_arch_reboot(0);
    CODE_UNREACHABLE;
}

/* ─── BLE 명령 ───────────────────────────────────────────────── */

static uint8_t *put_le32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
    return p + 4;
}

static uint32_t get_le32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

int binu_ob_fault_log_handle_get(const uint8_t *body, size_t body_len,
                                 uint8_t *out, size_t max, size_t *out_len)
{
    if (body_len != 4U) {
        return binu_ob_build_error_response(BINU_OB_OP_GET_FAULT_LOG, BINU_OB_STATUS_MALFORMED,
                                            out, max, out_len);
    }

    uint32_t after = get_le32(body);
    uint8_t payload[FAULT_PAGE_FIXED + FAULT_RECORD_WIRE * FAULT_PAGE_RECORDS];
    uint8_t *rec = payload + FAULT_PAGE_FIXED;
    uint8_t n = 0U;
    uint8_t more = 0U;
    uint16_t dropped;
    k_spinlock_key_t key = k_spin_lock(&s_lock);

    dropped = s_image.dropped;
    for (unsigned int i = 0U; s_ready && i < s_image.used; i++) {
        const fault_record_t *r = record_at(i);

        if (r->seq <= s_image.acked_seq || r->seq <= after) {
            continue;
        }
        if (n == FAULT_PAGE_RECORDS) {
            more = 1U;
            break;
        }
        rec = put_le32(rec, r->seq);
        rec = put_le32(rec, r->boot);
        rec = put_le32(rec, r->uptime_ms);
        rec = put_le32(rec, r->detail);
        rec = put_le32(rec, r->detail2);
        *rec++ = r->code;
        *rec++ = r->sub;
        *rec++ = r->count;
        *rec++ = 0U;
        n++;
    }
    k_spin_unlock(&s_lock, key);

    const uint8_t *serial = binu_ob_module_serial_bin();
    uint8_t *p = payload;

    *p++ = FAULT_PAGE_FORMAT;
    p = put_le32(p, APPVERSION);
    p = put_le32(p, s_boot);
    if (serial != NULL) {
        memcpy(p, serial, BINU_OB_SERIAL_BIN_LEN);
    } else {
        memset(p, 0, BINU_OB_SERIAL_BIN_LEN);
    }
    p += BINU_OB_SERIAL_BIN_LEN;
    *p++ = (uint8_t)dropped;
    *p++ = (uint8_t)(dropped >> 8);
    *p++ = more;
    *p++ = n;

    return binu_ob_build_ok_response(BINU_OB_OP_GET_FAULT_LOG, out, max, out_len, payload,
                                     FAULT_PAGE_FIXED + (size_t)n * FAULT_RECORD_WIRE);
}

int binu_ob_fault_log_handle_ack(const uint8_t *body, size_t body_len,
                                 uint8_t *out, size_t max, size_t *out_len)
{
    if (body_len != 4U) {
        return binu_ob_build_error_response(BINU_OB_OP_ACK_FAULT_LOG, BINU_OB_STATUS_MALFORMED,
                                            out, max, out_len);
    }

    uint32_t up_to = get_le32(body);
    bool in_range;
    k_spinlock_key_t key = k_spin_lock(&s_lock);

    in_range = s_ready && up_to < s_image.next_seq;
    if (in_range && up_to > s_image.acked_seq) {
        /* 플래시에는 다음 안전한 시점에 간다.  그 전에 전원이 끊기면 다시 올라갈 뿐이다. */
        s_image.acked_seq = up_to;
        s_image.crc = image_crc(&s_image);
        s_dirty = true;
    }
    k_spin_unlock(&s_lock, key);

    if (!in_range) {
        return binu_ob_build_error_response(BINU_OB_OP_ACK_FAULT_LOG, BINU_OB_STATUS_MALFORMED,
                                            out, max, out_len);
    }
    return binu_ob_build_ok_response(BINU_OB_OP_ACK_FAULT_LOG, out, max, out_len, NULL, 0U);
}
