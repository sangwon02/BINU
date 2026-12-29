/*
 * BINU · Option B · 소유자 바인딩 (Phase 3).
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md § 5 · § 8 · § 10.
 *
 * ## 무엇을 저장하는가
 *
 * 모듈 NVS 에 **현재 인가된 폰의 Ed25519 공개키**(`AUTHORIZED_DEVICE_PUB`)와
 * 계정 식별자 해시를 둔다. 슬롯 존재 여부가 곧 바인딩 축(B0/B1)이다.
 *
 * ## "소유자 개인키" 는 없다
 *
 * 폰마다 자기 device 키쌍을 갖고 priv 는 그 폰의 하드웨어 보안 저장소를 떠나지
 * 않는다. 기기 교체는 키를 옮기는 것이 아니라 **새 공개키를 인가받는 것**이므로,
 * 서버나 클라우드에 맡길 비밀이 애초에 존재하지 않는다.
 */

#ifndef BINU_OB_OWNER_BINDING_H
#define BINU_OB_OWNER_BINDING_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#include <zephyr/bluetooth/conn.h>

#include "nvs_helpers.h"

/** Ed25519 공개키 길이 (device_pub · module identity_pub 공통). */
#define BINU_OB_DEVICE_PUB_LEN 32

/** 계정 식별자 해시 길이 (SHA-256). */
#define BINU_OB_ACCOUNT_HASH_LEN 32

/**
 * 부팅 시 1회 · NVS 에서 바인딩을 로드해 static 캐시에 적재.
 * `binu_ob_nvs_init()` 이후 · `binu_ob_fsm_init()` 이전에 호출.
 *
 * 0: 정상 등록 정보를 읽었거나 등록 항목이 실제로 없음(-ENOENT).
 * 음수: 읽기 오류/손상. 기존 캐시와 Flash를 보존한다.
 * 호출자는 오류 시 BLE를 시작하지 않아야 한다. 미등록으로 처리하면 안 된다.
 */
int binu_ob_binding_load(void);

/** 바인딩 여부. `binu_ob_binding_load()` 성공 이후에만 유효. */
bool binu_ob_binding_is_bound(void);

/**
 * 저장된 인가 기기 공개키. 미바인딩이면 NULL.
 * 버퍼 소유권은 이 모듈에 있다 (복사하지 말고 즉시 사용).
 */
const uint8_t *binu_ob_binding_device_pub(void);

/**
 * 제시된 device_pub 이 인가된 기기의 것인지 상수시간 비교.
 * 미바인딩이면 항상 false.
 */
bool binu_ob_binding_matches(const uint8_t device_pub[BINU_OB_DEVICE_PUB_LEN]);

/**
 * Char 7 · Ownership · dispatcher.
 * ble_control_service.c 의 write 핸들러에서 호출.
 */
int binu_ob_dispatch_ownership(struct bt_conn *conn,
                                const uint8_t *payload, size_t len,
                                uint8_t *resp_out, size_t resp_max, size_t *resp_len);

#endif /* BINU_OB_OWNER_BINDING_H */
