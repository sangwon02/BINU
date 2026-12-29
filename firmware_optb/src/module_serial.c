/*
 * BINU · Option B · 모듈 번호 (serial) 계산.
 *
 * 설계·근거는 module_serial.h 헤더 주석 참조.
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <psa/crypto.h>
#include <string.h>
#include <errno.h>

#include <nrfx.h>

#include "module_serial.h"

LOG_MODULE_REGISTER(binu_ob_serial, LOG_LEVEL_INF);

/* ─── 파생 파라미터 ───────────────────────────────────────────
 *
 * ⚠️ 아래 세 값이 바뀌면 **이미 각인된 모듈의 번호가 전부 달라진다.**
 * 플래싱 스크립트(scripts/module_serial.py)와 앱(module-serial.ts)의 같은 값도
 * 함께 바꿔야 하며, 이미 출하된 제품은 각인과 어긋나게 된다.
 */

/** 도메인 구분자 — 다른 용도의 해시와 값이 겹치지 않게 한다. */
#define SERIAL_DOMAIN     "binu_ob_serial_v1"
#define SERIAL_DOMAIN_LEN (sizeof(SERIAL_DOMAIN) - 1)

/**
 * 표시 알파벳 — base36 (0-9 · A-Z).
 *
 * ⚠️ `0`/`O` · `1`/`I`/`L` 이 **둘 다 유효한 서로 다른 값**이라 입력 정규화로
 * 구제할 수 없다. 각인 폰트에서 슬래시 제로 등으로 구분해 주어야 한다.
 * 혼동을 없애려면 Crockford base32(`I·L·O·U` 제외)로 바꾸면 되고, 6자 기준
 * 공간 손실은 31.0비트 → 30.0비트로 1비트뿐이다. 그 경우 이 상수와 아래
 * `SERIAL_RADIX` 만 고치면 된다.
 */
static const char SERIAL_ALPHABET[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
#define SERIAL_RADIX 36u

/* 36^6 = 2,176,782,336 — serial_value 의 법(modulus). */
#define SERIAL_SPACE 2176782336ULL

/* ─── 캐시 ────────────────────────────────────────────────── */

static uint8_t s_bin[BINU_OB_SERIAL_BIN_LEN];
static char    s_text[BINU_OB_SERIAL_TEXT_LEN + 1];
static bool    s_ready = false;

int binu_ob_module_serial_init(void)
{
    if (s_ready) return 0;

    psa_status_t st = psa_crypto_init();
    if (st != PSA_SUCCESS) {
        LOG_ERR("SERIAL · psa_crypto_init 실패 (%d) · 광고에 번호가 빠진다", (int)st);
        return -EIO;
    }

    /* FICR.DEVICEID — 공장에서 새겨진 64비트. 워드 두 개를 **리틀엔디언 바이트열**
     * 로 직렬화한다. nrfjprog `--memrd 0x10000060 --n 8` 이 내주는 순서와 같게
     * 맞춰야 플래싱 스크립트와 값이 일치한다. */
    const uint32_t id0 = NRF_FICR->DEVICEID[0];
    const uint32_t id1 = NRF_FICR->DEVICEID[1];

    uint8_t msg[SERIAL_DOMAIN_LEN + 8];
    memcpy(msg, SERIAL_DOMAIN, SERIAL_DOMAIN_LEN);
    uint8_t *d = msg + SERIAL_DOMAIN_LEN;
    d[0] = (uint8_t)(id0 & 0xFF);
    d[1] = (uint8_t)((id0 >> 8) & 0xFF);
    d[2] = (uint8_t)((id0 >> 16) & 0xFF);
    d[3] = (uint8_t)((id0 >> 24) & 0xFF);
    d[4] = (uint8_t)(id1 & 0xFF);
    d[5] = (uint8_t)((id1 >> 8) & 0xFF);
    d[6] = (uint8_t)((id1 >> 16) & 0xFF);
    d[7] = (uint8_t)((id1 >> 24) & 0xFF);

    uint8_t hash[32];
    size_t hash_len = 0;
    st = psa_hash_compute(PSA_ALG_SHA_256, msg, sizeof(msg),
                          hash, sizeof(hash), &hash_len);
    memset(msg, 0, sizeof(msg));
    if (st != PSA_SUCCESS || hash_len != 32) {
        LOG_ERR("SERIAL · SHA-256 실패 (%d) · 광고에 번호가 빠진다", (int)st);
        return -EIO;
    }

    /* 앞 8B 를 big-endian uint64 로 읽어 36^6 으로 나눈 나머지.
     * 64비트를 2^31 공간으로 접으므로 모듈로 편향은 2^-33 수준(무시). */
    uint64_t v = 0;
    for (int i = 0; i < 8; i++) {
        v = (v << 8) | (uint64_t)hash[i];
    }
    memset(hash, 0, sizeof(hash));
    v %= SERIAL_SPACE;
    if (v == 0) {
        LOG_ERR("SERIAL · 예약값 000000 파생 · 광고에 번호가 빠진다");
        return -ERANGE;
    }

    /* 광고용 4B big-endian — v < 2^32 이 보장된다. */
    s_bin[0] = (uint8_t)((v >> 24) & 0xFF);
    s_bin[1] = (uint8_t)((v >> 16) & 0xFF);
    s_bin[2] = (uint8_t)((v >> 8) & 0xFF);
    s_bin[3] = (uint8_t)(v & 0xFF);

    /* base36 6자 — **상위 자리부터** 채운다 (뒤에서 앞으로 나눗셈). */
    uint64_t t = v;
    for (int i = BINU_OB_SERIAL_TEXT_LEN - 1; i >= 0; i--) {
        s_text[i] = SERIAL_ALPHABET[t % SERIAL_RADIX];
        t /= SERIAL_RADIX;
    }
    s_text[BINU_OB_SERIAL_TEXT_LEN] = '\0';

    s_ready = true;
    /* DEVICEID 도 함께 찍는다 — 개발 단계에서는 nrfjprog 없이 이 로그 한 줄로
     * scripts/module_registry.md 표를 채운다. */
    LOG_INF("SERIAL · DEVICEID=%08X %08X · 모듈 번호 = %s", id0, id1, s_text);
    return 0;
}

const uint8_t *binu_ob_module_serial_bin(void)
{
    return s_ready ? s_bin : NULL;
}

const char *binu_ob_module_serial_text(void)
{
    return s_ready ? s_text : NULL;
}
