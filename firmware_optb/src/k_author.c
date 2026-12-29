/*
 * BINU · Option B · Char 3 · K_author · Delivery + Local Ops · 핸들러.
 *
 * Wire · Spec: docs/PHASE2_BLE_WIRE_SPEC.md § Char 3.
 * K_author · 프로토콜: docs/PHASE2_KAUTHOR_PROTOCOL.md.
 * NVS · Schema: docs/PHASE2_NVS_SCHEMA.md.
 *
 * ⚠️ 원 room_keys.c (K_recv/K_self_R/lock_state) 를 · K_author 프로토콜로 · 통합 · 대체
 *    (2026-07-25 결정). 상세: PHASE2_KAUTHOR_PROTOCOL.md § 2.
 *
 * P2-CD Step 7 (2026-08-03): 방 개념 폐기 · peer_id_hash(SHA-256, 32B) 축으로 재배선.
 *   payload = peer_id_hash(32B) 고정 · length prefix 제거. AAD 와 HKDF info 재정의.
 *   HKDF info base v1 → v2 태그 신규 · 골든벡터 재생성 대상 (Step 8).
 *
 * 로컬 · Ops (자기 폰 ↔ 자기 모듈):
 *   0x30 · GET_KAUTHOR      · 자기 K_author · 조회 · payload=[peer_id_hash(32)]
 *   0x31 · MINT_KAUTHOR     · 신규 peer · TRNG · K_author · payload=[peer_id_hash(32)]
 *   0x32 · DESTROY_KAUTHOR  · peer · 폭파 · payload=[peer_id_hash(32)]
 *
 * 원거리 · Delivery (서버 릴레이 · A 모듈 ↔ R 모듈):
 *   0x40 · KAUTHOR_INIT     · payload=[author_id_hash(32)][peer_id_hash(32)]
 *   0x41 · KAUTHOR_SERVE    · payload=[peer_id_hash(32)][E_R_pub(32)][nonce(16)][ts(8)]
 *   0x42 · KAUTHOR_ACCEPT   · payload=[E_A_pub(32)][wrapped(48)][sig(64)][author_ik_pub(32)]
 *
 * ⚠️ Delivery 3 단계 · MVP · 스캐폴딩 · 실 · 크립토 · 구현 · 은 · 실기기 · 첫 · 왕복
 *    성공 · 후 · 채움. mutual_auth.c (X25519 ECDH · HKDF) · session_aead.c (AES-GCM)
 *    · ecdsa_sign.c (Ed25519) · 프리미티브 · 재사용.
 *
 * ⚠️ Phase 1 · MVP · 로컬 · Ops · 응답 · 평문 · Session AEAD · 봉인 · 은 · Mutual Auth
 *    실 · 활성화 · 후 · 배선.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/conn.h>
#include <zephyr/fs/nvs.h>
#include <zephyr/drivers/entropy.h>
#include <zephyr/device.h>
#include <string.h>
#include <errno.h>

#include <psa/crypto.h>
#include <psa/crypto_extra.h>

#include "opcodes.h"
#include "room_author.h"
#include "nvs_helpers.h"

LOG_MODULE_REGISTER(binu_ob_k_author, LOG_LEVEL_INF);

/* KAUTHOR delivery HKDF info base. Actual info = base(27B) || nonce(16B) = 43B.
 * P2-CD Step 7: peer 축 재배선 · v2 태그 신규. AAD 도 peer_id_hash 32B 로 재정의. */
#define HKDF_INFO_KAUTHOR_BASE     "binu_ob_kauthor_peer_v2___"
#define HKDF_INFO_KAUTHOR_BASE_LEN 27

/* ble_control_service.c · 의 · Char 3 · async · notify · 헬퍼. workqueue · handler ·
 * 완료 · 시점 · 에서 · 호출 · pn_kauthor · 슬롯 · 재사용. */
extern int binu_ob_notify_kauthor_async(const uint8_t *buf, size_t len);

/* nvs_helpers.c · 마운트 · NVS · 공유. */
extern struct nvs_fs binu_ob_nvs;

/* ─── 내부 · 헬퍼 ───────────────────────────────────────────────── */

/**
 * 응답 · header · [VER][OP][STATUS][LEN] · + · 빈 · payload · 작성.
 */
static int write_error_resp(uint8_t op, uint8_t status,
                             uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (resp_max < 4) return -EINVAL;
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = op;
    resp_out[2] = status;
    resp_out[3] = 0;
    *resp_len = 4;
    return 0;
}

/**
 * K_author · NVS · Key ID · 계산 (slot_id · 0 ~ MAX_PEERS-1).
 */
static inline uint16_t key_author(uint16_t slot_id)
{
    return BINU_OB_NVS_KEY_PEER_AUTHOR_BASE + slot_id;
}

/**
 * TRNG · 32B · 획득.
 */
static int trng_read_32(uint8_t buf[BINU_OB_KEY_LEN])
{
    const struct device *entropy = DEVICE_DT_GET(DT_CHOSEN(zephyr_entropy));
    if (!device_is_ready(entropy)) {
        LOG_ERR("TRNG · entropy device · not ready");
        return -ENODEV;
    }
    int err = entropy_get_entropy(entropy, buf, BINU_OB_KEY_LEN);
    if (err) {
        LOG_ERR("TRNG · entropy_get_entropy failed (%d)", err);
        return err;
    }
    return 0;
}

/**
 * peer_id_hash · 로 · slot_id · 찾기. 미존재 · 시 · -1.
 */
static int find_peer(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN],
                     uint16_t *out_slot)
{
    binu_ob_peer_index_t idx;
    int err = binu_ob_nvs_peer_index_read(&idx);
    if (err == -ENOENT) return -1;
    if (err) return err;
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        if (memcmp(idx.entries[i].peer_id_hash, peer_id_hash,
                   BINU_OB_PEER_ID_HASH_LEN) == 0) {
            if (out_slot) *out_slot = idx.entries[i].slot_id;
            return 0;
        }
    }
    return -1;
}

/**
 * peer_id_hash · 신규 · 등록 · slot_id · 할당. 반환 · 새 · slot_id · 또는 · <0.
 *
 * ⚠️ slot_id · 는 · entry_count · 가 · 아니라 · **사용 중 · slot_id · 비트맵 · 의 · 최소
 *    빈 자리** · 로 · 정한다 (2026-08-10 · 치명 · 버그 · 수정).
 *
 * WHY: remove_peer_from_index · 는 · compact · 방식 · 이라 · 마지막 · entry · 를 · 빈 ·
 * 자리로 · 당기면서 · **그 · entry · 의 · slot_id · 를 · 그대로 · 들고 · 온다**. 즉 ·
 * 배열 · 위치(i) · 와 · slot_id · 는 · 삭제 · 한 · 번 · 이후 · 영구히 · 어긋난다.
 * 옛 코드 (`slot_id = idx.entry_count`) · 의 · 실제 · 시나리오:
 *   slot 0,1,2 · 사용 중 → peer(slot 0) · DESTROY → entries[0] · 이 · slot_id=2 · 인
 *   entry · 로 · 대체 · entry_count=2 → 다음 · MINT · 가 · slot_id = entry_count = 2 ·
 *   배정 → NVS · key · 0x0102 · 가 · **서로 · 다른 · 두 · 관계 · 에 · 동시 · 배정**.
 * 결과: 두 · 상대 · 가 · 같은 · K_author · 를 · 공유 (키 · 분리 · 붕괴 · B · 가 · A 의
 * "C 에게 · 쓴 · 메시지" · 를 · 연다) · + · 나중 · MINT · 가 · 앞 · 관계 · 의 · 키 · 를
 * 조용히 · 덮어씀. 에러 · 도 · 안 · 난다.
 *
 * 방식 · 선택: free-list · 는 · NVS · 스키마 · 추가 (영속 · 필요) · max(slot_id)+1 · 은
 * 256 · 상한 · 에서 · 조기 · 고갈. 비트맵 · 은 · 이미 · 읽어 둔 · index · 에서 · 파생 ·
 * 되므로 · 영속 · 상태 · 가 · 없고 · 스택 · 도 · 256bit = 32B · 뿐 · 이다 (index · 자체
 * 9,220B · 가 · 이미 · 스택 · BLE RX 12KB · 워크큐 24KB · 안). 그래서 · 비트맵 · 채택.
 *
 * 회귀 · 시나리오 (펌웨어 · 단위 · 테스트 · 인프라 · 없음 · 실기기 · 수동 · 확인):
 *   MINT(A) MINT(B) MINT(C) → DESTROY(A) → MINT(D)
 *   기대: D · 는 · slot 0 · (A · 가 · 비운 · 자리) · 재사용 · B(1) · C(2) · 는 · 불변.
 *   실패 · 판정: GET(D) · 와 · GET(C) · 가 · 같은 · 32B · 를 · 돌려주면 · 버그 · 재발.
 */
static int allocate_peer_slot(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN],
                              uint16_t *out_slot)
{
    binu_ob_peer_index_t idx;
    int err = binu_ob_nvs_peer_index_read(&idx);
    if (err == -ENOENT) {
        memset(&idx, 0, sizeof(idx));
    } else if (err) {
        return err;
    }
    if (idx.entry_count >= BINU_OB_MAX_PEERS) {
        return -ENOSPC;
    }

    /* 사용 중 · slot_id · 비트맵 (256bit · 32B). slot_id · 는 · 유일 · 하고 ·
     * < MAX_PEERS · 라 · entry_count · 검사 · 를 · 통과하면 · 빈 자리 · 가 · 반드시 · 있다. */
    BUILD_ASSERT(BINU_OB_MAX_PEERS % 8 == 0,
                 "MAX_PEERS 가 8 의 배수가 아니면 비트맵이 짧아져 상위 슬롯이 안 잡힌다");
    uint8_t used[BINU_OB_MAX_PEERS / 8];
    memset(used, 0, sizeof(used));
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        uint16_t s = idx.entries[i].slot_id;
        if (s >= BINU_OB_MAX_PEERS) {
            /* index · 오염. 여기서 · 계속하면 · 어떤 · slot · 을 · 줘도 · 충돌 · 가능 ·
             * 이라 · 조용히 · 진행 · 하지 · 않고 · 실패시킨다. */
            LOG_ERR("peer index · slot_id · 오염 · i=%u · slot_id=%u", i, s);
            return -EIO;
        }
        used[s >> 3] |= (uint8_t)(1u << (s & 7u));
    }

    uint16_t slot_id = BINU_OB_MAX_PEERS;
    for (uint16_t s = 0; s < BINU_OB_MAX_PEERS; s++) {
        if (!(used[s >> 3] & (uint8_t)(1u << (s & 7u)))) {
            slot_id = s;
            break;
        }
    }
    if (slot_id >= BINU_OB_MAX_PEERS) {
        /* 도달 · 불가 (entry_count · 검사 · 와 · 중복) · 방어적 · 반환. */
        return -ENOSPC;
    }

    /* 신규 · entry · 는 · 배열 · **끝** (entry_count · 위치) · 에 · append.
     * entries[slot_id] · 에 · 쓰면 · 위치≠slot_id · 로 · 어긋난 · 배열 · 에서 · 기존 ·
     * entry · 를 · 덮어쓴다 (chunked · 저장 · 은 · 배열 · 위치 · 를 · 그대로 · 키 · 로
     * 쓰므로 · 위치 · 는 · 항상 · 0..entry_count-1 · 연속 · 이어야 · 한다). */
    binu_ob_peer_index_entry_t *e = &idx.entries[idx.entry_count];
    memset(e, 0, sizeof(*e));
    memcpy(e->peer_id_hash, peer_id_hash, BINU_OB_PEER_ID_HASH_LEN);
    e->slot_id = slot_id;
    idx.entry_count++;
    err = binu_ob_nvs_peer_index_write(&idx);
    if (err) return err;
    *out_slot = slot_id;
    return 0;
}

/**
 * peer_id_hash · index · 에서 · 제거 (compact 방식).
 *
 * 배열 · 위치 · 만 · 압축 · 하고 · 각 · entry · 의 · slot_id · 는 · 유지 · 한다.
 * (slot_id · 재배정 · 은 · NVS · 키 · 이동 · 을 · 뜻하므로 · 절대 · 하지 · 않는다.)
 * 비운 · slot_id · 는 · allocate_peer_slot · 의 · 비트맵 · 이 · 빈 자리 · 로 · 본다.
 */
static int remove_peer_from_index(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN])
{
    binu_ob_peer_index_t idx;
    int err = binu_ob_nvs_peer_index_read(&idx);
    if (err) return err;
    for (uint16_t i = 0; i < idx.entry_count; i++) {
        if (memcmp(idx.entries[i].peer_id_hash, peer_id_hash,
                   BINU_OB_PEER_ID_HASH_LEN) == 0) {
            /* Compact: · 마지막 · entry · 를 · 이 · 자리로 · 이동 · entry_count · 감소. */
            if (i != (idx.entry_count - 1)) {
                idx.entries[i] = idx.entries[idx.entry_count - 1];
            }
            memset(&idx.entries[idx.entry_count - 1], 0, sizeof(idx.entries[0]));
            idx.entry_count--;
            return binu_ob_nvs_peer_index_write(&idx);
        }
    }
    return -ENOENT;
}

/* ─── Sub-Handlers · 로컬 · Ops ─────────────────────────────────── */

/**
 * OP=0x30 · GET_KAUTHOR · handler · 자기 K_author · 조회.
 *
 * 요청 · payload · = · [peer_id_hash(32)]
 * 응답 · payload · = · [K_author(32)]
 *
 * ⚠️ Phase 1 · MVP · 응답 · 평문 · Mutual Auth · 세션 AEAD · 활성화 · 후 · 봉인.
 */
static int handle_get_kauthor(const uint8_t *req_payload, size_t req_len,
                                uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_PEER_ID_HASH_LEN) {
        LOG_WRN("GET_KAUTHOR · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_PEER_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_GET_KAUTHOR, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
    const uint8_t *peer_id_hash = req_payload;

    uint16_t slot_id = 0;
    int err = find_peer(peer_id_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("GET_KAUTHOR · unknown peer");
        return write_error_resp(BINU_OB_OP_GET_KAUTHOR, BINU_OB_STATUS_UNKNOWN_ROOM,
                                 resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("GET_KAUTHOR · index read failed (%d)", err);
        return write_error_resp(BINU_OB_OP_GET_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    uint8_t k_author[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_author(slot_id), k_author);
    if (err) {
        LOG_ERR("GET_KAUTHOR · K_author read failed (%d)", err);
        return write_error_resp(BINU_OB_OP_GET_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    if (resp_max < 4 + BINU_OB_KEY_LEN) {
        memset(k_author, 0, sizeof(k_author));
        return -EINVAL;
    }
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_KAUTHOR;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = BINU_OB_KEY_LEN;
    memcpy(resp_out + 4, k_author, BINU_OB_KEY_LEN);
    *resp_len = 4 + BINU_OB_KEY_LEN;

    /* Zeroize · local · copy. */
    memset(k_author, 0, sizeof(k_author));
    return 0;
}

/* ─── MINT_KAUTHOR · async · workqueue · 이관 ────────────────────
 *
 * 이유: TRNG + NVS · 페이지 erase 2회 · 는 · 100ms · 초과 · 가능. BLE RX · thread ·
 * 에서 · 동기 · 실행 · 시 · supervision timeout (6s · prj.conf) · 은 · 여유 있지만 ·
 * 실측 · disconnect · 관찰됨. BLE stack · 이 · RX callback · long block · 을 · 별도 ·
 * timeout · 으로 · 판단 · 가능성. workqueue · 로 · 이관 · RX thread · 즉시 · 해방.
 *
 * 단일 · 슬롯 · MINT · 동시 · 요청 · 은 · 상위 · 계층 (앱) · 이 · 순차 · 처리 · 전제.
 */
typedef struct {
    uint8_t     peer_id_hash[BINU_OB_PEER_ID_HASH_LEN];
    struct k_work work;
} mint_kauthor_job_t;

static void mint_kauthor_work_handler(struct k_work *w);
static mint_kauthor_job_t g_mint_job = {
    .work = Z_WORK_INITIALIZER(mint_kauthor_work_handler),
};

/**
 * MINT · 응답 · 조립 · + · Char 3 · async · notify · 발화.
 */
static void mint_send_result(uint8_t status)
{
    uint8_t resp[4];
    resp[0] = BINU_OB_PROTO_VERSION;
    resp[1] = BINU_OB_OP_MINT_KAUTHOR;
    resp[2] = status;
    resp[3] = 0;
    int err = binu_ob_notify_kauthor_async(resp, sizeof(resp));
    if (err) {
        LOG_WRN("MINT · async notify · failed (%d)", err);
    }
}

/**
 * MINT_KAUTHOR · workqueue · handler.
 * find_peer + allocate_peer_slot + TRNG + NVS write · 실행 · notify · 발화.
 */
static void mint_kauthor_work_handler(struct k_work *w)
{
    printk("[MINT] work · entered\n");
    mint_kauthor_job_t *job = CONTAINER_OF(w, mint_kauthor_job_t, work);

    /* peer_id_hash · 지역 · 사본. work · 완료 · 후 · g_mint_job · 재사용 · 가능. */
    uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN];
    memcpy(peer_id_hash, job->peer_id_hash, BINU_OB_PEER_ID_HASH_LEN);

    /* 1. 이미 · 있으면 · idempotent · OK. */
    uint16_t slot_id = 0;
    printk("[MINT] find_peer start\n");
    int err = find_peer(peer_id_hash, &slot_id);
    printk("[MINT] find_peer err=%d slot=%u\n", err, slot_id);
    if (err == 0) {
        LOG_INF("MINT_KAUTHOR · async · peer · already · exists · slot=%u", slot_id);
        mint_send_result(BINU_OB_STATUS_OK);
        return;
    }
    if (err != -1) {
        LOG_ERR("MINT_KAUTHOR · async · find_peer failed (%d)", err);
        mint_send_result(BINU_OB_STATUS_INTERNAL);
        return;
    }

    /* 2. 신규 · 슬롯 · 할당 (NVS · peer index · write). */
    printk("[MINT] allocate_peer_slot start\n");
    err = allocate_peer_slot(peer_id_hash, &slot_id);
    printk("[MINT] allocate_peer_slot err=%d slot=%u\n", err, slot_id);
    if (err == -ENOSPC) {
        LOG_ERR("MINT_KAUTHOR · async · NVS · peer · slots · full");
        mint_send_result(BINU_OB_STATUS_NVS_FULL);
        return;
    }
    if (err) {
        LOG_ERR("MINT_KAUTHOR · async · allocate_peer_slot failed (%d)", err);
        mint_send_result(BINU_OB_STATUS_INTERNAL);
        return;
    }

    /* 3. TRNG · 32B · K_author · 생성. */
    printk("[MINT] TRNG start\n");
    uint8_t k_author[BINU_OB_KEY_LEN];
    err = trng_read_32(k_author);
    printk("[MINT] TRNG err=%d\n", err);
    if (err) {
        LOG_ERR("MINT_KAUTHOR · async · TRNG failed (%d)", err);
        mint_send_result(BINU_OB_STATUS_INTERNAL);
        return;
    }

    /* 4. NVS · K_author · write. */
    printk("[MINT] NVS write start\n");
    err = binu_ob_nvs_write_key(key_author(slot_id), k_author);
    printk("[MINT] NVS write err=%d\n", err);
    memset(k_author, 0, sizeof(k_author));
    if (err) {
        LOG_ERR("MINT_KAUTHOR · async · NVS · write · failed (%d)", err);
        mint_send_result(BINU_OB_STATUS_INTERNAL);
        return;
    }

    LOG_INF("MINT_KAUTHOR · async · slot=%u · K_author · minted", slot_id);
    printk("[MINT] all done · sending notify\n");
    mint_send_result(BINU_OB_STATUS_OK);
    printk("[MINT] notify submitted · handler exit\n");
}

/**
 * OP=0x31 · MINT_KAUTHOR · handler · 신규 peer · K_author · 생성.
 *
 * 요청 · payload · = · [peer_id_hash(32)]
 * 응답 · payload · = · (없음 · OK · 만)
 *
 * ⚠️ 무거운 · 작업 · (TRNG + NVS × 2) · workqueue · 로 · 이관. RX handler · 는 · 파싱 ·
 * 만 · 하고 · resp_len=0 · 반환 · ble_control_service.c · 는 · async · 신호로 · 인식 ·
 * notify · 는 · mint_kauthor_work_handler · 가 · 완료 · 시점 · 발화.
 */
static int handle_mint_kauthor(const uint8_t *req_payload, size_t req_len,
                                 uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_PEER_ID_HASH_LEN) {
        LOG_WRN("MINT_KAUTHOR · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_PEER_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_MINT_KAUTHOR, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }

    /* 이전 · 작업 · 처리 · 중 · 인 · 경우 · busy · 반환. k_work_is_pending · 도 · 함께
     * 확인. 단일 · 슬롯 · 큐 · 라 · 동시 · MINT · 는 · 앱 · 계층 · 이 · 직렬화 · 전제. */
    if (k_work_is_pending(&g_mint_job.work)) {
        LOG_WRN("MINT_KAUTHOR · previous · async · job · pending · busy");
        return write_error_resp(BINU_OB_OP_MINT_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 요청 · 사본 · 저장. RX buffer · 는 · return · 후 · 재사용 · 될 · 수 · 있음. */
    memcpy(g_mint_job.peer_id_hash, req_payload, BINU_OB_PEER_ID_HASH_LEN);

    int err = k_work_submit(&g_mint_job.work);
    if (err < 0) {
        LOG_ERR("MINT_KAUTHOR · k_work_submit · failed (%d)", err);
        return write_error_resp(BINU_OB_OP_MINT_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    LOG_INF("MINT_KAUTHOR · async · dispatched · peer_id_hash 32B");
    printk("[MINT] RX handler · work submitted · peer_id_hash 32B\n");
    /* resp_len=0 · signals · ble_control_service · to · skip · immediate · notify.
     * mint_kauthor_work_handler · 가 · 완료 · 시점 · binu_ob_notify_kauthor_async · 호출. */
    *resp_len = 0;
    return 0;
}

/**
 * OP=0x33 · GET_MODULE_IDENTITY_PUB · handler · 모듈 Ed25519 identity_pub 반환.
 *
 * 요청 · payload · = · (없음)
 * 응답 · payload · = · [module_identity_pub(32)]
 *
 * 목적: K_author 원거리 릴레이 (KAUTHOR_ACCEPT) 서명 검증 시 저자 폰이
 *      저자 모듈의 identity_pub 를 알아야 함. 앱 층이 이 op 로 자기 모듈 pub 을
 *      획득 · 서버 module-identity 엔드포인트에 등록 · 상대는 서버에서 조회.
 *
 * 인증 게이트 없음 · identity_pub 은 public.
 */
static int handle_get_module_identity_pub(const uint8_t *req_payload, size_t req_len,
                                            uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    (void)req_payload;
    (void)req_len;

    if (resp_max < 4 + BINU_OB_KEY_LEN) {
        LOG_ERR("GET_MODULE_IDENTITY_PUB · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    uint8_t identity_pub[BINU_OB_KEY_LEN];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PUB, identity_pub);
    if (err) {
        LOG_ERR("GET_MODULE_IDENTITY_PUB · NVS read failed (%d)", err);
        return write_error_resp(BINU_OB_OP_GET_MODULE_IDENTITY_PUB,
                                 BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_GET_MODULE_IDENTITY_PUB;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = BINU_OB_KEY_LEN;
    memcpy(resp_out + 4, identity_pub, BINU_OB_KEY_LEN);
    *resp_len = 4 + BINU_OB_KEY_LEN;

    /* identity_pub · 공개값이지만 · 지역 사본 · 위생 zeroize. */
    memset(identity_pub, 0, sizeof(identity_pub));
    LOG_INF("GET_MODULE_IDENTITY_PUB · 32B pub · delivered");
    return 0;
}

/**
 * OP=0x32 · DESTROY_KAUTHOR · handler · peer 폭파 · K_author · zeroize.
 *
 * 요청 · payload · = · [peer_id_hash(32)]
 * 응답 · payload · = · (없음 · OK · 만)
 *
 * 주의: · 로컬 · 저장 · 메시지 · 도 · 사후 · 복호 · 불가.
 *      · 상대 · 폰 · 에 · 남아 · 있는 · 메시지 · 도 · 사후 · 복호 · 불가.
 */
static int handle_destroy_kauthor(const uint8_t *req_payload, size_t req_len,
                                    uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    if (req_len != BINU_OB_PEER_ID_HASH_LEN) {
        LOG_WRN("DESTROY_KAUTHOR · payload len mismatch · got=%zu expected=%d",
                req_len, BINU_OB_PEER_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
    const uint8_t *peer_id_hash = req_payload;

    uint16_t slot_id = 0;
    int err = find_peer(peer_id_hash, &slot_id);
    if (err == -1) {
        /* 없어도 · idempotent · OK. */
        LOG_INF("DESTROY_KAUTHOR · peer · not · found · noop");
        return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_OK,
                                 resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("DESTROY_KAUTHOR · find_peer failed (%d)", err);
        return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* K_author · zeroize · + · index · 제거.
     *
     * ⚠️ 순서 · 와 · 에러 · 처리 · 가 · 보안 · 의미 · 를 · 가진다 (2026-08-10).
     * index · 에서 · 먼저 · 빼면 · 그 · slot_id · 는 · 즉시 · 재사용 · 대상 · 이 · 되는데
     * NVS · 슬롯 · 이 · 안 · 지워졌으면 · 새 · peer · 가 · 옛 · K_author · 를 · 읽는다.
     * 그러니 · zeroize · 성공 · 을 · 확인 · 한 · 뒤에만 · 슬롯 · 을 · 푼다. 실패 · 시 ·
     * 슬롯 · 은 · 점유 · 된 · 채 · 남고 (누수) · 앱 · 에는 · INTERNAL · 을 · 돌려준다. */
    err = binu_ob_nvs_zeroize_key(key_author(slot_id));
    if (err) {
        LOG_ERR("DESTROY_KAUTHOR · zeroize failed · slot=%u (%d) · 슬롯 유지", slot_id, err);
        return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }
    err = remove_peer_from_index(peer_id_hash);
    if (err && err != -ENOENT) {
        LOG_ERR("DESTROY_KAUTHOR · remove_peer_from_index failed (%d)", err);
        return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    LOG_INF("DESTROY_KAUTHOR · slot=%u · K_author · destroyed", slot_id);
    return write_error_resp(BINU_OB_OP_DESTROY_KAUTHOR, BINU_OB_STATUS_OK,
                             resp_out, resp_max, resp_len);
}

/* ─── 내부 크립토 헬퍼 · mutual_auth.c 패턴 재사용 · static 격리 ──── */

/**
 * PSA Crypto 초기화 · idempotent.
 */
static int kauthor_psa_init_once(void)
{
    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author psa_crypto_init failed (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/**
 * X25519 임시 keypair 생성.
 */
static int kauthor_generate_ephem_x25519(uint8_t priv_out[32], uint8_t pub_out[32])
{
    int rc = kauthor_psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE | PSA_KEY_USAGE_EXPORT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_generate_key(&attr, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author generate_key failed (%d)", (int)st);
        return -EIO;
    }

    size_t out_len = 0;
    st = psa_export_key(key_id, priv_out, 32, &out_len);
    if (st != PSA_SUCCESS || out_len != 32) {
        psa_destroy_key(key_id);
        return -EIO;
    }
    st = psa_export_public_key(key_id, pub_out, 32, &out_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || out_len != 32) return -EIO;
    return 0;
}

/**
 * X25519 ECDH shared secret 계산.
 */
static int kauthor_x25519_ecdh(const uint8_t priv[32], const uint8_t peer_pub[32],
                               uint8_t out[32])
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, priv, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t out_len = 0;
    st = psa_raw_key_agreement(PSA_ALG_ECDH, key_id, peer_pub, 32,
                                out, 32, &out_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || out_len != 32) return -EIO;
    return 0;
}

/**
 * HKDF-SHA256 파생 32B.
 */
static int kauthor_hkdf_sha256(const uint8_t *ikm, size_t ikm_len,
                                const uint8_t *salt, size_t salt_len,
                                const uint8_t *info, size_t info_len,
                                uint8_t *out, size_t out_len)
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_DERIVE);
    psa_set_key_algorithm(&attr, PSA_ALG_HKDF(PSA_ALG_SHA_256));
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);

    mbedtls_svc_key_id_t ikm_key;
    psa_status_t st = psa_import_key(&attr, ikm, ikm_len, &ikm_key);
    if (st != PSA_SUCCESS) return -EIO;

    psa_key_derivation_operation_t op = PSA_KEY_DERIVATION_OPERATION_INIT;
    st = psa_key_derivation_setup(&op, PSA_ALG_HKDF(PSA_ALG_SHA_256));
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_bytes(&op, PSA_KEY_DERIVATION_INPUT_SALT,
                                         salt, salt_len);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_key(&op, PSA_KEY_DERIVATION_INPUT_SECRET, ikm_key);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_input_bytes(&op, PSA_KEY_DERIVATION_INPUT_INFO,
                                         info, info_len);
    if (st != PSA_SUCCESS) goto cleanup;
    st = psa_key_derivation_output_bytes(&op, out, out_len);

cleanup:
    psa_key_derivation_abort(&op);
    psa_destroy_key(ikm_key);
    return (st == PSA_SUCCESS) ? 0 : -EIO;
}

/**
 * AES-256-GCM encrypt with fixed all-zero 12B nonce.
 * K_author delivery: session_key is derived fresh each session, so nonce=0*12 is safe.
 *
 * @param key            32B AES-256 session key
 * @param aad            associated data (peer_id_hash(32) || timestamp_le(8))
 * @param aad_len        aad length
 * @param plaintext      32B K_author
 * @param plaintext_len  plaintext length
 * @param out            output buffer (must hold plaintext_len + 16 tag)
 * @param out_max        capacity of out
 * @param out_len        actual output length (plaintext_len + 16)
 */
static int kauthor_aes_gcm_encrypt(const uint8_t key[32],
                                    const uint8_t *aad, size_t aad_len,
                                    const uint8_t *plaintext, size_t plaintext_len,
                                    uint8_t *out, size_t out_max, size_t *out_len)
{
    static const uint8_t zero_nonce[12] = {0};

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_ENCRYPT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, key, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t actual_len = 0;
    st = psa_aead_encrypt(key_id, PSA_ALG_GCM,
                           zero_nonce, sizeof(zero_nonce),
                           aad, aad_len,
                           plaintext, plaintext_len,
                           out, out_max, &actual_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author aead_encrypt failed (%d)", (int)st);
        return -EIO;
    }
    *out_len = actual_len;
    return 0;
}

/**
 * AES-256-GCM decrypt with fixed all-zero 12B nonce.
 * Returns -EBADMSG on GCM tag mismatch.
 */
static int kauthor_aes_gcm_decrypt(const uint8_t key[32],
                                    const uint8_t *aad, size_t aad_len,
                                    const uint8_t *ciphertext, size_t ciphertext_len,
                                    uint8_t *out, size_t out_max, size_t *out_len)
{
    static const uint8_t zero_nonce[12] = {0};

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attr, 256);
    psa_set_key_algorithm(&attr, PSA_ALG_GCM);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DECRYPT);

    mbedtls_svc_key_id_t key_id;
    psa_status_t st = psa_import_key(&attr, key, 32, &key_id);
    if (st != PSA_SUCCESS) return -EIO;

    size_t actual_len = 0;
    st = psa_aead_decrypt(key_id, PSA_ALG_GCM,
                           zero_nonce, sizeof(zero_nonce),
                           aad, aad_len,
                           ciphertext, ciphertext_len,
                           out, out_max, &actual_len);
    psa_destroy_key(key_id);
    if (st == PSA_ERROR_INVALID_SIGNATURE) {
        LOG_WRN("k_author aead_decrypt tag mismatch");
        return -EBADMSG;
    }
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author aead_decrypt failed (%d)", (int)st);
        return -EIO;
    }
    *out_len = actual_len;
    return 0;
}

/**
 * Ed25519 PureEdDSA 서명 · module identity_priv 로.
 * ecdsa_sign.c 의 PSA 패턴 재사용 · 여기서는 NVS 접근을 감싼다.
 */
static int kauthor_ed25519_sign(const uint8_t *msg, size_t msg_len,
                                 uint8_t sig_out[64])
{
    int rc = kauthor_psa_init_once();
    if (rc) return rc;

    uint8_t identity_priv[32];
    int err = binu_ob_nvs_read_key(BINU_OB_NVS_KEY_IDENTITY_PRIV, identity_priv);
    if (err) {
        LOG_ERR("k_author sign · NVS read identity_priv failed (%d)", err);
        return -EIO;
    }

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);

    mbedtls_svc_key_id_t key_id = MBEDTLS_SVC_KEY_ID_INIT;
    psa_status_t st = psa_import_key(&attr, identity_priv, 32, &key_id);
    memset(identity_priv, 0, sizeof(identity_priv));
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author sign · psa_import_key failed (%d)", (int)st);
        return -EIO;
    }

    size_t sig_len = 0;
    st = psa_sign_message(key_id, PSA_ALG_PURE_EDDSA,
                           msg, msg_len,
                           sig_out, 64, &sig_len);
    psa_destroy_key(key_id);
    if (st != PSA_SUCCESS || sig_len != 64) {
        LOG_ERR("k_author sign · psa_sign_message failed st=%d len=%zu",
                (int)st, sig_len);
        memset(sig_out, 0, 64);
        return -EIO;
    }
    return 0;
}

/**
 * Ed25519 PureEdDSA 검증 · author_ik_pub 로 sig 확인.
 * PSA 가 constant-time 처리.
 * @return 0 검증 성공 · -EACCES 서명 불일치 · -EIO 기타 오류
 */
static int kauthor_ed25519_verify(const uint8_t pub[32],
                                   const uint8_t *msg, size_t msg_len,
                                   const uint8_t sig[64])
{
    int rc = kauthor_psa_init_once();
    if (rc) return rc;

    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_TWISTED_EDWARDS));
    psa_set_key_bits(&attr, 255);
    psa_set_key_algorithm(&attr, PSA_ALG_PURE_EDDSA);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_VERIFY_MESSAGE);

    mbedtls_svc_key_id_t key_id = MBEDTLS_SVC_KEY_ID_INIT;
    psa_status_t st = psa_import_key(&attr, pub, 32, &key_id);
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author verify · psa_import_key failed (%d)", (int)st);
        return -EIO;
    }

    st = psa_verify_message(key_id, PSA_ALG_PURE_EDDSA,
                             msg, msg_len,
                             sig, 64);
    psa_destroy_key(key_id);
    if (st == PSA_ERROR_INVALID_SIGNATURE) {
        return -EACCES;
    }
    if (st != PSA_SUCCESS) {
        LOG_ERR("k_author verify · psa_verify_message failed (%d)", (int)st);
        return -EIO;
    }
    return 0;
}

/**
 * HKDF info 조립 헬퍼 · base(27B) || nonce(16B) → out(43B).
 */
static inline void kauthor_build_hkdf_info(const uint8_t nonce[16], uint8_t out[43])
{
    memcpy(out, HKDF_INFO_KAUTHOR_BASE, HKDF_INFO_KAUTHOR_BASE_LEN);
    memcpy(out + HKDF_INFO_KAUTHOR_BASE_LEN, nonce, 16);
}

/**
 * AAD 조립 헬퍼 · peer_id_hash(32B) || timestamp(8B LE).
 * out 크기는 고정 40B. 호출자가 out_len = 40 을 받음.
 * P2-CD Step 7: length prefix 제거 · peer_id_hash 는 항상 32B.
 */
#define KAUTHOR_AAD_LEN (BINU_OB_PEER_ID_HASH_LEN + 8)

static void kauthor_build_aad(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN],
                               uint64_t timestamp,
                               uint8_t out[KAUTHOR_AAD_LEN], size_t *out_len)
{
    memcpy(out, peer_id_hash, BINU_OB_PEER_ID_HASH_LEN);
    size_t off = BINU_OB_PEER_ID_HASH_LEN;
    for (int i = 0; i < 8; i++) {
        out[off + i] = (uint8_t)((timestamp >> (8 * i)) & 0xFF);
    }
    *out_len = KAUTHOR_AAD_LEN;
}

/**
 * Ed25519 서명 대상 88B 조립 · E_A_pub(32)||E_R_pub(32)||nonce(16)||timestamp(8B LE).
 */
static void kauthor_build_sig_msg(const uint8_t e_a_pub[32],
                                   const uint8_t e_r_pub[32],
                                   const uint8_t nonce[16],
                                   uint64_t timestamp,
                                   uint8_t out[88])
{
    memcpy(out, e_a_pub, 32);
    memcpy(out + 32, e_r_pub, 32);
    memcpy(out + 64, nonce, 16);
    for (int i = 0; i < 8; i++) {
        out[80 + i] = (uint8_t)((timestamp >> (8 * i)) & 0xFF);
    }
}

/**
 * TRNG N B 획득 (nonce 등 가변 길이).
 */
static int kauthor_trng_bytes(uint8_t *buf, size_t len)
{
    const struct device *entropy = DEVICE_DT_GET(DT_CHOSEN(zephyr_entropy));
    if (!device_is_ready(entropy)) {
        LOG_ERR("k_author TRNG · entropy device not ready");
        return -ENODEV;
    }
    int err = entropy_get_entropy(entropy, buf, len);
    if (err) {
        LOG_ERR("k_author TRNG · entropy_get_entropy failed (%d)", err);
        return err;
    }
    return 0;
}

/* ─── RAM 세션 상태 · R 측 · KAUTHOR_INIT 슬롯 하나 ─────────────── */

typedef struct {
    bool     valid;
    uint8_t  author_id_hash[BINU_OB_PEER_ID_HASH_LEN];  /* SHA-256(A user_id) */
    uint8_t  peer_id_hash[BINU_OB_PEER_ID_HASH_LEN];    /* SHA-256(R user_id) · AAD 재료 */
    uint8_t  e_r_priv[32];   /* R 측만 사용 · SERVE 는 buffered 응답 대신 stateless */
    uint8_t  e_r_pub[32];    /* ACCEPT 서명 검증 시 필요 */
    uint8_t  nonce[16];
    uint64_t timestamp;
} kauthor_pending_t;

/* 동시 세션 지원은 Phase 3. 지금은 단일 슬롯. */
static kauthor_pending_t g_pending;

/**
 * pending session 슬롯 zeroize.
 */
static void kauthor_pending_clear(void)
{
    memset(&g_pending, 0, sizeof(g_pending));
}

/* ─── Sub-Handlers · 원거리 · Delivery ──────────────────────────── */

/**
 * OP=0x40 · KAUTHOR_INIT · R 측 준비 · E_R keypair 생성.
 *
 * 요청 payload = [author_id_hash(32)][peer_id_hash(32)]  · 64B 고정
 * 응답 payload = [E_R_pub(32)][nonce(16)][timestamp(8B LE)]  · 총 56B (+4 header = 60B)
 *
 * PHASE2_KAUTHOR_PROTOCOL.md § 3.3 Step 1.
 * P2-CD Step 7: length prefix 제거 · 32B hash 고정.
 */
static int handle_kauthor_init(const uint8_t *req_payload, size_t req_len,
                                 uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    /* 1. 페이로드 파싱 · author_id_hash(32) + peer_id_hash(32) = 64B 고정. */
    if (req_len != 2 * BINU_OB_PEER_ID_HASH_LEN) {
        LOG_WRN("KAUTHOR_INIT · payload len mismatch · got=%zu expected=%d",
                req_len, 2 * BINU_OB_PEER_ID_HASH_LEN);
        return write_error_resp(BINU_OB_OP_KAUTHOR_INIT, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
    const uint8_t *author_id_hash = req_payload;
    const uint8_t *peer_id_hash   = req_payload + BINU_OB_PEER_ID_HASH_LEN;

    /* 응답 크기 사전 검사 · 실패 시 세션 상태 오염 방지. */
    const size_t body_len = 32 + 16 + 8;
    if (resp_max < 4 + body_len) {
        LOG_ERR("KAUTHOR_INIT · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 2. E_R keypair 생성. */
    uint8_t e_r_priv[32];
    uint8_t e_r_pub[32];
    int err = kauthor_generate_ephem_x25519(e_r_priv, e_r_pub);
    if (err) {
        LOG_ERR("KAUTHOR_INIT · X25519 keygen failed (%d)", err);
        memset(e_r_priv, 0, sizeof(e_r_priv));
        return write_error_resp(BINU_OB_OP_KAUTHOR_INIT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 3. TRNG 16B nonce. */
    uint8_t nonce[16];
    err = kauthor_trng_bytes(nonce, sizeof(nonce));
    if (err) {
        memset(e_r_priv, 0, sizeof(e_r_priv));
        return write_error_resp(BINU_OB_OP_KAUTHOR_INIT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 4. Timestamp (uptime ms · module 은 wall clock 없음 · monotonic 로 대체). */
    uint64_t timestamp = (uint64_t)k_uptime_get();

    /* 5. RAM 세션 상태 저장 · 기존 pending 있으면 zeroize 후 덮어씀. */
    kauthor_pending_clear();
    g_pending.valid = true;
    memcpy(g_pending.author_id_hash, author_id_hash, BINU_OB_PEER_ID_HASH_LEN);
    memcpy(g_pending.peer_id_hash,   peer_id_hash,   BINU_OB_PEER_ID_HASH_LEN);
    memcpy(g_pending.e_r_priv, e_r_priv, 32);
    memcpy(g_pending.e_r_pub, e_r_pub, 32);
    memcpy(g_pending.nonce, nonce, 16);
    g_pending.timestamp = timestamp;

    /* 6. 응답 조립 · [E_R_pub | nonce | timestamp_le]. */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_KAUTHOR_INIT;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, e_r_pub, 32);
    memcpy(resp_out + 4 + 32, nonce, 16);
    for (int i = 0; i < 8; i++) {
        resp_out[4 + 32 + 16 + i] = (uint8_t)((timestamp >> (8 * i)) & 0xFF);
    }
    *resp_len = 4 + body_len;

    /* 7. 지역 사본 zeroize · e_r_priv 는 세션 상태에만 남김. */
    memset(e_r_priv, 0, sizeof(e_r_priv));
    memset(nonce, 0, sizeof(nonce));
    /* e_r_pub 은 공개값 · zeroize 불필요. */

    LOG_INF("KAUTHOR_INIT · E_R keypair minted · author+peer hash 64B");
    return 0;
}

/**
 * OP=0x41 · KAUTHOR_SERVE · A 측 요청 처리 · K_author wrap + sig 반환.
 *
 * 요청 payload = [peer_id_hash(32)][E_R_pub(32)][nonce(16)][timestamp(8B LE)]  · 88B 고정
 * 응답 payload = [E_A_pub(32)][wrapped(48)][sig(64)]  · 총 144B (+4 header = 148B)
 *
 * PHASE2_KAUTHOR_PROTOCOL.md § 3.3 Step 3.
 * P2-CD Step 7: length prefix 제거 · peer_id_hash 32B 고정.
 * ⚠️ 여기서 peer_id_hash 는 · A 모듈 관점 · 자기 저장소의 R(수신자) 슬롯 조회 키.
 */
static int handle_kauthor_serve(const uint8_t *req_payload, size_t req_len,
                                  uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    /* 1. 페이로드 파싱 · peer_id_hash(32) + E_R_pub(32) + nonce(16) + ts(8) = 88B 고정. */
    const size_t expected = BINU_OB_PEER_ID_HASH_LEN + 32 + 16 + 8;
    if (req_len != expected) {
        LOG_WRN("KAUTHOR_SERVE · payload len mismatch · got=%zu expected=%zu",
                req_len, expected);
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
    const uint8_t *peer_id_hash = req_payload;
    const uint8_t *e_r_pub    = peer_id_hash + BINU_OB_PEER_ID_HASH_LEN;
    const uint8_t *req_nonce  = e_r_pub + 32;
    const uint8_t *ts_le      = req_nonce + 16;
    uint64_t timestamp = 0;
    for (int i = 0; i < 8; i++) {
        timestamp |= ((uint64_t)ts_le[i]) << (8 * i);
    }

    /* 응답 크기 사전 검사. */
    const size_t body_len = 32 + 48 + 64;
    if (resp_max < 4 + body_len) {
        LOG_ERR("KAUTHOR_SERVE · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 2. Peer slot 조회 · NVS K_author 로드. */
    uint16_t slot_id = 0;
    int err = find_peer(peer_id_hash, &slot_id);
    if (err == -1) {
        LOG_WRN("KAUTHOR_SERVE · unknown peer");
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_UNKNOWN_ROOM,
                                 resp_out, resp_max, resp_len);
    }
    if (err) {
        LOG_ERR("KAUTHOR_SERVE · find_peer failed (%d)", err);
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* TODO K_seal unseal · 현재 K_seal 봉인 미구현 → NVS 에서 raw K_author 읽음.
     * 마스터 K_seal 봉인은 후속 작업 (kauthor_init 슬롯 단독 봉인). */
    uint8_t k_author[BINU_OB_KEY_LEN];
    err = binu_ob_nvs_read_key(key_author(slot_id), k_author);
    if (err) {
        LOG_ERR("KAUTHOR_SERVE · NVS read K_author failed slot=%u err=%d", slot_id, err);
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 3. E_A keypair 생성. */
    uint8_t e_a_priv[32];
    uint8_t e_a_pub[32];
    err = kauthor_generate_ephem_x25519(e_a_priv, e_a_pub);
    if (err) {
        memset(k_author, 0, sizeof(k_author));
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 4. ECDH shared. */
    uint8_t shared[32];
    err = kauthor_x25519_ecdh(e_a_priv, e_r_pub, shared);
    memset(e_a_priv, 0, sizeof(e_a_priv));
    if (err) {
        memset(k_author, 0, sizeof(k_author));
        memset(shared, 0, sizeof(shared));
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 5. HKDF-SHA256 · info = base || nonce. */
    uint8_t hkdf_info[HKDF_INFO_KAUTHOR_BASE_LEN + 16];
    kauthor_build_hkdf_info(req_nonce, hkdf_info);
    static const uint8_t zero_salt[32] = {0};
    uint8_t session_key[32];
    err = kauthor_hkdf_sha256(shared, sizeof(shared),
                               zero_salt, sizeof(zero_salt),
                               hkdf_info, sizeof(hkdf_info),
                               session_key, sizeof(session_key));
    memset(shared, 0, sizeof(shared));
    if (err) {
        memset(k_author, 0, sizeof(k_author));
        memset(session_key, 0, sizeof(session_key));
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 6. AAD 조립 · peer_id_hash(32) || timestamp(8). */
    uint8_t aad[KAUTHOR_AAD_LEN];
    size_t aad_len = 0;
    kauthor_build_aad(peer_id_hash, timestamp, aad, &aad_len);

    /* 7. AES-256-GCM wrap · K_author(32) + tag(16) = 48B. */
    uint8_t wrapped[48];
    size_t wrapped_len = 0;
    err = kauthor_aes_gcm_encrypt(session_key, aad, aad_len,
                                    k_author, BINU_OB_KEY_LEN,
                                    wrapped, sizeof(wrapped), &wrapped_len);
    memset(k_author, 0, sizeof(k_author));
    memset(session_key, 0, sizeof(session_key));
    if (err || wrapped_len != 48) {
        LOG_ERR("KAUTHOR_SERVE · wrap failed err=%d len=%zu", err, wrapped_len);
        memset(wrapped, 0, sizeof(wrapped));
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 8. Ed25519 서명 대상 조립 · E_A_pub||E_R_pub||nonce||ts. */
    uint8_t sig_msg[88];
    kauthor_build_sig_msg(e_a_pub, e_r_pub, req_nonce, timestamp, sig_msg);

    uint8_t sig[64];
    err = kauthor_ed25519_sign(sig_msg, sizeof(sig_msg), sig);
    memset(sig_msg, 0, sizeof(sig_msg));
    if (err) {
        memset(wrapped, 0, sizeof(wrapped));
        memset(sig, 0, sizeof(sig));
        return write_error_resp(BINU_OB_OP_KAUTHOR_SERVE, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 9. 응답 조립 · [E_A_pub(32) | wrapped(48) | sig(64)]. */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_KAUTHOR_SERVE;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, e_a_pub, 32);
    memcpy(resp_out + 4 + 32, wrapped, 48);
    memcpy(resp_out + 4 + 32 + 48, sig, 64);
    *resp_len = 4 + body_len;

    /* 10. 위생 zeroize · wrapped/sig 는 공개값이지만 지역 사본 소거. */
    memset(wrapped, 0, sizeof(wrapped));
    memset(sig, 0, sizeof(sig));

    LOG_INF("KAUTHOR_SERVE · wrap+sig delivered · slot=%u", slot_id);
    return 0;
}

/**
 * OP=0x42 · KAUTHOR_ACCEPT · R 측 응답 처리 · K_author 복호 반환.
 *
 * 요청 payload = [E_A_pub(32)][wrapped(48)][sig(64)][author_ik_pub(32)]  · 176B
 * 응답 payload = [K_author(32)]  · 32B (+4 header = 36B)
 *
 * 세션 상태 (author_id_hash, peer_id_hash, E_R_priv, nonce, ts) 는 KAUTHOR_INIT 시 g_pending 저장.
 * PHASE2_KAUTHOR_PROTOCOL.md § 3.3 Step 5.
 * ⚠️ author_ik_pub 은 X3DH 에서 이미 앱 층이 수신 저장 · 앱이 요청 payload 로 넘겨줌.
 */
static int handle_kauthor_accept(const uint8_t *req_payload, size_t req_len,
                                   uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    /* 1. 페이로드 크기 · = · 32 + 48 + 64 + 32 = 176B. */
    if (req_len != 32 + 48 + 64 + 32) {
        LOG_WRN("KAUTHOR_ACCEPT · payload len mismatch · got=%zu expected=176", req_len);
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
    const uint8_t *e_a_pub       = req_payload;
    const uint8_t *wrapped       = req_payload + 32;
    const uint8_t *sig           = req_payload + 32 + 48;
    const uint8_t *author_ik_pub = req_payload + 32 + 48 + 64;

    /* 응답 크기 사전 검사. */
    const size_t body_len = BINU_OB_KEY_LEN;
    if (resp_max < 4 + body_len) {
        LOG_ERR("KAUTHOR_ACCEPT · resp_max=%zu too small", resp_max);
        return -EINVAL;
    }

    /* 2. 세션 상태 조회 · 없으면 AUTH_FAIL. */
    if (!g_pending.valid) {
        LOG_WRN("KAUTHOR_ACCEPT · no pending session · INIT missing");
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_AUTH_FAIL,
                                 resp_out, resp_max, resp_len);
    }

    /* 3. sig_msg 조립 · E_A_pub || E_R_pub(세션 상태) || nonce || ts. */
    uint8_t sig_msg[88];
    kauthor_build_sig_msg(e_a_pub, g_pending.e_r_pub,
                          g_pending.nonce, g_pending.timestamp, sig_msg);

    /* 4. Ed25519 검증 · author_ik_pub 로. */
    int err = kauthor_ed25519_verify(author_ik_pub, sig_msg, sizeof(sig_msg), sig);
    memset(sig_msg, 0, sizeof(sig_msg));
    if (err == -EACCES) {
        LOG_WRN("KAUTHOR_ACCEPT · signature verify failed · MITM or forgery");
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_AUTH_FAIL,
                                 resp_out, resp_max, resp_len);
    }
    if (err) {
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 5. ECDH shared = X25519(E_R_priv, E_A_pub). */
    uint8_t shared[32];
    err = kauthor_x25519_ecdh(g_pending.e_r_priv, e_a_pub, shared);
    if (err) {
        LOG_ERR("KAUTHOR_ACCEPT · ECDH failed (%d)", err);
        memset(shared, 0, sizeof(shared));
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 6. HKDF-SHA256 · SERVE 와 동일 · info = base || nonce. */
    uint8_t hkdf_info[HKDF_INFO_KAUTHOR_BASE_LEN + 16];
    kauthor_build_hkdf_info(g_pending.nonce, hkdf_info);
    static const uint8_t zero_salt[32] = {0};
    uint8_t session_key[32];
    err = kauthor_hkdf_sha256(shared, sizeof(shared),
                               zero_salt, sizeof(zero_salt),
                               hkdf_info, sizeof(hkdf_info),
                               session_key, sizeof(session_key));
    memset(shared, 0, sizeof(shared));
    if (err) {
        memset(session_key, 0, sizeof(session_key));
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 7. AAD 조립 · peer_id_hash(세션 상태 · R 관점 자기 hash) || timestamp(세션 상태).
     *    A 측 SERVE 는 자기 저장소의 R slot 조회용 peer_id_hash 로 AAD 봉인.
     *    R 측 ACCEPT 는 g_pending.peer_id_hash (INIT 시 저장한 · R 자신 hash) 로 AAD 검증.
     *    양측 동일한 hash 를 사용해야 GCM tag 일치. INIT payload 의 peer_id_hash 는
     *    'R 자기 hash' 로 · A 는 서버 릴레이 부착 정보에서 같은 값을 얻는다. */
    uint8_t aad[KAUTHOR_AAD_LEN];
    size_t aad_len = 0;
    kauthor_build_aad(g_pending.peer_id_hash, g_pending.timestamp, aad, &aad_len);

    /* 8. AES-256-GCM decrypt · wrapped(48) → K_author(32). */
    uint8_t k_author[BINU_OB_KEY_LEN];
    size_t k_author_len = 0;
    err = kauthor_aes_gcm_decrypt(session_key, aad, aad_len,
                                    wrapped, 48,
                                    k_author, sizeof(k_author), &k_author_len);
    memset(session_key, 0, sizeof(session_key));
    if (err == -EBADMSG || (err == 0 && k_author_len != BINU_OB_KEY_LEN)) {
        LOG_WRN("KAUTHOR_ACCEPT · GCM decrypt failed · tag or aad mismatch");
        memset(k_author, 0, sizeof(k_author));
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_AUTH_FAIL,
                                 resp_out, resp_max, resp_len);
    }
    if (err) {
        memset(k_author, 0, sizeof(k_author));
        kauthor_pending_clear();
        return write_error_resp(BINU_OB_OP_KAUTHOR_ACCEPT, BINU_OB_STATUS_INTERNAL,
                                 resp_out, resp_max, resp_len);
    }

    /* 9. 응답 · [K_author(32)]. BLE Char 1 세션 AEAD 봉인은 상위 계층 (session_aead) 이
     *    응답 프레임을 다시 감싼다 (Mutual Auth 활성화 후). */
    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = BINU_OB_OP_KAUTHOR_ACCEPT;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)body_len;
    memcpy(resp_out + 4, k_author, BINU_OB_KEY_LEN);
    *resp_len = 4 + body_len;

    /* 10. 지역 K_author 사본 · pending session 완전 zeroize. */
    memset(k_author, 0, sizeof(k_author));
    kauthor_pending_clear();

    LOG_INF("KAUTHOR_ACCEPT · K_author delivered to R phone");
    return 0;
}

/* ─── Public · Dispatcher ────────────────────────────────────────── */

/* opcode_dispatch.c · 공용 · 헤더 · 파서. */
extern int binu_ob_parse_req_header(const uint8_t *buf, size_t buf_len,
                                     uint8_t *out_op, uint16_t *out_payload_len);

/* group_kauthor.c · P2-E · 비밀 그룹 K_author · sub-dispatcher (0x50-0x57).
 * Char 3 · 위 · dispatcher · 를 · 공유 · session AEAD · 자동 · 봉인. */
extern int binu_ob_dispatch_group_kauthor(struct bt_conn *conn, uint8_t op,
                                            const uint8_t *req_payload, size_t req_len,
                                            uint8_t *resp_out, size_t resp_max,
                                            size_t *resp_len);

/**
 * Char 3 · 통합 · Dispatcher.
 * ble_control_service.c · 의 · Char 3 · write · 핸들러 · 에서 · 호출.
 *
 * 시그니처: (conn, full_buf, full_len, resp_out, resp_max, resp_len).
 * full_buf · 는 · [VER][OP][LEN_L][LEN_H][payload...] · 원본.
 */
int binu_ob_dispatch_k_author(struct bt_conn *conn,
                                const uint8_t *buf, size_t buf_len,
                                uint8_t *resp_out, size_t resp_max, size_t *resp_len)
{
    (void)conn;
    uint8_t op = 0;
    uint16_t payload_len = 0;
    int err = binu_ob_parse_req_header(buf, buf_len, &op, &payload_len);
    if (err) {
        LOG_WRN("k_author · dispatch · header · parse · failed (%d)", err);
        return write_error_resp(0x00, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }

    const uint8_t *req_payload = buf + sizeof(binu_ob_req_header_t);
    size_t req_len = (size_t)payload_len;

    switch (op) {
    case BINU_OB_OP_GET_ROOM_AUTHOR:
    case BINU_OB_OP_MINT_ROOM_AUTHOR:
    case BINU_OB_OP_DESTROY_ROOM_AUTHOR:
        if (buf_len != sizeof(binu_ob_req_header_t) + req_len) {
            return write_error_resp(op, BINU_OB_STATUS_MALFORMED,
                                    resp_out, resp_max, resp_len);
        }
        return binu_ob_dispatch_room_author(conn, op, req_payload, req_len,
                                           resp_out, resp_max, resp_len);
    case BINU_OB_OP_GET_KAUTHOR:
        return handle_get_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_MINT_KAUTHOR:
        return handle_mint_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_DESTROY_KAUTHOR:
        return handle_destroy_kauthor(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_GET_MODULE_IDENTITY_PUB:
        return handle_get_module_identity_pub(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_KAUTHOR_INIT:
        return handle_kauthor_init(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_KAUTHOR_SERVE:
        return handle_kauthor_serve(req_payload, req_len, resp_out, resp_max, resp_len);
    case BINU_OB_OP_KAUTHOR_ACCEPT:
        return handle_kauthor_accept(req_payload, req_len, resp_out, resp_max, resp_len);

    /* P2-E · 비밀 그룹 K_author (0x50-0x58) · group_kauthor.c · 로 위임.
     * Char 3 · session AEAD · 는 ble_control_service.c · handle_char_write · 층에서
     * 이미 unwrap 완료 · dispatcher 는 plain payload 를 받음. */
    case BINU_OB_OP_MINT_GKEK:
    case BINU_OB_OP_WRAP_GKEK_FOR_PEER:
    case BINU_OB_OP_INSTALL_GKEK:
    case BINU_OB_OP_DESTROY_GKEK:
    case BINU_OB_OP_MINT_GROUP_KAUTHOR:
    case BINU_OB_OP_DESTROY_GROUP_KAUTHOR:
    case BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK:
    case BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK:
    case BINU_OB_OP_GET_MY_GROUP_KAUTHOR:
        return binu_ob_dispatch_group_kauthor(conn, op, req_payload, req_len,
                                                resp_out, resp_max, resp_len);

    default:
        LOG_WRN("k_author · dispatch · unknown · op=0x%02X", op);
        return write_error_resp(op, BINU_OB_STATUS_MALFORMED,
                                 resp_out, resp_max, resp_len);
    }
}
