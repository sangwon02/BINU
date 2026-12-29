/**
 * Option B · 이 폰의 **device 키쌍** (Phase 3 · 소유자 바인딩).
 *
 * 정본: docs/PHASE3_MODULE_BINDING_FSM.md § 5.2 · § 9.
 *
 * ## 무엇인가
 *
 * 모듈에게 "나는 이 폰이다" 를 증명하는 Ed25519 키쌍이다. 모듈은 이 키의 **공개키**
 * 를 `AUTHORIZED_DEVICE_PUB` 슬롯에 저장하고, 매 세션 0x11 에서 서명을 검증한다.
 *
 * ## 왜 "소유자 개인키" 가 아닌가
 *
 * 이 키는 **폰을 떠나지 않는다.** 기기를 바꿔도 옮기지 않는다 — 새 폰은 자기 키쌍을
 * 새로 만들고, 옛 폰이 "이 새 공개키를 인가한다" 고 서명해 준다 (0x71 CLAIM_OWNER).
 * 그래서 서버나 클라우드에 맡길 비밀이 애초에 존재하지 않고, 서버가 털려도 이 키는
 * 유출되지 않는다.
 *
 * 옮길 필요가 없다는 성질 덕분에 **가장 강한 보관 방식**을 쓸 수 있다.
 *
 * ## 보관 위치
 *
 * 1순위 · `BinuIdentity` 네이티브 모듈 (Android Keystore / iOS Keychain · 하드웨어 KEK).
 *          시드가 JS 로 나오지 않고 서명이 네이티브 안에서 일어난다.
 * 2순위 · SecureStore 에 저장된 32B 시드 (Expo Go · Jest · 미빌드 dev).
 *
 * ⚠️ 2순위 fallback 을 `MockIdentityKeyProvider` 로 하면 **안 된다.** 그쪽은 호출할
 * 때마다 새 키쌍을 만들기 때문에, 앱을 재시작할 때마다 device_pub 이 바뀌어 모듈이
 * 매번 "다른 폰" 으로 보고 S5(STRANGER) 로 떨어진다. 그래서 여기서는 SecureStore 에
 * 시드를 **영속**시키는 자체 fallback 을 둔다.
 *
 * ⚠️ 그리고 기존 레거시 경로(`ble/module-identity.ts`)처럼 **평문 hex 를 SecureStore
 * 에 두는 패턴을 따라가지 않는다** — 그건 실제 인증에 쓰이지 않는 값이라 방치됐지만,
 * 이 키는 진짜 자격증명이다. 네이티브가 있으면 반드시 네이티브를 쓴다.
 */

import * as SecureStore from 'expo-secure-store';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';

import { NativeIdentityKeyProvider } from '@/crypto/normal/identity';

/**
 * 네이티브 keystore alias. 일반채팅 신원키(`binu.identity.ed25519.v1`)와 **별개 슬롯**
 * 이다 — 역할이 다르고(모듈 인증 vs X3DH) 수명 정책도 다르다.
 */
export const DEVICE_KEY_ALIAS = 'binu.module.device.ed25519.v1';

/** 네이티브 미가용 시 fallback · SecureStore 시드 슬롯. */
const SS_DEVICE_SEED_HEX = 'binu.module.device.seed.v1';

/** Ed25519 공개키·시드 길이. */
export const DEVICE_PUB_LEN = 32;

/**
 * 이 폰의 device 키. 구현이 네이티브인지 소프트웨어인지는 호출자가 몰라도 된다.
 */
export interface DeviceKey {
  /** 32B Ed25519 공개키. 모듈에 인가 대상으로 등록되는 값. */
  publicKey(): Promise<Uint8Array>;
  /** 64B raw Ed25519 서명. */
  sign(message: Uint8Array): Promise<Uint8Array>;
  /** 하드웨어 KEK 뒤에 있는지 (진단·UI 표시용). */
  isHardwareBacked(): boolean;
}

class NativeDeviceKey implements DeviceKey {
  private readonly provider = new NativeIdentityKeyProvider(DEVICE_KEY_ALIAS);

  async publicKey(): Promise<Uint8Array> {
    return this.provider.identityPub();
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    return this.provider.sign(message);
  }

  isHardwareBacked(): boolean {
    return true;
  }
}

class SoftwareDeviceKey implements DeviceKey {
  private seed: Uint8Array | null = null;

  private async loadSeed(): Promise<Uint8Array> {
    if (this.seed !== null) return this.seed;
    let hex = await SecureStore.getItemAsync(SS_DEVICE_SEED_HEX);
    if (hex === null || hex.length !== DEVICE_PUB_LEN * 2) {
      // 손상되었거나 없으면 새로 만든다. 손상 케이스에서 그냥 두면 매 부팅마다
      // 파싱 실패로 앱이 멈추므로, 재생성 후 진행한다 (새 등록이 필요해질 뿐이다).
      const fresh = ed25519.utils.randomSecretKey();
      hex = bytesToHex(fresh);
      await SecureStore.setItemAsync(SS_DEVICE_SEED_HEX, hex, {
        // ⚠️ ...THIS_DEVICE_ONLY · device 키는 폰을 떠나면 안 된다. 그냥
        // AFTER_FIRST_UNLOCK 이면 iOS 암호화 백업으로 새 폰에 복원되어 모듈이 그
        // 폰을 OWNER 로 오인하고 QR 인수를 우회한다 (네이티브 경로와 동일 이유).
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
      fresh.fill(0);
    }
    this.seed = hexToBytes(hex);
    return this.seed;
  }

  async publicKey(): Promise<Uint8Array> {
    return ed25519.getPublicKey(await this.loadSeed());
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    return ed25519.sign(message, await this.loadSeed());
  }

  isHardwareBacked(): boolean {
    return false;
  }
}

let cached: DeviceKey | null = null;

/**
 * 이 폰의 device 키를 얻는다. 프로세스 수명 동안 캐시된다.
 *
 * 네이티브가 있으면 반드시 네이티브를 쓴다 — 소프트웨어 fallback 으로 조용히
 * 내려가면 하드웨어 보호가 사라진 것을 아무도 모르게 된다.
 */
export function getDeviceKey(): DeviceKey {
  if (cached !== null) return cached;
  if (NativeIdentityKeyProvider.isAvailable()) {
    cached = new NativeDeviceKey();
  } else {
    const isJest = typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
    // ⚠️ release 에서는 소프트웨어 키로 **조용히 내려가지 않는다** (2026-08-29 Codex ①).
    //
    // device 키는 "이 폰" 을 증명하는 값이고, 바인딩·인수 설계 전체가 이 키를
    // 백업·복사로 옮길 수 없다는 전제 위에 서 있다. 네이티브 링크가 빠진 release
    // 빌드에서 SecureStore 시드로 내려가면 그 전제가 깨진 채 모듈이 등록되는데,
    // 경고 로그는 아무도 못 본다. 그래서 fail-closed — 빌드 문제를 여기서 드러낸다.
    if (!__DEV__ && !isJest) {
      throw new Error(
        'device key: BinuIdentity 네이티브 모듈이 없습니다 · release 는 소프트웨어 키를 ' +
          '허용하지 않습니다 (네이티브 링크 확인 필요)',
      );
    }
    console.warn(
      '[option-b] device key · BinuIdentity 네이티브 미가용 · SecureStore 시드 fallback ' +
        '(하드웨어 보호 없음 · dev/Jest 전용 경로)',
    );
    cached = new SoftwareDeviceKey();
  }
  return cached;
}

/**
 * 테스트·로그아웃용 리셋. 캐시만 비우며 저장된 키는 지우지 않는다 —
 * device 키를 지우면 모듈이 이 폰을 더는 인가된 기기로 보지 않게 되어
 * (S5 STRANGER) 기기 인수 절차를 다시 밟아야 한다.
 */
export function __resetDeviceKeyCache(): void {
  cached = null;
}
