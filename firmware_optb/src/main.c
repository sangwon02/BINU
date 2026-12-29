/*
 * BINU · Option B · firmware · main · entry point.
 *
 * 정본: 팀원버전/docs/BINU_FINAL_ARCHITECTURE.md § 5.
 * 부팅 · 시퀀스: docs/PHASE2_NVS_SCHEMA.md § 초기 · 부팅 · 시퀀스.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/gap.h>
#include <zephyr/bluetooth/conn.h>
#include <string.h>

#include "opcodes.h"
#include "nvs_helpers.h"
#include "ble_uuids.h"
#include "module_fsm.h"
#include "owner_binding.h"
#include "hall_sensor.h"
#include "fault_log.h"

LOG_MODULE_REGISTER(binu_ob_main, LOG_LEVEL_INF);

/* Forward · declarations · 각 · 모듈 · 초기화 · 함수. */
extern int binu_ob_ble_service_init(void);
extern int binu_ob_liveness_ping_start(void);
extern bool binu_ob_led_indicator_init(void);
extern void binu_ob_led_indicator_set_advertising(bool advertising);
extern int binu_ob_module_identity_bootstrap(void);

#include "module_serial.h"

/* ─── 광고 데이터 ─────────────────────────────────────────────
 *
 * 31바이트 예산:
 *   flags            3B  (len1 + type1 + value1)
 *   UUID128_ALL     18B  (len1 + type1 + uuid16B)
 *   제조사 데이터     8B  (len1 + type1 + company2 + serial4)
 *   ──────────────────────
 *   합계            29B  → 2B 여유
 *
 * 모듈 번호를 **scan response 가 아니라 광고 본문**에 싣는 이유: scan response 는
 * 스캐너가 추가 요청을 보내야 받을 수 있어 혼잡한 자리에서 누락되기 쉽다. 최초
 * 등록은 바로 그 혼잡한 자리(팝업스토어)를 위한 기능이므로 본문에 둔다.
 *
 * ⚠️ company id 0xFFFF 는 Bluetooth SIG 가 **테스트용으로 예약**한 값이다. 상용
 * 출시 전에는 할당받은 식별자로 교체해야 한다 (앱의 같은 상수도 함께).
 */
#define BINU_OB_ADV_COMPANY_ID_LO 0xFF
#define BINU_OB_ADV_COMPANY_ID_HI 0xFF

/* [company_lo][company_hi][serial 4B] — serial 은 부팅 시 런타임으로 채운다. */
static uint8_t adv_mfg_data[2 + BINU_OB_SERIAL_BIN_LEN] = {
    BINU_OB_ADV_COMPANY_ID_LO,
    BINU_OB_ADV_COMPANY_ID_HI,
    0, 0, 0, 0,
};

/* ⚠️ const 가 아니다 — 위 serial 4B 를 부팅 시 채워야 하기 때문. */
static struct bt_data ad[] = {
    BT_DATA_BYTES(BT_DATA_FLAGS, (BT_LE_AD_GENERAL | BT_LE_AD_NO_BREDR)),
    BT_DATA_BYTES(BT_DATA_UUID128_ALL, BINU_OB_SERVICE_UUID),
    BT_DATA(BT_DATA_MANUFACTURER_DATA, adv_mfg_data, sizeof(adv_mfg_data)),
};

/**
 * 계산된 모듈 번호를 광고 버퍼에 넣는다. `bt_le_adv_start` 보다 **먼저** 불러야 한다.
 *
 * 번호 계산이 실패하면 4B 가 0 으로 남는다 — 앱은 그 값을 유효한 번호로 보지
 * 않으므로(0 은 예약) 이 모듈을 번호로 찾지 못한다. 광고 자체는 계속되므로 이미
 * 바인딩된 기기의 재연결에는 영향이 없다.
 */
static void adv_fill_serial(void)
{
    const uint8_t *serial = binu_ob_module_serial_bin();
    if (serial == NULL) {
        LOG_WRN("Advertising · 모듈 번호 없음 · 번호 기반 등록이 불가능하다");
        return;
    }
    memcpy(&adv_mfg_data[2], serial, BINU_OB_SERIAL_BIN_LEN);
}

/* Board A/B · 구분 · 광고 이름. CMakeLists.txt · BINU_OB_MODULE_BOARD_A/B · 컴파일 · define. */
#if defined(BINU_OB_MODULE_BOARD_B)
#define BINU_OB_ADV_NAME "BINU-OptionB-B"
#else
#define BINU_OB_ADV_NAME "BINU-OptionB-A"
#endif

static const struct bt_data sd[] = {
    BT_DATA(BT_DATA_NAME_COMPLETE, BINU_OB_ADV_NAME, sizeof(BINU_OB_ADV_NAME) - 1),
};

/* ble_control_service.c · disconnect · 콜백 · 에서 · advertising · 재시작 · 위해 · 노출. */
const struct bt_data *binu_ob_ad_data(size_t *out_len)
{
    *out_len = ARRAY_SIZE(ad);
    return ad;
}

const struct bt_data *binu_ob_sd_data(size_t *out_len)
{
    *out_len = ARRAY_SIZE(sd);
    return sd;
}

static void bt_ready(int err)
{
    if (err) {
        LOG_ERR("Bluetooth init failed (err %d)", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_BLE_ENABLE, 0U, (uint32_t)err, 0U);
        return;
    }
    LOG_INF("Bluetooth · initialized");

    /* Zephyr · 4.2 · BT_LE_ADV_CONN_NAME · 제거 · BT_LE_ADV_CONN_FAST_1 + 이름 포함
     * scan response · 사용. sd[] 에 · 이미 · BT_DATA_NAME_COMPLETE · 포함. */
    err = bt_le_adv_start(BT_LE_ADV_CONN_FAST_1, ad, ARRAY_SIZE(ad),
                          sd, ARRAY_SIZE(sd));
    if (err) {
        LOG_ERR("Advertising failed to start (err %d)", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_BLE_ADVERTISE, 0U, (uint32_t)err, 0U);
        binu_ob_led_indicator_set_advertising(false);
        return;
    }
    LOG_INF("Advertising · started · device=\"%s\"", BINU_OB_ADV_NAME);
    /* LED1 점멸 시작. 이 호출이 빠져 있어서 광고 중인데도 LED 가 계속 꺼져 있었다 —
     * led_indicator 는 init 만 되고 상태를 아무도 안 알려줘 내부 플래그가 false 에
     * 머물렀다. LED 가 유일한 로컬 표시기라 "펌웨어가 죽었나" 로 오인하게 된다
     * (led_indicator.h 주석: "두 LED 가 모두 꺼져 있으면 펌웨어가 죽은 것"). */
    binu_ob_led_indicator_set_advertising(true);
}

int main(void)
{
    int err;

    LOG_INF("=====================================");
    LOG_INF("BINU · Option B · firmware · booting");
    LOG_INF("Wire · Spec · docs/PHASE2_BLE_WIRE_SPEC.md");
    LOG_INF("NVS  · Spec · docs/PHASE2_NVS_SCHEMA.md");
    LOG_INF("=====================================");

    /* 1. NVS · 초기화 · Zephyr · NVS · 파티션 · flash 매핑. */
    err = binu_ob_nvs_init();
    if (err) {
        LOG_ERR("NVS init failed (err %d)", err);
        return err;
    }
    LOG_INF("NVS · initialized");

    /* 1.5. 고장 기록 · 직전 크래시와 리셋 원인을 남긴다.  플래시를 쓰므로 라디오보다 먼저. */
    binu_ob_fault_log_init();

    /* 2. 신원 키쌍·K_seal·pairing_fp 확인, 중단된 최초 저장 완료. */
    err = binu_ob_module_identity_bootstrap();
    if (err) {
        LOG_ERR("module identity bootstrap failed (err %d)", err);
        return err;
    }

    /* 2.2. 모듈 번호 계산 + 광고 버퍼 채우기 (최초 등록 대상 지정용).
     *
     * ⚠️ **bt_enable() 보다 먼저** 해야 한다 — bt_ready() 콜백이 곧바로 ad[] 를
     * 읽어 광고를 시작하므로, 여기서 채우지 않으면 첫 광고에 번호가 0 으로 나간다.
     *
     * 실패해도 부팅은 계속한다. 번호 없이도 이미 바인딩된 기기는 정상 재연결되고,
     * 막히는 것은 번호 기반 최초 등록뿐이다. 여기서 멈추면 정상 사용자까지 잃는다.
     */
    err = binu_ob_module_serial_init();
    if (err) {
        LOG_WRN("module serial init failed (err %d) · 번호 기반 등록 불가", err);
    }
    adv_fill_serial();

    /* 2.5. 소유자 바인딩 로드 + FSM 초기화 (Phase 3).
     *
     * ⚠️ 순서가 중요하다 — binding_load() 가 NVS 를 읽어야 fsm_init() 이 바인딩 축을
     * 올바르게 세운다. 그리고 둘 다 **BLE enable 이전**이어야 한다: 광고가 시작된
     * 뒤에 초기화하면 그 사이 들어온 연결이 미초기화 게이트를 만난다.
     *
     * 여기서 NVS 를 읽는 것은 라디오를 켜기 전이라 MPSL 경합 문제도 없다
     * (docs/PCB_BRINGUP_2026-08-20.md § 1 참조). */
    err = binu_ob_binding_load();
    if (err) {
        LOG_ERR("owner binding load failed (err %d) · BLE 시작 중단", err);
        return err;
    }
    binu_ob_fsm_init();

    /* 3. LED · Hall sensor · 초기화. */
#ifndef BINU_OB_SKIP_HALL_GATE
    binu_ob_hall_sensor_init_with_retry();
#else
    LOG_WRN("hall sensor · gating · SKIPPED (dev build)");
#endif

    if (!binu_ob_led_indicator_init()) {
        LOG_WRN("LED · init · failed");
    }

    /* 4. BLE · GATT · Option B · 서비스 · 등록. */
    err = binu_ob_ble_service_init();
    if (err) {
        LOG_ERR("BLE service init failed (err %d)", err);
        return err;
    }

    /* 5. Liveness · Ping · 시작.  bt_enable() 보다 **앞에** 둔다.
     *
     * 이 함수는 boot_counter 를 NVS 에 쓴다 = 플래시 쓰기다.  전에는 bt_enable()
     * 뒤에 있어서, 광고가 이미 돌고 있는 상태에서 플래시를 썼다.  NVMC 동작은
     * 코드 인출까지 멈춰 세우므로 MPSL 이 예약해 둔 라디오 이벤트 시각을 놓치고,
     * 그러면 MPSL 은 엉뚱한 시각에 송신하는 대신 어서트하고 시스템을 정지시킨다
     * (MPSL ASSERT 5,904 · 부팅 85~92ms).  라디오를 켜기 전에 써 두면 그 창이
     * 아예 없어진다.
     *
     * 800ms 타이머가 BLE 보다 먼저 시작되는 건 무해하다 — attest_once 는
     * -ENOTCONN/-ENOTSUP 을 이미 조용히 넘긴다. */
    err = binu_ob_liveness_ping_start();
    if (err) {
        LOG_WRN("Liveness ping start failed (err %d)", err);
    }

    /* 6. Bluetooth · stack · enable · advertising · 시작. */
    err = bt_enable(bt_ready);
    if (err) {
        LOG_ERR("Bluetooth enable failed (err %d)", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_BLE_ENABLE, 0U, (uint32_t)err, 0U);
        binu_ob_fault_log_flush();
        return err;
    }

    LOG_INF("BINU · Option B · ready · awaiting Mutual Auth");
    return 0;
}
