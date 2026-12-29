#pragma once
#include <stdbool.h>

/* One boot-time attempt; failure leaves key access blocked. Safe to retry. */
bool binu_ob_hall_sensor_init(void);

/* Wait for successful initialization before starting BLE; retries at 1–5 seconds. */
void binu_ob_hall_sensor_init_with_retry(void);

/* 치명적 init 실패 시 복구 경로.  busy-loop(for(;;){}) 로 영원히 멈추는 대신
 * CPU 를 저전력 슬립에 두고 hall 핀에 하드웨어 edge 인터럽트를 건다.  사용자가
 * 모듈을 물리적으로 떼었다 다시 붙이면(자석 변화) 인터럽트가 콜드 리부트를 일으켜
 * 실패한 init 를 처음부터 재시도한다.  반환하지 않는다. */
void binu_ob_hall_sensor_halt_until_reattach(void);
