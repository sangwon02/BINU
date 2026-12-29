/*
 * BINU · Option B · P2-E · 비밀 그룹 K_author · 헤더.
 *
 * Wire · Spec: docs/PHASE2E_GROUP_KAUTHOR.md § 5 (BLE opcodes 0x50-0x57).
 * NVS · Schema: docs/PHASE2E_GROUP_KAUTHOR.md § 6.
 * Golden vectors: docs/PHASE2_GOLDEN_VECTORS.md § P2-E.
 *
 * Char 3 · K_author · dispatcher · 가 · 0x50-0x57 · switch · 에서 · 위임 · 호출.
 * SessionAEAD · 봉인/복호 · 는 · ble_control_service.c · 의 · Char 3 · handler · 가
 * · 자동 · 처리.
 */

#ifndef BINU_OB_GROUP_KAUTHOR_H
#define BINU_OB_GROUP_KAUTHOR_H

#include <stddef.h>
#include <stdint.h>

struct bt_conn;

/**
 * 그룹 K_author · sub-dispatcher.
 * k_author.c · binu_ob_dispatch_k_author · 에서 · 0x50-0x57 · 위임 · 호출.
 *
 * @param op          이미 · 파싱된 · 요청 · opcode.
 * @param req_payload 요청 · header · 이후 · payload.
 * @param req_len     payload · 길이.
 * @param resp_out    응답 · 프레임 · 버퍼.
 * @param resp_max    resp_out · 최대 · 크기.
 * @param resp_len    실 · 응답 · 프레임 · 길이 · 반환 · (0 = async · 나중 · notify).
 * @return 0 · 성공 · 음수 · errno · 실패.
 */
int binu_ob_dispatch_group_kauthor(struct bt_conn *conn, uint8_t op,
                                    const uint8_t *req_payload, size_t req_len,
                                    uint8_t *resp_out, size_t resp_max,
                                    size_t *resp_len);

#endif /* BINU_OB_GROUP_KAUTHOR_H */
