/*
 * BINU · Option B · BLE · GATT · Service · 정의 · 6 · Characteristic.
 *
 * 정본: docs/PHASE2_BLE_WIRE_SPEC.md.
 *
 * 각 · Characteristic · write 핸들러 · 는 · payload · 를 · `opcode_dispatch.c` ·
 * 로 · 위임. Notify · 는 · 각 · 도메인 · 소스 · (k_seal_delivery.c 등) · 에서 · 발화.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/bluetooth/bluetooth.h>
#include <zephyr/bluetooth/uuid.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/bluetooth/conn.h>
#include <string.h>

#include "opcodes.h"
#include "ble_uuids.h"
#include "led_indicator.h"
#include "session_aead.h"
#include "module_fsm.h"
#include "owner_binding.h"
#include "ble_control_service.h"
#include "fault_log.h"

LOG_MODULE_REGISTER(binu_ob_ble, LOG_LEVEL_INF);

/* mutual_auth.c · 연결 해제 시 세션 상태 전량 폐기. */
extern void binu_ob_auth_session_reset(void);

/* ─── UUID · 정의 ─────────────────────────────────────────────── */

const struct bt_uuid_128 binu_ob_service_uuid =
    BT_UUID_INIT_128(BINU_OB_SERVICE_UUID);
const struct bt_uuid_128 binu_ob_char_auth_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_AUTH_UUID);
const struct bt_uuid_128 binu_ob_char_k_seal_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_K_SEAL_UUID);
const struct bt_uuid_128 binu_ob_char_k_author_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_K_AUTHOR_UUID);
const struct bt_uuid_128 binu_ob_char_sign_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_SIGN_UUID);
const struct bt_uuid_128 binu_ob_char_x3dh_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_X3DH_UUID);
const struct bt_uuid_128 binu_ob_char_liveness_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_LIVENESS_UUID);
const struct bt_uuid_128 binu_ob_char_ownership_uuid =
    BT_UUID_INIT_128(BINU_OB_CHAR_OWNERSHIP_UUID);

/* ─── 활성 · 연결 · 추적 ──────────────────────────────────────── */

static struct bt_conn *active_conn = NULL;

/* ─── 각 · Char · 최신 · notify · value · buffer ─────────────────
 *
 * Char · read · 시 · 마지막 · notify · value · 반환.
 */

static uint8_t auth_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  auth_notify_len = 0;

static uint8_t k_seal_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  k_seal_notify_len = 0;

static uint8_t k_author_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  k_author_notify_len = 0;

static uint8_t sign_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  sign_notify_len = 0;

static uint8_t x3dh_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  x3dh_notify_len = 0;

/* Char 7 · Ownership (Phase 3). */
static uint8_t ownership_notify_buf[BINU_OB_MAX_PAYLOAD];
static size_t  ownership_notify_len = 0;

/* Liveness · notify · payload · uptime + status · 5B · 고정. */
/* 평문 ping 은 5B · 서명된 attest (op 0x62) 는 4+72=76B · 여유를 둬 80B. */
static uint8_t liveness_notify_buf[80];
static size_t  liveness_notify_len = 0;

/* ─── Dispatch · 대상 · forward · 선언 ───────────────────────── */

extern int binu_ob_dispatch_auth(struct bt_conn *conn,
                                  const uint8_t *payload, size_t len,
                                  uint8_t *resp_out, size_t resp_max, size_t *resp_len);
extern int binu_ob_dispatch_k_seal(struct bt_conn *conn,
                                    const uint8_t *payload, size_t len,
                                    uint8_t *resp_out, size_t resp_max, size_t *resp_len);
extern int binu_ob_dispatch_k_author(struct bt_conn *conn,
                                      const uint8_t *payload, size_t len,
                                      uint8_t *resp_out, size_t resp_max, size_t *resp_len);
extern int binu_ob_dispatch_sign(struct bt_conn *conn,
                                  const uint8_t *payload, size_t len,
                                  uint8_t *resp_out, size_t resp_max, size_t *resp_len);
extern int binu_ob_dispatch_x3dh(struct bt_conn *conn,
                                  const uint8_t *payload, size_t len,
                                  uint8_t *resp_out, size_t resp_max, size_t *resp_len);

/* ─── 공용 · write · 핸들러 · 헬퍼 ──────────────────────────── */

typedef int (*binu_ob_dispatcher_fn)(struct bt_conn *,
                                       const uint8_t *, size_t,
                                       uint8_t *, size_t, size_t *);

/* Forward · declaration · BT_GATT_SERVICE_DEFINE 매크로 · 로 · 생성 · 되는 · svc · 심볼. */
extern const struct bt_gatt_service_static binu_ob_svc;

/* 연결 감시 (아래 "주인 아닌 연결 정리") — 게이트를 통과한 요청의 시작과 끝을 활동으로
 * 기록하고, 처리 중에는 끊지 않는다 (0x73 초기화는 수 초~수십 초 걸린다). */
static void link_guard_op_begin(uint8_t op);
static void link_guard_op_end(void);

/* 지연 · notify · 대기열. write handler · 는 · BLE RX · thread · context 에서 · 실행 ·
 * bt_gatt_notify · 를 · 같은 · context 에서 · 호출 · 하면 · 실패 · 가능. workqueue · 로 · 위임. */
struct pending_notify {
    uint8_t attr_idx;
    const uint8_t *buf;
    size_t len;
    struct k_work work;
};

static void pending_notify_handler(struct k_work *w)
{
    struct pending_notify *pn = CONTAINER_OF(w, struct pending_notify, work);
    if (!active_conn) {
        LOG_WRN("pending_notify · no active conn");
        return;
    }
    uint16_t mtu = bt_gatt_get_mtu(active_conn);
    LOG_INF("deferred_notify · attr_idx=%u · MTU=%u · len=%zu", pn->attr_idx, mtu, pn->len);
    /* 재시도 · 최대 · 500ms · MTU · 확보 · 못 하면 · 실패.
     *
     * ⚠️ 여기서 워크큐를 붙잡고 기다리는 것은 **의도**다 — 비동기 재예약으로 바꾸면 안 된다.
     * 세션 응답은 큐에 넣기 전에 카운터를 붙여 봉인되므로, 재시도 중인 응답을 뒤에 온
     * 응답(또는 DETACH_IMMINENT)이 앞지르면 앱의 recvCounter 검증이 깨져 세션이 죽는다.
     * 같은 워크큐에서 차례로 보내는 것이 순서를 지키는 장치다.  자석 분리 판정은 이 대기에
     * 묶이지 않도록 전용 워크큐에서 돈다 (hall_sensor.c · 2026-10-16 Codex 리뷰). */
    int err = -EAGAIN;
    for (int retry = 0; retry < 10 && err != 0; retry++) {
        err = bt_gatt_notify(active_conn, &binu_ob_svc.attrs[pn->attr_idx],
                              pn->buf, pn->len);
        if (err == -ENOMEM) {
            k_msleep(50);
        }
    }
    LOG_INF("deferred_notify · attr_idx=%u · err=%d · final", pn->attr_idx, err);
}

/* Char 별 · 하나 · pending notify slot · (auth · kseal · kauthor · sign · x3dh · 5 개). */
static struct pending_notify pn_auth = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };
static struct pending_notify pn_kseal = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };
static struct pending_notify pn_kauthor = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };
static struct pending_notify pn_sign = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };
static struct pending_notify pn_x3dh = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };
static struct pending_notify pn_ownership = { .work = Z_WORK_INITIALIZER(pending_notify_handler) };

/* Session AEAD · 봉인/복호 · 임시 · 버퍼. BLE RX · thread · 에서만 · 사용되므로 · 단일
 * 정적 · 슬롯으로 · 충분 · (동시 · write · 없음 · 상위 계층 직렬화 전제). */
static uint8_t aead_scratch[BINU_OB_MAX_PAYLOAD];

/* Service attr · 배열 · 인덱스 · 명시 · Liveness (index 17) · 와 · 동일 · 패턴.
 * Char 1 (auth) value=2, Char 2 (kseal) value=5, Char 3 (kauthor) value=8,
 * Char 4 (sign) value=11, Char 5 (x3dh) value=14, Char 6 (liveness) value=17.
 *
 * apply_session_aead=true · 인 · Char (2/3/4/5) · 는 · Mutual Auth · 활성화 · 후 · 요청 ·
 * payload · (헤더 · 이후) · 를 · session_key · 로 · 복호 · 응답 · payload · 를 · 봉인.
 * Char 1 (auth) · 은 · 세션 · 협상 · 자체이므로 · plain. Char 6 (liveness) · 은 · notify
 * only · 짧은 · 상수 · payload · 로 · 봉인 · 대상 · 아님. */
static ssize_t handle_char_write(struct bt_conn *conn,
                                  const struct bt_gatt_attr *attr,
                                  const void *buf, uint16_t len,
                                  uint16_t offset, uint8_t flags,
                                  binu_ob_dispatcher_fn dispatcher,
                                  uint8_t *notify_buf, size_t *notify_len,
                                  uint8_t notify_attr_idx,
                                  struct pending_notify *pn,
                                  bool apply_session_aead,
                                  const char *tag)
{
    ARG_UNUSED(attr);
    if (offset != 0) {
        LOG_WRN("[%s] write offset=%u · unsupported", tag, offset);
        return BT_GATT_ERR(BT_ATT_ERR_INVALID_OFFSET);
    }
    if (len > BINU_OB_MAX_PAYLOAD) {
        LOG_WRN("[%s] write len=%u > MAX_PAYLOAD=%u", tag, len, BINU_OB_MAX_PAYLOAD);
        return BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);
    }

    LOG_INF("[%s] write · len=%u · aead=%d", tag, len, apply_session_aead ? 1 : 0);

    /* ─── 명령 진입 게이트 ★ (Phase 3 · V1 수정) ────────────────────────────
     *
     * ⚠️ 이전 구현은 여기서 "세션이 있으면 복호한다" 였고, 세션이 없으면 조건문을
     * 통째로 건너뛰어 **평문 프레임을 그대로 dispatcher 로 넘겼다.** 그래서 임의의
     * BLE 클라이언트가 Mutual Auth 없이 4 바이트만 써도 K_seal(0x20)·서명(0x36)·
     * DH(0x37) 가 응답됐다. 주석은 "앱 계층 흐름 강제 필요" 라고 적어 두었지만
     * 공격자는 우리 앱을 쓰지 않는다.
     *
     * 이제 반대로 뒤집는다 — **허용 상태가 아니면 거부한다.** 진입 조건은
     * module_fsm.c 의 정적 테이블 하나에 모여 있다 (설계서 §7 과 1:1 대응).
     */
    if (len < 4) {
        LOG_WRN("[%s] frame too short · len=%u", tag, len);
        return BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);
    }
    const uint8_t req_op = ((const uint8_t *)buf)[1];

    /* 거부 여부를 먼저 판정하고, 실제 응답 전송은 아래 공통 경로에 맡긴다.
     *
     * ⚠️ 거부 응답을 여기서 직접 평문으로 쏘면 안 된다. 세션이 활성인데 평문을
     * 보내면 앱이 unwrap 에 실패해 세션을 통째로 폐기하고, 무엇보다 모듈의
     * counter_m_to_a 와 앱의 recvCounter 가 어긋나 **이후 모든 정상 응답이 tag
     * verify 실패**로 죽는다. 앱 주석(real-secret-module-client.ts)이 명시하는
     * 계약이 "세션 활성이면 OK/에러 무관하게 봉인" 이므로 거부도 같은 길로 보낸다. */
    bool gate_rejected = false;
    uint8_t reject_status = BINU_OB_STATUS_AUTH_FAIL;
    if (!binu_ob_gate_allows(req_op, &reject_status)) {
        gate_rejected = true;
        LOG_WRN("[%s] gate · op=0x%02x · 거부 · status=0x%02x · session=%s",
                tag, req_op, reject_status,
                binu_ob_fsm_session_name(binu_ob_fsm_session()));
    }

    /* Session AEAD · unwrap · 대상 · Char · 이며 · 세션이 · 활성 · 이면 · 헤더(4B) 는
     * 그대로 · 두고 · 이후 · payload · 를 · 복호한 · plain · 프레임 · aead_scratch · 로
     * 재조립 · 후 · dispatcher · 로 · 전달. 헤더의 · LEN 필드는 · 복호 후 · plain payload
     * 길이로 · 재기록.
     *
     * 게이트를 통과한 봉인 대상 opcode 는 세션이 반드시 확정(S3/S4/S5)되어 있으므로
     * AEAD 도 활성이다. 그럼에도 방어적으로 한 번 더 확인하고, 불일치하면 거부한다
     * (평문 통과 경로를 되살리지 않기 위함). */
    const bool room_author_op = req_op == BINU_OB_OP_GET_ROOM_AUTHOR ||
                                req_op == BINU_OB_OP_MINT_ROOM_AUTHOR ||
                                req_op == BINU_OB_OP_DESTROY_ROOM_AUTHOR;
    const uint8_t *dispatcher_buf = (const uint8_t *)buf;
    size_t dispatcher_len = len;

    if (!gate_rejected && binu_ob_gate_requires_aead(req_op) != apply_session_aead) {
        /* Char 배선과 게이트 테이블이 어긋났다 = 개발 실수. 조용히 통과시키면
         * 봉인돼야 할 응답이 평문으로 나갈 수 있으므로 거부한다.
         * (미지 opcode 는 이미 게이트가 걸렀으므로 gate_rejected 일 땐 건너뛴다.) */
        LOG_ERR("[%s] op=0x%02x · AEAD 정책 불일치 (char=%d · table=%d) · 거부",
                tag, req_op, apply_session_aead ? 1 : 0,
                binu_ob_gate_requires_aead(req_op) ? 1 : 0);
        return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
    }
    if (!gate_rejected && apply_session_aead && !binu_ob_session_is_active()) {
        LOG_ERR("[%s] gate 통과했는데 AEAD 비활성 · 내부 불변식 위반 · 거부", tag);
        return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
    }

    /* ⚠️ 게이트가 거부한 요청도 **반드시 복호해서 카운터를 소비**한다.
     *
     * session AEAD 의 nonce 는 [방향][카운터] 이고, 모듈의 counter_a_to_m 은
     * binu_ob_session_decrypt() 성공 시에만 증가한다. 앱은 요청을 봉인하면서 이미
     * 자기 송신 카운터를 올렸으므로, 여기서 복호를 건너뛰면 **양쪽 카운터가 어긋난다.**
     *
     * 그러면 다음 요청부터 앱은 N+1 nonce 로 봉인하는데 모듈은 N 으로 풀려 해
     * tag 검증이 깨지고 세션이 죽는다. 하필 거부 직후가 가장 중요한 순간이라
     * 치명적이다 — S3 이면 곧바로 ENROLL_OWNER 를, S5 면 CLAIM_OWNER 를 보내야
     * 하는데 그게 전부 실패한다 (= 최초 등록·기기 인수 불가).
     *
     * "거부인데 왜 내용을 푸느냐" 는 반론은 성립하지 않는다. 복호는 이 프레임이
     * 정당한 세션 것인지 확인하는 절차이기도 하고, 푼 평문은 거부 경로에서 그냥
     * 버린다 (dispatcher 로 넘기지 않는다). */
    if (apply_session_aead && binu_ob_session_is_active()) {
        if (len < 4) {
            LOG_WRN("[%s] session_aead · request too short · len=%u", tag, len);
            return BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);
        }
        const uint8_t *inbuf = (const uint8_t *)buf;
        if (room_author_op && ((size_t)inbuf[2] | ((size_t)inbuf[3] << 8)) != len - 4) {
            return BT_GATT_ERR(BT_ATT_ERR_INVALID_ATTRIBUTE_LEN);
        }
        const uint8_t *ct = inbuf + 4;
        size_t ct_len = len - 4;
        if (ct_len < 16) {
            LOG_WRN("[%s] session_aead · ciphertext missing tag · ct_len=%zu", tag, ct_len);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        /* 헤더 · 4B · aead_scratch · 로 · 복사 · plain payload · 뒤에 · 붙임. */
        memcpy(aead_scratch, inbuf, 4);
        size_t plain_len = 0;
        int derr = binu_ob_session_decrypt(ct, ct_len,
                                            room_author_op ? inbuf : NULL,
                                            room_author_op ? 4 : 0,
                                            aead_scratch + 4,
                                            sizeof(aead_scratch) - 4,
                                            &plain_len);
        if (derr) {
            LOG_WRN("[%s] session_aead · decrypt · fail · err=%d", tag, derr);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        /* LEN · 필드 · 재기록 (헤더 3=LEN_L, 4=LEN_H · req 헤더). */
        if (plain_len > UINT16_MAX) {
            LOG_ERR("[%s] session_aead · plain_len=%zu > UINT16_MAX", tag, plain_len);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        aead_scratch[2] = (uint8_t)(plain_len & 0xff);
        aead_scratch[3] = (uint8_t)((plain_len >> 8) & 0xff);
        dispatcher_buf = aead_scratch;
        dispatcher_len = 4 + plain_len;
        LOG_INF("[%s] session_aead · unwrap · ct_len=%zu · plain_len=%zu", tag, ct_len, plain_len);
    }

    uint8_t resp[BINU_OB_MAX_PAYLOAD];
    size_t  resp_len = 0;

    if (gate_rejected) {
        /* 거부 응답을 dispatcher 결과와 **같은 모양**으로 만들어 아래 공통 경로
         * (AEAD 봉인 + notify) 를 그대로 태운다. 세션이 활성이면 자동으로 봉인되어
         * counter_m_to_a 가 앱과 동기 유지된다.
         *
         * dispatcher 는 호출하지 않으므로, 위에서 복호한 평문(dispatcher_buf)은
         * 여기서 그대로 버려진다 — 카운터만 소비하고 내용은 해석하지 않는다. */
        resp[0] = BINU_OB_PROTO_VERSION;
        resp[1] = req_op;
        resp[2] = reject_status;
        resp[3] = 0;
        resp_len = 4;
    } else {
        /* 게이트를 통과했고(봉인 대상이면 복호까지 성공) — 이 연결이 아직 쓰이고 있다는 근거다.
         * 거부된 요청은 세지 않는다: 남의 폰이 K_seal 을 계속 요청해 거부당해도 연결이
         * 유지되지 않게 하려는 것이다 (link_guard_handler). */
        link_guard_op_begin(req_op);
        int err = dispatcher(conn, dispatcher_buf, dispatcher_len,
                             resp, sizeof(resp), &resp_len);
        link_guard_op_end();
        if (err) {
            LOG_ERR("[%s] dispatcher failed (err %d)", tag, err);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        LOG_INF("[%s] dispatcher · resp_len=%zu", tag, resp_len);
    }

    if (resp_len > BINU_OB_MAX_PAYLOAD) {
        LOG_ERR("[%s] resp_len=%zu > MAX_PAYLOAD", tag, resp_len);
        return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
    }
    /* resp_len == 0 은 · dispatcher · 가 · async · 처리 · 를 · 요청 · 한 신호.
     * 무거운 · 작업 · (TRNG · NVS · X25519 · Ed25519) · 을 · workqueue · 로 · 이관 ·
     * 응답 · notify · 는 · 도메인 · 소스 · (예: k_author.c) · 가 · 완료 · 시점 · 에 ·
     * 자체 · 발화. write handler · 는 · 즉시 · return · BLE RX · thread · 해방. */
    if (resp_len == 0) {
        LOG_INF("[%s] async · dispatched · notify · deferred · to · source", tag);
        return len;
    }

    /* Session AEAD · wrap · 대상 · Char · 이며 · 세션 · 활성 · 이면 · 응답 · 헤더(4B) 는
     * plain · payload · 만 · 봉인. LEN 필드는 · 봉인된 · ciphertext(+16 tag) · 길이로 · 재기록. */
    if (apply_session_aead && binu_ob_session_is_active()) {
        if (resp_len < 4) {
            LOG_ERR("[%s] session_aead · resp too short · resp_len=%zu", tag, resp_len);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        size_t plain_pl = resp_len - 4;
        if (plain_pl + 16 + 4 > sizeof(aead_scratch)) {
            LOG_ERR("[%s] session_aead · wrap · would · overflow · pl=%zu", tag, plain_pl);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        /* 헤더 · 4B · scratch · 로 · 복사 · encrypt · 결과는 · scratch+4 · 이후. */
        memcpy(aead_scratch, resp, 4);
        if (room_author_op) aead_scratch[3] = (uint8_t)(plain_pl + 16);
        size_t ct_len = 0;
        int eerr = binu_ob_session_encrypt(resp + 4, plain_pl,
                                            room_author_op ? aead_scratch : NULL,
                                            room_author_op ? 4 : 0,
                                            aead_scratch + 4,
                                            sizeof(aead_scratch) - 4,
                                            &ct_len);
        if (eerr) {
            LOG_ERR("[%s] session_aead · encrypt · fail · err=%d", tag, eerr);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        /* 응답 · LEN 필드 (offset 3, uint8) · = · ct_len. ct_len 은 · plain_pl+16 이므로
         * plain_pl <= 239 · 만족 시 · uint8 · 안전 · resp_max 244 도 · 자연 충족. */
        if (ct_len > UINT8_MAX) {
            LOG_ERR("[%s] session_aead · ct_len=%zu > UINT8_MAX", tag, ct_len);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        aead_scratch[3] = (uint8_t)ct_len;
        size_t wrapped_frame_len = 4 + ct_len;
        if (wrapped_frame_len > BINU_OB_MAX_PAYLOAD) {
            LOG_ERR("[%s] session_aead · wrapped_frame_len=%zu > MAX", tag, wrapped_frame_len);
            return BT_GATT_ERR(BT_ATT_ERR_UNLIKELY);
        }
        memcpy(notify_buf, aead_scratch, wrapped_frame_len);
        *notify_len = wrapped_frame_len;
        LOG_INF("[%s] session_aead · wrap · plain_pl=%zu · ct_len=%zu", tag, plain_pl, ct_len);
    } else {
        memcpy(notify_buf, resp, resp_len);
        *notify_len = resp_len;
    }

    /* Notify · workqueue · 로 · 지연 · BLE RX · thread · 에서 · bt_gatt_notify · 호출
     * 회피. Liveness · notify · 는 · workqueue · 에서 · 성공하는데 · write handler ·
     * context · 에서 · 실패 · 하는 · 이슈 · 우회. */
    pn->attr_idx = notify_attr_idx;
    pn->buf = notify_buf;
    pn->len = *notify_len;
    k_work_submit(&pn->work);
    LOG_INF("[%s] notify · deferred to workqueue · attr_idx=%u · len=%zu",
            tag, notify_attr_idx, *notify_len);

    return len;
}

/* ─── 각 · Char · write 핸들러 ─────────────────────────────── */

static ssize_t write_auth(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    /* Char 1 · 세션 협상 자체 · session AEAD · 봉인 · 대상 · 아님. */
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_auth,
                              auth_notify_buf, &auth_notify_len, 2, &pn_auth,
                              false, "AUTH");
}

static ssize_t write_k_seal(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                            const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_k_seal,
                              k_seal_notify_buf, &k_seal_notify_len, 5, &pn_kseal,
                              true, "K_SEAL");
}

static ssize_t write_k_author(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                                const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_k_author,
                              k_author_notify_buf, &k_author_notify_len, 8, &pn_kauthor,
                              true, "K_AUTHOR");
}

static ssize_t write_sign(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_sign,
                              sign_notify_buf, &sign_notify_len, 11, &pn_sign,
                              true, "SIGN");
}

static ssize_t write_x3dh(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_x3dh,
                              x3dh_notify_buf, &x3dh_notify_len, 14, &pn_x3dh,
                              true, "X3DH");
}

/* Char 7 · Ownership · value attr index = 20 (아래 서비스 정의 순서 참조). */
static ssize_t write_ownership(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                                const void *buf, uint16_t len, uint16_t offset, uint8_t flags)
{
    return handle_char_write(conn, attr, buf, len, offset, flags,
                              binu_ob_dispatch_ownership,
                              ownership_notify_buf, &ownership_notify_len, 20, &pn_ownership,
                              true, "OWNERSHIP");
}

/* ─── Read · 핸들러 · 마지막 · notify · value · 반환 ────────── */

static ssize_t read_auth(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              auth_notify_buf, auth_notify_len);
}

static ssize_t read_k_seal(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                            void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              k_seal_notify_buf, k_seal_notify_len);
}

static ssize_t read_k_author(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                              void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              k_author_notify_buf, k_author_notify_len);
}

static ssize_t read_sign(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              sign_notify_buf, sign_notify_len);
}

static ssize_t read_x3dh(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              x3dh_notify_buf, x3dh_notify_len);
}

static ssize_t read_liveness(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                              void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              liveness_notify_buf, liveness_notify_len);
}

static ssize_t read_ownership(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                               void *buf, uint16_t len, uint16_t offset)
{
    return bt_gatt_attr_read(conn, attr, buf, len, offset,
                              ownership_notify_buf, ownership_notify_len);
}

/* ─── CCC · handler ─────────────────────────────────────────── */

static void notify_ccc_changed(const struct bt_gatt_attr *attr, uint16_t value)
{
    ARG_UNUSED(attr);
    LOG_DBG("Notification · CCC · updated · value=0x%04x", value);
}

/* ─── GATT · Service · Definition ────────────────────────────── */

BT_GATT_SERVICE_DEFINE(binu_ob_svc,
    BT_GATT_PRIMARY_SERVICE(&binu_ob_service_uuid.uuid),

    /* Char 1 · Mutual Auth */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_auth_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_auth, write_auth, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 2 · K_seal Delivery */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_k_seal_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_k_seal, write_k_seal, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 3 · K_author Delivery + Local Ops (구 Room Key + Lock state 통합) */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_k_author_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_k_author, write_k_author, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 4 · ECDSA Sign (Ed25519) */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_sign_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_sign, write_sign, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 5 · X3DH DH ECDH Offload */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_x3dh_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_x3dh, write_x3dh, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 6 · Liveness Ping (Notify only · 800ms) */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_liveness_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ,
        read_liveness, NULL, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),

    /* Char 7 · Ownership (Phase 3 · 소유자 바인딩) · value attr index = 20 */
    BT_GATT_CHARACTERISTIC(&binu_ob_char_ownership_uuid.uuid,
        BT_GATT_CHRC_READ | BT_GATT_CHRC_WRITE | BT_GATT_CHRC_WRITE_WITHOUT_RESP | BT_GATT_CHRC_NOTIFY,
        BT_GATT_PERM_READ | BT_GATT_PERM_WRITE | BT_GATT_PERM_PREPARE_WRITE,
        read_ownership, write_ownership, NULL),
    BT_GATT_CCC(notify_ccc_changed, BT_GATT_PERM_READ | BT_GATT_PERM_WRITE),
);

/* ─── Connection · lifecycle ─────────────────────────────────── */

static struct bt_gatt_exchange_params exchange_params;

static void mtu_exchange_cb(struct bt_conn *conn, uint8_t err,
                             struct bt_gatt_exchange_params *params)
{
    ARG_UNUSED(params);
    if (err) {
        LOG_ERR("MTU · exchange · failed (err %u)", err);
        return;
    }
    LOG_INF("MTU · exchanged · new · MTU=%u", bt_gatt_get_mtu(conn));
}

/* ─── 연결 간격 · 세션 수립 동안만 빠르게 ───────────────────────────
 *
 * 연결완료까지 서비스 탐색 · 구독 · 인증 왕복이 20번 남짓 오가고, 왕복 하나에 연결 간격이
 * 1~2개 든다.  iOS 는 앱이 간격을 바꿀 수 없어 30ms 로 시작하므로 이 구간이 연결 시간의
 * 대부분이다.  그래서 모듈이 연결 직후 15ms(Apple 가이드라인의 일반 최소값 · min=max=15ms
 * 허용)를 요청하고, 세션이 서면 원래 값(PPCP 30~50ms)으로 되돌린다 — 붙어 있는 내내 빠르면
 * 모듈(CR2032) 전류가 늘어난다.
 *
 *   - 이미 15ms 이하로 붙었으면 요청하지 않는다.  안드로이드는 서비스 탐색 중 7.5ms 를
 *     쓰기도 해서, 15ms 를 요청하면 오히려 늦춘다.
 *   - Zephyr 는 peripheral 의 첫 요청을 CONFIG_BT_CONN_PARAM_UPDATE_TIMEOUT 만큼 붙잡는다
 *     (기본 5초 · Core 의 TGAP(conn_pause_peripheral) "권고").  prj.conf 에서 50ms 로 줄였다.
 *     connected() 에서 맡겨 둔 값이 그 타이머에서 나간다.
 *   - 감독 시간 제한은 PPCP 값(CONFIG_BT_PERIPHERAL_PREF_TIMEOUT · 6초)을 빠른 요청과 되돌리기
 *     양쪽에 똑같이 쓴다.  Apple 가이드라인의 6~18초 범위 — 벗어나면 iOS 가 요청을 거절할
 *     수 있다(prj.conf 주석).
 *   - 되돌리기: 인증 성공(AUTH_VERIFY) 3초 뒤.  인증까지 가지 않는 연결(등록 화면 대기 ·
 *     실패한 시도)도 연결 8초 뒤에는 되돌린다.  예전에 Zephyr 가 연결 5초 뒤 자동으로 보내던
 *     PPCP 요청을 이것이 대신한다(prj.conf 에서 자동 갱신을 껐다).
 *   - 되돌리기는 실제 간격으로 확인한다.  요청 API 의 성공은 "보냈다" 일 뿐 "바뀌었다" 가
 *     아니다 — 폰이 거절하거나 요청이 실패하면 15ms 가 연결 내내 남는다(iOS 는 앱 쪽에서
 *     되돌릴 길도 없다).  아직 빠르면 2초 간격으로 최대 3번까지 다시 요청한다. */
#define CONN_FAST_INTERVAL       12U   /* 1.25ms 단위 · 15ms */
#define CONN_RELAX_AFTER_AUTH_MS 3000
#define CONN_RELAX_FALLBACK_MS   8000
#define CONN_RELAX_CHECK_MS      2000
#define CONN_RELAX_MAX_REQUESTS  3U

static void relax_conn_params_handler(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(relax_conn_params_work, relax_conn_params_handler);

/* 이 연결에서 보낸 되돌리기 요청 수 — connected() 에서 0 으로 시작한다. */
static uint8_t relax_requests;

static void relax_conn_params_handler(struct k_work *work)
{
    ARG_UNUSED(work);
    if (!active_conn) return;

    /* 이미 PPCP 하한(30ms) 이상이면 할 일이 없다 — 앞선 요청이 반영됐거나, 폰이 빠른 요청을
     * 받아들이지 않았거나, 스스로 늦췄다(안드로이드 BALANCED). */
    struct bt_conn_info info;
    if (bt_conn_get_info(active_conn, &info) == 0 &&
        info.le.interval_us >= CONFIG_BT_PERIPHERAL_PREF_MIN_INT * 1250U) {
        LOG_INF("BLE · conn params · relaxed · interval=%u.%03ums",
                info.le.interval_us / 1000U, info.le.interval_us % 1000U);
        return;
    }
    if (relax_requests >= CONN_RELAX_MAX_REQUESTS) {
        LOG_WRN("BLE · conn params · still fast after %u relax requests · giving up",
                (unsigned int)relax_requests);
        return;
    }
    relax_requests++;

    const struct bt_le_conn_param relaxed = BT_LE_CONN_PARAM_INIT(
        CONFIG_BT_PERIPHERAL_PREF_MIN_INT, CONFIG_BT_PERIPHERAL_PREF_MAX_INT,
        CONFIG_BT_PERIPHERAL_PREF_LATENCY, CONFIG_BT_PERIPHERAL_PREF_TIMEOUT);
    int err = bt_conn_le_param_update(active_conn, &relaxed);
    if (err) {
        LOG_WRN("BLE · conn params · relax request %u failed (err %d)",
                (unsigned int)relax_requests, err);
    } else {
        LOG_INF("BLE · conn params · relax requested (PPCP) · try %u",
                (unsigned int)relax_requests);
    }
    /* 반영됐는지 잠시 뒤 다시 본다. */
    k_work_reschedule(&relax_conn_params_work, K_MSEC(CONN_RELAX_CHECK_MS));
}

/* 연결 직후 — 필요하면 15ms 를 맡기고, 되돌리기 상한(연결 8초 뒤)을 건다. */
static void request_fast_conn_params(struct bt_conn *conn, const struct bt_conn_info *info)
{
    if (info->le.interval_us <= CONN_FAST_INTERVAL * 1250U) {
        LOG_INF("BLE · conn params · already <= 15ms · no fast request");
    } else {
        const struct bt_le_conn_param fast = BT_LE_CONN_PARAM_INIT(
            CONN_FAST_INTERVAL, CONN_FAST_INTERVAL, 0, CONFIG_BT_PERIPHERAL_PREF_TIMEOUT);
        int err = bt_conn_le_param_update(conn, &fast);
        if (err) {
            LOG_WRN("BLE · conn params · fast request failed (err %d)", err);
        } else {
            LOG_INF("BLE · conn params · fast 15ms requested for session setup");
        }
    }
    k_work_reschedule(&relax_conn_params_work, K_MSEC(CONN_RELAX_FALLBACK_MS));
}

void binu_ob_ble_on_session_established(void)
{
    /* 인증이 끝났다 — K_seal 수령 같은 후속 요청이 바로 이어지므로 조금 더 두고 내린다. */
    k_work_reschedule(&relax_conn_params_work, K_MSEC(CONN_RELAX_AFTER_AUTH_MS));
}

/* ─── 주인 아닌 연결 정리 (link guard) ─────────────────────────────
 *
 * 연결은 하나뿐이고(CONFIG_BT_MAX_CONN=1) 연결되는 순간 광고가 멈춘다.  그래서 이 모듈의
 * 주인이 아닌 상대가 연결을 쥐고 있으면, 주인 폰은 광고를 못 봐서 영영 붙지 못한다.
 * 예전에는 펌웨어가 상대를 끊는 길이 자석 분리 단계 하나뿐이어서, 아래 경우에 모듈이
 * 주인에게서 사라졌다 (실기기: "최초 등록 후 떼었다 붙이면 안 붙음 · 쓰다가 갑자기 안 붙음"):
 *
 *   - 앱은 광고 중인 모듈에 먼저 붙고 인증한 뒤에야 "내 모듈인가" 를 안다.  아니면 앱이
 *     연결을 놓지만, iOS 는 앱이 취소해도 물리 링크를 한동안 더 붙잡을 수 있다 (Apple
 *     문서: 취소가 즉시 끊김을 보장하지 않는다).
 *   - 예전에 이 모듈을 믿었던 다른 폰(같은 신원 키 · 초기화해도 안 바뀜)은 iOS 대기 연결로
 *     재부팅한 모듈을 먼저 잡고, 남(S5)이라는 답을 받고도 연결을 유지한다.
 *
 * 규칙 (세션 상태 기준, module_fsm.h):
 *   - 인증 전 (S0 · S1 · S2): 연결 또는 마지막 0x10 부터 LINK_AUTH_DEADLINE_MS 안에 세션이
 *     서지 않으면 끊는다.
 *   - 주인 아님 (S3 미등록 · S5 남): 게이트를 통과한 요청이 LINK_NONOWNER_IDLE_MS 동안
 *     없으면 끊는다.  등록 · 초기화 · 인수 화면은 사용자를 기다리는 동안 0x72 를 주기적으로
 *     보내 연결을 유지한다 (앱 real-secret-module-client.ts · 비주인 세션 유지).
 *     거부된 요청은 활동이 아니다 — 남의 폰이 K_seal 을 계속 요청해도 연결은 풀린다.
 *   - 주인 (S4): 제한 없음.  세션이 S4 에서 다른 상태로 내려가는 것(0x10 재협상 · 0x73
 *     초기화)을 놓치지 않도록 LINK_GUARD_OWNER_RECHECK_MS 마다 다시 본다.
 *
 * 악의적인 central 은 막지 않는다 — 0x10 · 0x72 를 기한보다 자주 보내거나 끊기자마자 다시 붙으면
 *   연결을 계속 쥘 수 있다.  상한을 두지 않는 이유(재연결로 우회 · 사용자를 기다리는 흐름을 끊음)는
 *   설계서 §4.4.
 *
 * 끊은 뒤 광고는 disconnected() 가 평소처럼 다시 켠다 (자석이 붙어 있을 때만). */
#define LINK_AUTH_DEADLINE_MS        10000U
#define LINK_NONOWNER_IDLE_MS        15000U
#define LINK_GUARD_OWNER_RECHECK_MS   5000U
/* 끊기 요청이 실패했거나 아직 끊기는 중일 때 다시 보는 간격. */
#define LINK_GUARD_RETRY_MS           1000U
/* 인증 기한의 상한 — 아래 "연이은 무인증 연결" 참조. 다른 폰의 얼어 있는 앱이 반복해 붙는 동안
 * 주인 폰이 기다리는 최대 시간이기도 하다 (2026-11-15 검증: 60초면 주인이 평균 30초 · 최대 60초를
 * 기다려 "안 붙는다" 로 보인다. 30초로 줄여도 반복 중 전류는 연결 간격 30~50ms 에서 +1~2uA 뿐이다). */
#define LINK_AUTH_DEADLINE_MAX_MS    30000U
/* 점검 사이에 자는 최대 시간. 자는 동안 세션이 바뀔 수 있다 (S1 · S2 → S3 · S5, S4 → 0x10 재협상).
 * 늘어난 인증 기한만큼 한 번에 자면, 그 사이 남(S5)이 된 폰은 15초 유휴 규칙보다, 재협상에서 멈춘
 * 연결은 10초 기한보다 오래 남는다 (검증: 기한 60초 · +12초에 S5 → 48초 동안 연결 유지). */
#define LINK_GUARD_MAX_SLEEP_MS       5000U
/* 빠른 간격(15ms) 요청을 건너뛰는 연이은 무인증 끊김 수. 한 번은 흔하다 — iOS 대기 연결은 앱이
 * 일시정지된 사이 한 번 붙고 다시 걸리지 않으며, 그다음 연결은 대개 앱을 연 주인이라 15ms 가
 * 필요하다. 두 번 이상 이어지면 스택이 스스로 다시 붙이는 반복(안드로이드 autoConnect · 앱 동결)으로
 * 본다. (atomic_val_t 와 비교하므로 U 를 붙이지 않는다.) */
#define LINK_UNAUTH_SKIP_FAST_MIN     2

static void link_guard_handler(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(link_guard_work, link_guard_handler);

/* 연이은 무인증 연결 — 인증 기한에 걸려 끊긴 연결이 세션이 선 연결 없이 몇 번 이어졌는가.
 *
 * 안드로이드의 대기 연결(autoConnect)은 블루투스 스택이 직접 다시 붙인다.  앱 프로세스가
 * 얼어 있으면(백그라운드 동결) 0x10 은 오지 않고, 끊어도 스택이 곧바로 다시 붙는다 — 10초마다
 * 연결 · 빠른 간격 요청 · 끊기가 되풀이되며 CR2032 를 쓴다 (2026-11-15 리뷰).  그래서 이어질수록
 * 기한을 10 → 20 → 30초로 늘리고, 두 번째 연이은 끊김부터는 빠른 간격(15ms) 요청도 건너뛴다.
 * 세션이 서면(S3·S4·S5)
 * 0 으로 돌아간다 — 제대로 인증하는 폰에는 아무 영향이 없다.  쓰는 곳이 시스템 워크큐(끊기)와
 * BT RX 스레드(요청 처리)라 atomic 이다. */
static atomic_t link_unauth_evictions;

/* 지금의 인증 기한.  연결마다 고정하지 않고 볼 때마다 센다 — 늘어난 기한으로 시작한 연결이라도
 * 세션이 한 번 서면(횟수 0) 그 뒤의 0x10 재협상은 다시 10초 안에 끝나야 한다. */
static uint32_t link_auth_deadline_now(void)
{
    const uint32_t evictions = (uint32_t)atomic_get(&link_unauth_evictions);
    uint32_t d = LINK_AUTH_DEADLINE_MS;
    for (uint32_t i = 0U; i < evictions && d < LINK_AUTH_DEADLINE_MAX_MS; i++) {
        d *= 2U;
    }
    return MIN(d, LINK_AUTH_DEADLINE_MAX_MS);
}

/* k_uptime_get_32() 값 — 32비트 뺄셈이라 49일 랩어라운드에도 경과 시간은 맞다.
 * 쓰는 곳은 BT RX 스레드(요청 처리)와 연결 콜백, 읽는 곳은 시스템 워크큐라 atomic 으로 둔다. */
static atomic_t link_auth_start_ms;   /* 연결 또는 마지막 0x10 AUTH_INIT */
static atomic_t link_activity_ms;     /* 게이트를 통과한 요청의 마지막 시작 또는 끝 */
/* 게이트를 통과한 요청을 BT RX 스레드가 처리하는 중이다.  0x73 초기화는 대화 키 범위를
 * 전부 지워 NVS 상태에 따라 수십 초가 걸리고, 그동안 앱은 응답을 기다리느라 다른 요청을
 * 못 보낸다 — 처리 중에 끊으면 초기화 응답이 사라져 앱이 실패로 본다. */
static atomic_t link_op_busy;
/* 이 연결에 끊기를 이미 요청했다 (재시도 틱이 무인증 횟수를 두 번 세지 않게).
 * link_guard_start(연결 직후)와 link_guard_handler(시스템 워크큐)만 쓴다 — 끊기 요청은 연결이
 * 선 뒤에만 나오므로 둘이 겹치지 않는다. */
static bool link_guard_evicting;

static void link_guard_op_begin(uint8_t op)
{
    const uint32_t now = k_uptime_get_32();
    (void)atomic_set(&link_activity_ms, (atomic_val_t)now);
    if (op == BINU_OB_OP_AUTH_INIT) {
        (void)atomic_set(&link_auth_start_ms, (atomic_val_t)now);
    }
    (void)atomic_set(&link_op_busy, 1);
}

static void link_guard_op_end(void)
{
    /* 끝난 시각부터 다시 센다 — 긴 요청 직후에 곧바로 끊기지 않게. */
    (void)atomic_set(&link_activity_ms, (atomic_val_t)k_uptime_get_32());
    (void)atomic_set(&link_op_busy, 0);
    /* 세션이 섰다(0x11 성공 등) — 상대가 앱을 제대로 돌리고 있다. 늘려 둔 기한을 되돌린다. */
    const binu_ob_session_state_t s = binu_ob_fsm_session();
    if (s == BINU_OB_S_READY_UNBOUND || s == BINU_OB_S_READY_OWNER ||
        s == BINU_OB_S_READY_STRANGER) {
        (void)atomic_set(&link_unauth_evictions, 0);
    }
}

/* 지금 상태에서 이 연결을 더 둘 수 있는 남은 시간(ms).  0 이면 끊을 때다.
 * *why 에 끊는 이유를 남긴다 (로그용). */
static uint32_t link_guard_remaining(binu_ob_session_state_t s, uint32_t now, const char **why)
{
    uint32_t since;
    uint32_t limit;

    switch (s) {
    case BINU_OB_S_READY_OWNER:
        *why = NULL;
        return LINK_GUARD_OWNER_RECHECK_MS;
    case BINU_OB_S_READY_UNBOUND:
    case BINU_OB_S_READY_STRANGER:
        since = now - (uint32_t)atomic_get(&link_activity_ms);
        limit = LINK_NONOWNER_IDLE_MS;
        *why = "non-owner idle";
        break;
    default:
        since = now - (uint32_t)atomic_get(&link_auth_start_ms);
        limit = link_auth_deadline_now();
        *why = "auth not completed";
        break;
    }
    return since >= limit ? 0U : limit - since;
}

static void link_guard_handler(struct k_work *work)
{
    ARG_UNUSED(work);
    if (!active_conn) return;

    if (atomic_get(&link_op_busy)) {
        /* 요청 처리 중 — 끝나면 그 시각부터 다시 센다 (link_guard_op_end). */
        k_work_reschedule(&link_guard_work, K_MSEC(LINK_GUARD_RETRY_MS));
        return;
    }

    const binu_ob_session_state_t s = binu_ob_fsm_session();
    const char *why = "retry";
    /* 이미 끊기로 정한 연결은 다시 따지지 않는다 — 끊기면서 무인증 횟수가 늘어 기한이 길어졌으므로
     * 다시 계산하면 "아직 남았다" 가 나와 재요청을 건너뛴다. */
    if (!link_guard_evicting) {
        const uint32_t remaining = link_guard_remaining(s, k_uptime_get_32(), &why);
        if (remaining > 0U) {
            /* 기한이 많이 남아도 LINK_GUARD_MAX_SLEEP_MS 마다 다시 본다 — 그 사이 세션이 바뀌면
             * 바뀐 상태의 규칙(15초 유휴 · 10초 재협상)으로 따져야 한다. */
            k_work_reschedule(&link_guard_work,
                              K_MSEC(MIN(remaining, LINK_GUARD_MAX_SLEEP_MS)));
            return;
        }
    }

    LOG_WRN("BLE · link guard · disconnecting · session=%s · %s",
            binu_ob_fsm_session_name(s), why);
    if (s != BINU_OB_S_READY_UNBOUND && s != BINU_OB_S_READY_STRANGER &&
        atomic_get(&link_unauth_evictions) < 8) {
        /* 인증 전 기한으로 끊는다 — 다음 무인증 연결의 기한을 늘린다. (재시도 틱에서 같은 연결을
         * 다시 세지 않도록, 늘리는 것은 이 연결에서 처음 끊기를 요청할 때 한 번뿐이다.) */
        if (!link_guard_evicting) {
            (void)atomic_inc(&link_unauth_evictions);
        }
    }
    link_guard_evicting = true;
    int err = bt_conn_disconnect(active_conn, BT_HCI_ERR_REMOTE_USER_TERM_CONN);
    if (err) {
        LOG_WRN("BLE · link guard · disconnect err=%d · retry", err);
    }
    /* 끊김은 disconnected() 에서 확인된다 — 그 전에 다시 돌면(끊기는 중) 한 번 더 요청한다.
     * disconnected() 가 이 워크를 취소하므로 끊긴 뒤에는 돌지 않는다. */
    k_work_reschedule(&link_guard_work, K_MSEC(LINK_GUARD_RETRY_MS));
}

static void link_guard_start(void)
{
    const uint32_t now = k_uptime_get_32();
    const uint32_t deadline = link_auth_deadline_now();
    (void)atomic_set(&link_auth_start_ms, (atomic_val_t)now);
    (void)atomic_set(&link_activity_ms, (atomic_val_t)now);
    (void)atomic_set(&link_op_busy, 0);
    link_guard_evicting = false;
    if (deadline != LINK_AUTH_DEADLINE_MS) {
        LOG_INF("BLE · link guard · auth deadline %ums (after %d unauthenticated link(s))",
                deadline, (int)atomic_get(&link_unauth_evictions));
    }
    /* 첫 점검은 늘어난 기한이 아니라 가장 짧은 기한에 한다 — 그 사이 세션이 S3·S5 로 서면
     * 15초 유휴 판정이 늘어난 기한만큼 밀리기 때문이다.  점검은 상태에 맞는 남은 시간으로 다시
     * 예약한다 (link_guard_handler).  그 뒤에도 LINK_GUARD_MAX_SLEEP_MS 보다 길게 자지 않는다
     * (link_guard_handler). */
    k_work_reschedule(&link_guard_work, K_MSEC(LINK_AUTH_DEADLINE_MS));
}

static void connected(struct bt_conn *conn, uint8_t err)
{
    if (err) {
        LOG_ERR("BLE · connect failed (err %u)", err);
        return;
    }
    active_conn = bt_conn_ref(conn);
    LOG_INF("BLE · connected · initial MTU=%u", bt_gatt_get_mtu(conn));
    relax_requests = 0U;

    /* 폰이 정한 초기 연결 간격을 남기고, 세션 수립 동안 쓸 빠른 간격을 요청한다.
     * 아래 le_param_updated 로그와 함께 보면 폰이 언제 어떤 간격으로 바꾸는지 보인다. */
    struct bt_conn_info info;
    if (bt_conn_get_info(conn, &info) == 0) {
        LOG_INF("BLE · conn params · interval=%u.%03ums · latency=%u · timeout=%ums",
                info.le.interval_us / 1000U, info.le.interval_us % 1000U,
                info.le.latency, info.le.timeout * 10U);
        if (atomic_get(&link_unauth_evictions) >= LINK_UNAUTH_SKIP_FAST_MIN) {
            /* 직전 연결들이 연이어 인증 없이 끊겼다(얼어 있는 앱의 자동 재연결) — 쓰지 않을 연결에
             * 빠른 간격을 걸어 배터리를 쓰지 않는다.  한 번뿐이면(iOS 일회성 대기 연결) 다음 연결은
             * 대개 주인이므로 그대로 요청한다.  PPCP 로 맞추는 것은 그대로 한다. */
            LOG_INF("BLE · conn params · skip fast request (%d unauthenticated links before)",
                    (int)atomic_get(&link_unauth_evictions));
            k_work_reschedule(&relax_conn_params_work, K_MSEC(CONN_RELAX_FALLBACK_MS));
        } else {
            request_fast_conn_params(conn, &info);
        }
    } else {
        /* 간격을 모르면 빠르게 하지는 않되, PPCP 로 맞추는 것은 그대로 한다. */
        k_work_reschedule(&relax_conn_params_work, K_MSEC(CONN_RELAX_FALLBACK_MS));
    }
    /* 세션 축 · S0 → S1. 아직 아무 것도 인증되지 않았으므로 게이트는 Char 1 만 통과시킨다. */
    binu_ob_fsm_on_link_up();
    /* 인증 기한을 건다 — 주인이 아닌 상대가 하나뿐인 연결을 쥐고 있지 못하게 한다. */
    link_guard_start();
    /* LED2 solid ON · LED1 점멸 정지. connectable advertising 은 연결 성립 시
     * 자동 정지되므로 advertising 표시도 함께 내린다. */
    binu_ob_led_indicator_set_connected(true);
    binu_ob_led_indicator_set_advertising(false);

    /* MTU · 협상 · 서버 측 · 시작 · 큰 · 응답 · notify · 위해 · 필수.
     * Client (Android) · 도 · 별도로 · 시도 · 하지만 · server side · 도 · 시작
     * 하는게 · 안전. */
    exchange_params.func = mtu_exchange_cb;
    int mtu_err = bt_gatt_exchange_mtu(conn, &exchange_params);
    if (mtu_err) {
        LOG_WRN("MTU · exchange · request · failed (err %d)", mtu_err);
    }
}

/* Forward declarations · main.c · advertising 데이터. */
extern const struct bt_data *binu_ob_ad_data(size_t *out_len);
extern const struct bt_data *binu_ob_sd_data(size_t *out_len);

/* Re-advertising · 리트라이 · workqueue · 아이템. disconnected · 콜백 · context
 * 에서 · bt_le_adv_start · 는 · 종종 · -ENOMEM (-12) · 실패 · BLE · 스택 · 이 · 아직
 * · 이전 · 연결 · 리소스 · 해제 · 못한 · 상태. 딜레이 · 스케줄 · 재시도. */
static void re_advertise_work_handler(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(re_advertise_work, re_advertise_work_handler);
static uint8_t re_advertise_retry_count = 0;
#define RE_ADVERTISE_MAX_RETRY   10
#define RE_ADVERTISE_RETRY_MS    100

static int try_start_advertising(void)
{
    size_t ad_len = 0;
    size_t sd_len = 0;
    const struct bt_data *ad = binu_ob_ad_data(&ad_len);
    const struct bt_data *sd = binu_ob_sd_data(&sd_len);
    return bt_le_adv_start(BT_LE_ADV_CONN_FAST_1, ad, ad_len, sd, sd_len);
}

/* 끊긴 뒤 다시 광고해도 되는가 — 자석이 붙어 있는(P1 ACTIVE) 동안만이다.
 *
 * 분리 절차(P2 DETACHING) 중의 끊김은 우리가 끊은 것(전원 차단 단계)이고, 곧 System OFF 로
 * 간다.  여기서 광고를 다시 켜면 그 짧은 사이(마지막 단계까지 200ms)에 폰의 대기 연결(iOS)이
 * 곧바로 다시 붙는다.  모듈은 이어서 꺼지고, 폰은 그 연결을 감독 시간 제한까지 붙잡은 채
 * "Connecting to module" 에 머문다 — 진행 시트를 열 기회도 써 버려 실제로 다시 붙일 때
 * 진행 단계가 안 보이고, 그 헛연결의 재시도가 끝날 때까지 진짜 재연결이 밀렸다.
 * 그 사이 자석이 다시 붙으면 홀 판정이 광고를 다시 켠다(handle_hall_state_change(1)). */
static bool readvertise_allowed(void)
{
    return binu_ob_fsm_power() == BINU_OB_P_ACTIVE;
}

static void re_advertise_work_handler(struct k_work *work)
{
    ARG_UNUSED(work);
    if (!readvertise_allowed()) {
        LOG_INF("BLE · re-advertising · skipped (detaching)");
        re_advertise_retry_count = 0;
        return;
    }
    int err = try_start_advertising();
    if (err == 0) {
        LOG_INF("BLE · re-advertising · started (retry #%u)", re_advertise_retry_count);
        re_advertise_retry_count = 0;
        binu_ob_led_indicator_set_advertising(true);
        return;
    }
    re_advertise_retry_count++;
    if (re_advertise_retry_count >= RE_ADVERTISE_MAX_RETRY) {
        LOG_ERR("BLE · re-advertising · giving up · retries=%u · last err=%d",
                re_advertise_retry_count, err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_BLE_ADVERTISE, 1U, (uint32_t)err, 0U);
        re_advertise_retry_count = 0;
        return;
    }
    LOG_WRN("BLE · re-advertising · err=%d · retry #%u · in %ums",
            err, re_advertise_retry_count, RE_ADVERTISE_RETRY_MS);
    k_work_schedule(&re_advertise_work, K_MSEC(RE_ADVERTISE_RETRY_MS));
}

static void disconnected(struct bt_conn *conn, uint8_t reason)
{
    LOG_INF("BLE · disconnected (reason %u)", reason);
    /* 끊긴 링크의 간격 되돌리기 · 연결 감시는 할 일이 없다. */
    (void)k_work_cancel_delayable(&relax_conn_params_work);
    (void)k_work_cancel_delayable(&link_guard_work);
    /* LED2 OFF. 아래에서 advertising 재시작에 성공하면 LED1 점멸이 다시 켜진다. */
    binu_ob_led_indicator_set_connected(false);
    /* 재연결 시 · session_key · 반드시 · 재협상 · 되도록 · 현재 · 세션 · 폐기.
     * Wire Spec § "Reconnect · 재-Auth · 정책" · 매 reconnect 재협상 정책.
     *
     * 세션 축도 S0 로 내리고 검증된 device_pub 도 버린다 — 안 그러면 다음에 붙는
     * 상대가 앞선 상대의 인가 상태를 물려받는다 (게이트가 무의미해진다). */
    binu_ob_session_deactivate();
    binu_ob_auth_session_reset();
    binu_ob_fsm_on_link_down();
    if (active_conn) {
        bt_conn_unref(active_conn);
        active_conn = NULL;
    }
    /* Advertising · 자동 · 재시작. Connectable · advertising 은 · 연결 성립 시 · 정지되므로 ·
     * 재연결 · 가능하게 · 즉시 · 재시작. 즉시 · 호출 · 시 · ENOMEM · 자주 · 발생 (BLE
     * 스택 · 이 · 이전 · conn · 리소스 · 아직 · 해제 · 못함). 즉시 · 1회 · 시도 · 후
     * 실패면 · workqueue · 로 · 딜레이 · 리트라이. */
    re_advertise_retry_count = 0;
    if (!readvertise_allowed()) {
        LOG_INF("BLE · re-advertising · skipped (detaching · power=%d)", (int)binu_ob_fsm_power());
        return;
    }
    int err = try_start_advertising();
    if (err == 0) {
        LOG_INF("BLE · re-advertising · started (immediate)");
        binu_ob_led_indicator_set_advertising(true);
        return;
    }
    LOG_WRN("BLE · re-advertising · immediate · err=%d · scheduling retry", err);
    k_work_schedule(&re_advertise_work, K_MSEC(RE_ADVERTISE_RETRY_MS));
}

/* 연결 간격이 바뀔 때마다 남긴다 (진단 전용 · 동작 변화 없음). 단위: interval 1.25ms ·
 * timeout 10ms.  폰이 서비스 탐색 뒤 간격을 늘리는지, 5초 뒤 Zephyr 자동 갱신(PPCP
 * 30~50ms)이 언제 적용되는지를 RTT 에서 바로 확인하려는 것이다. */
static void le_param_updated(struct bt_conn *conn, uint16_t interval,
                             uint16_t latency, uint16_t timeout)
{
    ARG_UNUSED(conn);
    LOG_INF("BLE · conn params updated · interval=%u.%02ums · latency=%u · timeout=%ums",
            (interval * 125U) / 100U, (interval * 125U) % 100U,
            latency, timeout * 10U);
}

BT_CONN_CB_DEFINE(binu_ob_conn_cb) = {
    .connected = connected,
    .disconnected = disconnected,
    .le_param_updated = le_param_updated,
};

/* ─── Public · advertising · connection · control ──────────────────────
 *
 * hall_sensor.c · 자석 · 뗌/붙임 · 시퀀스 · 호출. header · ble_control_service.h
 * · 선언. 원래 · try_start_advertising · static · 여기서 · public wrapper · 노출.
 */

void binu_ob_ble_start_advertising(void)
{
    int err = try_start_advertising();
    if (err == 0) {
        LOG_INF("BLE · start_advertising · OK");
    } else if (err == -EALREADY) {
        LOG_INF("BLE · start_advertising · already advertising");
    } else {
        LOG_WRN("BLE · start_advertising · err=%d", err);
    }
}

void binu_ob_ble_stop_advertising(void)
{
    int err = bt_le_adv_stop();
    if (err == 0) {
        LOG_INF("BLE · stop_advertising · OK");
    } else if (err == -EALREADY) {
        /* 이미 · 정지 · 정상. */
    } else {
        LOG_WRN("BLE · stop_advertising · err=%d", err);
    }
}

void binu_ob_ble_disconnect_active(void)
{
    if (!active_conn) {
        LOG_INF("BLE · disconnect_active · no active conn");
        return;
    }
    int err = bt_conn_disconnect(active_conn, BT_HCI_ERR_REMOTE_USER_TERM_CONN);
    if (err == 0) {
        LOG_INF("BLE · disconnect_active · OK");
    } else {
        LOG_WRN("BLE · disconnect_active · err=%d", err);
    }
}

/* ─── Public · Notify · 헬퍼 ──────────────────────────────────
 *
 * 도메인 · 소스 · (liveness_ping.c 등) · 이 · 자기 · 상태 · notify · 필요 · 시 · 사용.
 */

const struct bt_gatt_attr *binu_ob_get_liveness_attr(void)
{
    /* Char 6 · attr · service · 정의 · 오프셋 · 계산 · 대신 · UUID · lookup ·
     * 로 · 안전. Phase 2 · 초기 · 는 · 하드코딩 · 오프셋 · 대체 · 재사용.
     * TODO · bt_gatt_find_by_uuid · 도입.
     */
    return NULL;  /* 구현 · 예정 · liveness_ping.c · 에서 · 직접 · attr · 참조. */
}

/* The room-key worker already authenticated and sealed this frame. */
int binu_ob_notify_room_author_ciphertext(struct bt_conn *conn,
                                         const uint8_t *frame, size_t len)
{
    if (!conn || conn != active_conn) return -ENOTCONN;
    if (len < 20 || len > 52 || len != (size_t)frame[3] + 4) return -EINVAL;
    return bt_gatt_notify(conn, &binu_ob_svc.attrs[8], frame, len);
}

/**
 * Char 3 · K_author · async · notify · 헬퍼.
 *
 * k_author.c · 의 · workqueue · handler · 가 · TRNG + NVS · 완료 · 후 · 호출.
 * pn_kauthor · 슬롯 · 재사용 · workqueue · 이중 · submit · 안전 · (k_work · single-shot).
 *
 * @param buf   응답 프레임 · [VER][OP][STATUS][LEN][payload...]
 * @param len   프레임 · 총 · 길이 (헤더 4 + payload)
 * @return 0 · 성공 · 음수 · errno · 실패
 */
int binu_ob_notify_kauthor_async(const uint8_t *buf, size_t len)
{
    if (!buf || len == 0 || len > sizeof(k_author_notify_buf)) {
        return -EINVAL;
    }

    /* Session AEAD · 활성 · 이면 · async · 응답 · payload · 도 · 봉인. */
    if (binu_ob_session_is_active()) {
        if (len < 4) {
            LOG_ERR("k_author · async notify · frame too short · len=%zu", len);
            return -EINVAL;
        }
        size_t plain_pl = len - 4;
        if (plain_pl + 16 + 4 > sizeof(aead_scratch)) {
            LOG_ERR("k_author · async notify · wrap overflow · pl=%zu", plain_pl);
            return -EINVAL;
        }
        memcpy(aead_scratch, buf, 4);
        size_t ct_len = 0;
        int eerr = binu_ob_session_encrypt(buf + 4, plain_pl,
                                            NULL, 0,
                                            aead_scratch + 4,
                                            sizeof(aead_scratch) - 4,
                                            &ct_len);
        if (eerr) {
            LOG_ERR("k_author · async notify · encrypt fail err=%d", eerr);
            return eerr;
        }
        if (ct_len > UINT8_MAX) return -EINVAL;
        aead_scratch[3] = (uint8_t)ct_len;
        size_t wrapped_frame_len = 4 + ct_len;
        if (wrapped_frame_len > sizeof(k_author_notify_buf)) {
            LOG_ERR("k_author · async notify · wrapped=%zu > buf", wrapped_frame_len);
            return -EINVAL;
        }
        memcpy(k_author_notify_buf, aead_scratch, wrapped_frame_len);
        k_author_notify_len = wrapped_frame_len;
    } else {
        memcpy(k_author_notify_buf, buf, len);
        k_author_notify_len = len;
    }

    pn_kauthor.attr_idx = 8;  /* Char 3 value · attr · index (Wire Spec) */
    pn_kauthor.buf = k_author_notify_buf;
    pn_kauthor.len = k_author_notify_len;
    int err = k_work_submit(&pn_kauthor.work);
    if (err < 0) {
        LOG_WRN("k_author · async notify · k_work_submit err=%d", err);
        return err;
    }
    return 0;
}

int binu_ob_notify_liveness(const uint8_t *payload, size_t len)
{
    if (len > sizeof(liveness_notify_buf)) return -EINVAL;
    memcpy(liveness_notify_buf, payload, len);
    liveness_notify_len = len;
    if (!active_conn) return -ENOTCONN;
    /* binu_ob_svc.attrs · 배열 · offset:
     * [0] Primary Svc
     * [1] Char1 decl, [2] Char1 value, [3] Char1 CCC
     * [4] Char2 decl, [5] Char2 value, [6] Char2 CCC
     * [7] Char3 decl, [8] Char3 value, [9] Char3 CCC
     * [10] Char4 decl, [11] Char4 value, [12] Char4 CCC
     * [13] Char5 decl, [14] Char5 value, [15] Char5 CCC
     * [16] Char6 decl, [17] Char6 value, [18] Char6 CCC
     * Char 6 value attr = attrs[17]. */
    int err = bt_gatt_notify(active_conn, &binu_ob_svc.attrs[17],
                              liveness_notify_buf, liveness_notify_len);
    if (err) LOG_DBG("liveness notify · err=%d", err);
    return err;
}

int binu_ob_ble_service_init(void)
{
    LOG_INF("BLE · Option B · service · registered · 6 · Characteristics");
    return 0;
}
