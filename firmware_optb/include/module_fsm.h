/*
 * BINU · Option B · 모듈 상태 머신 (FSM) · 명령 진입 게이트.
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md.
 *
 * ## 왜 세 축인가
 *
 * 모듈의 상태는 수명과 저장 위치가 서로 다른 세 갈래로 나뉜다. 하나의 enum 으로
 * 합치면 곱집합(3 × 6 × 2 = 36)이 되고 실제로는 불가능한 조합까지 표현하게 되어
 * 오히려 관리가 나빠진다. 그래서 **상태 변수 세 개**를 두고, 명령의 실행 조건을
 * 그 조합으로 정의한다.
 *
 *   전원 축   P0 OFF / P1 ACTIVE / P2 DETACHING   · RAM + HW latch · 자석 부착 기간
 *   세션 축   S0 IDLE … S5 READY_STRANGER          · RAM          · BLE 연결 하나
 *   바인딩 축 B0 UNBOUND / B1 BOUND                · NVS(영속)    · 모듈 수명
 *
 * ## 이 파일이 닫는 취약점 (V1)
 *
 * 이전 구현은 ble_control_service.c 에서 "세션이 있으면 복호한다" 였다. 세션이
 * 없으면 조건문을 건너뛰고 **평문 프레임을 그대로 dispatcher 로 넘겼다.** 그래서
 * 임의의 BLE 클라이언트가 Mutual Auth 를 생략하고 4 바이트만 써도 K_seal(0x20)·
 * 서명(0x36)·DH(0x37) 가 응답됐다.
 *
 * 여기서는 반대로 뒤집는다 — **"허용 상태가 아니면 거부한다."** 진입 조건은
 * §7 표를 그대로 옮긴 정적 테이블 하나(gate_table)에 모여 있으므로, 리뷰할 때
 * 표와 코드를 1:1 로 대조할 수 있다.
 */

#ifndef BINU_OB_MODULE_FSM_H
#define BINU_OB_MODULE_FSM_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

/* ─── 세션 축 (RAM · BLE 연결 단위) ───────────────────────────── */

typedef enum {
    /** BLE 연결 없음 (광고 중 또는 전원 off). */
    BINU_OB_S_IDLE            = 0,
    /** BLE 링크 성립 · 암호 협상 전. */
    BINU_OB_S_LINKED          = 1,
    /** 0x10 Init 처리 완료 · 세션키 파생됨 · 아직 미확정. */
    BINU_OB_S_NEGOTIATED      = 2,
    /** 0x11 완료 · AEAD 활성 · 모듈이 미바인딩. ENROLL 만 허용. */
    BINU_OB_S_READY_UNBOUND   = 3,
    /** 0x11 완료 · AEAD 활성 · 상대가 인가된 기기. 전체 허용. */
    BINU_OB_S_READY_OWNER     = 4,
    /** 0x11 완료 · AEAD 활성 · 상대가 인가된 기기가 아님. CLAIM 만 허용. */
    BINU_OB_S_READY_STRANGER  = 5,
} binu_ob_session_state_t;

#define BINU_OB_SESSION_STATE_COUNT 6

/* ─── 바인딩 축 (NVS · 영속) ──────────────────────────────────── */

typedef enum {
    BINU_OB_B_UNBOUND = 0,
    BINU_OB_B_BOUND   = 1,
} binu_ob_binding_state_t;

/* ─── 전원·존재 축 (하드웨어 · 자석) ──────────────────────────
 *
 * hall_sensor.c 의 종료 시퀀스와 대응한다. 값은 그 파일의 poweroff_step 과
 * 별개로 유지하되(파일 내부 단계는 3 단계로 더 잘게 나뉜다), 외부에서 보는
 * 논리 상태는 이 셋이다.
 */

typedef enum {
    /** System OFF · sense latch 로 자석 부착만 대기. BLE 없음. */
    BINU_OB_P_OFF       = 0,
    /** 자석 부착 · 정상 동작 · 광고 또는 연결 중. */
    BINU_OB_P_ACTIVE    = 1,
    /** 자석 분리 감지 · 종료 시퀀스 진행 중 · 재부착 시 취소 가능. */
    BINU_OB_P_DETACHING = 2,
} binu_ob_power_state_t;

/* ─── 초기화 ─────────────────────────────────────────────────── */

/**
 * 부팅 시 1회. NVS 에서 바인딩 상태를 읽어 축을 초기화한다.
 * main.c 가 binu_ob_nvs_init() 이후 · BLE enable 이전에 호출.
 */
void binu_ob_fsm_init(void);

/* ─── 상태 조회 ───────────────────────────────────────────────── */

binu_ob_session_state_t binu_ob_fsm_session(void);
binu_ob_binding_state_t binu_ob_fsm_binding(void);
binu_ob_power_state_t   binu_ob_fsm_power(void);

/** 로그용 짧은 이름 ("S4 READY_OWNER" 등). */
const char *binu_ob_fsm_session_name(binu_ob_session_state_t s);

/* ─── 세션 축 전이 ────────────────────────────────────────────── */

/** BLE 연결 성립 · S* → S1. */
void binu_ob_fsm_on_link_up(void);

/** BLE 연결 해제 · S* → S0. 세션 AEAD 폐기는 호출자(ble_control_service) 책임. */
void binu_ob_fsm_on_link_down(void);

/** 0x10 Init 성공 · S* → S2. 재협상도 이 경로. */
void binu_ob_fsm_on_auth_init(void);

/** 0x11 실패 · S2 → S1. pending 폐기. */
void binu_ob_fsm_on_auth_fail(void);

/**
 * 0x11 성공 · S2 → S3/S4/S5.
 * @param ready 판정 결과 (READY_UNBOUND · READY_OWNER · READY_STRANGER 중 하나)
 */
void binu_ob_fsm_on_auth_verified(binu_ob_session_state_t ready);

/* ─── 바인딩 축 전이 ──────────────────────────────────────────── */

/**
 * 바인딩 상태 갱신. owner_binding.c 가 NVS 기록 성공 후 호출.
 * 세션 축은 건드리지 않는다 (호출자가 필요 시 별도로 승격).
 */
void binu_ob_fsm_set_binding(binu_ob_binding_state_t b);

/**
 * 인가 성공 후 현재 세션을 S4 로 승격 (ENROLL · CLAIM 공통).
 * 현재 세션이 S3/S5 가 아니면 아무 것도 하지 않는다.
 */
void binu_ob_fsm_promote_to_owner(void);

/**
 * 초기화 성공 후 현재 세션을 S3(미바인딩)로 강등 (0x73 RESET_MODULE).
 *
 * 연결을 끊지 않는 이유: 초기화 직후 곧바로 재등록(0x70)을 할 수 있어야 사용자가
 * "초기화했는데 아무것도 못 하는" 상태에 빠지지 않는다. S3 은 정확히 그것을
 * 허용하는 상태다.
 *
 * 현재 세션이 S4/S5 가 아니면 아무 것도 하지 않는다.
 */
void binu_ob_fsm_demote_to_unbound(void);

/* ─── 전원 축 전이 ────────────────────────────────────────────── */

void binu_ob_fsm_set_power(binu_ob_power_state_t p);

/* ─── 명령 진입 게이트 ★ ─────────────────────────────────────── */

/**
 * 이 opcode 를 현재 상태에서 실행해도 되는가.
 *
 * @param op                 요청 opcode
 * @param reject_status_out  거부 시 응답에 실을 STATUS byte (성공 시 미변경)
 * @return true 허용 · false 거부
 *
 * 표에 없는 opcode 는 **거부**한다 (fail-closed · 미지 opcode 는 MALFORMED).
 */
bool binu_ob_gate_allows(uint8_t op, uint8_t *reject_status_out);

/**
 * 이 opcode 가 세션 AEAD 봉인 대상인지.
 *
 * Char 1(0x10·0x11)만 평문이고 나머지는 전부 봉인 대상이다. 게이트를 통과했다는
 * 것은 세션이 확정(S3/S4/S5)되었다는 뜻이므로, 봉인 대상 opcode 가 게이트를
 * 통과했다면 AEAD 는 반드시 활성이다.
 */
bool binu_ob_gate_requires_aead(uint8_t op);

#endif /* BINU_OB_MODULE_FSM_H */
