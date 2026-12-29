#include "led_indicator.h"

#include <zephyr/kernel.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/logging/log.h>

LOG_MODULE_REGISTER(binu_ob_led, LOG_LEVEL_INF);

/* nRF52840 DK 의 표준 LED alias.  보드 DTS 에 led0~led3 이 미리 정의되어 있어 별도
 * overlay 없이 사용 가능. */
#define LED_ADVERTISING_NODE DT_ALIAS(led0)
#define LED_CONNECTED_NODE   DT_ALIAS(led1)

#if !DT_NODE_HAS_STATUS(LED_ADVERTISING_NODE, okay) || !DT_NODE_HAS_STATUS(LED_CONNECTED_NODE, okay)
#error "led0/led1 alias not present in board DTS"
#endif

static const struct gpio_dt_spec adv_led  = GPIO_DT_SPEC_GET(LED_ADVERTISING_NODE, gpios);
static const struct gpio_dt_spec conn_led = GPIO_DT_SPEC_GET(LED_CONNECTED_NODE, gpios);

static struct k_work_delayable adv_blink_work;
static bool adv_state_on = false;
static bool advertising = false;
static bool connected = false;
static bool led_ready = false;

static void apply_led_state(void)
{
    if (!led_ready) return;
    /* 폰 connect 시 advertising 은 보통 자동 정지 → connection LED 만 켜고 advertising 깜빡임은 OFF.
     * Disconnect 시 다시 advertising 시작 → 깜빡임 재개. */
    if (connected) {
        gpio_pin_set_dt(&adv_led, 0);
        gpio_pin_set_dt(&conn_led, 1);
        return;
    }
    gpio_pin_set_dt(&conn_led, 0);
    gpio_pin_set_dt(&adv_led, advertising && adv_state_on ? 1 : 0);
}

static void adv_blink_handler(struct k_work *work)
{
    ARG_UNUSED(work);
    if (!advertising || connected) {
        adv_state_on = false;
        apply_led_state();
        return;
    }
    adv_state_on = !adv_state_on;
    apply_led_state();
    k_work_reschedule(&adv_blink_work, K_MSEC(250));
}

bool binu_ob_led_indicator_init(void)
{
    /* k_work 는 GPIO 실패 여부와 무관하게 초기화 — 이후 set_advertising 이 호출돼도
     * k_work_reschedule ASSERT 로 BLE 콜백 컨텍스트가 죽지 않도록. */
    k_work_init_delayable(&adv_blink_work, adv_blink_handler);
    advertising = false;
    connected = false;
    adv_state_on = false;
    led_ready = false;

    if (!gpio_is_ready_dt(&adv_led) || !gpio_is_ready_dt(&conn_led)) {
        LOG_ERR("LED GPIO not ready");
        return false;
    }
    if (gpio_pin_configure_dt(&adv_led, GPIO_OUTPUT_INACTIVE) != 0 ||
        gpio_pin_configure_dt(&conn_led, GPIO_OUTPUT_INACTIVE) != 0) {
        LOG_ERR("LED GPIO configure failed");
        return false;
    }
    led_ready = true;
    apply_led_state();
    LOG_INF("LED indicator ready (adv=LED1 / conn=LED2)");
    return true;
}

void binu_ob_led_indicator_set_advertising(bool is_advertising)
{
    advertising = is_advertising;
    if (!led_ready) return;
    if (advertising && !connected) {
        adv_state_on = true;
        apply_led_state();
        k_work_reschedule(&adv_blink_work, K_MSEC(250));
    } else {
        adv_state_on = false;
        apply_led_state();
    }
}

void binu_ob_led_indicator_set_connected(bool is_connected)
{
    connected = is_connected;
    if (!led_ready) return;
    apply_led_state();
    /* connect 동안엔 깜빡임 work 가 next tick 에 자동 정지 (apply_led_state 가 LED OFF). */
}
