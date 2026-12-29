/*
 * BINU · Option B · 옵코드 · 공용 · 헬퍼.
 *
 * Wire · Spec: docs/PHASE2_BLE_WIRE_SPEC.md.
 *
 * ble_control_service.c · 의 · 각 · Char · write · 핸들러 · 는 · 이미 · 자기
 * 도메인 · dispatcher · (binu_ob_dispatch_auth / _k_seal / _k_author / _sign /
 * _x3dh) · 를 · 직접 · 호출 · 한다. 따라서 · 중앙 · switch · 라우터 · 는 · 불필요.
 *
 * ⚠️ 2026-07-25 · 원 room_keys · 도메인 · → · k_author · 로 · 통합 · 리네임.
 *
 * 대신 · 본 · 파일 · 은 · 모든 · dispatcher · 가 · 공유 · 하는 · 헬퍼 · 3 · 종
 * 을 · 제공 · 한다.
 *
 *   1) binu_ob_parse_req_header  · 요청 · [VER][OP][LEN_L][LEN_H] · 파싱.
 *   2) binu_ob_build_error_response · 4B · 에러 · 응답 · 헤더 · 작성.
 *   3) binu_ob_build_ok_response · 4B · 성공 · 헤더 · + · payload · 작성.
 *
 * ⚠️ 요청 · LEN · uint16 LE · · 응답 · LEN · uint8 · Wire · Spec · 정확 · 준수.
 * ⚠️ 응답 · payload · 최대 · 255 · byte · (uint8 · LEN · 필드 · 한계).
 *    Room · Key · 처럼 · 큰 · payload · 는 · Chunk · 계층 · (Wire Spec § Chunking)
 *    을 · 사용 · 하므로 · 본 · 헬퍼 · 는 · 단일 · 프레임 · 만 · 다룬다.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <string.h>
#include <errno.h>

#include "opcodes.h"

LOG_MODULE_REGISTER(binu_ob_dispatch, LOG_LEVEL_INF);

/* ─── 요청 · 헤더 · 파서 ────────────────────────────────────────
 *
 * 입력  · buf · 는 · [VER][OP][LEN_L][LEN_H][payload...] · 원본.
 * 성공  · 반환 · 0 · · out_op · out_payload_len · 채움.
 * 실패  · 반환 · -EINVAL · (버전 · 불일치 · 혹은 · 길이 · 부족).
 *
 * 주의 · payload · 실제 · 크기 · 검증 · 은 · 호출부 · 도메인 · 별 · 로 · 수행.
 *      본 · 함수 · 는 · header · 4 · byte · 존재 · 만 · 보장.
 */
int binu_ob_parse_req_header(const uint8_t *buf, size_t buf_len,
                             uint8_t *out_op, uint16_t *out_payload_len)
{
    if (buf == NULL || out_op == NULL || out_payload_len == NULL) {
        LOG_WRN("parse_req_header · NULL · argument");
        return -EINVAL;
    }
    if (buf_len < sizeof(binu_ob_req_header_t)) {
        LOG_WRN("parse_req_header · too short · len=%zu · min=%zu",
                buf_len, sizeof(binu_ob_req_header_t));
        return -EINVAL;
    }

    uint8_t  ver         = buf[0];
    uint8_t  op          = buf[1];
    uint16_t payload_len = (uint16_t)buf[2] | ((uint16_t)buf[3] << 8);

    if (ver != BINU_OB_PROTO_VERSION) {
        LOG_WRN("parse_req_header · version · mismatch · got=0x%02x · expected=0x%02x",
                ver, BINU_OB_PROTO_VERSION);
        return -EINVAL;
    }

    /* payload · 선언 · 길이 · 가 · 실제 · buf · 잔여 · 를 · 초과 · 하면 · 오류. */
    if ((size_t)payload_len > buf_len - sizeof(binu_ob_req_header_t)) {
        LOG_WRN("parse_req_header · payload_len=%u · exceeds · buf · remainder=%zu",
                payload_len, buf_len - sizeof(binu_ob_req_header_t));
        return -EINVAL;
    }

    *out_op          = op;
    *out_payload_len = payload_len;
    return 0;
}

/* ─── 에러 · 응답 · 빌더 ────────────────────────────────────────
 *
 * 응답 · header · [VER][OP][STATUS][LEN=0] · 총 · 4 · byte.
 * op · 는 · 원래 · 요청 · 옵코드 · 를 · 그대로 · echo · (BINU_OB_OP_ERROR · 아님).
 * Wire · Spec · § Error · payload · 는 · 비움.
 *
 * 반환 · 0 · 성공 · · -EINVAL · resp_max · 부족 · 혹은 · NULL.
 */
int binu_ob_build_error_response(uint8_t op, uint8_t status,
                                 uint8_t *resp_out, size_t resp_max,
                                 size_t *resp_len)
{
    if (resp_out == NULL || resp_len == NULL) {
        LOG_WRN("build_error_response · NULL · argument");
        return -EINVAL;
    }
    if (resp_max < sizeof(binu_ob_resp_header_t)) {
        LOG_ERR("build_error_response · resp_max=%zu · too small · min=%zu",
                resp_max, sizeof(binu_ob_resp_header_t));
        return -EINVAL;
    }

    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = op;
    resp_out[2] = status;
    resp_out[3] = 0;   /* payload · 없음. */
    *resp_len   = sizeof(binu_ob_resp_header_t);
    return 0;
}

/* ─── 성공 · 응답 · 빌더 ────────────────────────────────────────
 *
 * 응답 · header · [VER][OP][STATUS=OK][LEN=payload_len] · + · payload.
 * payload · 는 · NULL · 및 · 0 · 길이 · 허용 · (payload · 없는 · OK · 응답).
 *
 * ⚠️ payload_len · 은 · uint8 · 필드 · 이므로 · 255 · byte · 초과 · 시 · 오류.
 *    (Chunk · 계층 · 은 · 상위 · Room Key · 도메인 · 이 · 처리.)
 *
 * 반환 · 0 · 성공 · · -EINVAL · 오류.
 */
int binu_ob_build_ok_response(uint8_t op,
                              uint8_t *resp_out, size_t resp_max,
                              size_t *resp_len,
                              const uint8_t *payload, size_t payload_len)
{
    if (resp_out == NULL || resp_len == NULL) {
        LOG_WRN("build_ok_response · NULL · resp_out · or · resp_len");
        return -EINVAL;
    }
    if (payload_len > 0 && payload == NULL) {
        LOG_WRN("build_ok_response · payload · NULL · with · payload_len=%zu",
                payload_len);
        return -EINVAL;
    }
    if (payload_len > UINT8_MAX) {
        LOG_ERR("build_ok_response · payload_len=%zu · exceeds · uint8 · LEN · field",
                payload_len);
        return -EINVAL;
    }

    const size_t total = sizeof(binu_ob_resp_header_t) + payload_len;
    if (resp_max < total) {
        LOG_ERR("build_ok_response · resp_max=%zu · too small · need=%zu",
                resp_max, total);
        return -EINVAL;
    }

    resp_out[0] = BINU_OB_PROTO_VERSION;
    resp_out[1] = op;
    resp_out[2] = BINU_OB_STATUS_OK;
    resp_out[3] = (uint8_t)payload_len;
    if (payload_len > 0) {
        memcpy(resp_out + sizeof(binu_ob_resp_header_t), payload, payload_len);
    }
    *resp_len = total;
    return 0;
}
