/*
 * BINU · Option B · firmware · Char 6 · Liveness · Ping.
 *
 * 정본 참조: docs/PHASE2_BLE_WIRE_SPEC.md § Char 6.
 *
 * 800ms · 주기 · k_timer · tick · 마다 · payload · [uptime_ms(4B LE)][status(1B)]
 * · 총 · 5B · 를 · binu_ob_notify_liveness() · 로 · BLE · Notify · 발화.
 *
 * status · 필드 · 는 · module · 내부 · 상태 · 를 · 반영:
 *   0x00 · HEALTHY         · 정상 · 동작.
 *   0x01 · BATTERY_LOW     · 배터리 · 부족 · (SAADC · VDD · 채널 · 실배선 · 완료).
 *   0x02 · TAMPER_DETECTED · 물리 · 조작 · 감지 · (APPROTECT · 실 · 배선 · 이후 · 활성화).
 *
 * check_battery() 는 실동작한다 (아래 § 배터리 감시).  check_tamper() 는 아직 stub.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/drivers/adc.h>
#include <zephyr/drivers/watchdog.h>
#include <zephyr/fs/nvs.h>
#include <errno.h>
#include <string.h>

#include "opcodes.h"
#include "ble_control_service.h"
#include "module_fsm.h"
#include "nvs_helpers.h"
#include "fault_log.h"

LOG_MODULE_REGISTER(binu_ob_liveness, LOG_LEVEL_INF);

/* mutual_auth.c · identity_priv 로 Ed25519 서명. 이 저장소 관례대로 헤더 없이 extern. */
extern int binu_ob_identity_sign(const uint8_t *msg, size_t msg_len, uint8_t sig_out[64]);
extern struct nvs_fs binu_ob_nvs;

/**
 * Wire · Spec · § Char 6 · Notify · 주기 · 800ms.
 * 폰 · 앱 · 은 · 2400ms · 무 · 응답 · 시 · Liveness · 이탈 · 판정 · (3 · miss · rule).
 */
#define LIVENESS_INTERVAL_MS 800

/**
 * Wire · Spec · § Char 6 · payload · 크기 · uptime_ms(4B LE) + status(1B) = 5B.
 */
#define LIVENESS_PAYLOAD_SIZE 5

#define WATCHDOG_TIMEOUT_MS 60000U
static const struct device *const watchdog = DEVICE_DT_GET(DT_NODELABEL(wdt0));
static int watchdog_channel = -1;

/* forward · 선언 */
static void liveness_timer_handler(struct k_timer *dummy);
static void liveness_work_handler(struct k_work *work);

/* Zephyr · k_timer · IRQ · context · 에서 · 발화 · 되므로 · BLE · notify · 는
 * · system · workqueue · 로 · 위임 · (k_work · 는 · thread · context · 에서 · 실행). */
K_TIMER_DEFINE(liveness_timer, liveness_timer_handler, NULL);
K_WORK_DEFINE(liveness_work, liveness_work_handler);

/**
 * 현재 · 모듈 · 상태 · flag.
 *
 * 배터리 · 모니터 · tamper · detector · 등 · 외부 · sub-system · 이
 * · binu_ob_liveness_set_status() · 로 · 갱신 · 하면 · 다음 · tick · 부터 · 반영.
 * 초기값 · BINU_OB_LIVENESS_HEALTHY · (0x00).
 */
static uint8_t current_status = BINU_OB_LIVENESS_HEALTHY;

/* ---------------------------------------------------------------------------
 * Liveness · Attest (op 0x62) · 서명된 생존 증명
 *
 * ## 왜 필요한가
 *
 * 평문 ping 은 **내 폰에게만** "모듈이 붙어 있다" 를 알린다. 그런데 정작 그걸
 * 알아야 하는 쪽은 내 메시지를 읽고 있는 **상대 폰**이다.
 *
 * 상대는 K_author 를 RAM 에 들고 있는데, 자석 뗌 신호(revoke)를 못 받으면 —
 * 서버가 죽었든, 적대적이든, 상대가 비행기 모드로 신호를 피하든 — 그 키를 계속
 * 들고 읽는다. 그래서 **신호가 오면 잠그는** 방식이 아니라 **신호가 끊기면
 * 잠그는** 방식이 필요하다 (fail-closed).
 *
 * 그 신호를 서버가 위조할 수 있으면 의미가 없으므로 모듈이 서명한다. 30초에 한
 * 번, 이미 나가고 있는 notify 를 서명본으로 바꿀 뿐이라 BLE 트래픽은 늘지 않고
 * 모듈이 하는 일은 Ed25519 서명 1회다 (CryptoCell 310 · 수 ms · duty cycle 0.01%).
 *
 * ## 재생 방어
 *
 * 모듈에 시계가 없어 "이 서명이 방금 것인가" 를 절대 시각으로 증명할 수 없다.
 * 대신 **모듈 일생 동안 엄격히 증가하는 값**을 서명에 넣는다:
 *
 *   (boot_counter, uptime_ms)
 *
 * boot_counter 는 NVS 에 있고 켤 때마다 +1 이라 절대 되돌아가지 않는다. uptime 은
 * 그 부팅 안에서 단조 증가한다. 수신자는 마지막으로 본 쌍보다 **큰 것만** 받아
 * 들이므로, 적대적 서버가 옛 프레임을 다시 틀면 크지 않아 거부되고, 최신 것을
 * 반복해 틀어도 같은 값이라 거부된다.
 *
 * 미리 여러 개를 서명해 두는 방식은 쓸 수 없다 — 모듈을 뗀 뒤에도 폰이 그걸
 * 계속 흘려보낼 수 있어 아무것도 증명하지 못한다. 그래서 매 주기 서명한다.
 * --------------------------------------------------------------------------- */

/** attest 주기 · 30초. 수신자는 90초 침묵 시 폐기 (3번 놓칠 여유). */
#define ATTEST_INTERVAL_MS 30000
/** 800ms tick 몇 번마다 attest 를 낼지. 30000/800 = 37.5 → 37 tick ≈ 29.6초. */
#define ATTEST_EVERY_N_TICKS (ATTEST_INTERVAL_MS / LIVENESS_INTERVAL_MS)

/** 서명 도메인 — 다른 용도의 서명을 생존 증명으로 재사용하지 못하게 한다. */
static const char ATTEST_DOMAIN[] = "binu/module-alive/v1";

/** payload = boot_counter(4) + uptime(4) + sig(64). 헤더 4B 는 notify 층이 붙인다. */
#define ATTEST_PAYLOAD_SIZE (4 + 4 + 64)

/** 부팅 시 한 번 읽어 두는 값. NVS 재접근을 매 주기 하지 않는다. */
static uint32_t boot_counter;

static uint8_t tick_count;

/**
 * 부팅 카운터를 읽어 +1 해 다시 쓴다. 부팅마다 한 번만 호출.
 *
 * NVS 에 없으면 0 에서 시작한다 (첫 부팅). 쓰기가 실패해도 부팅을 막지는 않되
 * **경고를 남긴다** — 카운터가 안 늘면 재생 방어가 그만큼 약해진다.
 */
static void boot_counter_bump(void)
{
    uint32_t stored = 0;
    ssize_t n = nvs_read(&binu_ob_nvs, BINU_OB_NVS_KEY_BOOT_COUNTER,
                         &stored, sizeof(stored));
    if (n != (ssize_t)sizeof(stored)) {
        stored = 0; /* 첫 부팅 · 또는 손상 → 0 부터. */
    }
    boot_counter = stored + 1;
    ssize_t w = nvs_write(&binu_ob_nvs, BINU_OB_NVS_KEY_BOOT_COUNTER,
                          &boot_counter, sizeof(boot_counter));
    if (w != (ssize_t)sizeof(boot_counter)) {
        LOG_WRN("boot_counter · NVS write 실패 (%zd) · 재생 방어 약화", w);
    }
    LOG_INF("Liveness · attest · boot_counter=%u", boot_counter);
}

/**
 * 서명된 생존 증명 1회 발화.
 *
 * 실패는 조용히 넘긴다 — 다음 주기에 다시 시도하고, 수신자는 침묵을 곧 "죽음" 으로
 * 읽으므로 실패가 곧 fail-closed 다. 억지로 성공시킬 이유가 없다.
 */
static void attest_once(uint32_t uptime)
{
    /* 서명 대상 · 도메인 || boot_counter(4B LE) || uptime(4B LE). */
    uint8_t msg[sizeof(ATTEST_DOMAIN) - 1 + 8];
    memcpy(msg, ATTEST_DOMAIN, sizeof(ATTEST_DOMAIN) - 1);
    uint8_t *p = msg + sizeof(ATTEST_DOMAIN) - 1;
    p[0] = (uint8_t)(boot_counter & 0xFF);
    p[1] = (uint8_t)((boot_counter >> 8) & 0xFF);
    p[2] = (uint8_t)((boot_counter >> 16) & 0xFF);
    p[3] = (uint8_t)((boot_counter >> 24) & 0xFF);
    p[4] = (uint8_t)(uptime & 0xFF);
    p[5] = (uint8_t)((uptime >> 8) & 0xFF);
    p[6] = (uint8_t)((uptime >> 16) & 0xFF);
    p[7] = (uint8_t)((uptime >> 24) & 0xFF);

    uint8_t sig[64];
    int err = binu_ob_identity_sign(msg, sizeof(msg), sig);
    if (err) {
        LOG_WRN("Liveness · attest · sign 실패 (%d) · 이번 주기 건너뜀", err);
        return;
    }

    /* wire = [VER][OP=0x62][STATUS=0][LEN=72][boot_counter][uptime][sig] */
    uint8_t wire[4 + ATTEST_PAYLOAD_SIZE];
    wire[0] = BINU_OB_PROTO_VERSION;
    wire[1] = BINU_OB_OP_LIVENESS_ATTEST;
    wire[2] = 0x00;
    wire[3] = ATTEST_PAYLOAD_SIZE;
    memcpy(&wire[4], p, 8);          /* boot_counter + uptime · 서명한 것과 같은 바이트 */
    memcpy(&wire[12], sig, sizeof(sig));

    err = binu_ob_notify_liveness(wire, sizeof(wire));
    if (err && err != -ENOTSUP && err != -ENOTCONN) {
        LOG_DBG("Liveness · attest · notify 실패 (%d)", err);
    }
}

/* ---------------------------------------------------------------------------
 * 배터리 감시 — SAADC 내부 VDD 채널
 *
 * ## 무엇을 읽는가
 *
 * 이 PCB 는 CR2032 가 nRF52840 의 VDD 를 **직접** 먹인다. 회로도 Note 1 이
 * "VBAT_3V is directly supplied from the CR2032 battery holder" 라고 못 박고,
 * 부품표 전체(BT1 C1~C4 CL1 CL2 J1 R1 TP1~TP6 U1 U2 Y1)에 D* 가 없어 다이오드도
 * 레귤레이터도 없다. 그러므로 **VDD 전압 = 셀 전압**이고, SAADC 의 내부 VDD
 * 소스를 읽는 것으로 충분하다 — 외부 핀도 분압 저항도 쓰지 않는다.
 *
 * 분압 저항을 달지 않는 이유는 전력이다. 1MΩ+1MΩ 분압은 3V 에서 ~1.5µA 가
 * **상시** 흐르는데, 그건 System ON idle 전류와 맞먹는다. 홀 센서 내부 풀업
 * ~230µA 로 CR2032 를 한 달여에 비웠던 것과 같은 종류의 실수가 된다.
 *
 * 측정 자체의 전력은 무시해도 된다 — 원샷 1회가 약 1.2mA × 수십 µs 이고,
 * 60초 주기면 평균 ~1nA 다.
 *
 * ## 언제 읽는가 — CR2032 는 "언제 재느냐" 가 값을 바꾼다
 *
 * CR2032 는 내부 저항이 크다(신품 10~40Ω, 노화하면 수백 Ω). BLE TX 같은 수 mA
 * 펄스 중에는 전압이 주저앉는다. 회로도 Note 2 가 C1 을 "bulk capacitor for
 * CR2032 peak current support during BLE TX" 라고 적은 것이 그 인정이다. 그래서
 * 같은 셀도 재는 순간에 따라 2.9V 로도 2.4V 로도 보인다.
 *
 * 네 겹으로 막는다:
 *
 *   ① 자리   — 이 함수는 liveness_work_handler() **맨 앞**, notify 를 쏘기 전에
 *              불린다. 직전 TX 로부터 800ms 가 지나 C1 이 회복된 지점이다.
 *   ② 게이트 — 세션이 READY (Mutual Auth 완료 · AEAD 활성) 가 되기 전에는 **한 번도
 *              재지 않는다.** 아래 § 왜 부팅 직후에 재지 않는가 참조.
 *   ③ 간격   — 확인 버스트 3회를 9.6초씩 벌려 둔다. 통신 버스트 하나가 3회를 모두
 *              덮지 못하게 하려는 것이다. attest tick(Ed25519 서명이 뒤따르는 가장
 *              바쁜 tick)은 어느 단계에서든 항상 건너뛴다.
 *   ④ 연속   — 3회 연속 임계 미만일 때만 상태를 바꾼다. BLE connection event 는
 *              우리 800ms tick 과 주기가 달라 타이밍으로 100% 피할 수 없으므로,
 *              **이 연속 조건이 실질적인 방어선**이다. 참고로 "3회 연속 모두 임계
 *              이하" 는 곧 **3회 중 최댓값이 임계 이하** 와 같은 말이다 — sag 는
 *              전압을 내리기만 하므로 최댓값을 보는 것이 곧 sag 제거이고, 그래서
 *              ③ 의 간격이 넓을수록 이 필터가 강해진다.
 *
 * ## 왜 부팅 직후에 재지 않는가
 *
 * "부팅 직후엔 촘촘히 재고 나중에 느슨하게" 가 자연스러워 보이지만, 그러면 **가장
 * 시끄러운 구간에 측정을 몰아넣게 된다.** 자석을 붙인 직후는 광고 · 연결 · MTU 협상
 * · Mutual Auth(X25519 생성 + ECDH + HKDF + SHA256 + Ed25519 서명) · K_seal · 방 키
 * 청크 전송이 줄줄이 이어지는 때다. CryptoCell 연산은 BLE TX 펄스보다 **길게** 전류를
 * 끌어 전압을 더 깊이 끌어내린다. 거기서 몇 초 간격으로 3번 재면 셋 다 같은 소란에
 * 걸려 **멀쩡한 배터리를 부족으로 판정**할 수 있다. ④ 의 연속 조건이 방어선인데,
 * 표본이 서로 가까우면 그 방어선이 무력해진다.
 *
 * 그래서 순서를 뒤집는다 — **일이 끝난 뒤에 촘촘히 잰다.**
 *
 *   WAIT_SESSION : 세션 READY 까지 대기 (측정 0회)
 *   SETTLE       : READY 후 8초 더 대기 — 인증 직후 몰리는 K_seal 등이 빠질 시간
 *   BURST        : 9.6초 간격 3회 — READY 로부터 약 27초 안에 판정 완료
 *   STEADY       : 60초 간격 무한 반복
 *
 * 게이트를 READY 로 잡는 데는 두 번째 이유도 있다: **그 전에는 재 봐야 아무도 못
 * 듣는다.** status 바이트는 notify 로만 나가는데, 연결 + CCCD 구독 전의 notify 는
 * -ENOTCONN/-ENOTSUP 으로 버려진다. 들을 사람이 없는 시각에 재는 것은 그 자체로
 * 의미가 없다.
 *
 * 링크가 끊겨도 단계를 되돌리지 않는다. 끊긴 동안은 광고만 도는 **더 조용한** 구간
 * 이라 오히려 측정에 유리하고, 전압은 셀의 성질이지 링크의 성질이 아니다.
 *
 * ## 임계값
 *
 * 2.60V 에서 알리고 2.75V 에서 되돌린다(히스테리시스). 경계선에 걸친 셀이
 * 알람을 깜빡이게 두지 않기 위해서다. CR2032 는 2.0V 까지 쓸 수 있지만 2.5V
 * 아래에서는 내부 저항이 급등해 BLE TX 피크를 못 버티기 시작하므로, 2.6V 는
 * 여유를 두고 "이제 갈아 끼우라" 고 말하는 지점이다.
 *
 * ⚠️ 이 보드에는 다이오드가 없다. 2.6V 는 강하가 반영된 값이 아니라 **셀 전압
 * 그대로**다. 다이오드가 들어간 리비전이 나오면 이 상수를 그만큼 내려야 한다.
 * --------------------------------------------------------------------------- */

/** 알람 임계 — 이 값 **이하**가 3회 연속이면 BATTERY_LOW. */
#define BATTERY_LOW_MV 2600
/** 회복 임계 — 이 값 **이상**이 3회 연속이면 HEALTHY 로 복귀. */
#define BATTERY_RECOVER_MV 2750
/** 상태를 바꾸기 전에 요구하는 연속 관측 횟수. 순간 sag 를 걸러낸다. */
#define BATTERY_CONFIRM_SAMPLES 3

/**
 * 세션 READY 후 첫 측정까지의 유예. 10 × 800ms = 8초.
 * 인증이 끝나자마자 앱이 K_seal 을 받아 가므로 그 통신이 빠질 시간을 준다.
 */
#define BATTERY_SETTLE_TICKS 10
/**
 * 확인 버스트 간격. 12 × 800ms = 9.6초 → 3회가 약 19초에 걸쳐 흩어진다.
 *
 * 이 파일에서 가장 조심스러운 숫자다. 좁히면 알람은 빨라지지만 통신 버스트 하나가
 * 3회를 다 덮어 오경보를 낼 수 있고, 넓히면 짧은 세션에서 알람을 놓친다. 방 키 청크
 * 전송이 길어야 1~2초인 것을 기준으로 그보다 한 자릿수 크게 잡았다.
 */
#define BATTERY_BURST_INTERVAL_TICKS 12
/** 판정이 끝난 뒤의 평상시 간격. 75 × 800ms = 60초. */
#define BATTERY_STEADY_INTERVAL_TICKS 75

/** 측정 단계. 위 § 왜 부팅 직후에 재지 않는가 참조. */
typedef enum {
    /** 세션 READY 대기 중. 측정하지 않는다. */
    BATTERY_PHASE_WAIT_SESSION = 0,
    /** READY 도달 · 인증 직후 통신이 빠지기를 기다리는 중. */
    BATTERY_PHASE_SETTLE,
    /** 9.6초 간격 확인 버스트. CONFIRM_SAMPLES 회를 채우면 STEADY 로. */
    BATTERY_PHASE_BURST,
    /** 60초 간격 상시 감시. 여기서는 되돌아가지 않는다. */
    BATTERY_PHASE_STEADY,
} battery_phase_t;

/** overlay 의 binu_battery 노드 → SAADC 내부 VDD 채널. */
static const struct adc_dt_spec battery_adc = ADC_DT_SPEC_GET(DT_PATH(binu_battery));

/** ADC 준비 실패 시 false 로 남아 감시를 통째로 건너뛴다 (아래 fail-open 주석). */
static bool battery_adc_ready;

static battery_phase_t battery_phase = BATTERY_PHASE_WAIT_SESSION;
static uint8_t battery_tick_count;
static uint8_t battery_burst_done;
static uint8_t battery_low_streak;
static uint8_t battery_ok_streak;
static uint8_t battery_read_fail_streak;

/**
 * SAADC 원샷 1회. 성공 시 *out_mv 에 밀리볼트.
 *
 * gain 1/6 · 내부 기준 0.6V → 풀스케일 3.6V. 환산은 adc_raw_to_millivolts_dt()
 * 가 DT 의 gain/reference/resolution 을 보고 해 준다 — 여기서 직접 계산하지
 * 않는 이유는 overlay 를 고쳤을 때 코드와 어긋나지 않게 하기 위해서다.
 */
static int battery_read_mv(int32_t *out_mv)
{
    int16_t raw = 0;
    struct adc_sequence seq = {
        .buffer = &raw,
        .buffer_size = sizeof(raw),
    };

    int err = adc_sequence_init_dt(&battery_adc, &seq);
    if (err) {
        return err;
    }

    err = adc_read_dt(&battery_adc, &seq);
    if (err) {
        return err;
    }

    /* SAADC 는 부호 있는 값을 낸다. 단극 측정에서 음수는 노이즈이므로 0 으로 눌러
     * 둔다 — 그대로 두면 환산 후 음수 mV 가 나와 임계 비교가 엉뚱해진다. */
    int32_t val = (raw < 0) ? 0 : raw;

    err = adc_raw_to_millivolts_dt(&battery_adc, &val);
    if (err) {
        return err;
    }

    *out_mv = val;
    return 0;
}

/**
 * 부팅 시 1회. ADC 준비 · 채널 설정.
 *
 * 실패해도 부팅을 막지 않고 감시만 끈다 (**fail-open**). 여기서 실패를
 * BATTERY_LOW 로 보고하면, ADC 가 고장 난 것뿐인데 멀쩡한 배터리를 갈라고
 * 말하게 된다 — 거짓 알람은 알람을 안 하는 것보다 나쁘다. 배터리 감시는 보안
 * 축이 아니므로 fail-closed 로 갈 이유도 없다 (자석 뗌 · 생존 증명과 다르다).
 */
static void battery_adc_init(void)
{
    if (!adc_is_ready_dt(&battery_adc)) {
        LOG_WRN("배터리 · ADC · 미준비 · 전압 감시 비활성");
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_ADC_INIT, BINU_OB_FAULT_ADC_STEP_READY, 0U, 0U);
        return;
    }

    int err = adc_channel_setup_dt(&battery_adc);
    if (err) {
        LOG_WRN("배터리 · ADC · 채널 설정 실패 (%d) · 전압 감시 비활성", err);
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_ADC_INIT, BINU_OB_FAULT_ADC_STEP_CHANNEL,
                                    (uint32_t)err, 0U);
        return;
    }

    battery_adc_ready = true;
    LOG_INF("배터리 · 감시 준비 · 세션 READY 후 %ds · 버스트 %ds×%d · 평상시 %ds",
            (BATTERY_SETTLE_TICKS * LIVENESS_INTERVAL_MS) / 1000,
            (BATTERY_BURST_INTERVAL_TICKS * LIVENESS_INTERVAL_MS) / 1000,
            BATTERY_CONFIRM_SAMPLES,
            (BATTERY_STEADY_INTERVAL_TICKS * LIVENESS_INTERVAL_MS) / 1000);
    LOG_INF("배터리 · 임계=%dmV · 복귀=%dmV", BATTERY_LOW_MV, BATTERY_RECOVER_MV);
}

/**
 * 측정이 **성공한** 직후에만 불린다. 버스트를 다 채웠으면 평상시 간격으로 내린다.
 *
 * 실패한 tick 을 회차로 세지 않으려고 호출 위치를 성공 경로 하나로 못박았다 —
 * 못 읽은 것을 "확인했다" 로 치면 버스트가 3회를 채우지 못한 채 끝난다.
 */
static void battery_advance_phase(void)
{
    if (battery_phase != BATTERY_PHASE_BURST) {
        return;
    }
    if (++battery_burst_done < BATTERY_CONFIRM_SAMPLES) {
        return;
    }
    battery_phase = BATTERY_PHASE_STEADY;
    LOG_INF("배터리 · 확인 버스트 완료 · 평상시 %ds 주기로 전환",
            (BATTERY_STEADY_INTERVAL_TICKS * LIVENESS_INTERVAL_MS) / 1000);
}

/**
 * 800ms tick 마다 불리지만 실제 측정은 드물다 — 단계별 간격은 위 § 참조.
 */
static void check_battery(void)
{
    if (!battery_adc_ready) {
        return;
    }

    /* attest tick 은 건너뛴다. 이 함수가 서명보다 **먼저** 불리므로 같은 tick 안에서
     * 겹치지는 않지만, 그 tick 은 Ed25519 서명과 72B notify 가 뒤따르는 가장 바쁜
     * tick 이다. 굳이 거기서 잴 이유가 없다 — 800ms 뒤 다음 tick 에 재면 된다.
     *
     * tick_count 는 아직 증가 전이라, 이번 tick 이 attest 인지는 +1 해서 본다. */
    if (tick_count + 1 >= ATTEST_EVERY_N_TICKS) {
        return;
    }

    /* 단계별 스케줄. 이 switch 를 통과해야 실제 SAADC 를 돌린다. */
    switch (battery_phase) {
    case BATTERY_PHASE_WAIT_SESSION:
        /* Mutual Auth 가 끝나 AEAD 가 살아난 뒤에야 잰다 (S3 UNBOUND / S4 OWNER /
         * S5 STRANGER). 그 전은 (a) 가장 시끄럽고 (b) notify 가 버려져 들을 사람도
         * 없다. 여기서는 세지 않고 매 tick 상태만 본다. */
        if (binu_ob_fsm_session() < BINU_OB_S_READY_UNBOUND) {
            return;
        }
        LOG_INF("배터리 · 세션 READY · %ds 뒤 첫 측정",
                (BATTERY_SETTLE_TICKS * LIVENESS_INTERVAL_MS) / 1000);
        battery_phase = BATTERY_PHASE_SETTLE;
        battery_tick_count = 0;
        return;

    case BATTERY_PHASE_SETTLE:
        if (++battery_tick_count < BATTERY_SETTLE_TICKS) {
            return;
        }
        /* 유예가 끝났다. 이번 tick 이 곧 버스트 1회차다. */
        battery_tick_count = 0;
        battery_phase = BATTERY_PHASE_BURST;
        break;

    case BATTERY_PHASE_BURST:
        if (++battery_tick_count < BATTERY_BURST_INTERVAL_TICKS) {
            return;
        }
        battery_tick_count = 0;
        break;

    case BATTERY_PHASE_STEADY:
    default:
        if (++battery_tick_count < BATTERY_STEADY_INTERVAL_TICKS) {
            return;
        }
        battery_tick_count = 0;
        break;
    }

    int32_t mv = 0;
    int err = battery_read_mv(&mv);
    if (err) {
        /* 한 번 실패는 조용히 넘긴다. 연속 실패를 래치하지 않는 것도 fail-open 의
         * 일부다 — 못 읽은 것을 "부족" 으로 바꾸지 않는다. 버스트 회차로도 세지
         * 않는다 (battery_advance_phase 를 부르지 않고 빠진다). */
        if (++battery_read_fail_streak == BATTERY_CONFIRM_SAMPLES) {
            LOG_WRN("배터리 · 측정 연속 실패 (%d)", err);
        } else {
            LOG_DBG("배터리 · 측정 실패 (%d)", err);
        }
        (void)binu_ob_fault_log_add(BINU_OB_FAULT_ADC_READ, 0U, (uint32_t)err, 0U);
        return;
    }
    battery_read_fail_streak = 0;

    /* 읽기에 성공했다 — 이 한 번이 버스트 회차로 셈된다. 아래 임계 분기 중 어디로
     * 가든 "쟀다" 는 사실은 같으므로 분기 앞에서 한 번만 부른다. */
    battery_advance_phase();

    if (mv <= BATTERY_LOW_MV) {
        battery_ok_streak = 0;
        if (battery_low_streak < BATTERY_CONFIRM_SAMPLES) {
            battery_low_streak++;
        }
        /* TAMPER 는 래치되는 상위 상태다. 이미 조작이 감지됐으면 배터리로 덮지 않는다. */
        if (battery_low_streak >= BATTERY_CONFIRM_SAMPLES &&
            current_status == BINU_OB_LIVENESS_HEALTHY) {
            current_status = BINU_OB_LIVENESS_BATTERY_LOW;
            LOG_WRN("배터리 · 부족 · %dmV (임계 %dmV) · 교체 필요", mv, BATTERY_LOW_MV);
            (void)binu_ob_fault_log_add(BINU_OB_FAULT_BATTERY_LOW, 0U, (uint32_t)mv, 0U);
        }
        return;
    }

    if (mv >= BATTERY_RECOVER_MV) {
        battery_low_streak = 0;
        if (battery_ok_streak < BATTERY_CONFIRM_SAMPLES) {
            battery_ok_streak++;
        }
        if (battery_ok_streak >= BATTERY_CONFIRM_SAMPLES &&
            current_status == BINU_OB_LIVENESS_BATTERY_LOW) {
            current_status = BINU_OB_LIVENESS_HEALTHY;
            LOG_INF("배터리 · 회복 · %dmV", mv);
        }
        return;
    }

    /* 2.60V < V < 2.75V — 히스테리시스 사이의 중립 구간. 어느 쪽 연속도 쌓지 않아
     * 현재 상태를 그대로 유지한다. 이 구간이 없으면 경계선 셀이 알람을 깜빡인다. */
    battery_low_streak = 0;
    battery_ok_streak = 0;
}

/**
 * Tamper · 감지 · stub · Phase 2 · MVP · 는 · no-op.
 *
 * TODO · Phase 3 · 물리 · 조작 · 감지 · 실 · 배선:
 *   1. nrf_debugger_attached() · 또는 · APPROTECT · 레지스터 · 상태 · 확인.
 *   2. SEGGER · RTT · 활성 · 여부 · 검사.
 *   3. Hall · 센서 · 물리적 · 우회 · 시도 · 탐지.
 *   4. 감지 · 시 · current_status · = TAMPER_DETECTED · latch · (복구 · 불가).
 */
static void check_tamper(void)
{
    /* MVP · no-op · 실 · APPROTECT · debugger · 감지 · 시 · 활성화. */
}

/**
 * k_timer · IRQ · handler · 800ms · 마다 · 호출.
 *
 * IRQ · context · 에서 · 는 · BLE · API · (semaphore · 대기) · 를 · 직접 · 호출
 * · 할 · 수 · 없으므로 · workqueue · 로 · 위임.
 */
static void liveness_timer_handler(struct k_timer *dummy)
{
    ARG_UNUSED(dummy);
    k_work_submit(&liveness_work);
}

/**
 * Workqueue · handler · thread · context · 에서 · 실행.
 *
 * payload · 구성 · Wire · Spec · § Char 6:
 *   offset 0-3 · uptime_ms · uint32 · little-endian.
 *   offset 4   · status    · uint8.
 */
static void liveness_work_handler(struct k_work *work)
{
    ARG_UNUSED(work);

    if (watchdog_channel >= 0) {
        (void)wdt_feed(watchdog, watchdog_channel);
    }

    /* 상태 · 갱신 · (MVP · no-op · Phase 3 · 실 · 로직). */
    check_battery();
    check_tamper();

    /* k_uptime_get_32() · boot · 이후 · 경과 · 밀리초 · 32bit · wrap · ~49.7일. */
    uint32_t uptime = k_uptime_get_32();

    /* 30초마다 한 번은 평문 ping 대신 **서명된** 생존 증명을 보낸다. 상대 폰이
     * 서버를 믿지 않고 "이 모듈이 지금 살아 있다" 를 확인하는 근거다. BLE
     * 트래픽은 늘지 않는다 — 이번 tick 의 notify 를 대체할 뿐이다. */
    if (++tick_count >= ATTEST_EVERY_N_TICKS) {
        tick_count = 0;
        attest_once(uptime);
        return;
    }

    uint8_t payload[LIVENESS_PAYLOAD_SIZE];
    /* uptime_ms · 4B · little-endian. */
    payload[0] = (uint8_t)(uptime         & 0xFF);
    payload[1] = (uint8_t)((uptime >>  8) & 0xFF);
    payload[2] = (uint8_t)((uptime >> 16) & 0xFF);
    payload[3] = (uint8_t)((uptime >> 24) & 0xFF);
    /* status · 1B. */
    payload[4] = current_status;

    int err = binu_ob_notify_liveness(payload, sizeof(payload));
    if (err && err != -ENOTSUP && err != -ENOTCONN) {
        /* -ENOTSUP · CCCD · 미 · subscribe · -ENOTCONN · 연결 · 없음 · 정상 · 상황.
         * 그 · 외 · 오류 · 만 · DBG · 로그. */
        LOG_DBG("Liveness · notify · failed · (err %d)", err);
    }
}

/**
 * 워치독 시작.  시스템 워크큐가 멈추면 먹이를 못 줘 리셋되고, 원인은 다음 부팅에 고장 기록으로 남는다.
 *
 * 60초는 정상 동작 중 가장 오래 워크큐를 잡는 일(모듈 초기화의 전체 키 삭제)보다 넉넉히 길게
 * 잡았다.  멈춤을 빨리 아는 것보다 멀쩡한 동작을 끊지 않는 쪽이 중요하다.
 * CPU 가 잠들어 있어도 돌아야 멈춤을 잡으므로 디버거 정지 때만 멈춘다.
 * System OFF 에 들어가면 함께 멈춘다.
 */
static void watchdog_start(void)
{
    if (!device_is_ready(watchdog)) {
        LOG_WRN("워치독 · 미준비");
        return;
    }

    const struct wdt_timeout_cfg cfg = {
        .flags = WDT_FLAG_RESET_SOC,
        .window = { .min = 0U, .max = WATCHDOG_TIMEOUT_MS },
    };
    int channel = wdt_install_timeout(watchdog, &cfg);

    if (channel < 0) {
        LOG_WRN("워치독 · 설정 실패 (%d)", channel);
        return;
    }

    int err = wdt_setup(watchdog, WDT_OPT_PAUSE_HALTED_BY_DBG);

    if (err) {
        LOG_WRN("워치독 · 시작 실패 (%d)", err);
        return;
    }
    watchdog_channel = channel;
}

/**
 * Liveness · Ping · 시작. main.c · 부팅 · 완료 · 후 · 호출.
 *
 * @return 0 · 성공.
 */
int binu_ob_liveness_ping_start(void)
{
    /* 부팅 카운터 +1 — 서명된 생존 증명의 재생 방어 축. NVS 준비 뒤에 와야 하므로
     * main 이 nvs init 을 마친 다음 이 함수를 부른다. */
    boot_counter_bump();
    /* ADC 준비. 실패해도 계속 진행한다 (battery_adc_init 주석의 fail-open 참조). */
    battery_adc_init();
    tick_count = 0;
    watchdog_start();
    k_timer_start(&liveness_timer,
                  K_MSEC(LIVENESS_INTERVAL_MS),
                  K_MSEC(LIVENESS_INTERVAL_MS));
    LOG_INF("Liveness · ping · started · interval=%dms", LIVENESS_INTERVAL_MS);
    return 0;
}

/**
 * Liveness · Ping · 중지. hall · 자석 · 분리 · System OFF · 진입 · 전 · 호출.
 *
 * @return 0 · 성공.
 */
int binu_ob_liveness_ping_stop(void)
{
    k_timer_stop(&liveness_timer);
    LOG_INF("Liveness · ping · stopped");
    return 0;
}

/**
 * 외부 · sub-system · (battery · monitor · tamper · detector) · 에서
 * · Liveness · status · 를 · 갱신할 · 때 · 호출.
 *
 * @param status · BINU_OB_LIVENESS_HEALTHY / BATTERY_LOW / TAMPER_DETECTED.
 */
void binu_ob_liveness_set_status(uint8_t status)
{
    current_status = status;
}

/**
 * 현재 · Liveness · status · 조회. 디버그 · 로그 · 자기 · 진단 · 용.
 */
uint8_t binu_ob_liveness_get_status(void)
{
    return current_status;
}
