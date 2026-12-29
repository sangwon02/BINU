// Jest mock for react-native-ble-plx — the real package ships Flow/native source
// jest-expo can't parse, and no test exercises live BLE. Stubs are enough for the
// module-session provider import chain to load. (Node-module mocks in the root
// __mocks__ dir are applied automatically, no jest.mock() call needed.)

const State = {
  Unknown: 'Unknown',
  Resetting: 'Resetting',
  Unsupported: 'Unsupported',
  Unauthorized: 'Unauthorized',
  PoweredOff: 'PoweredOff',
  PoweredOn: 'PoweredOn',
};

class BleManager {
  state() {
    return Promise.resolve(State.PoweredOff);
  }
  onStateChange() {
    return { remove() {} };
  }
  startDeviceScan() {}
  stopDeviceScan() {
    return Promise.resolve();
  }
  destroy() {}
}

class Device {}
class Characteristic {}
class BleError extends Error {}

// ⚠️ enum 은 **런타임 값**이다 — 타입이 아니라서 여기 없으면 이걸 쓰는 모듈이
// 로드되는 순간 `undefined.LowLatency` 로 죽는다. 타입체크는 `.d.ts` 만 보므로
// 통과해 버려서, 깨진 걸 테스트에서만 알게 된다 (2026-09-13에 실제로 그랬다).
// 값은 실제 패키지(`src/index.d.ts`)와 같아야 한다 — 안드로이드로 그대로 넘어간다.
const ScanMode = {
  Opportunistic: -1,
  LowPower: 0,
  Balanced: 1,
  LowLatency: 2,
};

const ScanCallbackType = {
  AllMatches: 1,
  FirstMatch: 2,
  MatchLost: 4,
};

// 연결 직후 HIGH · ready 뒤 BALANCED (real-secret-module-client.ts · 안드로이드 전용).
const ConnectionPriority = {
  Balanced: 0,
  High: 1,
  LowPower: 2,
};

module.exports = {
  BleManager,
  Device,
  Characteristic,
  BleError,
  State,
  ScanMode,
  ScanCallbackType,
  ConnectionPriority,
};
