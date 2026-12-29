/*
 * BINU · Option B · firmware · 현장 고장 기록.
 *
 * RTT 는 J-Link 를 물렸을 때만 보인다.  사용자 손에 있는 모듈의 부품·펌웨어 오류는 여기
 * 쌓였다가 소유자 폰이 연결될 때 BLE(0x74/0x75)로 앱을 거쳐 서버까지 간다.
 *
 * 설계 요약은 fault_log.c 머리말 · 와이어는 docs/PHASE2_BLE_WIRE_SPEC.md § Fault Log.
 */

#ifndef BINU_OB_FAULT_LOG_H
#define BINU_OB_FAULT_LOG_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/**
 * 고장 코드.  서버는 숫자 그대로 저장하므로 값을 재사용하거나 바꾸면 안 된다.
 */
typedef enum {
    /* 리셋 원인 */
    BINU_OB_FAULT_POWER_ON           = 0x01, /* 전원 인가 · 전지 교체 또는 전압 강하(BOR) */
    BINU_OB_FAULT_WATCHDOG           = 0x02, /* 워치독 리셋 · 펌웨어 멈춤 */
    BINU_OB_FAULT_LOCKUP             = 0x03, /* CPU lockup 리셋 */

    /* 펌웨어 · sub = k_fatal reason · detail = PC · detail2 = LR */
    BINU_OB_FAULT_CRASH              = 0x10,

    /* 홀 센서 */
    BINU_OB_FAULT_HALL_INIT          = 0x20, /* sub = 단계 · detail = err */
    BINU_OB_FAULT_HALL_READ          = 0x21, /* detail = err */
    BINU_OB_FAULT_HALL_FLAP          = 0x22, /* 붙어 있는데 "떨어짐" 이 잠깐 읽힘 */
    BINU_OB_FAULT_HALL_SPURIOUS_WAKE = 0x23, /* 자석 없이 System OFF 에서 깨어남 */

    /* 배터리 측정 */
    BINU_OB_FAULT_ADC_INIT           = 0x30, /* sub = 단계 · detail = err */
    BINU_OB_FAULT_ADC_READ           = 0x31, /* detail = err */
    BINU_OB_FAULT_BATTERY_LOW        = 0x32, /* detail = mV */

    /* 내장 플래시 · detail = err · detail2 = NVS key */
    BINU_OB_FAULT_NVS_WRITE          = 0x40,
    BINU_OB_FAULT_NVS_READ           = 0x41,

    /* BLE · detail = err */
    BINU_OB_FAULT_BLE_ENABLE         = 0x50,
    BINU_OB_FAULT_BLE_ADVERTISE      = 0x51,
} binu_ob_fault_code_t;

/* HALL_INIT 의 sub. */
#define BINU_OB_FAULT_HALL_STEP_GPIO      1
#define BINU_OB_FAULT_HALL_STEP_CONFIGURE 2
#define BINU_OB_FAULT_HALL_STEP_CALLBACK  3
#define BINU_OB_FAULT_HALL_STEP_IRQ       4
#define BINU_OB_FAULT_HALL_STEP_READ      5

/* ADC_INIT 의 sub. */
#define BINU_OB_FAULT_ADC_STEP_READY      1
#define BINU_OB_FAULT_ADC_STEP_CHANNEL    2

/**
 * 부팅 시 1회 · NVS 초기화 직후 · **bt_enable() 전에** 부른다.
 *
 * 저장된 기록을 올리고, 직전 크래시와 리셋 원인을 기록한 뒤 플래시에 반영한다.
 */
void binu_ob_fault_log_init(void);

/**
 * 고장 한 건 기록.  어떤 컨텍스트(ISR 포함)에서도 부를 수 있고 플래시를 건드리지 않는다.
 *
 * 가장 최근 미확인 기록과 내용이 같으면 새 칸을 쓰지 않고 횟수만 올린다.
 *
 * @return 새 기록을 만들었으면 true · 횟수만 올렸거나 init 전이면 false.
 */
bool binu_ob_fault_log_add(uint8_t code, uint8_t sub, uint32_t detail, uint32_t detail2);

/**
 * 바뀐 내용이 있으면 NVS 에 반영한다.
 *
 * ⚠️ 라디오가 멈춘 구간(bt_enable 전 · System OFF 직전)에서만 부른다.  광고 중 플래시
 * 쓰기는 MPSL 어서트를 낸 적이 있다 (main.c 5단계 주석).
 */
void binu_ob_fault_log_flush(void);

/** 이번 부팅이 System OFF 에서 깨어난 것인가. */
bool binu_ob_fault_log_woke_from_off(void);

/**
 * 0x74 GET_FAULT_LOG · req [after_seq(4 LE)].
 * @return 0 = 응답 완성 (형식 오류도 STATUS 로 담아 0) · <0 = 버퍼 부족.
 */
int binu_ob_fault_log_handle_get(const uint8_t *body, size_t body_len,
                                 uint8_t *out, size_t max, size_t *out_len);

/**
 * 0x75 ACK_FAULT_LOG · req [up_to_seq(4 LE)].
 * @return 0 = 응답 완성 (형식 오류도 STATUS 로 담아 0) · <0 = 버퍼 부족.
 */
int binu_ob_fault_log_handle_ack(const uint8_t *body, size_t body_len,
                                 uint8_t *out, size_t max, size_t *out_len);

#endif /* BINU_OB_FAULT_LOG_H */
