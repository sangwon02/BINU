/*
 * BINU · Option B · 모듈 번호 (serial) — 최초 등록 대상 지정용.
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md § 8.1a.
 *
 * ## 무엇을 푸는가
 *
 * 팝업스토어처럼 여러 사람이 동시에 개봉·등록하는 자리에서, 앱이 **어느 모듈에
 * 붙을지** 확정적으로 정하기 위한 값이다. 사용자가 제품에 각인된 6자를 입력하면
 * 앱은 그 번호를 광고하는 모듈에만 연결한다.
 *
 * 이전에는 신호 세기(RSSI)로 골랐는데, 두 사람의 폰+모듈이 밀착하면 신호 차이가
 * 노이즈에 묻혀 **판별이 불가능**했다. 번호는 거리와 무관하게 하나를 지목한다.
 *
 * ## 값의 출처 — FICR DEVICEID
 *
 * nRF52840 의 FICR.DEVICEID 는 **공장에서 칩에 새겨진 64비트 고유값**이다. 모듈
 * identity 키(첫 부팅 시 TRNG 생성)와 달리 **플래싱 전에도 읽을 수 있어**, 제조
 * 공정에서 각인용 값을 미리 뽑을 수 있다.
 *
 *   serial_value = SHA-256("binu_ob_serial_v1" ‖ DEVICEID[0..7] LE) 앞 8B 를
 *                  big-endian uint64 로 읽어 mod 36^6
 *   serial_text  = 위 값을 base36 6자로 (0-9A-Z · 상위 자리부터)
 *
 * 8바이트(64비트)를 36^6(≈2^31)으로 나누므로 모듈로 편향은 2^-33 수준으로 무시된다.
 * (4바이트만 썼다면 2^32/36^6 ≈ 1.97 로 편향이 유의미해진다.)
 *
 * ## 왜 런타임 계산인가
 *
 * 빌드타임에 박으면 **보드마다 다른 펌웨어**가 되어 양산이 불가능하다. 런타임에
 * 계산하면 바이너리는 하나이고, 각인용 값은 플래싱 스크립트가 같은 식으로 따로
 * 뽑는다. 양쪽이 같은 값을 내는지는 골든 벡터 테스트로 못박는다.
 *
 * ## 보안상의 성격 — 인증이 아니다
 *
 * 번호는 **비밀이 아니다.** 제품에 각인되어 있고 광고에도 실린다. 광고에는 서명이
 * 없으므로 임의 펌웨어를 올린 장치가 남의 번호를 위조해 광고할 수 있다. 따라서 이
 * 값은 **오연결 방지**용이지 상대를 인증하는 수단이 아니다. 실제 인증은 0x11
 * 상호 인증과 소유자 바인딩(0x70)이 담당한다.
 */

#ifndef BINU_OB_MODULE_SERIAL_H
#define BINU_OB_MODULE_SERIAL_H

#include <stdint.h>
#include <stddef.h>

/** 사람이 읽는 번호의 길이 (문자 수). base36 6자 = 36^6 ≈ 2^31.0 */
#define BINU_OB_SERIAL_TEXT_LEN 6

/** 광고에 싣는 이진 표현 길이. serial_value < 36^6 < 2^32 이므로 4B 로 충분. */
#define BINU_OB_SERIAL_BIN_LEN 4

/**
 * 이 모듈의 번호를 계산한다 (부팅 시 1회 · 결과는 내부 캐시).
 *
 * @return 0 성공 · 음수 실패 (PSA 오류 등). 실패해도 부팅은 계속되며 광고에
 *         번호가 빠진다 — 그 경우 앱의 번호 검색이 이 모듈을 찾지 못한다.
 */
int binu_ob_module_serial_init(void);

/**
 * 광고용 4바이트 (big-endian). {@link binu_ob_module_serial_init} 이후 유효.
 *
 * @return 계산 성공 시 4B 버퍼 포인터 · 실패 시 NULL
 */
const uint8_t *binu_ob_module_serial_bin(void);

/**
 * 로그·디버그용 6자 문자열 (NUL 종료 · 총 7B).
 *
 * @return 계산 성공 시 문자열 · 실패 시 NULL
 */
const char *binu_ob_module_serial_text(void);

#endif /* BINU_OB_MODULE_SERIAL_H */
