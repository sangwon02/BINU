/*
 * BINU · Option B · 모듈 상태 머신 · 명령 진입 게이트 · 구현.
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md § 3 · § 4 · § 5 · § 7.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <string.h>

#include "module_fsm.h"
#include "opcodes.h"
#include "owner_binding.h"

LOG_MODULE_REGISTER(binu_ob_fsm, LOG_LEVEL_INF);

/* ─── 상태 변수 · 세 축 ──────────────────────────────────────── */

static binu_ob_session_state_t s_session = BINU_OB_S_IDLE;
static binu_ob_binding_state_t s_binding = BINU_OB_B_UNBOUND;
static binu_ob_power_state_t   s_power   = BINU_OB_P_ACTIVE;

/* ─── 이름 ───────────────────────────────────────────────────── */

const char *binu_ob_fsm_session_name(binu_ob_session_state_t s)
{
    switch (s) {
    case BINU_OB_S_IDLE:           return "S0 IDLE";
    case BINU_OB_S_LINKED:         return "S1 LINKED";
    case BINU_OB_S_NEGOTIATED:     return "S2 NEGOTIATED";
    case BINU_OB_S_READY_UNBOUND:  return "S3 READY_UNBOUND";
    case BINU_OB_S_READY_OWNER:    return "S4 READY_OWNER";
    case BINU_OB_S_READY_STRANGER: return "S5 READY_STRANGER";
    default:                       return "S? INVALID";
    }
}

/* ─── 초기화 ─────────────────────────────────────────────────── */

void binu_ob_fsm_init(void)
{
    s_session = BINU_OB_S_IDLE;
    s_power   = BINU_OB_P_ACTIVE;
    s_binding = binu_ob_binding_is_bound() ? BINU_OB_B_BOUND : BINU_OB_B_UNBOUND;
    LOG_INF("FSM · init · session=%s · binding=%s",
            binu_ob_fsm_session_name(s_session),
            s_binding == BINU_OB_B_BOUND ? "B1 BOUND" : "B0 UNBOUND");
}

/* ─── 조회 ───────────────────────────────────────────────────── */

binu_ob_session_state_t binu_ob_fsm_session(void) { return s_session; }
binu_ob_binding_state_t binu_ob_fsm_binding(void) { return s_binding; }
binu_ob_power_state_t   binu_ob_fsm_power(void)   { return s_power; }

/* ─── 세션 축 전이 ────────────────────────────────────────────── */

static void session_set(binu_ob_session_state_t next, const char *why)
{
    if (s_session == next) return;
    LOG_INF("FSM · session · %s → %s · (%s)",
            binu_ob_fsm_session_name(s_session),
            binu_ob_fsm_session_name(next), why);
    s_session = next;
}

void binu_ob_fsm_on_link_up(void)   { session_set(BINU_OB_S_LINKED, "link up"); }
void binu_ob_fsm_on_link_down(void) { session_set(BINU_OB_S_IDLE, "link down"); }
void binu_ob_fsm_on_auth_init(void) { session_set(BINU_OB_S_NEGOTIATED, "0x10 Init"); }
void binu_ob_fsm_on_auth_fail(void) { session_set(BINU_OB_S_LINKED, "auth fail"); }

void binu_ob_fsm_on_auth_verified(binu_ob_session_state_t ready)
{
    if (ready != BINU_OB_S_READY_UNBOUND &&
        ready != BINU_OB_S_READY_OWNER &&
        ready != BINU_OB_S_READY_STRANGER) {
        LOG_ERR("FSM · on_auth_verified · 잘못된 목표 상태 %d · LINKED 로 강등", (int)ready);
        session_set(BINU_OB_S_LINKED, "invalid verified target");
        return;
    }
    session_set(ready, "0x11 Verify");
}

/* ─── 바인딩 축 전이 ──────────────────────────────────────────── */

void binu_ob_fsm_set_binding(binu_ob_binding_state_t b)
{
    if (s_binding == b) return;
    LOG_INF("FSM · binding · %s → %s",
            s_binding == BINU_OB_B_BOUND ? "B1 BOUND" : "B0 UNBOUND",
            b == BINU_OB_B_BOUND ? "B1 BOUND" : "B0 UNBOUND");
    s_binding = b;
}

void binu_ob_fsm_promote_to_owner(void)
{
    if (s_session == BINU_OB_S_READY_UNBOUND || s_session == BINU_OB_S_READY_STRANGER) {
        session_set(BINU_OB_S_READY_OWNER, "ownership granted");
    }
}

void binu_ob_fsm_demote_to_unbound(void)
{
    if (s_session == BINU_OB_S_READY_OWNER || s_session == BINU_OB_S_READY_STRANGER) {
        session_set(BINU_OB_S_READY_UNBOUND, "module reset");
    }
}

/* ─── 전원 축 전이 ────────────────────────────────────────────── */

void binu_ob_fsm_set_power(binu_ob_power_state_t p)
{
    if (s_power == p) return;
    static const char *names[] = { "P0 OFF", "P1 ACTIVE", "P2 DETACHING" };
    LOG_INF("FSM · power · %s → %s",
            names[s_power <= BINU_OB_P_DETACHING ? s_power : 0],
            names[p <= BINU_OB_P_DETACHING ? p : 0]);
    s_power = p;
}

/* ─── 게이트 테이블 ★ ───────────────────────────────────────────
 *
 * docs/PHASE3_MODULE_BINDING_FSM.md § 7.1 · § 7.2 를 그대로 옮긴 것.
 * 표를 고치면 여기도 같이 고쳐야 한다 (그리고 그 반대도).
 */

/* 세션 상태 → 비트마스크. 한 글자 매크로는 Zephyr 헤더와 충돌 위험이 있어 SM 접두. */
#define SM(s) (1u << (s))

/** 링크만 있으면 되는 상태 집합 (0x10 재협상 허용 범위). */
#define MASK_ANY_LINKED  (SM(BINU_OB_S_LINKED)         | \
                          SM(BINU_OB_S_NEGOTIATED)     | \
                          SM(BINU_OB_S_READY_UNBOUND)  | \
                          SM(BINU_OB_S_READY_OWNER)    | \
                          SM(BINU_OB_S_READY_STRANGER))

/** 세션이 확정된 세 상태 (AEAD 활성). */
#define MASK_ANY_READY   (SM(BINU_OB_S_READY_UNBOUND)  | \
                          SM(BINU_OB_S_READY_OWNER)    | \
                          SM(BINU_OB_S_READY_STRANGER))

/** 인가된 기기 전용. */
#define MASK_OWNER_ONLY  SM(BINU_OB_S_READY_OWNER)

/* 초기화(0x73) 전용 마스크 — **바인딩된 모듈에 붙은 기기라면 인가 여부와 무관하게** 허용.
 *
 * S5 를 여는 것이 핵심이다. 폰을 잃어버린 사용자에게 남은 것은 모듈과 초기화 카드뿐이고,
 * 새 폰은 모듈에게 비인가 기기(S5)로 보인다. 여기서 막으면 **폰 분실 = 모듈 폐기**가 된다.
 *
 * 이 완화가 안전한 이유: 0x73 은 코드를 맞혀야 통과하고, 통과하면 K_seal 이 회전되어
 * **과거 데이터가 오히려 파괴**된다. 공격자가 얻을 수 있는 최대치는 DoS 인데, 그러려면
 * 이미 모듈을 물리적으로 손에 넣어야 하고 그 상황에서는 그냥 부수면 된다.
 *
 * S3(미바인딩)은 뺀다 — 이미 초기화된 상태라 할 일이 없다 (NOT_BOUND). */
#define MASK_RESET_ALLOWED  (SM(BINU_OB_S_READY_OWNER) |                              SM(BINU_OB_S_READY_STRANGER))

typedef struct {
    uint8_t  op;
    uint32_t allowed_mask;
    /** true 면 Char 1 계열 (평문) · false 면 세션 AEAD 봉인 대상. */
    bool     plain;
} binu_ob_gate_entry_t;

static const binu_ob_gate_entry_t gate_table[] = {
    /* ── Char 1 · 인증 (평문 · 세션 협상 자체) ───────────────── */
    { BINU_OB_OP_AUTH_INIT,   MASK_ANY_LINKED,            true  },
    { BINU_OB_OP_AUTH_VERIFY, SM(BINU_OB_S_NEGOTIATED),    true  },

    /* ── Char 7 · 소유권 (AEAD) ──────────────────────────────── */
    { BINU_OB_OP_ENROLL_OWNER,   SM(BINU_OB_S_READY_UNBOUND),  false },
    { BINU_OB_OP_CLAIM_OWNER,    SM(BINU_OB_S_READY_STRANGER), false },
    { BINU_OB_OP_GET_OWNER_INFO, MASK_ANY_READY,              false },
    { BINU_OB_OP_RESET_MODULE,   MASK_RESET_ALLOWED,          false },
    { BINU_OB_OP_GET_FAULT_LOG,  MASK_OWNER_ONLY,             false },
    { BINU_OB_OP_ACK_FAULT_LOG,  MASK_OWNER_ONLY,             false },

    /* ── Char 2 · K_seal (AEAD · 소유자 전용) ────────────────── */
    { BINU_OB_OP_GET_K_SEAL, MASK_OWNER_ONLY, false },

    /* ── Char 3 · K_author 로컬 Ops (AEAD · 소유자 전용) ─────── */
    { BINU_OB_OP_GET_ROOM_AUTHOR, MASK_OWNER_ONLY, false },
    { BINU_OB_OP_MINT_ROOM_AUTHOR,     MASK_OWNER_ONLY, false },
    { BINU_OB_OP_DESTROY_ROOM_AUTHOR,  MASK_OWNER_ONLY, false },
    { BINU_OB_OP_GET_KAUTHOR,             MASK_OWNER_ONLY, false },
    { BINU_OB_OP_MINT_KAUTHOR,            MASK_OWNER_ONLY, false },
    { BINU_OB_OP_DESTROY_KAUTHOR,         MASK_OWNER_ONLY, false },
    { BINU_OB_OP_GET_MODULE_IDENTITY_PUB, MASK_OWNER_ONLY, false },

    /* ── Char 3 · K_author 원거리 배급 3 단계 (AEAD · 소유자) ── */
    { BINU_OB_OP_KAUTHOR_INIT,   MASK_OWNER_ONLY, false },
    { BINU_OB_OP_KAUTHOR_SERVE,  MASK_OWNER_ONLY, false },
    { BINU_OB_OP_KAUTHOR_ACCEPT, MASK_OWNER_ONLY, false },

    /* ── Char 3 · 비밀 그룹 (AEAD · 소유자) ──────────────────── */
    { BINU_OB_OP_MINT_GKEK,                 MASK_OWNER_ONLY, false },
    { BINU_OB_OP_WRAP_GKEK_FOR_PEER,        MASK_OWNER_ONLY, false },
    { BINU_OB_OP_INSTALL_GKEK,              MASK_OWNER_ONLY, false },
    { BINU_OB_OP_DESTROY_GKEK,              MASK_OWNER_ONLY, false },
    { BINU_OB_OP_MINT_GROUP_KAUTHOR,        MASK_OWNER_ONLY, false },
    { BINU_OB_OP_DESTROY_GROUP_KAUTHOR,     MASK_OWNER_ONLY, false },
    { BINU_OB_OP_SEAL_KAUTHOR_UNDER_GKEK,   MASK_OWNER_ONLY, false },
    { BINU_OB_OP_UNWRAP_KAUTHOR_UNDER_GKEK, MASK_OWNER_ONLY, false },
    { BINU_OB_OP_GET_MY_GROUP_KAUTHOR,      MASK_OWNER_ONLY, false },

    /* ── Char 4 · 서명 (AEAD · 소유자) ───────────────────────── */
    { BINU_OB_OP_ECDSA_SIGN, MASK_OWNER_ONLY, false },

    /* ── Char 5 · X3DH DH (AEAD · 소유자) ────────────────────── */
    { BINU_OB_OP_X3DH_DH_ECDH, MASK_OWNER_ONLY, false },
};

static const binu_ob_gate_entry_t *gate_lookup(uint8_t op)
{
    for (size_t i = 0; i < ARRAY_SIZE(gate_table); i++) {
        if (gate_table[i].op == op) return &gate_table[i];
    }
    return NULL;
}

/**
 * 거부 사유를 상태별로 세분화한다.
 *
 * 앱은 "인증 자체가 실패" 와 "인증은 됐지만 내 모듈이 아님" 을 다른 화면으로
 * 안내해야 하므로 AUTH_FAIL 로 뭉뚱그리지 않는다.
 */
static uint8_t gate_reject_status(uint8_t op, binu_ob_session_state_t cur)
{
    /* 세션이 아직 확정되지 않았다 — 무엇을 요구하든 인증 미완이다. */
    if (cur != BINU_OB_S_READY_UNBOUND &&
        cur != BINU_OB_S_READY_OWNER &&
        cur != BINU_OB_S_READY_STRANGER) {
        return BINU_OB_STATUS_AUTH_FAIL;
    }

    switch (op) {
    case BINU_OB_OP_ENROLL_OWNER:
        /* S4/S5 = 이미 바인딩된 모듈. */
        return BINU_OB_STATUS_ALREADY_BOUND;

    case BINU_OB_OP_CLAIM_OWNER:
        if (cur == BINU_OB_S_READY_UNBOUND) return BINU_OB_STATUS_NOT_BOUND;
        /* cur == S4 · 이미 자기가 소유자인데 인수를 시도. */
        return BINU_OB_STATUS_ALREADY_BOUND;

    default:
        /* 소유자 전용 명령. */
        if (cur == BINU_OB_S_READY_UNBOUND)  return BINU_OB_STATUS_NOT_BOUND;
        if (cur == BINU_OB_S_READY_STRANGER) return BINU_OB_STATUS_NOT_OWNER;
        return BINU_OB_STATUS_AUTH_FAIL;
    }
}

bool binu_ob_gate_allows(uint8_t op, uint8_t *reject_status_out)
{
    /* 전원 축 게이트 (§3.3). 게이트 표는 P1 ACTIVE 를 암묵 전제로 하므로, 자석 분리
     * 시퀀스(P2 DETACHING)가 시작되면 세션이 아직 살아 있어도 명령을 거부한다.
     *
     * ⚠️ 이게 없으면 자석을 떼는 350ms 창(NOTIFY→DISCONNECT→OFF) 동안 이미 인가된
     * S4 세션이 K_seal·서명·DH 를 계속 받아갈 수 있다. "자석을 떼면 즉시 통제권이
     * 회수된다" 는 BINU 의 핵심 UX 약속을 어기는 구멍이라, 세션 검사보다 먼저 막는다.
     * (P0 OFF 에서는 애초에 BLE 가 없어 여기 도달하지 못한다.) */
    if (s_power != BINU_OB_P_ACTIVE) {
        LOG_WRN("GATE · op 0x%02x · 거부 · power=%d (자석 분리 중) · not_connected",
                op, (int)s_power);
        if (reject_status_out) *reject_status_out = BINU_OB_STATUS_NOT_CONNECTED;
        return false;
    }

    const binu_ob_gate_entry_t *e = gate_lookup(op);
    if (e == NULL) {
        /* 표에 없는 opcode · fail-closed. */
        LOG_WRN("GATE · unknown op 0x%02x · reject", op);
        if (reject_status_out) *reject_status_out = BINU_OB_STATUS_MALFORMED;
        return false;
    }

    if ((e->allowed_mask & SM(s_session)) != 0u) {
        return true;
    }

    uint8_t st = gate_reject_status(op, s_session);
    LOG_WRN("GATE · op 0x%02x · 거부 · session=%s · status=0x%02x",
            op, binu_ob_fsm_session_name(s_session), st);
    if (reject_status_out) *reject_status_out = st;
    return false;
}

bool binu_ob_gate_requires_aead(uint8_t op)
{
    const binu_ob_gate_entry_t *e = gate_lookup(op);
    /* 표에 없으면 어차피 거부되지만, 방어적으로 봉인 대상으로 본다. */
    if (e == NULL) return true;
    return !e->plain;
}
