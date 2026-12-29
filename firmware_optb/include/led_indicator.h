#ifndef BINU3_LED_INDICATOR_H
#define BINU3_LED_INDICATOR_H

#include <stdbool.h>

/* nRF52840 DK 의 LED1·LED2 로 BLE 상태 시각화.
 *
 *   LED1 (P0.13) : advertising 중일 때 250ms 주기로 점멸.  자석 부착되어 폰 검색 가능한
 *                  상태인지 한눈에 확인 가능.  advertising 정지 시 LED OFF.
 *   LED2 (P0.14) : 폰이 BLE GATT 로 connect 한 동안 solid ON.  disconnect 즉시 OFF.
 *
 * 두 LED 가 모두 꺼져 있으면 펌웨어가 죽은 것이거나 자석 미부착 → System OFF 진입 상태. */

bool binu_ob_led_indicator_init(void);

void binu_ob_led_indicator_set_advertising(bool advertising);
void binu_ob_led_indicator_set_connected(bool connected);

#endif
