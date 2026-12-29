import { BleManager, State, type Device, type Subscription } from 'react-native-ble-plx';

import { fromBase64, toBase64 } from '@/crypto/encoding';

import {
  CHAR_UUID,
  NOTIFY_SETUP_ORDER,
  REQUESTED_MTU,
  SERVICE_UUID,
  TIMEOUTS,
} from './ble-constants';

/**
 * BLE GATT transport for the module session, ported from `BleGattClient.kt` onto
 * `react-native-ble-plx`. ble-plx serializes native GATT ops and writes the CCCD
 * itself when you `monitorCharacteristicForService`, so the Kotlin manual op
 * queue + sequential CCCD setup collapse into a few awaits here.
 *
 * Handshake steps are request→response: the session `write`s a frame and then
 * `nextNotification`s the reply on the same/next characteristic. Notifications
 * that arrive before anyone waits are buffered per characteristic so a fast
 * module reply is never dropped.
 */

interface CharChannel {
  buffer: Uint8Array[];
  waiter: {
    resolve: (v: Uint8Array) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null;
}

/**
 * Delay before retrying an encrypted characteristic op after Android surfaces
 * the Just-Works pairing dialog. The dialog is async — the write returns an
 * INSUFFICIENT_AUTHENTICATION/ENCRYPTION error immediately; we wait for the
 * user to tap 확인 then retry. Chosen empirically; longer than the OS's own
 * pairing settle (~1–2s) with room for a slow tap.
 */
const BOND_RETRY_DELAY_MS = 8_000;

/**
 * Match the scanned peripheral against the module's identity — used when we
 * cannot rely on Android's ScanFilter to pre-filter by 128-bit UUID (see
 * BleGattClient.scan). Prefer `serviceUUIDs`; fall back to the advertised
 * name prefix `BINU3` for firmware that omits UUIDs from the primary
 * advertisement (some builds put them only in the scan response).
 */
function isModuleAdvertisement(device: Device, targetUuid: string): boolean {
  const uuids = device.serviceUUIDs;
  if (uuids && uuids.some((u) => u.toLowerCase() === targetUuid)) return true;
  const name = device.name ?? device.localName ?? '';
  return name.toUpperCase().startsWith('BINU3');
}

export class BleGattClient {
  private readonly manager: BleManager;
  private device: Device | null = null;
  private readonly subscriptions: Subscription[] = [];
  private readonly channels = new Map<string, CharChannel>();
  private readonly pushListeners = new Map<string, (bytes: Uint8Array) => void>();

  constructor(manager?: BleManager) {
    this.manager = manager ?? new BleManager();
    for (const uuid of NOTIFY_SETUP_ORDER) {
      this.channels.set(uuid.toLowerCase(), { buffer: [], waiter: null });
    }
  }

  get deviceId(): string | null {
    return this.device?.id ?? null;
  }

  /** Wait until the adapter is powered on (or throw after the discovery window). */
  async ensurePoweredOn(): Promise<void> {
    const current = await this.manager.state();
    if (current === State.PoweredOn) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sub.remove();
        reject(new Error('Bluetooth is not powered on.'));
      }, TIMEOUTS.discovery);
      const sub = this.manager.onStateChange((state) => {
        if (state === State.PoweredOn) {
          clearTimeout(timer);
          sub.remove();
          resolve();
        }
      }, true);
    });
  }

  /**
   * Scan for the module's service. When a bonded address is known we resolve on
   * that exact device; otherwise the first advertiser of {@link SERVICE_UUID}.
   * Rejects after {@link TIMEOUTS.discovery}. Always stops the scan on settle.
   *
   * ble-plx's 128-bit-UUID pre-filter is flaky on some Samsung phones (the
   * OS ScanFilter drops the peripheral even when it advertises the exact UUID
   * — nRF Connect sees it, our filtered scan does not). We scan unfiltered
   * and match either serviceUUIDs (best) OR the module's advertised name
   * prefix as a fallback. Slightly noisier during the ~12s discovery window
   * but self-heals the platform bug.
   */
  scan(addressHint: string | null): Promise<Device> {
    const targetUuid = SERVICE_UUID.toLowerCase();
    return new Promise<Device>((resolve, reject) => {
      const timer = setTimeout(() => {
        void this.manager.stopDeviceScan();
        reject(new Error('Module not found (scan timed out).'));
      }, TIMEOUTS.discovery);

      // addressHint is used as a PREFERENCE, not a filter — a stale binding
      // pointing to an old MAC would otherwise block a re-flashed module from
      // being enrolled. Fall back to the identity-based match (service UUID +
      // name) if the hinted device isn't seen; the fingerprint check inside
      // authenticate() still catches a wrong module.
      //
      // allowDuplicates:true so both the primary advertisement AND the scan
      // response fire the callback — Zephyr puts the shortened name in the
      // primary and the full 'BINU3-Lite-v2-A' plus service UUIDs in the scan
      // response. ble-plx aggregates by device.id so name/serviceUUIDs fill
      // in after the second frame; the identity check catches it either way.
      this.manager.startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
        if (error) {
          clearTimeout(timer);
          void this.manager.stopDeviceScan();
          reject(error);
          return;
        }
        if (!device) return;
        const hintMatch = addressHint !== null && device.id === addressHint;
        if (!hintMatch && !isModuleAdvertisement(device, targetUuid)) return;
        clearTimeout(timer);
        void this.manager.stopDeviceScan();
        resolve(device);
      });
    });
  }

  /** Connect + negotiate MTU (best-effort) + discover services, then wire notifications. */
  async connect(device: Device): Promise<void> {
    const connected = await device.connect();
    try {
      await connected.requestMTU(REQUESTED_MTU);
    } catch {
      // MTU negotiation may be rejected — fall back to the default (Kotlin parity).
    }
    this.device = await connected.discoverAllServicesAndCharacteristics();
    this.startNotifications();
  }

  private startNotifications(): void {
    const device = this.device;
    if (!device) return;
    for (const uuid of NOTIFY_SETUP_ORDER) {
      const sub = device.monitorCharacteristicForService(SERVICE_UUID, uuid, (error, char) => {
        if (error) {
          // CCCD write can fail with INSUFFICIENT_AUTHENTICATION/ENCRYPTION on
          // the new pairing-enforced firmware (작업 C). The error surfaces once
          // per subscription attempt; nothing to retry here — the higher-level
          // auth flow does the WRITE that triggers Android's Just-Works dialog,
          // and after bonding a subsequent connect() re-runs startNotifications
          // with encryption already up, so this callback fires normally.
          return;
        }
        if (!char?.value) return;
        this.deliver(uuid.toLowerCase(), fromBase64(char.value));
      });
      this.subscriptions.push(sub);
    }
  }

  /**
   * True when a ble-plx op failed because Android requires the peer to be
   * bonded (SMP paired) before the characteristic can be accessed. Detected by
   * ble-plx's Android error message — `errorCode` isn't specific enough on
   * v3.5 for this case.
   */
  private isEncryptionError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /INSUFFICIENT_AUTHENTICATION|INSUFFICIENT_ENCRYPTION|authentication|encryption/i.test(
      msg,
    );
  }

  /**
   * 모듈이 지금 광고 중인지만 짧게 확인한다 (연결하지 않음).
   *
   * 전원이 끊긴 모듈은 광고를 할 수 없으므로, 짧은 스캔에서 안 보이는 것은
   * "정말 사라졌다"는 확정적 증거다. 반대로 순간적인 GATT 드롭이면 펌웨어가
   * 곧바로 빠른 광고(100~150ms)로 돌아오므로 이 창 안에 반드시 잡힌다.
   *
   * 스캔 자체가 실패하면(블루투스 꺼짐·권한 등) `true` 로 답한다 — 부재를
   * 확인하지 못한 것이지 부재가 확인된 게 아니므로, 호출부가 기존 디바운스
   * 경로로 안전하게 되돌아가게 한다.
   */
  /** 진행 중인 스캔을 즉시 중단한다 (프로브 스캔이 연결 스캔을 막지 않도록). */
  stopScan(): void {
    void this.manager.stopDeviceScan();
  }

  probePresence(addressHint: string | null, timeoutMs: number): Promise<boolean> {
    const targetUuid = SERVICE_UUID.toLowerCase();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (found: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void this.manager.stopDeviceScan();
        resolve(found);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      try {
        this.manager.startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
          if (error) {
            finish(true); // 확인 실패 → 부재로 단정하지 않는다
            return;
          }
          if (!device) return;
          const hintMatch = addressHint !== null && device.id === addressHint;
          if (!hintMatch && !isModuleAdvertisement(device, targetUuid)) return;
          finish(true);
        });
      } catch {
        finish(true);
      }
    });
  }

  /**
   * Register an unsolicited-notification listener for one characteristic.
   *
   * Handshake channels are request→response: the session writes, then awaits the
   * reply. A module-initiated push (DETACH_IMMINENT) has no waiter, so it would
   * sit in `buffer` and be mistaken for the NEXT request's reply. Characteristics
   * registered here bypass the buffer entirely and go straight to the listener.
   */
  onNotification(charUuid: string, listener: (bytes: Uint8Array) => void): void {
    this.pushListeners.set(charUuid.toLowerCase(), listener);
  }

  private deliver(charUuid: string, bytes: Uint8Array): void {
    const push = this.pushListeners.get(charUuid);
    if (push) {
      push(bytes);
      return;
    }
    const channel = this.channels.get(charUuid);
    if (!channel) return;
    if (channel.waiter) {
      clearTimeout(channel.waiter.timer);
      const { resolve } = channel.waiter;
      channel.waiter = null;
      resolve(bytes);
    } else {
      channel.buffer.push(bytes);
    }
  }

  /**
   * Write-with-response to a characteristic (serialized natively by ble-plx).
   *
   * Firmware 작업 C requires all 5 auth/kek/enroll characteristics to be
   * accessed over an encrypted link, so the FIRST write of an unbonded session
   * fails with INSUFFICIENT_AUTHENTICATION — but Android auto-shows the
   * Just-Works pairing dialog in that same moment. We swallow the first
   * error, wait for the user to accept, and retry once. Subsequent writes on
   * the bonded connection go through directly.
   */
  async write(charUuid: string, bytes: Uint8Array): Promise<void> {
    if (!this.device) throw new Error('Not connected.');
    const b64 = toBase64(bytes);
    try {
      await this.device.writeCharacteristicWithResponseForService(SERVICE_UUID, charUuid, b64);
    } catch (err) {
      if (!this.isEncryptionError(err) || !this.device) throw err;
      await new Promise((resolve) => setTimeout(resolve, BOND_RETRY_DELAY_MS));
      if (!this.device) throw new Error('Session torn down while waiting for pairing.');
      await this.device.writeCharacteristicWithResponseForService(SERVICE_UUID, charUuid, b64);
    }
  }

  /** Read a characteristic value (used for the liveness probe on AUTH_CERT). */
  async read(charUuid: string): Promise<Uint8Array> {
    if (!this.device) throw new Error('Not connected.');
    const char = await this.device.readCharacteristicForService(SERVICE_UUID, charUuid);
    return char.value ? fromBase64(char.value) : new Uint8Array(0);
  }

  /** Resolve with the next notification frame on `charUuid` (buffered or awaited). */
  nextNotification(charUuid: string, timeoutMs: number): Promise<Uint8Array> {
    const key = charUuid.toLowerCase();
    const channel = this.channels.get(key);
    if (!channel) return Promise.reject(new Error(`No channel for ${charUuid}.`));
    const buffered = channel.buffer.shift();
    if (buffered) return Promise.resolve(buffered);
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        channel.waiter = null;
        reject(new Error(`Timed out waiting for a response on ${charUuid}.`));
      }, timeoutMs);
      channel.waiter = { resolve, reject, timer };
    });
  }

  /** Register a disconnect listener (session → fail/relock). */
  onDisconnected(listener: () => void): void {
    this.device?.onDisconnected(() => listener());
  }

  /** Tear everything down: reject pending waiters, drop subscriptions, disconnect. */
  async teardown(): Promise<void> {
    for (const channel of this.channels.values()) {
      if (channel.waiter) {
        clearTimeout(channel.waiter.timer);
        channel.waiter.reject(new Error('Session torn down.'));
        channel.waiter = null;
      }
      channel.buffer.length = 0;
    }
    this.pushListeners.clear();
    for (const sub of this.subscriptions) sub.remove();
    this.subscriptions.length = 0;
    const device = this.device;
    this.device = null;
    if (device) {
      try {
        await device.cancelConnection();
      } catch {
        // Already gone — nothing to cancel.
      }
    }
    // BleManager is intentionally NOT destroyed here — it's expensive to
    // recreate and destroying it strands the cached BleModuleSession in
    // module-session-provider (next connect() would call state() on a dead
    // manager → "BleManager was destroyed"). The manager lives for the
    // lifetime of this BleGattClient instance across teardown/reconnect.
  }

  /** The AUTH_CERT characteristic — the handshake's first write + liveness read. */
  static readonly certChar = CHAR_UUID.authCert;

  /** The generic notify characteristic — module-initiated pushes only. */
  static readonly notifyChar = CHAR_UUID.notify;
}
