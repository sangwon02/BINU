/*
 * BINU · Option B · NVS · 헬퍼 · Key ID · 네임스페이스.
 *
 * 정본: docs/PHASE2_NVS_SCHEMA.md.
 *
 * Zephyr · NVS · 라이브러리 · wrap · 앱 · 층에서 · 편하게 · 사용.
 *
 * P2-CD Step 7 (2026-08-03): room_id 축을 peer_id_hash(SHA-256, 32B) 축으로 재정의.
 *   기존 binu_ob_room_index_entry_t (char room_id[64]) → binu_ob_peer_index_entry_t
 *   (uint8_t peer_id_hash[32]). Wire spec 도 length prefix 제거하고 고정 32B.
 *   Zero-knowledge · Phase 8 Sealed Sender 정합. 마이그레이션 없음 (개발 하드웨어 재플래시).
 */

#ifndef BINU_OB_NVS_HELPERS_H
#define BINU_OB_NVS_HELPERS_H

#include <stdint.h>
#include <stddef.h>

/* ─── Fixed · Key IDs · Phase 2 · NVS Schema ─────────────────────── */

#define BINU_OB_NVS_KEY_IDENTITY_PRIV        0x0001  /* 32B · Ed25519 · priv */
#define BINU_OB_NVS_KEY_IDENTITY_PUB         0x0002  /* 32B · Ed25519 · pub */
#define BINU_OB_NVS_KEY_K_SEAL               0x0003  /* 32B · AES-256 */
#define BINU_OB_NVS_KEY_PAIRING_FINGERPRINT  0x0004  /* 16B · TOFU */
/**
 * 4B · 부팅 카운터 · 켤 때마다 +1 · 절대 되돌아가지 않는다.
 *
 * liveness attest (op 0x62) 의 재생 방어 축. uptime 만으로는 부팅 때 0 으로
 * 되돌아가 옛 프레임과 구분이 안 되므로, (boot_counter, uptime) 쌍으로 모듈
 * 일생 동안 단조 증가하는 값을 만든다.
 */
#define BINU_OB_NVS_KEY_BOOT_COUNTER         0x0005  /* 4B · LE · 부팅마다 +1 */
/* 현장 고장 기록 · fault_log.c 의 struct fault_image 통째. 비밀이 아니어서 초기화(0x73)가 지우지 않는다. */
#define BINU_OB_NVS_KEY_FAULT_LOG            0x0020

/* ── Phase 3 · 소유자 바인딩 (docs/PHASE3_MODULE_BINDING_FSM.md § 10) ──
 *
 * 저장되는 것은 전부 **공개키·해시**다. 새로운 비밀은 모듈에 추가되지 않는다.
 * 0x0006 슬롯의 존재 여부가 곧 바인딩 축(B0/B1)이다.
 *
 * ⚠️ "소유자 개인키" 라는 단일 비밀은 존재하지 않는다. 폰마다 자기 device 키쌍을
 * 갖고 priv 는 그 폰을 떠나지 않으며, 기기 교체는 키를 옮기는 것이 아니라
 * **새 공개키를 인가받는 것**이다 (§5.2). */
#define BINU_OB_NVS_KEY_AUTHORIZED_DEVICE_PUB 0x0006 /* 32B · Ed25519 pub · 존재=BOUND */
#define BINU_OB_NVS_KEY_OWNER_ACCOUNT_HASH    0x0007 /* 32B · SHA-256(account id) */
/* 아래 셋은 **번호만 예약** · v1 미사용 (슬롯을 쓰지 않으므로 플래시 소비 없음).
 * 후속에서 추가할 때 NVS 레이아웃을 바꾸지 않기 위한 자리다. */
/* 32B · 초기화 코드 verifier = SHA-256(도메인 ‖ 코드).
 *
 * 최초 등록(0x70) 때 함께 기록한다. 원문 코드는 모듈에 남기지 않는다 — NVS 를 덤프
 * 당해도 코드가 그대로 나오면 안 되기 때문이다. 슬롯이 없으면(구펌웨어로 등록된
 * 모듈) 0x73 은 거부된다. */
#define BINU_OB_NVS_KEY_RESET_VERIFIER        0x0008
#define BINU_OB_NVS_KEY_CLAIM_FAIL_COUNT      0x0009 /* 예약 · 후속 §18.1 */
/* 4B LE · 초기화할 때마다 +1. 앱이 "내가 알던 그 모듈이 초기화됐다" 를 감지하는 데 쓴다.
 * 값 자체가 비밀은 아니라 GET_OWNER_INFO 로 누구에게나 나간다. */
#define BINU_OB_NVS_KEY_OWNER_EPOCH           0x000A
/* ⚠️ Zephyr NVS 는 아이템 하나가 섹터(4096B) 하나를 못 넘는다. Phase B (슬롯
 * 32→256) 이후 index 통짜 blob 은 9,220B 라 nvs_write 가 무조건 -ENOSPC 였다
 * (2026-08-06 실기기 첫 MINT 에서 발견). 그래서 index 는 **분해 저장** 한다:
 *   - 0x0010/0x0011 · entry_count 만 (uint16_t · 2B)
 *   - 0x0200+i / 0x0300+i · entries[i] (36B) · i < entry_count
 * 쓰기 순서는 entries 먼저 · count 마지막 — 중간 전원 차단 시 count 가 옛값이라
 * 고아 entry 는 보이지 않는다 (crash-safe). NVS 는 동일 데이터 재쓰기를 스킵하므로
 * append 비용은 실질 2 write (신규 entry + count). */
#define BINU_OB_NVS_KEY_PEER_INDEX           0x0010  /* peer_index · entry_count (2B) */
#define BINU_OB_NVS_KEY_GROUP_INDEX          0x0011  /* group_index · entry_count (2B) (P2-E) */
#define BINU_OB_NVS_KEY_PEER_INDEX_ENTRY_BASE  0x0200  /* + slot · 36B entry · 0x0200-0x02FF */
#define BINU_OB_NVS_KEY_GROUP_INDEX_ENTRY_BASE 0x0300  /* + slot · 36B entry · 0x0300-0x03FF */

/* peer 별 · K_author · 슬롯 · offset · base.
 * 원 K_self_R (0x0100) + K_recv (0x1000) + lock_state (0x2000) 3 슬롯 → 통합.
 * P2-CD Step 7: room_id 축에서 peer_id_hash 축으로 재정의. slot_id 는 그대로 유지.
 * K_author 는 나 자신 것만 · 각 peer 상대별로 하나 저장.
 * slot_id = 0 ~ MAX_PEERS-1 · NVS Key ID = base + slot_id. */
#define BINU_OB_NVS_KEY_PEER_AUTHOR_BASE     0x0100  /* K_author · base */

/* P2-E · 비밀 그룹 · per-group 슬롯 · offset · base (docs/PHASE2E_GROUP_KAUTHOR.md § 6).
 * GKEK · 그룹당 하나 · 참여자 module NVS 만.
 * K_author (per-group) · Alice 자기 K_author · 그룹당 하나.
 * slot_id = 0 ~ MAX_GROUPS-1 · NVS Key ID = base + slot_id. 32B raw · 기존 read/write_key 재사용. */
#define BINU_OB_NVS_KEY_ROOM_AUTHOR_BASE     0x7000  /* 0x7000–0x70ff · atomic room records */

#define BINU_OB_NVS_KEY_GKEK_BASE            0x5000  /* per-group · GKEK · base */
#define BINU_OB_NVS_KEY_GROUP_AUTHOR_BASE    0x6000  /* per-group · 자기 K_author · base */

/* ─── Constants ──────────────────────────────────────────────────── */

/* SHA-256 hash of the peer user_id string (zero-knowledge on wire). */
#define BINU_OB_PEER_ID_HASH_LEN     32

/* Phase B (2026-08-05) · 확장성 · 32 → 256.
 *
 * 이전 · MVP · 32 슬롯 · 스택 (4KB) 가정 · 하지만 · 실 · prj.conf · CONFIG_BT_RX_
 * STACK_SIZE=12288 · CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE=24576 · 이미 · 12/24KB.
 * peer_index @ 256 · = · 256 * (32+2+2) + 4 · = · 9220 B · 12KB · 24KB · 안전.
 *
 * 실사용 · 사용자당 · 200+ · 관계 (친구 · 그룹) · 감당 · 카톡 헤비유저 · 커버.
 * 이 이상 · Phase 3 · 페이지드 · 인덱스 · NVS 파티션 · 확장 · 검토. */
#define BINU_OB_MAX_PEERS            256
#define BINU_OB_KEY_LEN              32
#define BINU_OB_PAIRING_FP_LEN       16

/* P2-E · 비밀 그룹 · group_id 는 SHA-256(group_id_string) 32B fixed.
 * MAX_GROUPS · peer_index 와 동일 256 · index blob 크기 · 256 * (32+2+2) + 4 = 9220B.
 * 스택 여유 (BLE RX 12KB · 워크큐 24KB) · 안전. 초과 시 앱 UX 로 그룹 정리 유도. */
#define BINU_OB_GROUP_ID_HASH_LEN    32
#define BINU_OB_MAX_GROUPS           256

/* ─── Peer Index Entry · 구조체 ────────────────────────────────── */

#pragma pack(push, 1)

typedef struct {
    uint8_t  peer_id_hash[BINU_OB_PEER_ID_HASH_LEN];  /* SHA-256(peer_user_id) */
    uint16_t slot_id;      /* 0 ~ BINU_OB_MAX_PEERS-1 */
    uint16_t reserved;
} binu_ob_peer_index_entry_t;

typedef struct {
    binu_ob_peer_index_entry_t entries[BINU_OB_MAX_PEERS];
    uint16_t                    entry_count;
    uint16_t                    reserved;
} binu_ob_peer_index_t;

/* P2-E · 비밀 그룹 · index · entry. peer_index 와 동형 · group_id_hash 축. */
typedef struct {
    uint8_t  group_id_hash[BINU_OB_GROUP_ID_HASH_LEN];  /* SHA-256(group_id_string) */
    uint16_t slot_id;      /* 0 ~ BINU_OB_MAX_GROUPS-1 */
    uint16_t reserved;
} binu_ob_group_index_entry_t;

typedef struct {
    binu_ob_group_index_entry_t entries[BINU_OB_MAX_GROUPS];
    uint16_t                    entry_count;
    uint16_t                    reserved;
} binu_ob_group_index_t;

#pragma pack(pop)

/* ─── API ────────────────────────────────────────────────────────── */

/**
 * NVS · 파티션 · 초기화 · main.c · 부팅 · 시 · 호출.
 * @return 0 · 성공 · <0 · 실패
 */
int binu_ob_nvs_init(void);

/**
 * 32B · 키 · 읽기 (identity_priv · identity_pub · K_seal · K_author).
 * @param key_id · NVS · Key ID
 * @param out    · 32B · 버퍼
 * @return 0 · 성공 · -ENOENT · 미존재 · <0 · 기타 · 오류
 */
int binu_ob_nvs_read_key(uint16_t key_id, uint8_t out[BINU_OB_KEY_LEN]);

/**
 * 32B · 키 · 쓰기.
 * @return 0 · 성공 · <0 · 실패
 */
int binu_ob_nvs_write_key(uint16_t key_id, const uint8_t in[BINU_OB_KEY_LEN]);

/**
 * 32B · 슬롯 · zeroize (destroy · peer · 전용).
 */
int binu_ob_nvs_zeroize_key(uint16_t key_id);

/**
 * Pairing · fingerprint · 16B · 읽기/쓰기.
 * 잘못된 읽기 길이·부분 쓰기는 -EIO로 반환한다.
 */
int binu_ob_nvs_read_pairing_fp(uint8_t out[BINU_OB_PAIRING_FP_LEN]);
int binu_ob_nvs_write_pairing_fp(const uint8_t in[BINU_OB_PAIRING_FP_LEN]);

/**
 * Peer · index · 조회/등록/삭제.
 */
int binu_ob_nvs_peer_index_read(binu_ob_peer_index_t *out);
int binu_ob_nvs_peer_index_write(const binu_ob_peer_index_t *in);

/**
 * peer_id_hash · 로 · slot_id · 검색. -1 · 미존재.
 */
int binu_ob_nvs_find_peer_slot(const uint8_t peer_id_hash[BINU_OB_PEER_ID_HASH_LEN]);

/**
 * P2-E · Group · index · 조회/등록/삭제. peer 계와 동형.
 */
int binu_ob_nvs_group_index_read(binu_ob_group_index_t *out);
int binu_ob_nvs_group_index_write(const binu_ob_group_index_t *in);
int binu_ob_nvs_find_group_slot(const uint8_t group_id_hash[BINU_OB_GROUP_ID_HASH_LEN]);

/**
 * 첫 · 부팅 · TRNG · identity + K_seal + pairing_fp · 생성 · 저장.
 * 이미 · 있으면 · noop.
 */
int binu_ob_nvs_ensure_bootstrap(void);

/**
 * 대화 키 전체 삭제 — RESET_MODULE(0x73) 전용.
 *
 * K_seal 은 회전으로 처리되지만, **K_author · GKEK 는 회전이 없다** — 삭제하지
 * 않으면 초기화 후 새 주인이 S4 권한으로 이전 주인의 대화 키를 그대로 꺼낼 수
 * 있다 (2026-08-25 Codex 리뷰 ③). 다음을 전부 0 덮어쓰기 후 delete 한다:
 *
 *   ROOM_AUTHOR_BASE + 0..255          · 방별 루트·조회 해시·손상 확인 레코드
 *   PEER_AUTHOR_BASE  + 0..MAX_PEERS-1   · 상대별 K_author
 *   GKEK_BASE         + 0..MAX_GROUPS-1  · 그룹 GKEK
 *   GROUP_AUTHOR_BASE + 0..MAX_GROUPS-1  · 그룹 내 자기 K_author
 *   PEER/GROUP_INDEX_ENTRY_BASE + slot   · 인덱스 엔트리 (방 목록 열거 차단)
 *   PEER_INDEX · GROUP_INDEX             · 엔트리 수
 *
 * 인덱스가 아니라 **슬롯 범위 전체를 훑는다** — 인덱스에서 빠졌지만 zeroize 가
 * 실패해 남아 있던 고아 키("슬롯 하나 누수 < 키 혼선" 정책의 잔재)까지 잡기
 * 위해서다. 존재하지 않는 슬롯은 건너뛰므로 플래시 마모는 실제 키 수에 비례한다.
 *
 * @returns 0 = 전부 삭제됨 · <0 = 하나라도 실패 (첫 오류 코드) — 호출자는 초기화를
 *          **중단해야 한다.** 키가 남은 채 미바인딩이 되면 그대로 유출 경로다.
 */
int binu_ob_nvs_wipe_conversation_keys(void);

#endif /* BINU_OB_NVS_HELPERS_H */
