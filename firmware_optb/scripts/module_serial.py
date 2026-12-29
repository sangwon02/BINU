#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BINU Option B · 모듈 번호(serial) 계산 — **각인용 값을 뽑는 제조 공정 도구**.

정본 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.1a
대응 구현: firmware_optb/src/module_serial.c · app-rn/.../module-serial.ts

## 무엇에 쓰나

최초 등록 때 사용자가 "내 모듈"을 지목하는 6자 번호다. 이 스크립트가 뽑은 값을
제품(또는 동봉 카드)에 각인하고, 사용자가 앱에 그대로 입력한다.

## 왜 FICR DEVICEID 인가

모듈 identity 키는 **첫 부팅 때** TRNG 로 생성되므로 각인 시점에는 아직 값이 없다.
FICR.DEVICEID 는 공장에서 칩에 새겨진 64비트라 **플래싱 전에도 읽을 수 있어**
공정 순서에 제약을 주지 않는다.

## 사용법

    # 연결된 보드에서 직접 읽어 계산 (nrfjprog 필요)
    python module_serial.py

    # DEVICEID 를 알고 있을 때 (워드 두 개, 16진수)
    python module_serial.py --device-id DEADBEEF 12345678

    # 개발용 표(module_registry.md)에 붙일 한 줄
    python module_serial.py --device-id DEADBEEF 12345678 --row PCB-1

    # 자체 검증 — 앱/펌웨어 골든 벡터와 일치하는지
    python module_serial.py --selftest

## ⚠️ 세 곳이 반드시 같은 값을 내야 한다

펌웨어(광고에 실음) · 이 스크립트(각인) · 앱(입력 대조) 셋 중 하나라도 달라지면
**이미 각인된 제품을 등록할 수 없다.** 아래 상수를 바꿀 때는 반드시 세 곳을 함께
바꾸고, 출하된 제품이 있다면 바꾸면 안 된다.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import subprocess
import sys
from datetime import date

# ── 파생 파라미터 (펌웨어 module_serial.c · 앱 module-serial.ts 와 동일) ──

DOMAIN = b"binu_ob_serial_v1"

# base36. ⚠️ 0/O · 1/I/L 이 모두 유효한 서로 다른 값이라 입력 정규화로 오독을
# 구제할 수 없다 — 각인 폰트에서 구분되게(슬래시 제로 등) 해야 한다.
ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
RADIX = 36
TEXT_LEN = 6
SPACE = RADIX**TEXT_LEN  # 36^6 = 2,176,782,336

# nRF52840 FICR.DEVICEID[0] 주소. DEVICEID[1] 은 +4.
FICR_DEVICEID_ADDR = 0x10000060


def compute(device_id_0: int, device_id_1: int) -> tuple[str, str]:
    """DEVICEID 워드 두 개 → (각인용 6자, 광고 4B 16진수).

    바이트 순서가 핵심이다. 펌웨어는 각 워드를 **리틀엔디언**으로 직렬화하는데,
    이는 `nrfjprog --memrd` 가 메모리를 읽어 주는 순서와 같다. 여기서 어긋나면
    각인과 광고가 달라져 아무도 등록하지 못한다.
    """
    payload = device_id_0.to_bytes(4, "little") + device_id_1.to_bytes(4, "little")
    digest = hashlib.sha256(DOMAIN + payload).digest()

    # 앞 8B 를 big-endian uint64 로 읽어 36^6 으로 접는다. 64비트를 2^31 공간으로
    # 접으므로 모듈로 편향은 2^-33 수준(무시). 4B 만 썼다면 2^32/36^6 ≈ 1.97 로
    # 편향이 유의미해진다.
    value = int.from_bytes(digest[:8], "big") % SPACE

    text = ""
    t = value
    for _ in range(TEXT_LEN):
        text = ALPHABET[t % RADIX] + text
        t //= RADIX

    return text, value.to_bytes(4, "big").hex()


def read_device_id_from_board() -> tuple[int, int]:
    """연결된 보드에서 FICR.DEVICEID 를 읽는다 (nrfjprog)."""
    try:
        out = subprocess.run(
            ["nrfjprog", "--memrd", hex(FICR_DEVICEID_ADDR), "--n", "8"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except FileNotFoundError:
        sys.exit("nrfjprog 를 찾을 수 없습니다. nRF Command Line Tools 를 설치하거나 "
                 "--device-id 로 값을 직접 넘기세요.")
    except subprocess.CalledProcessError as exc:
        sys.exit(f"nrfjprog 실패 (보드가 연결되어 있습니까?)\n{exc.stderr}")

    # 출력 예: "0x10000060: DEADBEEF 12345678"
    words = re.findall(r"\b([0-9A-Fa-f]{8})\b", out.split(":", 1)[-1])
    if len(words) < 2:
        sys.exit(f"DEVICEID 를 해석하지 못했습니다:\n{out}")
    return int(words[0], 16), int(words[1], 16)


# ── 골든 벡터 — 앱 테스트(module-serial.test.ts)와 같은 표 ──
GOLDEN = [
    ((0x00000000, 0x00000000), "8DXUGF", "1e3a656f"),
    ((0xDEADBEEF, 0x12345678), "DBUFWA", "3009eafa"),
    ((0xFFFFFFFF, 0xFFFFFFFF), "SQAQ9R", "678bed7f"),
]


def selftest() -> int:
    failures = 0
    for (d0, d1), want_text, want_bin in GOLDEN:
        text, binhex = compute(d0, d1)
        ok = text == want_text and binhex == want_bin
        print(f"  {'ok  ' if ok else 'FAIL'}  DEVICEID={d0:08X},{d1:08X} "
              f"→ {text} / {binhex}" + ("" if ok else f"  (기대 {want_text} / {want_bin})"))
        failures += 0 if ok else 1
    print(f"\n{len(GOLDEN) - failures}/{len(GOLDEN)} 통과")
    return 1 if failures else 0


def main() -> int:
    ap = argparse.ArgumentParser(description="BINU 모듈 번호 계산 (각인용)")
    ap.add_argument("--device-id", nargs=2, metavar=("WORD0", "WORD1"),
                    help="FICR.DEVICEID 워드 두 개 (16진수). 생략하면 보드에서 읽는다")
    ap.add_argument("--selftest", action="store_true",
                    help="골든 벡터 자체 검증 (앱·펌웨어와 일치하는지)")
    ap.add_argument("--row", metavar="LABEL",
                    help="module_registry.md 에 붙일 표 한 줄로 출력 (LABEL = 보드 이름)")
    args = ap.parse_args()

    if args.selftest:
        return selftest()

    if args.device_id:
        d0, d1 = (int(w, 16) for w in args.device_id)
    else:
        d0, d1 = read_device_id_from_board()

    text, binhex = compute(d0, d1)
    if binhex == "00000000":
        sys.exit("파생 번호가 예약값 000000 입니다. 이 칩은 각인/출하하지 말고 "
                 "다른 모듈로 교체하세요.")
    if args.row:
        # module_registry.md 표 형식 — 그대로 붙여 넣는다.
        print(f"| {args.row} | {d0:08X} {d1:08X} | {text} | {binhex} |  | {date.today().isoformat()} |")
        return 0
    print(f"DEVICEID : {d0:08X} {d1:08X}")
    print(f"각인 번호 : {text}")
    print(f"광고 4B  : {binhex}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
