#!/usr/bin/env python3
"""Compile production C using host I/O adapters, OpenSSL and sanitizers. No SDK required."""
import os
from pathlib import Path
import shlex
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
FIRMWARE = HERE.parent.parent


def main() -> None:
    # Host CSPRNG emits these fixed bytes; firmware must return the stored key unchanged.
    author = bytes(range(32))

    with tempfile.TemporaryDirectory(prefix="binu-room-tests-") as temp:
        tmp = Path(temp)
        for header in ("zephyr/kernel.h", "zephyr/bluetooth/conn.h", "zephyr/random/random.h",
                       "zephyr/device.h", "zephyr/drivers/entropy.h", "zephyr/drivers/gpio.h",
                       "zephyr/sys/poweroff.h", "zephyr/sys/reboot.h", "hal/nrf_gpio.h",
                       "zephyr/fs/nvs.h", "zephyr/logging/log.h", "zephyr/logging/log_ctrl.h",
                       "zephyr/sys/atomic.h", "zephyr/fatal.h", "zephyr/drivers/hwinfo.h",
                       "zephyr/sys/crc.h", "app_version.h",
                       "zephyr/storage/flash_map.h", "zephyr/drivers/flash.h",
                       "psa/crypto.h", "psa/crypto_extra.h", "mbedtls/platform_util.h"):
            path = tmp / header
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('#include "host.h"\n')
        (tmp / "expected.h").write_text("\n".join(
            f"static const uint8_t expected_{name}[] = {{{','.join(map(str, value))}}};"
            for name, value in (("author", author),)))

        prefix = os.environ.get("OPENSSL_PREFIX")
        if not prefix and Path("/opt/homebrew/opt/openssl@3").exists():
            prefix = "/opt/homebrew/opt/openssl@3"
        flags = [f"-I{prefix}/include", f"-L{prefix}/lib", "-lcrypto"] if prefix else ["-lcrypto"]
        compiler = shlex.split(os.environ.get("CC", "clang"))
        command = compiler + ["-std=c11", "-D_POSIX_C_SOURCE=200809L", "-Wall", "-Wextra", "-Werror",
                              "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-g", "-pthread",
                              f"-I{tmp}", f"-I{HERE}", f"-I{FIRMWARE / 'include'}",
                              "-include", str(HERE / "host.h"), str(HERE / "host.c"),
                              str(HERE / "test_room_author.c"), "-o", str(tmp / "test")] + flags
        # Model Zephyr's generated config for the host-only API adapter.
        secure_command = command + ["-DCONFIG_CSPRNG_ENABLED=1"]
        subprocess.run(secure_command, check=True)
        subprocess.run([str(tmp / "test")], check=True)
        binding_command = [str(HERE / "test_owner_binding.c")
                           if arg == str(HERE / "test_room_author.c") else arg
                           for arg in secure_command]
        subprocess.run(binding_command, check=True)
        subprocess.run([str(tmp / "test")], check=True)
        hall_command = [str(HERE / "test_hall_sensor.c")
                        if arg == str(HERE / "test_room_author.c") else arg
                        for arg in secure_command]
        subprocess.run(hall_command, check=True)
        subprocess.run([str(tmp / "test")], check=True)
        identity_command = [str(HERE / "test_module_identity.c")
                            if arg == str(HERE / "test_room_author.c") else arg
                            for arg in secure_command]
        subprocess.run(identity_command, check=True)
        subprocess.run([str(tmp / "test")], check=True)
        # 고장 기록은 NVS · 리셋 원인을 직접 흉내 내므로 host.c 없이 돈다.
        fault_command = [str(HERE / "test_fault_log.c") if arg == str(HERE / "test_room_author.c")
                         else arg for arg in secure_command if arg != str(HERE / "host.c")]
        subprocess.run(fault_command, check=True)
        subprocess.run([str(tmp / "test")], check=True)
        for flags, diagnostic in (
            (["-DCONFIG_CSPRNG_ENABLED=1", "-DCONFIG_TEST_CSPRNG_GENERATOR=1"],
             "BINU forbids CONFIG_TEST_CSPRNG_GENERATOR"),
            ([], "BINU requires CONFIG_CSPRNG_ENABLED"),
        ):
            rejected = subprocess.run(command + flags, capture_output=True, text=True)
            if rejected.returncode == 0 or diagnostic not in rejected.stderr:
                raise RuntimeError(f"Unsafe RNG build was not rejected: {diagnostic}\n{rejected.stderr}")
        print("PASS: test CSPRNG and disabled CSPRNG configurations fail compilation")
    print("PASS: stored K_author returned unchanged through authenticated BLE response")


if __name__ == "__main__":
    main()
