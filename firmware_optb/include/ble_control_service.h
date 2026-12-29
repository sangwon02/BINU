/*
 * BINU · Option B · BLE · Control · Service · 공개 · API.
 */

#ifndef BINU_OB_BLE_CONTROL_SERVICE_H
#define BINU_OB_BLE_CONTROL_SERVICE_H

#include <stddef.h>
#include <stdint.h>

struct bt_conn;

/* Workqueue only. Sends to the original connection, never plaintext. */
int binu_ob_notify_room_author_ciphertext(struct bt_conn *conn,
                                         const uint8_t *frame, size_t len);

/**
 * BLE · GATT · Option B · 서비스 · 초기화. main.c · 부팅 · 시 · 호출.
 * @return 0 · 성공
 */
int binu_ob_ble_service_init(void);

/**
 * BLE · advertising · 시작 · 재시작. hall_sensor · 자석 · 부착 · 감지 · 시 · 호출.
 */
void binu_ob_ble_start_advertising(void);

/**
 * BLE · advertising · 중지. hall_sensor · 자석 · 분리 · System OFF · 준비.
 */
void binu_ob_ble_stop_advertising(void);

/**
 * 활성 · 연결 · 즉시 · 종료. hall_sensor · 자석 · 분리 · 즉시 · 통보.
 */
void binu_ob_ble_disconnect_active(void);

/**
 * Char 6 · Liveness · Ping · Notify · 발화. liveness_ping.c · timer · 에서 · 호출.
 */
int binu_ob_notify_liveness(const uint8_t *payload, size_t len);

/**
 * 상호 인증(AUTH_VERIFY)이 끝났다 — 세션 수립 동안 당겨 둔 연결 간격을 잠시 뒤 원래 값(PPCP)
 * 으로 되돌리도록 예약한다. mutual_auth.c 가 인증 성공 직후 부른다.
 */
void binu_ob_ble_on_session_established(void);

#endif /* BINU_OB_BLE_CONTROL_SERVICE_H */
