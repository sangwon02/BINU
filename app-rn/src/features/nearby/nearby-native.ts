import { requireOptionalNativeModule } from 'expo-modules-core';
import { PermissionsAndroid, Platform } from 'react-native';

/**
 * 주변 친구 찾기 브리지 — `modules/binu-nearby`(안드로이드 Kotlin · iOS Swift).
 *
 * Find 화면이 열려 있는 동안만 내 username 을 BLE 로 알리고, 같은 신호를 듣는다. username 은 친구
 * QR(`binu://find?u=`)에 싣는 것과 같은 공개 식별자다 — QR 처럼 "친구 추가 진입점" 일 뿐이다
 * (`friend-qr/qr-model.ts` 의 같은 판단). 서로 친구가 되려면 상대도 나를 추가해야 하고, 비공개
 * 계정은 상대가 수락해야 추가된다(2026-10-29 한쪽 추가).
 *
 * 보안 모듈 BLE(`features/module/`)와는 섞지 않는다 — 스캐너도 따로 쓴다(네이티브 주석).
 */

/** 네이티브가 알리는 상태. 경고(listenOnly…)는 "찾는 중" 뒤에 온다. */
export const NEARBY_NATIVE_STATE = {
  searching: 'searching',
  poweredOff: 'poweredOff',
  /** 블루투스가 다시 켜졌다(안드로이드) — JS 가 스캔 예산을 거쳐 다시 시작한다(2026-10-30). */
  poweredOn: 'poweredOn',
  unauthorized: 'unauthorized',
  unsupported: 'unsupported',
  /** 이 기기는 알리기를 못 한다 — 듣기만. */
  listenOnly: 'listenOnly',
  /** username 이 신호에 못 실을 만큼 길다 — 듣기만. */
  listenOnlyName: 'listenOnlyName',
} as const;

export interface NearbyPeerEvent {
  username: string;
  rssi: number;
}

export interface NearbyStateEvent {
  /** `NEARBY_NATIVE_STATE` 값, 또는 `advertiseFailed:<code>` · `scanFailed:<code>`. */
  state: string;
}

export interface NearbyNativeModule {
  isSupported(): boolean;
  start(username: string): void;
  stop(): void;
  addListener(event: 'onPeer', listener: (e: NearbyPeerEvent) => void): { remove(): void };
  addListener(event: 'onState', listener: (e: NearbyStateEvent) => void): { remove(): void };
}

const native = requireOptionalNativeModule<NearbyNativeModule>('BinuNearby');

/** 네이티브 모듈 — 이 빌드에 없으면(예전 APK · 테스트) null. */
export function nearbyNative(): NearbyNativeModule | null {
  return native;
}

/** 방금 받은 권한 답을 다시 쓰는 시간 — 권한 창이 앱을 잠깐 뒤로 보냈다 돌아온 사이(아래 주석). */
export const NEARBY_PERMISSION_ANSWER_REUSE_MS = 5_000;

let pendingAsk: Promise<boolean> | null = null;
let lastAnswer: { granted: boolean; at: number } | null = null;

/** 테스트 격리용 — 프로덕션에서 부르지 않는다. */
export function __resetNearbyPermissionMemo(): void {
  pendingAsk = null;
  lastAnswer = null;
}

function wantedPermissions() {
  const api =
    typeof Platform.Version === 'number' ? Platform.Version : parseInt(Platform.Version, 10);
  return api >= 31
    ? [
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      ]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
}

/**
 * 안드로이드 런타임 권한. 12+ 는 스캔 · 알리기 · 연결, 11 이하는 위치(BLE 스캔 결과가 위치
 * 권한 뒤에 있다). iOS 는 처음 쓸 때 시스템이 직접 묻는다.
 *
 * 권한 창을 두 번 띄우지 않는다 (2026-10-30). 창이 뜨면 앱이 잠깐 뒤로 가고(Find 화면이 찾기를 끈다)
 * 돌아오면 다시 켜면서 또 물었다 — "거부" 를 누르면 같은 창이 바로 다시 떴고, 두 번째 거부부터는
 * 영구 거부가 됐다. 그래서
 *   - 이미 다 허용돼 있으면 묻지 않는다(`check`).
 *   - 묻는 중이면 그 답을 같이 기다린다.
 *   - 방금(몇 초 안) 받은 답은 그대로 쓴다.
 */
export async function ensureNearbyPermissions(now: () => number = Date.now): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const wanted = wantedPermissions();
  try {
    const held = await Promise.all(wanted.map((p) => PermissionsAndroid.check(p)));
    if (held.every(Boolean)) return true;
  } catch {
    // 확인이 실패하면 아래에서 묻는다.
  }
  if (pendingAsk) return pendingAsk;
  if (lastAnswer && now() - lastAnswer.at < NEARBY_PERMISSION_ANSWER_REUSE_MS) {
    return lastAnswer.granted;
  }
  pendingAsk = (async () => {
    try {
      const result = await PermissionsAndroid.requestMultiple(wanted);
      return wanted.every((p) => result[p] === PermissionsAndroid.RESULTS.GRANTED);
    } catch {
      return false;
    }
  })();
  try {
    const granted = await pendingAsk;
    lastAnswer = { granted, at: now() };
    return granted;
  } finally {
    pendingAsk = null;
  }
}
