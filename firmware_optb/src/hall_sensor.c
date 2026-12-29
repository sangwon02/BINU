#include "hall_sensor.h"
#include "ble_control_service.h"
#include "opcodes.h"
#include "session_aead.h"
#include "module_fsm.h"
#include "fault_log.h"

#include <zephyr/kernel.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/logging/log.h>
#include <zephyr/logging/log_ctrl.h>
#include <zephyr/sys/poweroff.h>
#include <zephyr/sys/reboot.h>
#include <hal/nrf_gpio.h>

LOG_MODULE_REGISTER(binu_ob_hall, LOG_LEVEL_INF);

/*
 * 이 파일은 **자석 게이트가 켜진 구성에서만** 컴파일된다 — dev 우회
 * (`BINU_OB_SKIP_HALL_GATE`) 는 CMake 가 파일 자체를 소스에서 뺀다.
 *
 * 그래서 여기에 런타임 우회 분기를 두지 않는다. 예전에 `BINU3_SKIP_HALL_GATE`
 * (지금은 없는 이름) 로 감싼 "자석 떼도 무시 · 자석 없이 광고" 가지가 남아
 * 있었는데, 두 구성 모두에서 죽은 코드였으면서 파일만 읽으면 우회가 있는 것처럼
 * 보였다. 이름을 현행 매크로로 고치는 건 답이 아니다 — 그러면 자석 없이 광고하는
 * 경로가 실제로 생겨 fail-closed 전제가 깨진다. 지웠다.
 */

static const struct gpio_dt_spec hall =
    GPIO_DT_SPEC_GET(DT_ALIAS(hall_sensor), gpios);

/* System OFF wake 설정용 절대 핀 번호 (port*32 + pin) — devicetree 에서 유도.
 * DK 는 P0.3, BT840F PCB 는 P0.13 으로 보드마다 다르다.  여기를 하드코딩하면
 * 다른 보드에서 sense latch 가 엉뚱한 핀에 걸려 자석 재부착 wake 가 영영 안 되는
 * 버그가 된다 (PCB 에서 P0.3 은 dummy LED 출력이라 더더욱 안 깨어난다). */
#define HALL_ABS_PIN NRF_GPIO_PIN_MAP( \
    DT_PROP(DT_GPIO_CTLR(DT_ALIAS(hall_sensor), gpios), port), \
    DT_GPIO_PIN(DT_ALIAS(hall_sensor), gpios))

/* sense latch 의 풀 설정도 devicetree 를 따라간다 — gpio_pin_configure_dt() 가
 * 적용하는 dt_flags 와 어긋나면 잠들기 직전/직후로 핀 상태가 달라진다.
 *   DK      : GPIO_PULL_UP 있음  → PULLUP  (센서 미배선 시 HIGH 확정)
 *   BT840F  : 풀 없음            → NOPULL  (TMAG5231A2D push-pull 이 항상 직접 구동.
 *                                  자석이 없으면 LOW 라, 풀업을 켜면 System OFF 내내 상시 누설) */
#define HALL_SENSE_PULL                                                   \
    ((DT_GPIO_FLAGS(DT_ALIAS(hall_sensor), gpios) & GPIO_PULL_UP)         \
         ? NRF_GPIO_PIN_PULLUP                                            \
         : NRF_GPIO_PIN_NOPULL)

/* System OFF 에서 깨울 **물리 레벨** — "자석 부착" 에 해당하는 레벨이다.
 * nrf_gpio_cfg_sense_input() 은 논리값이 아니라 핀 레벨을 받으므로, devicetree 의 active
 * 플래그에서 유도한다.  여기를 하드코딩하면 센서 극성이 바뀔 때 자석을 붙여도 깨어나지 않는다.
 *   BT840F  : TMAG5231A2D (active HIGH) → 부착 = HIGH → SENSE_HIGH
 *   DK      : GPIO_ACTIVE_LOW            → 부착 = LOW  → SENSE_LOW */
#define HALL_SENSE_LEVEL                                                  \
    ((DT_GPIO_FLAGS(DT_ALIAS(hall_sensor), gpios) & GPIO_ACTIVE_LOW)      \
         ? NRF_GPIO_PIN_SENSE_LOW                                         \
         : NRF_GPIO_PIN_SENSE_HIGH)

static struct gpio_callback hall_cb;
static struct k_work_delayable poweroff_work;

/* IRQ edge 뒤 판정 워크를 돌리기까지 기다리는 시간 — 자석 경계에서 몰려 오는 edge 를
 * 한 번의 판정으로 묶는다.  ISR 은 k_work_schedule 로 예약하므로(이미 예약돼 있으면
 * 그대로 둔다) edge 가 계속 와도 판정이 무한히 밀리지 않는다. */
#define HALL_DEBOUNCE_MS 120

/* "떨어짐" 을 확정하기까지 **연속으로** 떨어져 있어야 하는 시간.
 *
 * 자기장이 센서 기준선(TMAG5231A2D 동작점, 히스테리시스 최소 0.1mT) 근처면 모듈이 그대로 붙어 있어도 센서 출력이
 * 한 샘플(50ms) 튈 수 있다.  예전에는 그 한 번으로 분리 절차가 시작돼 DETACH_IMMINENT 가
 * 나가고(상대 폰 잠금) 게이트가 진행 중인 인증까지 거부했다 — 앱 입장에서는 "광고는
 * 보이는데 연결이 안 된다" 로 보였다.  붙는 쪽은 그대로 즉시 인정하고, 떨어지는 쪽만
 * 이만큼 이어져야 인정한다.
 *
 * 대가: 실제로 뗐을 때 회수가 그만큼 늦어진다(IRQ 디바운스 포함 약 0.45초).  이 신호가
 * 앞서려는 supervision timeout(6초)에 비하면 여전히 충분히 빠르다.
 *
 * 부팅 직후 첫 읽기가 "없음" 일 때도 같은 시간을 기다린 뒤에야 System OFF 로 돌아간다
 * (hall_seen_during_boot_recheck). */
#define HALL_DETACH_CONFIRM_MS 300

/* 분리 확인 중 핀을 다시 읽는 간격 — TMAG5231A2D 의 출력 갱신 주기(20Hz, 50ms)와 같다.
 * 더 자주 읽어도 센서 출력은 갱신 주기마다만 바뀐다(데이터시트 13~29Hz). */
#define HALL_SAMPLE_MS 50

/* 마지막으로 **확정한** 자석 상태 (1 = 부착 · 0 = 분리 · -1 = 미정).
 *
 * 쓰는 곳은 판정 워크(시스템 워크큐)와 부팅 시 init 뿐이다.  폴링 스레드는 읽기만
 * 한다.  atomic 으로 두는 이유는 그 읽기가 다른 스레드에서 일어나기 때문이다. */
static atomic_t last_hall_state = ATOMIC_INIT(-1);

/* 분리 후보 — "붙음" 이 확정된 상태에서 처음 "떨어짐" 을 읽은 시각.
 * 판정 워크에서만 읽고 쓴다(ISR·폴링 스레드는 워크를 예약만 한다). */
static bool detach_pending;
static int64_t detach_since_ms;
/* 분리 후보 중 마지막으로 핀을 읽은 시각.  샘플 사이가 HALL_SAMPLE_GAP_MAX_MS 보다
 * 벌어지면(워크큐 지연) 그 사이를 "계속 떨어져 있었다" 고 볼 근거가 없으므로 확인을
 * 처음부터 다시 센다. */
static int64_t detach_last_sample_ms;
#define HALL_SAMPLE_GAP_MAX_MS (3 * HALL_SAMPLE_MS)

/* IRQ 가 nRF52 GPIOTE 에서 stuck 되던 경우의 backup — polling thread 가 매 100ms 핀을
 * 읽어, 확정 상태와 다르면 판정 워크를 예약한다(직접 판정하지 않는다). */
static struct k_thread hall_poll_thread_data;
static K_THREAD_STACK_DEFINE(hall_poll_stack, 1024);

/* 전원 차단 시퀀스의 단계.  한 워크에서 k_msleep 으로 350ms 를 붙잡고 있으면
 * 그동안 시스템 워크큐가 통째로 멈춘다 — 이 펌웨어는 BLE notify 를 같은 워크큐로
 * 넘기므로(deferred_notify), 자석을 뗄 때마다 진행 중이던 통신이 함께 죽었다.
 * 단계마다 워크를 다시 예약해 워크큐를 놓아주고, 매 단계 진입 시 자석 상태를
 * 다시 확인한다. */
enum poweroff_step {
    POWEROFF_STEP_NONE = 0,   /* 진행 중 아님 */
    POWEROFF_STEP_NOTIFY,     /* DETACH_IMMINENT 발사 */
    POWEROFF_STEP_DISCONNECT, /* 링크 정리 */
    POWEROFF_STEP_OFF,        /* sense latch + System OFF */
};
static enum poweroff_step poweroff_step = POWEROFF_STEP_NONE;

/* 자석 상태 변화를 워크큐 컨텍스트에서 처리하기 위한 워크.
 * GPIO 콜백은 ISR 에서 돌기 때문에 거기서 BLE API 를 직접 부르면 안 된다
 * (bt_le_adv_start 는 내부에서 뮤텍스/세마포어를 잡는다).  기존 코드가 ISR 에서
 * 곧장 광고를 시작하고 있었고, 자석을 여러 번 만질수록 상태가 망가지던 원인 중
 * 하나였다.  ISR 과 폴링 스레드는 이 워크를 예약만 하고, 상태 판정은 이 워크 한
 * 곳에서만 한다(hall_event_work_handler). */
static struct k_work_delayable hall_event_work;

/* 판정 워크 전용 워크큐.
 *
 * 시스템 워크큐에서는 BLE 응답 notify 가 TX 버퍼를 기다리며 최대 500ms 씩 붙잡는다
 * (ble_control_service.c · 세션 카운터 순서를 지키려고 일부러 그렇게 한다).  분리 판정이
 * 그 뒤에 줄 서면 게이트가 닫히는 시점이 통신량에 따라 밀린다 (2026-10-16 Codex 리뷰).
 * 판정 워크는 notify 도 암호화도 하지 않으므로 따로 떼어 둔다 — 전원 차단 단계
 * (DETACH_IMMINENT notify 포함)는 순서 보장을 위해 그대로 시스템 워크큐에서 돈다.
 *
 * 스택: 하는 일은 GPIO 읽기 · 로그 · FSM 갱신 · 광고 시작(bt_le_adv_start) 정도다.
 * 예전에 같은 일을 1KB 폴링 스레드에서 했으므로 2KB 면 여유가 있다. */
#define HALL_WQ_STACK_SIZE 2048
#define HALL_WQ_PRIORITY 5
static K_THREAD_STACK_DEFINE(hall_wq_stack, HALL_WQ_STACK_SIZE);
static struct k_work_q hall_wq;
static bool hall_wq_started;

/* 전원 차단 단계(시스템 워크큐)가 본 재부착.  상태는 판정 워크만 바꾸므로, 거기서 직접
 * 바꾸지 않고 이 표시를 남겨 판정 워크가 넘겨받게 한다 — 판정 워크가 돌기 전에 다시
 * 떨어져도 그 재부착을 놓치지 않는다. */
static atomic_t reattach_observed = ATOMIC_INIT(0);
static atomic_t hall_ready = ATOMIC_INIT(0);
static bool hall_work_initialized;
static bool hall_callback_registered;

static void handle_hall_state_change(int active)
{
    int prev = atomic_set(&last_hall_state, active);
    if (prev == active) return;

    if (active > 0) {
        /* 재부착 — 예약된 System OFF 를 취소한다.  이 취소가 없어서, 자석을 뗐다가
         * 곧바로 다시 붙이면 광고는 재개되는데 예약된 poweroff 는 그대로 실행됐다.
         * 자석이 붙어 있는데도 칩이 꺼졌다 sense latch 로 깨어나며 리셋되고, 앱
         * 입장에서는 세션이 이유 없이 끊긴 것으로 보인다. */
        (void)k_work_cancel_delayable(&poweroff_work);
        if (poweroff_step != POWEROFF_STEP_NONE) {
            LOG_INF("Hall: reattached -> power off aborted (step %d)", (int)poweroff_step);
            poweroff_step = POWEROFF_STEP_NONE;
        }
        LOG_INF("Hall: attached -> start advertising");
        /* 전원 축 · P2 DETACHING → P1 ACTIVE (또는 P1 유지). */
        binu_ob_fsm_set_power(BINU_OB_P_ACTIVE);
        binu_ob_ble_start_advertising();
    } else {
        LOG_INF("Hall: detached -> power off sequence");
        /* 전원 축 · P1 ACTIVE → P2 DETACHING. 아직 취소 가능한 구간이다. */
        binu_ob_fsm_set_power(BINU_OB_P_DETACHING);
        poweroff_step = POWEROFF_STEP_NOTIFY;
        k_work_reschedule(&poweroff_work, K_NO_WAIT);
    }
}

/* 자석 상태 판정 — 확정 상태(last_hall_state)는 **여기서만** 바뀐다.
 *
 * 예전에는 폴링 스레드가 핀을 읽자마자 handle_hall_state_change() 를 직접 불러, IRQ
 * 경로의 디바운스를 건너뛰었다.  기준선 근처 자기장에서 한 샘플만 튀어도 곧바로 분리
 * 절차가 시작된 이유다.  지금은 두 경로 모두 이 워크를 예약만 한다.
 *
 *   붙음   → 즉시 인정한다 (진행 중인 분리 후보도 취소).
 *   떨어짐 → HALL_SAMPLE_MS 마다 다시 읽어 HALL_DETACH_CONFIRM_MS 동안 계속 떨어져
 *            있을 때만 인정한다.  그 사이 한 번이라도 붙음이면 후보를 버린다. */
static void hall_event_work_handler(struct k_work *work)
{
    ARG_UNUSED(work);

    /* 전원 차단 단계가 그 사이 재부착을 봤다 — 지금 핀이 어떻든 먼저 반영한다.  그 뒤
     * 아래에서 현재 핀을 평소처럼 판정한다(다시 떨어졌으면 새 분리 후보가 된다). */
    if (atomic_set(&reattach_observed, 0) != 0 && atomic_get(&last_hall_state) == 0) {
        detach_pending = false;
        handle_hall_state_change(1);
    }

    int active = gpio_pin_get_dt(&hall);
    if (active < 0) {
        /* 읽기 실패는 "떨어짐" 샘플로 본다 (fail-closed).  자석이 붙어 있다는 것을
         * 확인할 수 없으면 키를 내주는 상태를 유지하면 안 된다.  한 번의 실패로 바로
         * 끄지는 않고, 진짜 분리와 똑같이 확인 시간 동안 이어질 때만 분리로 확정한다. */
        LOG_WRN("Hall: pin read failed (%d) · treated as detached sample", active);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_READ, 0U, (uint32_t)active, 0U);
        active = 0;
    }

    if (active > 0) {
        if (detach_pending) {
            detach_pending = false;
            LOG_INF("Hall: detach candidate cancelled after %d ms (magnet still there)",
                    (int)(k_uptime_get() - detach_since_ms));
            /* 자주 쌓이면 납땜 불량이나 자석 위치 불량을 의심할 근거다. */
            (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_FLAP, 0U, 0U, 0U);
        }
        handle_hall_state_change(1);
        return;
    }

    /* 떨어짐으로 읽혔다.  이미 분리로 확정됐으면(전원 차단 진행 중) 할 일이 없다. */
    if (atomic_get(&last_hall_state) != 1) {
        detach_pending = false;
        return;
    }

    int64_t now = k_uptime_get();
    if (detach_pending && now - detach_last_sample_ms > HALL_SAMPLE_GAP_MAX_MS) {
        /* 샘플 사이가 너무 벌어졌다 — 그동안 붙어 있었을 수도 있다. 다시 센다. */
        LOG_INF("Hall: detach confirm restarted (sample gap %d ms)",
                (int)(now - detach_last_sample_ms));
        detach_pending = false;
    }
    if (!detach_pending) {
        detach_pending = true;
        detach_since_ms = now;
        LOG_INF("Hall: detach candidate · confirming for %d ms", HALL_DETACH_CONFIRM_MS);
    }
    detach_last_sample_ms = now;
    if (now - detach_since_ms >= HALL_DETACH_CONFIRM_MS) {
        detach_pending = false;
        handle_hall_state_change(0);
        return;
    }
    (void)k_work_reschedule_for_queue(&hall_wq, &hall_event_work, K_MSEC(HALL_SAMPLE_MS));
}

static void hall_poll_thread(void *p1, void *p2, void *p3)
{
    ARG_UNUSED(p1);
    ARG_UNUSED(p2);
    ARG_UNUSED(p3);
    while (1) {
        int active = gpio_pin_get_dt(&hall);
        /* 읽기 실패는 판정 워크와 같게 "떨어짐" 으로 본다 (fail-closed). */
        if (active < 0) active = 0;
        /* 상태를 여기서 바꾸지 않는다 — 확정 상태와 다르게 읽혔으면 판정 워크를
         * 예약만 한다.  k_work_schedule 은 이미 예약돼 있으면 아무것도 하지 않으므로,
         * 진행 중인 분리 확인(50ms 샘플)이나 IRQ 디바운스를 밀어내지 않는다. */
        if (active != (int)atomic_get(&last_hall_state)) {
            (void)k_work_schedule_for_queue(&hall_wq, &hall_event_work, K_NO_WAIT);
        }
        k_msleep(100);
    }
}

/* 자석 분리 임박 신호 · SessionAEAD 봉인 · Char 6 notify · disconnect 전 발사.
 *
 * BLE supervision timeout(6s) + 앱 debounce · 안 기다리고 · 폰이 · 즉시 · 감지 ·
 * K_author 즉시 revocation broadcast · 트리거. 세션 · 아직 · 없으면 · 알릴 방 ·
 * 없음 · skip (평문 fallback 없음 · KEK 채널 · fail-closed 규율 준수).
 *
 * Wire · [ver=0x01][op=0x61=DETACH_IMMINENT] · 2B plain → SessionAEAD wrap ·
 *        [enc(2B) || tag(16B) || nonce(12B)] · 총 · 30B · Char 6 notify.
 * 앱 · Char 6 notify handler · len==5 · 평문 liveness · len>5 · unwrap 시도 · op==0x61 → revocation trigger. */
static void notify_detach_imminent(void)
{
    if (!binu_ob_session_is_active()) {
        LOG_INF("Hall: detach signal skipped (no session)");
        return;
    }

    /* Plain · [ver][op] · 2B. app 은 unwrap 후 op 로 · DETACH_IMMINENT 인식. */
    const uint8_t plain[2] = { BINU_OB_PROTO_VERSION, (uint8_t)BINU_OB_OP_DETACH_IMMINENT };
    /* AEAD overhead: tag(16) + nonce(12) 여유 · 32B · 넉넉. */
    uint8_t wire[32];
    size_t wire_len = 0U;

    int err = binu_ob_session_encrypt(plain, sizeof(plain), NULL, 0,
                                       wire, sizeof(wire), &wire_len);
    if (err != 0) {
        LOG_WRN("Hall: detach signal encrypt failed (err %d)", err);
        return;
    }

    /* Char 6 notify · liveness 채널 재사용 · 앱 · len 으로 · 구분. */
    err = binu_ob_notify_liveness(wire, wire_len);
    if (err != 0) {
        LOG_WRN("Hall: detach signal notify failed (err %d)", err);
        return;
    }

    LOG_INF("Hall: detach signal sent (SessionAEAD wrapped, %zuB)", wire_len);
}

/* 자석 분리 → 분리 임박 신호 → BLE disconnect → GPIO sense latch → System OFF.
 * 자석 재부착 시 hall pin 이 부착 레벨로 → HALL_SENSE_LEVEL trigger → wake → chip reset → boot.
 *
 * 한 번에 다 하지 않고 단계마다 워크를 다시 예약한다.  예전에는 이 핸들러가
 * k_msleep(150) + k_msleep(200) 으로 시스템 워크큐를 350ms 붙잡았는데, BLE notify
 * 도 같은 워크큐를 쓰기 때문에 자석을 뗄 때마다 진행 중이던 통신이 함께 멈췄다.
 *
 * 그리고 매 단계 진입 시 자석 상태를 다시 본다.  중간에 다시 붙었으면 전원을
 * 끄지 않고 되돌린다. */
static void poweroff_work_handler(struct k_work *work)
{
    ARG_UNUSED(work);

    if (gpio_pin_get_dt(&hall) > 0) {
        /* 재부착 — 차단을 멈추고, 그 관찰을 판정 워크에 **넘긴다**.
         *
         * 예전에는 단계만 지우고 돌아갔다.  확정 상태(last_hall_state)는 0, 전원 축은 P2
         * 그대로라, 판정 워크가 그 짧은 재부착을 보기 전에 다시 떨어지면 "이미 분리됨"
         * 으로 보고 아무것도 하지 않았다 — 게이트는 닫힌 채 System OFF 로도 가지 않는
         * 상태에 갇혔다 (2026-10-16 Codex 리뷰).  상태는 판정 워크(전용 워크큐)만 바꾸므로
         * 여기서 직접 바꾸지 않고 reattach_observed 로 넘긴다.
         *
         * 광고: 판정 워크가 handle_hall_state_change(1) 로 광고 시작을 부르지만, 광고 정지는
         * 마지막 단계(System OFF 직전)에서만 하므로 여기까지 온 경우는 아직 광고 중이다
         * (-EALREADY).  stop/start 가 짧은 간격으로 번갈아 불리는 일은 생기지 않는다. */
        LOG_INF("Hall: reattached mid-sequence -> abort (step %d)", (int)poweroff_step);
        poweroff_step = POWEROFF_STEP_NONE;
        (void)atomic_set(&reattach_observed, 1);
        (void)k_work_schedule_for_queue(&hall_wq, &hall_event_work, K_NO_WAIT);
        return;
    }

    switch (poweroff_step) {
    case POWEROFF_STEP_NOTIFY:
        LOG_INF("Hall: detached -> DETACH_IMMINENT");
        /* disconnect 보다 먼저 — 링크가 살아있는 동안만 보낼 수 있다. */
        notify_detach_imminent();
        /* bt_gatt_notify 는 큐잉만 한다.  바로 disconnect 하면 전송 전에 버려지므로
         * connection interval(~30~50ms) 이 몇 번 지나갈 시간을 준다. */
        poweroff_step = POWEROFF_STEP_DISCONNECT;
        k_work_reschedule(&poweroff_work, K_MSEC(150));
        return;

    case POWEROFF_STEP_DISCONNECT:
        binu_ob_ble_disconnect_active();
        /* 광고 정지는 여기서 하지 않는다.  자석을 뗐다 곧바로 붙이는 흔한 조작에서
         * stop 직후 start 가 불리면 컨트롤러가 짧은 간격의 광고 재설정을 연달아
         * 받게 되고, 실제로 그 구간에서 MPSL 이 어서트하는 로그를 확인했다.
         * 어차피 System OFF 직전에 멈추면 되므로 마지막 단계로 미룬다. */
        poweroff_step = POWEROFF_STEP_OFF;
        k_work_reschedule(&poweroff_work, K_MSEC(200));
        return;

    case POWEROFF_STEP_OFF:
        LOG_INF("Hall: System OFF (wake on magnet)");
        /* 전원 축 · P2 DETACHING → P0 OFF. 이 아래로는 돌아오지 않는다. */
        binu_ob_fsm_set_power(BINU_OB_P_OFF);
        binu_ob_ble_stop_advertising();
        /* 링크와 광고가 모두 멈췄다 — System OFF 는 RAM 을 잃으므로 여기서 플래시에 옮긴다. */
        binu_ob_fault_log_flush();
        /* Zephyr GPIO IRQ 명시적 비활성화 — sense latch 설정과의 충돌 회피. */
        gpio_pin_interrupt_configure_dt(&hall, GPIO_INT_DISABLE);
        /* 로그는 DEFERRED 라 큐에만 쌓인다 — 비우지 않고 끄면 마지막 줄들이 RTT 에 안 나간다. */
        LOG_PANIC();
        /* 자석 재부착 시 wake-up.  핀 번호·풀·감지 레벨 모두 overlay 에서 유도. */
        nrf_gpio_cfg_sense_input(HALL_ABS_PIN,
                                 HALL_SENSE_PULL,
                                 HALL_SENSE_LEVEL);
        sys_poweroff();
        /* never returns — chip 는 ~0.4 µA System OFF 진입 */
        return;

    case POWEROFF_STEP_NONE:
    default:
        /* 취소된 뒤 이미 큐에 있던 실행분 — 무시한다. */
        return;
    }
}

static void hall_irq_handler(const struct device *dev,
                              struct gpio_callback *cb, uint32_t pins)
{
    ARG_UNUSED(dev);
    ARG_UNUSED(cb);
    ARG_UNUSED(pins);

    /* Failed initialization may leave an IRQ configured. Ignore it until ready. */
    if (!atomic_get(&hall_ready)) return;

    /* ISR 컨텍스트다.  여기서 BLE API 를 직접 부르면 안 된다 — 워크큐로 넘긴다.
     *
     * reschedule 이 아니라 schedule 이다.  예전처럼 edge 마다 다시 미루면, 기준선
     * 근처에서 출력이 50ms 마다 뒤집히는 동안 판정이 영영 실행되지 않는다.  이미
     * 예약돼 있으면(분리 확인 중 포함) 그대로 두고, 판정 워크가 직접 다시 읽는다. */
    (void)k_work_schedule_for_queue(&hall_wq, &hall_event_work, K_MSEC(HALL_DEBOUNCE_MS));
}

/* 부팅 직후 첫 읽기가 "없음" 이었을 때 — 바로 끄지 않고 분리 확인과 같은 시간 동안 다시 본다.
 *
 * 자석으로 깨어났다는 건 센서가 방금 "있음" 을 냈다는 뜻이다.  그런데 자기장이 센서 기준선
 * 근처면 부팅을 마치고 처음 읽는 순간 "없음" 샘플에 걸릴 수 있다.  예전에는 그 한 번으로 곧바로
 * System OFF 로 돌아가, 붙여 둔 모듈이 깼다 꺼지기를 되풀이했다 — 앱에서는 인식이 안 되거나
 * 늦는 것으로 보였다.  운용 중과 같은 규칙(떨어짐은 이어져야 인정)을 부팅에도 적용한다.
 *
 * 이 동안 광고는 시작하지 않고 전원 축도 P0 OFF 그대로다 — "있음" 을 실제로 읽은 뒤에야 붙음으로
 * 인정한다(fail-closed).  읽기 실패는 "없음" 샘플로 센다.  깨어나는 횟수는 바뀌지 않는다(깨우는
 * 건 센서다).  헛깨어남 한 번당 최대 이만큼 더 깨어 있을 뿐이다.
 *
 * 반환: 확인 중 "있음" 을 읽었으면 true, 끝까지 "없음" 이면 false. */
static bool hall_seen_during_boot_recheck(void)
{
    for (int waited = HALL_SAMPLE_MS; waited <= HALL_DETACH_CONFIRM_MS; waited += HALL_SAMPLE_MS) {
        k_msleep(HALL_SAMPLE_MS);
        if (gpio_pin_get_dt(&hall) > 0) {
            LOG_INF("Hall: magnet seen %d ms after first boot read", waited);
            return true;
        }
    }
    return false;
}

bool binu_ob_hall_sensor_init(void)
{
    if (atomic_get(&hall_ready)) return true;
    binu_ob_fsm_set_power(BINU_OB_P_OFF);

    if (!gpio_is_ready_dt(&hall)) {
        LOG_ERR("Hall GPIO not ready");
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_INIT, BINU_OB_FAULT_HALL_STEP_GPIO, 0U, 0U);
        return false;
    }

    if (!hall_work_initialized) {
        k_work_init_delayable(&poweroff_work, poweroff_work_handler);
        k_work_init_delayable(&hall_event_work, hall_event_work_handler);
        hall_work_initialized = true;
    }
    if (!hall_wq_started) {
        /* IRQ 를 켜기 전에 판정 워크큐부터 세운다 — ISR 이 이 큐에 예약한다. */
        k_work_queue_start(&hall_wq, hall_wq_stack, K_THREAD_STACK_SIZEOF(hall_wq_stack),
                           HALL_WQ_PRIORITY, NULL);
        hall_wq_started = true;
    }

    /* 풀 설정과 active 레벨은 devicetree 가 결정한다 (gpio_pin_configure_dt 가 dt_flags 를
     * 함께 적용).  여기서 풀을 강제하면 BT840F PCB 처럼 TMAG5231A2D(push-pull) 가 핀을 항상
     * 직접 구동하는 보드에서, 센서 출력과 반대 레벨인 동안 3V→13kΩ 로 ~230µA 가 상시
     * 누설된다 — 풀업이면 자석이 없는(LOW) System OFF 내내 CR2032 를 갉아먹는다.  센서
     * 미배선 DK 는 overlay 쪽에 GPIO_PULL_UP 이 남아 있어 종전대로 HIGH(=자석 없음)로 확정된다. */
    int err = gpio_pin_configure_dt(&hall, GPIO_INPUT);
    if (err) {
        LOG_ERR("Hall input configure failed (%d)", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_INIT, BINU_OB_FAULT_HALL_STEP_CONFIGURE,
                                    (uint32_t)err, 0U);
        return false;
    }
    if (!hall_callback_registered) {
        gpio_init_callback(&hall_cb, hall_irq_handler, BIT(hall.pin));
        err = gpio_add_callback(hall.port, &hall_cb);
        if (err) {
            LOG_ERR("Hall callback registration failed (%d)", err);
            (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_INIT, BINU_OB_FAULT_HALL_STEP_CALLBACK,
                                        (uint32_t)err, 0U);
            return false;
        }
        hall_callback_registered = true;
    }
    /* 인터럽트 설정 실패를 삼키면 자석 분리를 영영 못 잡는다 — 명시적으로 확인. */
    err = gpio_pin_interrupt_configure_dt(&hall, GPIO_INT_EDGE_BOTH);
    if (err) {
        LOG_ERR("Hall interrupt configure failed (%d)", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_INIT, BINU_OB_FAULT_HALL_STEP_IRQ,
                                    (uint32_t)err, 0U);
        return false;
    }

    /* 부팅 시 현재 자석 상태 즉시 반영.  logical 1 = active = 자석 부착 — 물리 레벨은
     * devicetree active 플래그가 정한다 (PCB TMAG5231A2D=HIGH, DK=LOW).
     * 진단: 실제 배선은 BT840F PCB=P0.13, DK=P0.3. */
    int initial = gpio_pin_get_dt(&hall);
    if (initial < 0) {
        LOG_ERR("Hall initial state read failed (%d)", initial);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_HALL_INIT, BINU_OB_FAULT_HALL_STEP_READ,
                                    (uint32_t)initial, 0U);
        return false;
    }
    LOG_INF("Hall diag: pin=%u logical=%d (1=attached)",
            (unsigned int)HALL_ABS_PIN, initial);
    if (initial == 0) {
        LOG_INF("Hall: no magnet at first boot read · rechecking for %d ms",
                HALL_DETACH_CONFIRM_MS);
        if (hall_seen_during_boot_recheck()) {
            initial = 1;
        }
    }
    if (initial > 0) {
        /* 여기서 광고를 시작하지 않는다.  이 init 은 main() 3단계로 bt_enable() 보다
         * 앞서 돌기 때문에, 호출해도 스택이 없어 bt_le_adv_start 가 -EAGAIN(-11) 을
         * 돌려주고 `BLE · start_advertising · err=-11` 한 줄만 남겼다.  광고는 뒤이어
         * bt_enable() 의 콜백 bt_ready() 가 같은 파라미터로 실제로 시작한다(main.c).
         * 즉 이 호출은 처음부터 무효였고, 지우면 경고만 사라진다.
         * 자석이 붙은 채 부팅했다는 상태만 남겨 두면 된다. */
        LOG_INF("Hall: boot with magnet -> advertising starts at bt_ready");
        atomic_set(&last_hall_state, 1);
        binu_ob_fsm_set_power(BINU_OB_P_ACTIVE);
        atomic_set(&hall_ready, 1);

        /* 자석 부착 상태에서만 IRQ + polling thread 활성.  자석 떼면 poweroff_work
         * 가 System OFF 진입.  재부착 시 wake → reset → 이 init 다시 호출. */
        k_thread_create(&hall_poll_thread_data, hall_poll_stack,
                        K_THREAD_STACK_SIZEOF(hall_poll_stack),
                        hall_poll_thread, NULL, NULL, NULL,
                        7, 0, K_NO_WAIT);
    } else {
        /* 확인 시간 내내 자석 없음 → System OFF.  자석 부착 시 wake. */
        LOG_INF("Hall: boot without magnet -> System OFF (wake on magnet)");
        /* 센서가 깨웠는데 자석이 없다 = 출력이 튄 것.  같은 내용이 이어지면 플래시를 또 쓰지
         * 않는다 — 기준선 근처 센서는 수없이 깨울 수 있고, 있었다는 사실이면 충분하다. */
        if (binu_ob_fault_log_woke_from_off() &&
            binu_ob_fault_log_add(BINU_OB_FAULT_HALL_SPURIOUS_WAKE, 0U, 0U, 0U)) {
            binu_ob_fault_log_flush();
        }
        err = gpio_pin_interrupt_configure_dt(&hall, GPIO_INT_DISABLE);
        if (err) {
            LOG_ERR("Hall interrupt disable failed (%d)", err);
            return false;
        }
        /* 되돌릴 수 없는 지점 — 여기서 로그를 비운다(위 실패 경로는 재시도하므로 그 전에는
         * 하지 않는다).  DEFERRED 로그를 비우지 않고 끄면 "깼다가 바로 꺼짐" 진단 줄이 사라진다. */
        LOG_PANIC();
        nrf_gpio_cfg_sense_input(HALL_ABS_PIN,
                                 HALL_SENSE_PULL,
                                 HALL_SENSE_LEVEL);
        sys_poweroff();
        /* never returns */
    }

    return true;
}

void binu_ob_hall_sensor_init_with_retry(void)
{
    int delay_ms = 1000;
    while (!binu_ob_hall_sensor_init()) {
        LOG_WRN("Hall init failed · BLE blocked · retry in %d ms", delay_ms);
        k_msleep(delay_ms);
        delay_ms = delay_ms < 2500 ? delay_ms * 2 : 5000;
    }
}

/* 복구용 별도 콜백 — 정상 동작용 hall_cb 와 분리해 둔다. */
static struct gpio_callback fatal_reboot_cb;

/* 자석 상태가 바뀌면(떼거나 재부착) 콜드 리부트 → main() 의 init 재시도. */
static void fatal_reboot_handler(const struct device *dev,
                                 struct gpio_callback *cb, uint32_t pins)
{
    ARG_UNUSED(dev);
    ARG_UNUSED(cb);
    ARG_UNUSED(pins);
    sys_reboot(SYS_REBOOT_COLD);
}

void binu_ob_hall_sensor_halt_until_reattach(void)
{
    /* hall GPIO 가 살아있으면 edge 인터럽트를 걸어 자석 변화 시 리부트한다.
     * 부팅 직후엔 자석이 붙어(핀이 부착 레벨) 있으므로 SENSE+System OFF 는 즉시 재웨이크
     * (부트루프)를 유발한다.  edge 인터럽트는 '변화'에만 반응하므로 안전하다. */
    if (gpio_is_ready_dt(&hall)) {
        gpio_pin_configure_dt(&hall, GPIO_INPUT);
        gpio_init_callback(&fatal_reboot_cb, fatal_reboot_handler, BIT(hall.pin));
        gpio_add_callback(hall.port, &fatal_reboot_cb);
        gpio_pin_interrupt_configure_dt(&hall, GPIO_INT_EDGE_BOTH);
        LOG_INF("Fatal init error: halting; reboot on magnet change");
    } else {
        LOG_ERR("Fatal init error: hall GPIO unavailable; halting");
    }

    /* busy-loop 대신 저전력 슬립.  위 인터럽트가 sys_reboot 로 빠져나가게 한다. */
    for (;;) {
        k_sleep(K_FOREVER);
    }
}
