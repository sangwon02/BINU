/*
 * BINU · Option B · NVS · 헬퍼 · 구현.
 *
 * 정본: docs/PHASE2_NVS_SCHEMA.md.
 *
 * Zephyr · NVS · 라이브러리 · 저수준 · API · 앱 · 층 · 간편 · 인터페이스.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/fs/nvs.h>
#include <zephyr/storage/flash_map.h>
#include <zephyr/drivers/flash.h>
#include <string.h>

#include "nvs_helpers.h"
#include "room_author.h"
#include "opcodes.h"
#include "fault_log.h"

LOG_MODULE_REGISTER(binu_ob_nvs, LOG_LEVEL_INF);

/* k_author.c · 등 · 다른 · 소스에서 · K_author · 슬롯 · 저장 · 위해 · extern · 접근.
 * static · 제거 · 하여 · 동일 · NVS · 마운트 · 공유. */
struct nvs_fs binu_ob_nvs;

int binu_ob_nvs_init(void)
{
    int err;
    const struct flash_area *fa;

    err = flash_area_open(FIXED_PARTITION_ID(storage_partition), &fa);
    if (err) {
        LOG_ERR("flash_area_open failed (err %d)", err);
        return err;
    }

    struct flash_pages_info info;
    err = flash_get_page_info_by_offs(flash_area_get_device(fa),
                                       fa->fa_off, &info);
    if (err) {
        LOG_ERR("flash_get_page_info failed (err %d)", err);
        return err;
    }

    binu_ob_nvs.flash_device = flash_area_get_device(fa);
    binu_ob_nvs.offset = fa->fa_off;
    binu_ob_nvs.sector_size = info.size;
    binu_ob_nvs.sector_count = fa->fa_size / info.size;

    err = nvs_mount(&binu_ob_nvs);
    if (err) {
        LOG_ERR("nvs_mount failed (err %d)", err);
        return err;
    }
    LOG_INF("NVS · mounted · sectors=%u · size=%u",
            binu_ob_nvs.sector_count, binu_ob_nvs.sector_size);
    return 0;
}

int binu_ob_nvs_read_key(uint16_t key_id, uint8_t out[BINU_OB_KEY_LEN])
{
    ssize_t n = nvs_read(&binu_ob_nvs, key_id, out, BINU_OB_KEY_LEN);
    if (n == BINU_OB_KEY_LEN) return 0;
    if (n < 0) {
        /* -ENOENT 는 "아직 없는 슬롯" 이라 고장이 아니다. */
        if (n != -ENOENT) {
            (void)binu_ob_fault_log_add(BINU_OB_FAULT_NVS_READ, 0U, (uint32_t)n, key_id);
        }
        return (int)n;
    }
    if (n == 0) return -ENOENT;
    LOG_WRN("nvs_read key_id=0x%04x · partial %zd / %d",
            key_id, n, BINU_OB_KEY_LEN);
    (void)binu_ob_fault_log_add(BINU_OB_FAULT_NVS_READ, 0U, (uint32_t)-EIO, key_id);
    return -EIO;
}

int binu_ob_nvs_write_key(uint16_t key_id, const uint8_t in[BINU_OB_KEY_LEN])
{
    ssize_t n = nvs_write(&binu_ob_nvs, key_id, in, BINU_OB_KEY_LEN);
    if (n == BINU_OB_KEY_LEN || n == 0) return 0;
    (void)binu_ob_fault_log_add(BINU_OB_FAULT_NVS_WRITE, 0U, (uint32_t)(n < 0 ? (int)n : -EIO),
                                key_id);
    if (n < 0) return (int)n;
    return -EIO;
}

int binu_ob_nvs_zeroize_key(uint16_t key_id)
{
    uint8_t zeros[BINU_OB_KEY_LEN] = {0};
    /* zero-write 후 delete. ⚠️ NVS 는 append-only 라 이것이 **물리 덮어쓰기를
     * 보장하지 않는다** — 옛 레코드는 섹터 GC 전까지 플래시에 남는다 (플래시 덤프
     * 방어는 APPROTECT · §18.5). API 경로는 delete 로 닫힌다. */
    ssize_t n = nvs_write(&binu_ob_nvs, key_id, zeros, BINU_OB_KEY_LEN);
    if (n < 0) {
        LOG_ERR("zeroize · key_id=0x%04x · zero overwrite 실패 (%zd)", key_id, n);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_NVS_WRITE, 0U, (uint32_t)n, key_id);
        return (int)n;
    }
    /* ⚠️ delete 까지 성공해야 슬롯 재사용이 안전하다 (2026-08-10).
     * delete 가 실패하면 옛 K_author 아이템이 (0 으로 덮였더라도) 남는다. 그 slot_id 를
     * 다음 MINT 가 재사용하고 · 새 키 write 직전에 죽으면 새 peer 가 옛 슬롯을 읽는다.
     * 그래서 성공/실패를 삼키지 않고 호출자에게 올린다 — 호출자는 실패 시 슬롯 해제를
     * 포기해야 한다 (슬롯 하나 누수 < 키 혼선). */
    int err = nvs_delete(&binu_ob_nvs, key_id);
    if (err) {
        LOG_ERR("zeroize · key_id=0x%04x · nvs_delete 실패 (%d)", key_id, err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_NVS_WRITE, 1U, (uint32_t)err, key_id);
        return err;
    }
    return 0;
}

/* ─── RESET_MODULE · 대화 키 전체 삭제 ───────────────────────── */

/**
 * key_id 하나를 "있으면 지운다" — 없으면 0 (성공 취급).
 *
 * `item_len` 은 **호출자가 아는 슬롯 크기**다. 프로브 읽기의 반환값에서 크기를
 * 추정하지 않는다 (2026-08-29 Codex ③) — Zephyr `nvs_read` 는 버퍼가 작을 때
 * 저장된 아이템의 실제 크기(ate.len)를 돌려주지만, 그 의미론에 기대느니 우리가
 * 스키마로 아는 고정 크기를 쓰는 편이 버전·구현 변화에 안전하다. 저장된 크기가
 * 예상과 달라도(손상) zero-write 는 새 레코드로 대체되고 delete 가 항목을 지우므로
 * API 수준 결과는 같다.
 *
 * ⚠️ **한계 — 플래시 물리 이력**: NVS 는 append-only 로그다. zero-write 는 "최신
 * 레코드가 0" 이 되게 할 뿐, **옛 레코드의 비밀 바이트는 섹터가 재활용(GC)될
 * 때까지 플래시에 남는다.** 이는 이 파일의 zeroize_key 를 포함한 zero-write 정책
 * 전체의 공통 한계이며, API 로 읽는 경로는 delete 로 막히지만 **플래시를 직접
 * 덤프하는 공격은 막지 못한다.** 그 공격의 방어선은 APPROTECT + secure boot
 * (설계서 §18.5) 다 — RESET_MODULE 의 위협 모델(다음 주인의 S4 권한 접근)은
 * API 경로이므로 delete 로 충분히 닫힌다.
 */
static int wipe_if_present(uint16_t key_id, size_t item_len)
{
    uint8_t probe;
    ssize_t n = nvs_read(&binu_ob_nvs, key_id, &probe, 1);
    if (n == -ENOENT || n == 0) return 0;          /* 없음 · 할 일 없음 */
    if (n < 0) return (int)n;

    uint8_t zeros[BINU_OB_ROOM_AUTHOR_RECORD_LEN] = {0};
    if (item_len > sizeof(zeros)) item_len = sizeof(zeros);

    ssize_t w = nvs_write(&binu_ob_nvs, key_id, zeros, item_len);
    if (w < 0) {
        LOG_ERR("wipe · key_id=0x%04x · zero overwrite 실패 (%zd)", key_id, w);
        return (int)w;
    }
    int err = nvs_delete(&binu_ob_nvs, key_id);
    if (err) {
        LOG_ERR("wipe · key_id=0x%04x · delete 실패 (%d)", key_id, err);
        return err;
    }
    return 0;
}

int binu_ob_nvs_wipe_conversation_keys(void)
{
    int first_err = 0;

    /* 범위 전체를 훑는다 — 인덱스에 없는 고아 키까지 잡는다 (헤더 주석 참조).
     * item_len 은 PHASE2_NVS_SCHEMA.md 의 고정 슬롯 크기다. */
    static const struct { uint16_t base; uint16_t count; uint8_t item_len; } ranges[] = {
        { BINU_OB_NVS_KEY_ROOM_AUTHOR_BASE, BINU_OB_ROOM_AUTHOR_SLOTS,
          BINU_OB_ROOM_AUTHOR_RECORD_LEN },
        { BINU_OB_NVS_KEY_PEER_AUTHOR_BASE,       BINU_OB_MAX_PEERS,  BINU_OB_KEY_LEN },
        { BINU_OB_NVS_KEY_GKEK_BASE,              BINU_OB_MAX_GROUPS, BINU_OB_KEY_LEN },
        { BINU_OB_NVS_KEY_GROUP_AUTHOR_BASE,      BINU_OB_MAX_GROUPS, BINU_OB_KEY_LEN },
        { BINU_OB_NVS_KEY_PEER_INDEX_ENTRY_BASE,  BINU_OB_MAX_PEERS,
          sizeof(binu_ob_peer_index_entry_t) },
        { BINU_OB_NVS_KEY_GROUP_INDEX_ENTRY_BASE, BINU_OB_MAX_GROUPS,
          sizeof(binu_ob_group_index_entry_t) },
    };
    for (size_t r = 0; r < ARRAY_SIZE(ranges); r++) {
        for (uint16_t k = 0; k < ranges[r].count; k++) {
            int err = wipe_if_present(ranges[r].base + k, ranges[r].item_len);
            if (err && first_err == 0) first_err = err;
        }
    }

    /* 엔트리 수(2B)는 마지막에 — 먼저 지우면 중간 실패 시 엔트리만 남아 헷갈린다. */
    int err = wipe_if_present(BINU_OB_NVS_KEY_PEER_INDEX, sizeof(uint16_t));
    if (err && first_err == 0) first_err = err;
    err = wipe_if_present(BINU_OB_NVS_KEY_GROUP_INDEX, sizeof(uint16_t));
    if (err && first_err == 0) first_err = err;

    if (first_err) {
        LOG_ERR("wipe_conversation_keys · 일부 실패 (%d) · 초기화를 중단해야 함", first_err);
        return first_err;
    }
    LOG_INF("wipe_conversation_keys · 완료");
    return 0;
}

int binu_ob_nvs_read_pairing_fp(uint8_t out[BINU_OB_PAIRING_FP_LEN])
{
    ssize_t n = nvs_read(&binu_ob_nvs, BINU_OB_NVS_KEY_PAIRING_FINGERPRINT,
                          out, BINU_OB_PAIRING_FP_LEN);
    if (n == BINU_OB_PAIRING_FP_LEN) return 0;
    if (n == 0) return -ENOENT;
    return n < 0 ? (int)n : -EIO;
}

int binu_ob_nvs_write_pairing_fp(const uint8_t in[BINU_OB_PAIRING_FP_LEN])
{
    ssize_t n = nvs_write(&binu_ob_nvs, BINU_OB_NVS_KEY_PAIRING_FINGERPRINT,
                           in, BINU_OB_PAIRING_FP_LEN);
    if (n == BINU_OB_PAIRING_FP_LEN || n == 0) return 0;
    if (n < 0) return (int)n;
    return -EIO;
}

/* Lock state 관련 API 제거 (2026-07-25) · K_author 배급 게이팅에 자연 흡수.
 * 상세: docs/PHASE2_KAUTHOR_PROTOCOL.md § 2.3. */

/* ─── Index · 분해 저장 · 공용 구현 ──────────────────────────────────
 *
 * 통짜 blob (9,220B) 은 NVS 섹터(4,096B) 한계로 저장 불가 (헤더 주석 참조).
 * count 아이템 + per-entry 아이템으로 분해한다. entry 구조체는 pack(1) 36B 로
 * peer/group 이 동형이라 raw 바이트로 공용 처리한다.
 */

static int index_read_chunked(uint16_t count_key, uint16_t entry_base,
                              void *entries, size_t entry_size,
                              uint16_t max_entries, uint16_t *entry_count)
{
    uint16_t count = 0;
    ssize_t n = nvs_read(&binu_ob_nvs, count_key, &count, sizeof(count));
    if (n == 0) return -ENOENT;  /* 첫 · 부팅 · 빈 · index. */
    if (n < 0) return (int)n;
    if (n != sizeof(count) || count > max_entries) {
        LOG_ERR("index · count 오염 · key=0x%04x · n=%zd · count=%u", count_key, n, count);
        return -EIO;
    }
    for (uint16_t i = 0; i < count; i++) {
        uint8_t *dst = (uint8_t *)entries + (size_t)i * entry_size;
        n = nvs_read(&binu_ob_nvs, entry_base + i, dst, entry_size);
        if (n != (ssize_t)entry_size) {
            /* count 는 있는데 entry 가 없다/짧다 → 오염. 쓰기 순서 (entries 먼저 ·
             * count 마지막) 상 정상 경로에서는 발생하지 않는다. */
            LOG_ERR("index · entry 누락 · key=0x%04x · i=%u · n=%zd", entry_base + i, i, n);
            return -EIO;
        }
    }
    *entry_count = count;
    return 0;
}

static int index_write_chunked(uint16_t count_key, uint16_t entry_base,
                               const void *entries, size_t entry_size,
                               uint16_t entry_count)
{
    /* entries 먼저 · count 마지막 (crash-safe · 헤더 주석). 동일 데이터 재쓰기는
     * NVS 가 내부에서 스킵하므로 append 시 실비용은 신규 entry + count 뿐. */
    for (uint16_t i = 0; i < entry_count; i++) {
        const uint8_t *src = (const uint8_t *)entries + (size_t)i * entry_size;
        ssize_t n = nvs_write(&binu_ob_nvs, entry_base + i, src, entry_size);
        if (n < 0) return (int)n;
    }
    ssize_t n = nvs_write(&binu_ob_nvs, count_key, &entry_count, sizeof(entry_count));
    if (n < 0) return (int)n;
    /* remove(compact) 는 한 번에 1 개만 줄어드므로 · 바로 위 고아 entry 하나만
     * 지우면 잔존물이 없다 (count gate 로 안 보이지만 · 디스크 위생). */
    (void)nvs_delete(&binu_ob_nvs, entry_base + entry_count);
    return 0;
}

int binu_ob_nvs_peer_index_read(binu_ob_peer_index_t *out)
{
    memset(out, 0, sizeof(*out));
    return index_read_chunked(BINU_OB_NVS_KEY_PEER_INDEX,
                              BINU_OB_NVS_KEY_PEER_INDEX_ENTRY_BASE,
                              out->entries, sizeof(out->entries[0]),
                              BINU_OB_MAX_PEERS, &out->entry_count);
}

int binu_ob_nvs_peer_index_write(const binu_ob_peer_index_t *in)
{
    return index_write_chunked(BINU_OB_NVS_KEY_PEER_INDEX,
                               BINU_OB_NVS_KEY_PEER_INDEX_ENTRY_BASE,
                               in->entries, sizeof(in->entries[0]),
                               in->entry_count);
}

int binu_ob_nvs_find_peer_slot(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN])
{
    binu_ob_peer_index_t idx;
    int err = binu_ob_nvs_peer_index_read(&idx);
    if (err == -ENOENT) return -1;
    if (err) return err;
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        if (memcmp(idx.entries[i].peer_id_hash, peer_id_hash,
                   BINU_OB_PEER_ID_HASH_LEN) == 0) {
            return idx.entries[i].slot_id;
        }
    }
    return -1;
}

int binu_ob_nvs_ensure_bootstrap(void)
{
    /* module_identity.c · binu_ob_module_identity_bootstrap · 에서 · 처리. */
    return 0;
}

/* ─── P2-E · Group index · peer_index 와 · 동일 · 패턴 ───────── */

int binu_ob_nvs_group_index_read(binu_ob_group_index_t *out)
{
    memset(out, 0, sizeof(*out));
    return index_read_chunked(BINU_OB_NVS_KEY_GROUP_INDEX,
                              BINU_OB_NVS_KEY_GROUP_INDEX_ENTRY_BASE,
                              out->entries, sizeof(out->entries[0]),
                              BINU_OB_MAX_GROUPS, &out->entry_count);
}

int binu_ob_nvs_group_index_write(const binu_ob_group_index_t *in)
{
    return index_write_chunked(BINU_OB_NVS_KEY_GROUP_INDEX,
                               BINU_OB_NVS_KEY_GROUP_INDEX_ENTRY_BASE,
                               in->entries, sizeof(in->entries[0]),
                               in->entry_count);
}

int binu_ob_nvs_find_group_slot(const uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN])
{
    binu_ob_group_index_t idx;
    int err = binu_ob_nvs_group_index_read(&idx);
    if (err == -ENOENT) return -1;
    if (err) return err;
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        if (memcmp(idx.entries[i].group_id_hash, group_id_hash,
                   BINU_OB_GROUP_ID_HASH_LEN) == 0) {
            return idx.entries[i].slot_id;
        }
    }
    return -1;
}
