cmake_minimum_required(VERSION 3.20.0)

find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(binu_ob_firmware)

# BINU · Option B · firmware · nRF52840 · Zephyr NCS.
#
# 정본 참조: 팀원버전/docs/BINU_FINAL_ARCHITECTURE.md § 5 · § 6.
# BLE Wire Spec: docs/PHASE2_BLE_WIRE_SPEC.md.
# NVS Schema: docs/PHASE2_NVS_SCHEMA.md.
#
# ## 스코프
# - Signal Protocol · 표준 · Ed25519 + X25519 · 크립토
# - 6 BLE Characteristic · Mutual Auth · K_seal · Room Key · Sign · X3DH · Liveness
# - NVS · identity_priv · K_seal · 방별 (K_self_R · K_recv · lock_state)
# - Hall sensor · magnetic module detach 감지
# - Liveness Ping · 800ms
#
# 레거시 · firmware/ · BINU3-Lite-v2 · P-256 · 프로토콜 · 과 · 완전 · 분리 · 별도
# · 이미지. 실기기 · 두 · 모듈 · 필요 · 또는 · 스위치 · 로 · 전환.

# Per-DK · key material · 파일 · 선택 (레거시 · 재사용 · 패턴).
if(DEFINED ENV{BINU_OB_MODULE_BOARD})
    set(BINU_OB_MODULE_BOARD "$ENV{BINU_OB_MODULE_BOARD}" CACHE STRING "Per-DK module key material (A or B)" FORCE)
endif()
set(BINU_OB_MODULE_BOARD "A" CACHE STRING "Per-DK module key material (A or B)")
if(BINU_OB_MODULE_BOARD STREQUAL "B")
    target_compile_definitions(app PRIVATE BINU_OB_MODULE_BOARD_B)
    message(STATUS "binu_ob module key material: BOARD B")
else()
    target_compile_definitions(app PRIVATE BINU_OB_MODULE_BOARD_A)
    message(STATUS "binu_ob module key material: BOARD A")
endif()

# 홀센서 · 게이팅 · 스킵 · 자석 · 없이도 · BLE · advertise · 유지 (dev 편의).
if(DEFINED ENV{BINU_OB_SKIP_HALL_GATE})
    set(BINU_OB_SKIP_HALL_GATE "$ENV{BINU_OB_SKIP_HALL_GATE}" CACHE STRING "Skip hall-sensor gating (dev only)" FORCE)
endif()
if(BINU_OB_SKIP_HALL_GATE)
    target_compile_definitions(app PRIVATE BINU_OB_SKIP_HALL_GATE)
    message(STATUS "binu_ob hall gate: SKIPPED (dev build without hall sensor)")
endif()

target_include_directories(app PRIVATE include)

target_sources(app PRIVATE
    src/main.c
    src/module_identity.c
    src/ble_control_service.c
    src/opcode_dispatch.c
    src/mutual_auth.c
    src/k_seal_delivery.c
    src/room_author.c
    src/k_author.c
    src/group_kauthor.c
    # src/room_keys.c · 원 K_recv/K_self_R/lock_state · → · k_author.c · 로 · 통합
    # 대체 (2026-07-25 · docs/PHASE2_KAUTHOR_PROTOCOL.md).
    src/ecdsa_sign.c
    src/x3dh_offload.c
    src/liveness_ping.c
    src/led_indicator.c
    src/session_aead.c
    src/nvs_helpers.c
    src/fault_log.c
    # Phase 3 · 모듈 상태 머신(세 축) + 명령 진입 게이트 · 소유자 바인딩.
    # 설계: docs/PHASE3_MODULE_BINDING_FSM.md.
    src/module_fsm.c
    src/module_serial.c
    src/owner_binding.c
)

# Hall sensor · dev 모드 (BINU_OB_SKIP_HALL_GATE=y) · 는 · 컴파일 · 제외.
# 자석 · 없이 · advertising · 유지 · legacy · ble 심볼 · undefined 회피.
if(NOT BINU_OB_SKIP_HALL_GATE)
    target_sources(app PRIVATE src/hall_sensor.c)
endif()
