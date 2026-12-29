/* Production Hall initialization with fault-injected GPIO and simulated scheduling. */
#include "host.h"
#include <setjmp.h>
#include <stdio.h>
#include "module_fsm.h"
#include "opcodes.h"

#define ATOMIC_INIT(v) (v)
static int atomic_get(const atomic_t *v) { return *v; }
static int atomic_set(atomic_t *v, int next) { int old = *v; *v = next; return old; }
#define BIT(n) (1u << (n))
#define GPIO_INPUT 1
#define GPIO_ACTIVE_LOW 1
#define GPIO_PULL_UP 2
#define GPIO_INT_EDGE_BOTH 3
#define GPIO_INT_DISABLE 4
#define GPIO_DT_SPEC_GET(...) { &host_device, 13 }
#define DT_PROP(...) 0
#define DT_GPIO_PIN(...) 13
/* PCB 와 같은 플래그: active-high(TMAG5231A2D) · 풀 없음 → wake 레벨은 SENSE_HIGH. */
#define DT_GPIO_FLAGS(...) 0
#define NRF_GPIO_PIN_MAP(port, pin) ((port) * 32 + (pin))
#define NRF_GPIO_PIN_PULLUP 1
#define NRF_GPIO_PIN_NOPULL 0
#define NRF_GPIO_PIN_SENSE_LOW 0
#define NRF_GPIO_PIN_SENSE_HIGH 1
#define SYS_REBOOT_COLD 0
#define K_NO_WAIT 0
#define K_MSEC(ms) (ms)
#define K_THREAD_STACK_DEFINE(name, size) uint8_t name[size]
#define K_THREAD_STACK_SIZEOF(name) sizeof(name)
struct gpio_dt_spec { const struct device *port; unsigned int pin; };
struct gpio_callback {
    void (*handler)(const struct device *, struct gpio_callback *, uint32_t);
};
/* Zephyr 의 예약 의미를 흉내 낸다 — schedule 은 이미 예약돼 있으면 그대로 두고,
 * reschedule 은 지연을 새로 건다.  테스트가 run_work() 로 실행하면 예약이 풀린다. */
struct k_work_delayable { struct k_work work; bool pending; int delay; };
struct k_thread { int unused; };
struct k_work_q { int started; };

static bool gpio_ready;
static int input_error, callback_error, interrupt_error, disable_error, pin_value;
static unsigned int callbacks_added, works_initialized, threads_created, scheduled, advertising;
static unsigned int sleeps, recover_after, stop_after, wake_configured;
static int delays[16];
/* 부팅 재확인 중 핀 값 — n 번째 k_msleep 뒤에 pin_script[n-1] 을 읽게 한다. */
static int pin_script[16];
static unsigned int pin_script_len;
static jmp_buf stop;

static bool gpio_is_ready_dt(const struct gpio_dt_spec *spec)
{ (void)spec; return gpio_ready; }
static int gpio_pin_configure_dt(const struct gpio_dt_spec *spec, int flags)
{ (void)spec; assert(flags == GPIO_INPUT); return input_error; }
static void gpio_init_callback(struct gpio_callback *cb,
    void (*handler)(const struct device *, struct gpio_callback *, uint32_t), uint32_t pins)
{ assert(pins == BIT(13)); cb->handler = handler; }
static int gpio_add_callback(const struct device *dev, struct gpio_callback *cb)
{
    (void)dev;
    assert(cb->handler);
    if (callback_error) return callback_error;
    callbacks_added++;
    return 0;
}
static int gpio_pin_interrupt_configure_dt(const struct gpio_dt_spec *spec, int flags)
{ (void)spec; return flags == GPIO_INT_DISABLE ? disable_error : interrupt_error; }
static int gpio_pin_get_dt(const struct gpio_dt_spec *spec)
{ (void)spec; return pin_value; }
static void k_work_init_delayable(struct k_work_delayable *work,
                                void (*handler)(struct k_work *))
{ work->work.handler = handler; works_initialized++; }
static int k_work_reschedule(struct k_work_delayable *work, int delay)
{
    assert(work->work.handler);
    work->pending = true;
    work->delay = delay;
    scheduled++;
    return 1;
}
static int k_work_schedule(struct k_work_delayable *work, int delay)
{
    assert(work->work.handler);
    if (work->pending) return 0;
    work->pending = true;
    work->delay = delay;
    scheduled++;
    return 1;
}
/* 예약된 워크를 실행한다 (워크큐가 꺼내 돌리는 순간). */
/* 판정 워크 전용 큐 — 큐 구분 없이 같은 예약 모델을 쓴다. */
static void k_work_queue_start(struct k_work_q *queue, uint8_t *stack, size_t size,
                               int prio, const void *cfg)
{
    assert(stack && size > 0);
    (void)prio; (void)cfg;
    queue->started++;
}
static int k_work_schedule_for_queue(struct k_work_q *queue, struct k_work_delayable *work,
                                     int delay)
{
    assert(queue->started == 1);
    return k_work_schedule(work, delay);
}
static int k_work_reschedule_for_queue(struct k_work_q *queue, struct k_work_delayable *work,
                                       int delay)
{
    assert(queue->started == 1);
    return k_work_reschedule(work, delay);
}
static void run_work(struct k_work_delayable *work)
{
    assert(work->pending);
    work->pending = false;
    work->work.handler(&work->work);
}
/* 분리 확인 시간을 재현하려고 시계를 테스트가 직접 움직인다. */
static int64_t fake_uptime_ms;
static int64_t k_uptime_get(void) { return fake_uptime_ms; }
static int k_work_cancel_delayable(struct k_work_delayable *work)
{ work->pending = false; return 0; }
static struct k_thread *k_thread_create(struct k_thread *thread, uint8_t *stack,
    size_t size, void (*entry)(void *, void *, void *), void *a, void *b, void *c,
    int priority, unsigned int options, int delay)
{
    assert(stack && size == 1024 && entry);
    (void)a; (void)b; (void)c; (void)priority; (void)options; (void)delay;
    threads_created++;
    return thread;
}
static void k_msleep(int delay)
{
    assert(binu_ob_fsm_power() == BINU_OB_P_OFF);
    assert(!binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
    assert(!advertising && !threads_created);
    assert(sleeps < ARRAY_SIZE(delays));
    delays[sleeps++] = delay;
    if (sleeps <= pin_script_len) pin_value = pin_script[sleeps - 1];
    if (stop_after && sleeps == stop_after) longjmp(stop, 1);
    if (recover_after && sleeps == recover_after) gpio_ready = true;
}
static void k_sleep(int timeout) { (void)timeout; assert(false); }
static void nrf_gpio_cfg_sense_input(unsigned int pin, int pull, int sense)
{ assert(pin == 13 && pull == NRF_GPIO_PIN_NOPULL && sense == NRF_GPIO_PIN_SENSE_HIGH); wake_configured++; }
static void sys_poweroff(void) { longjmp(stop, 2); }
static void sys_reboot(int type) { (void)type; assert(false); }
bool binu_ob_binding_is_bound(void) { return true; }
void binu_ob_ble_start_advertising(void) { advertising++; }
void binu_ob_ble_stop_advertising(void) { advertising = 0; }
void binu_ob_ble_disconnect_active(void) {}
int binu_ob_notify_liveness(const uint8_t *payload, size_t len)
{ (void)payload; (void)len; return 0; }

#include "../../src/session_aead.c"
#include "../../src/module_fsm.c"
#include "../../src/hall_sensor.c"

static void reset_fixture(void)
{
    gpio_ready = true;
    input_error = callback_error = interrupt_error = disable_error = 0;
    pin_value = 1;
    callbacks_added = works_initialized = threads_created = scheduled = advertising = 0;
    sleeps = recover_after = stop_after = wake_configured = 0;
    memset(delays, 0, sizeof(delays));
    memset(pin_script, 0, sizeof(pin_script));
    pin_script_len = 0;
    hall_ready = 0;
    hall_work_initialized = hall_callback_registered = false;
    last_hall_state = -1;
    detach_pending = false;
    detach_since_ms = 0;
    detach_last_sample_ms = 0;
    fake_uptime_ms = 0;
    hall_event_work.pending = poweroff_work.pending = false;
    reattach_observed = 0;
    poweroff_step = POWEROFF_STEP_NONE;
    binu_ob_fsm_init();
    /* Verify the power gate independently of authentication. */
    binu_ob_fsm_on_auth_verified(BINU_OB_S_READY_OWNER);
}

static void assert_blocked(void)
{
    assert(!hall_ready && binu_ob_fsm_power() == BINU_OB_P_OFF);
    assert(!binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
    assert(!binu_ob_gate_allows(BINU_OB_OP_GET_K_SEAL, NULL));
    hall_irq_handler(&host_device, &hall_cb, BIT(13));
    assert(!scheduled && !threads_created && !advertising);
}

/* 분리 확인 중인 판정 워크를 50ms 간격으로 돌린다 (워크큐가 제때 도는 경우). */
static void sample_for(int ms)
{
    for (int t = 0; t < ms; t += HALL_SAMPLE_MS) {
        fake_uptime_ms += HALL_SAMPLE_MS;
        if (hall_event_work.pending) run_work(&hall_event_work);
    }
}

static void test_initialization_failures(void)
{
    for (unsigned int fault = 0; fault < 6; fault++) {
        reset_fixture();
        switch (fault) {
        case 0: gpio_ready = false; break;
        case 1: input_error = -EIO; break;
        case 2: callback_error = -EIO; break;
        case 3: interrupt_error = -EIO; break;
        case 4: pin_value = -EIO; break;
        case 5: pin_value = 0; disable_error = -EIO; break;
        }
        assert(!binu_ob_hall_sensor_init());
        assert_blocked();
        assert(!binu_ob_hall_sensor_init());
        assert_blocked();
        gpio_ready = true;
        input_error = callback_error = interrupt_error = disable_error = 0;
        pin_value = 1;
        assert(binu_ob_hall_sensor_init());
        assert(binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
        assert(binu_ob_hall_sensor_init());
        assert(callbacks_added == 1 && works_initialized == 2 && threads_created == 1);
        assert(!advertising);
        /* Successful recovery still arms normal detach processing. A detach is
         * confirmed only after the field stays away for HALL_DETACH_CONFIRM_MS. */
        pin_value = 0;
        hall_irq_handler(&host_device, &hall_cb, BIT(13));
        assert(scheduled == 1);
        run_work(&hall_event_work);
        assert(detach_pending && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
        sample_for(HALL_DETACH_CONFIRM_MS);
        assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING);
        assert(!binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
    }
}

/* 기준선 근처 자기장에서 센서 출력이 한 샘플만 튀는 경우 — 분리로 확정하지 않는다.
 * 예전에는 이 한 번으로 DETACH_IMMINENT 가 나가고 게이트가 인증을 거부했다. */
static void test_detach_glitch_is_ignored(void)
{
    reset_fixture();
    assert(binu_ob_hall_sensor_init());

    pin_value = 0;
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    run_work(&hall_event_work);
    assert(detach_pending && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
    assert(binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));

    pin_value = 1;
    sample_for(HALL_SAMPLE_MS);
    assert(!detach_pending && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
    assert(binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));

    /* 이후의 진짜 분리는 확인 시간을 처음부터 다시 센다. */
    fake_uptime_ms += 1000;
    pin_value = 0;
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    run_work(&hall_event_work);
    sample_for(HALL_DETACH_CONFIRM_MS - HALL_SAMPLE_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
    sample_for(HALL_SAMPLE_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING);
}

/* 읽기 실패가 이어지면 분리로 확정한다 (fail-closed).  한 번의 실패로 끄지는 않는다. */
static void test_read_error_fails_closed(void)
{
    reset_fixture();
    assert(binu_ob_hall_sensor_init());

    pin_value = -EIO;
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    run_work(&hall_event_work);
    assert(detach_pending && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);

    sample_for(HALL_DETACH_CONFIRM_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING);
    assert(!binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
}

/* 워크큐가 늦어 샘플 사이가 벌어지면 그 구간을 "계속 떨어짐" 으로 세지 않는다. */
static void test_sample_gap_restarts_confirmation(void)
{
    reset_fixture();
    assert(binu_ob_hall_sensor_init());

    pin_value = 0;
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    run_work(&hall_event_work);
    assert(detach_pending);

    /* 다음 샘플이 400ms 뒤에야 돈다 — 확정하지 않고 다시 센다. */
    fake_uptime_ms += 400;
    run_work(&hall_event_work);
    assert(detach_pending && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);

    sample_for(HALL_DETACH_CONFIRM_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING);
}

/* 기준선 근처에서 edge 가 계속 와도 판정이 밀리지 않는다 (ISR 은 schedule). */
static void test_irq_flicker_does_not_postpone(void)
{
    reset_fixture();
    assert(binu_ob_hall_sensor_init());

    pin_value = 0;
    hall_irq_handler(&host_device, &hall_cb, BIT(13));
    assert(hall_event_work.pending && hall_event_work.delay == HALL_DEBOUNCE_MS);
    unsigned int before = scheduled;
    for (int i = 0; i < 5; i++) {
        hall_irq_handler(&host_device, &hall_cb, BIT(13));
    }
    /* 이미 예약된 판정을 다시 미루지 않는다. */
    assert(scheduled == before && hall_event_work.delay == HALL_DEBOUNCE_MS);

    /* 폴링 스레드 경로도 같다 — 진행 중인 분리 확인(50ms 샘플)을 밀어내지 않는다. */
    run_work(&hall_event_work);
    assert(detach_pending && hall_event_work.delay == HALL_SAMPLE_MS);
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    assert(hall_event_work.delay == HALL_SAMPLE_MS);
}

/* 전원 차단 도중 잠깐 다시 붙으면 확정 상태까지 되돌린다 — DETACHING 에 갇히지 않는다. */
static void test_poweroff_abort_restores_state(void)
{
    reset_fixture();
    assert(binu_ob_hall_sensor_init());

    pin_value = 0;
    (void)k_work_schedule(&hall_event_work, K_NO_WAIT);
    run_work(&hall_event_work);
    sample_for(HALL_DETACH_CONFIRM_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING);
    assert(atomic_get(&last_hall_state) == 0 && poweroff_step == POWEROFF_STEP_NOTIFY);
    assert(poweroff_work.pending);

    /* 차단 단계가 도는 순간 자석이 다시 붙어 있다 — 차단을 멈추고 판정 워크에 넘긴다.
     * (상태는 판정 워크만 바꾼다.) */
    pin_value = 1;
    run_work(&poweroff_work);
    assert(poweroff_step == POWEROFF_STEP_NONE && !poweroff_work.pending);
    assert(reattach_observed == 1 && hall_event_work.pending);

    /* 판정 워크가 돌기 전에 다시 떨어졌다 — 그래도 그 재부착을 반영하고(ACTIVE 복귀),
     * 지금의 분리는 새 후보로 처리한다.  예전에는 여기서 DETACHING 에 갇혔다. */
    pin_value = 0;
    run_work(&hall_event_work);
    assert(reattach_observed == 0);
    assert(atomic_get(&last_hall_state) == 1 && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
    assert(detach_pending);
    sample_for(HALL_DETACH_CONFIRM_MS);
    assert(binu_ob_fsm_power() == BINU_OB_P_DETACHING && poweroff_step == POWEROFF_STEP_NOTIFY);
}

/* 자석으로 깨어난 직후 첫 읽기가 "없음" 이어도 바로 끄지 않는다 — 기준선 근처 자기장에서는
 * 부팅 직후 한 샘플이 "없음" 에 걸릴 수 있다.  재확인 중 "있음" 을 읽으면 정상 부팅한다.
 * 재확인 동안 게이트는 닫혀 있고 광고도 없다 (k_msleep 스텁이 샘플마다 확인한다). */
static void test_boot_recheck_finds_magnet(void)
{
    reset_fixture();
    pin_value = 0;
    pin_script[0] = 0;
    pin_script[1] = 1;
    pin_script_len = 2;
    /* 예전 구현이면 여기서 곧바로 System OFF(스텁 longjmp) 로 간다 — 정의된 실패로 받는다. */
    if (setjmp(stop) != 0) assert(!"powered off instead of rechecking at boot");
    assert(binu_ob_hall_sensor_init());
    assert(sleeps == 2 && delays[0] == HALL_SAMPLE_MS && delays[1] == HALL_SAMPLE_MS);
    assert(!wake_configured && hall_ready && threads_created == 1);
    assert(atomic_get(&last_hall_state) == 1 && binu_ob_fsm_power() == BINU_OB_P_ACTIVE);
    assert(binu_ob_gate_allows(BINU_OB_OP_GET_ROOM_AUTHOR, NULL));
}

/* 재확인 중 읽기 실패는 "없음" 으로 센다 — 끝까지 "있음" 을 못 읽으면 System OFF (fail-closed). */
static void test_boot_recheck_read_errors_power_off(void)
{
    reset_fixture();
    pin_value = 0;
    for (unsigned int i = 0; i < HALL_DETACH_CONFIRM_MS / HALL_SAMPLE_MS; i++) {
        pin_script[i] = -EIO;
    }
    pin_script_len = HALL_DETACH_CONFIRM_MS / HALL_SAMPLE_MS;
    int result = setjmp(stop);
    if (result == 0) {
        (void)binu_ob_hall_sensor_init();
        assert(false);
    }
    assert(result == 2 && wake_configured == 1);
    assert(sleeps == HALL_DETACH_CONFIRM_MS / HALL_SAMPLE_MS);
    assert_blocked();
}

int main(void)
{
    test_initialization_failures();
    test_boot_recheck_finds_magnet();
    test_boot_recheck_read_errors_power_off();
    test_detach_glitch_is_ignored();
    test_read_error_fails_closed();
    test_sample_gap_restarts_confirmation();
    test_irq_flicker_does_not_postpone();
    test_poweroff_abort_restores_state();
    reset_fixture();
    gpio_ready = false;
    recover_after = 3;
    binu_ob_hall_sensor_init_with_retry();
    assert(sleeps == 3 && delays[0] == 1000 && delays[1] == 2000 && delays[2] == 4000);
    assert(hall_ready && threads_created == 1);

    reset_fixture();
    gpio_ready = false;
    stop_after = 5;
    if (setjmp(stop) == 0) {
        binu_ob_hall_sensor_init_with_retry();
        assert(false);
    }
    assert(sleeps == 5 && delays[3] == 5000 && delays[4] == 5000);
    assert_blocked();

    reset_fixture();
    pin_value = 0;
    int result = setjmp(stop);
    if (result == 0) {
        binu_ob_hall_sensor_init_with_retry();
        assert(false);
    }
    /* 자석 없이 깨어났다 — 분리 확인과 같은 시간 동안 다시 본 뒤에야 System OFF 로 돌아간다. */
    assert(result == 2 && wake_configured == 1);
    assert(sleeps == HALL_DETACH_CONFIRM_MS / HALL_SAMPLE_MS);
    for (unsigned int i = 0; i < sleeps; i++) assert(delays[i] == HALL_SAMPLE_MS);
    assert_blocked();
    puts("PASS: Hall init faults block keys, retry with capped delays, recover once, recheck before boot power-off, and preserve detach handling");
    return 0;
}
