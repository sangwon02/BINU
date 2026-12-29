/**
 * 테스트 지원 — 가짜 BLE 라디오 + 가짜 BINU 펌웨어 (암호는 실제 X25519 · Ed25519 · HKDF · AES-GCM).
 *
 * 2026-11-14 재연결 조사에서 만든 시뮬레이터를 회귀 테스트용으로 옮겼다. 실제
 * `RealSecretModuleClient`(iOS 경로) · `useSecretModuleBootstrap` · store 를 이 위에서 돌린다.
 * 펌웨어 연결 감시(link guard)는 모델링하지 않는다 — 앱 쪽 동작만 본다.
 *
 * Mirrors the firmware contract the app depends on:
 *  - Char 1 AUTH_INIT (0x10) / AUTH_VERIFY (0x11) with real X25519 + Ed25519 + HKDF.
 *  - Sealed Char 2/3/7 ops with the implicit-counter AES-GCM nonce (firmware decrypts — and so
 *    consumes a2m — even for gate-rejected ops, and seals every response).
 *  - Liveness ping every 800 ms (5 B plain), sealed DETACH_IMMINENT, 300 ms hall confirm,
 *    +150 ms disconnect, +200 ms System OFF, SENSE wake = full reset + boot + advertise.
 *  - CONFIG_BT_MAX_CONN=1: a connected module does not advertise.
 *  - ble-plx 3.5.1 monitor semantics: `remove()` only drops the JS listener; the native monitor
 *    promise still rejects into the listener when the link drops.
 *  - iOS pending connect: connectToDevice(id) with no options never times out; it completes
 *    when the module advertises.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromByteArray, toByteArray } from 'base64-js';

/** same bytes as real-secret-module-client buildAppAuthMsg (inlined to avoid a mock cycle) */
function buildAppAuthMsg(eA: Uint8Array, eM: Uint8Array, idPub: Uint8Array): Uint8Array {
  const d = new TextEncoder().encode('binu_ob_app_auth_v1');
  const out = new Uint8Array(d.length + 96);
  out.set(d, 0);
  out.set(eA, d.length);
  out.set(eM, d.length + 32);
  out.set(idPub, d.length + 64);
  return out;
}

export const UUID = {
  service: 'a1b2c3d4-5e6f-7890-1234-567890abcdef',
  auth: 'a1b2c3d4-0001-7890-1234-567890abcdef',
  kSeal: 'a1b2c3d4-0002-7890-1234-567890abcdef',
  kAuthor: 'a1b2c3d4-0003-7890-1234-567890abcdef',
  sign: 'a1b2c3d4-0004-7890-1234-567890abcdef',
  x3dh: 'a1b2c3d4-0005-7890-1234-567890abcdef',
  liveness: 'a1b2c3d4-0006-7890-1234-567890abcdef',
  ownership: 'a1b2c3d4-0007-7890-1234-567890abcdef',
} as const;

type CharName = Exclude<keyof typeof UUID, 'service'>;

const ST = {
  ok: 0x00,
  notConnected: 0x01,
  malformed: 0x04,
  authFail: 0x06,
  notBound: 0x07,
  alreadyBound: 0x08,
  notOwner: 0x09,
} as const;

function nonce(direction: 0 | 1, counter: bigint): Uint8Array {
  const n = new Uint8Array(12);
  n[0] = direction;
  let c = counter;
  for (let i = 0; i < 8; i += 1) {
    n[1 + i] = Number(c & 0xffn);
    c >>= 8n;
  }
  return n;
}

function eq(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export interface LogEntry {
  t: number;
  who: string;
  what: string;
}

export const trace: LogEntry[] = [];
export function log(who: string, what: string): void {
  trace.push({ t: Date.now(), who, what });
}

type MonitorCb = (err: unknown, c: { value: string | null } | null) => void;

interface MonitorEntry {
  cb: MonitorCb;
  jsListening: boolean;
  settled: boolean;
}

/** One GATT link. All characteristic handles belong to a link (ble-plx objects are per call). */
class Link {
  open = true;
  readonly monitors = new Map<CharName, MonitorEntry[]>();
  constructor(
    readonly module: FakeModule,
    readonly id: number,
  ) {}

  subscribed(name: CharName): boolean {
    return (this.monitors.get(name) ?? []).length > 0;
  }

  notify(name: CharName, bytes: Uint8Array): boolean {
    if (!this.open) return false;
    const entries = this.monitors.get(name) ?? [];
    if (entries.length === 0) return false; // CCCD not enabled → bt_gatt_notify -EINVAL → dropped
    if (radio.appSuspended) return true; // iOS foreground-only app suspended: JS never sees it
    for (const e of entries) {
      if (e.jsListening && !e.settled) e.cb(null, { value: fromByteArray(bytes) });
    }
    return true;
  }

  drop(reason: string): void {
    if (!this.open) return;
    this.open = false;
    const err = Object.assign(new Error(`Device ${this.module.id} was disconnected (${reason})`), {
      errorCode: 201,
    });
    // ble-plx: monitor promise rejects → listener(error) even if JS removed the subscription.
    const deliver = (): void => {
      for (const entries of this.monitors.values()) {
        for (const e of entries) {
          if (e.settled) continue;
          e.settled = true;
          e.cb(err, null);
        }
      }
    };
    if (radio.appSuspended) radio.deferred.push(deliver);
    else deliver();
  }
}

class FakeCharacteristic {
  constructor(
    readonly link: Link,
    readonly name: CharName,
  ) {}

  get uuid(): string {
    return UUID[this.name];
  }

  monitor(cb: MonitorCb): { remove(): void } {
    const entry: MonitorEntry = { cb, jsListening: true, settled: false };
    const list = this.link.monitors.get(this.name) ?? [];
    list.push(entry);
    this.link.monitors.set(this.name, list);
    if (!this.link.open) {
      entry.settled = true;
      setTimeout(() => cb(new Error('Device is not connected'), null), 0);
    }
    return {
      remove: () => {
        entry.jsListening = false;
      },
    };
  }

  writeWithoutResponse(b64: string): Promise<unknown> {
    if (!this.link.open) return Promise.reject(new Error('Device is not connected'));
    const bytes = toByteArray(b64);
    const link = this.link;
    const name = this.name;
    // radio latency ~ one connection event
    setTimeout(() => link.module.onWrite(link, name, bytes), link.module.writeLatencyMs);
    return Promise.resolve(this);
  }
}

/** The object ble-plx hands back from connect()/connectToDevice(). */
export class FakeDevice {
  constructor(
    readonly module: FakeModule,
    readonly link: Link | null,
  ) {}

  get id(): string {
    return this.module.id;
  }
  get rssi(): number {
    return this.module.rssi;
  }
  get manufacturerData(): string | null {
    return this.module.manufacturerDataB64();
  }

  connect(options?: { timeout?: number }): Promise<FakeDevice> {
    return radio.connectToDevice(this.module.id, options ?? {});
  }

  async discoverAllServicesAndCharacteristics(): Promise<FakeDevice> {
    await new Promise((r) => setTimeout(r, 30));
    if (this.link === null || !this.link.open) throw new Error('Device is not connected');
    return this;
  }

  async services(): Promise<unknown[]> {
    const link = this.link;
    if (link === null) throw new Error('no link');
    return [
      {
        uuid: UUID.service,
        characteristics: async () =>
          (Object.keys(UUID) as (keyof typeof UUID)[])
            .filter((k) => k !== 'service')
            .map((k) => new FakeCharacteristic(link, k as CharName)),
      },
    ];
  }

  async cancelConnection(): Promise<FakeDevice> {
    await radio.cancelDeviceConnection(this.module.id);
    return this;
  }

  async requestConnectionPriority(): Promise<FakeDevice> {
    return this;
  }
}

type Power = 'active' | 'detaching';
type RadioState = 'off' | 'booting' | 'advertising' | 'connected';

interface Session {
  stage: 'init' | 'ready';
  key: Uint8Array;
  eAPub: Uint8Array;
  eMPub: Uint8Array;
  a2m: bigint;
  m2a: bigint;
  peer: 'owner' | 'unbound' | 'stranger';
  devicePub: Uint8Array | null;
}

export class FakeModule {
  readonly identityPriv = ed25519.utils.randomSecretKey();
  readonly identityPub = ed25519.getPublicKey(this.identityPriv);
  readonly fingerprint: Uint8Array;
  readonly kSeal = new Uint8Array(32).fill(0x5a);
  binding: { devicePub: Uint8Array; accountHash: Uint8Array } | null = null;
  power: Power = 'active';
  state: RadioState = 'advertising';
  attached = true;
  boots = 1;
  link: Link | null = null;
  session: Session | null = null;
  writeLatencyMs = 15;
  bootMs = 600;
  /** per-op extra processing delay before the response notify (e.g. NVS GC) */
  opDelayMs = new Map<number, number>();
  /** ops whose response notify is lost (e.g. -ENOMEM after retries / -EINVAL) */
  dropResponseOps = new Set<number>();
  /** ops whose response is lost every time (firmware never answers, e.g. a contract bug) */
  dropAlwaysOps = new Set<number>();
  /** sealed requests that reached the module (any op, any result) */
  sealedWritesSeen = 0;
  faultRecords = 0;
  handled: string[] = [];
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private seq: ReturnType<typeof setTimeout>[] = [];
  private bootedAt = 0;
  private linkSeq = 0;

  constructor(
    readonly id: string,
    readonly serial: Uint8Array,
    public rssi = -45,
    readonly label = id,
  ) {
    this.fingerprint = sha256(this.identityPub).slice(0, 16);
    this.bootedAt = Date.now();
    radio.modules.push(this);
  }

  manufacturerDataB64(): string {
    const raw = new Uint8Array(2 + this.serial.length);
    raw[0] = 0xff;
    raw[1] = 0xff;
    raw.set(this.serial, 2);
    return fromByteArray(raw);
  }

  /** false while out of radio range (advertises, but no phone hears it) */
  visible = true;

  advertising(): boolean {
    return this.state === 'advertising' && this.visible;
  }

  /** walk out of range: supervision timeout drops the link, module re-advertises (P1 ACTIVE) unheard */
  rangeLoss(ms: number, supervisionMs = 6_000): void {
    this.visible = false;
    log(this.label, `out of range for ${ms} ms`);
    if (this.link !== null) {
      this.at(supervisionMs, () => this.onLinkDown('supervision timeout (range)'));
    }
    this.at(ms, () => {
      this.visible = true;
      log(this.label, 'back in range');
      radio.kick();
    });
  }

  /**
   * The firmware sealed a frame (m2a consumed) that never reached the app — e.g. DETACH_IMMINENT
   * bt_gatt_notify -ENOMEM with the detach then aborted (hall_sensor.c). The next sealed response
   * then fails its tag check on the phone.
   */
  consumeM2aSilently(): void {
    if (this.session !== null && this.session.stage === 'ready') {
      this.session.m2a += 1n;
      log(this.label, 'm2a consumed silently (sealed frame lost)');
    }
  }

  // ── link lifecycle ───────────────────────────────────────────────
  acceptConnection(): Link {
    this.linkSeq += 1;
    const link = new Link(this, this.linkSeq);
    this.link = link;
    this.state = 'connected';
    this.session = null;
    log(this.label, `connected link#${link.id}`);
    this.startPings();
    return link;
  }

  /** peripheral or central side ended the link */
  onLinkDown(reason: string): void {
    const link = this.link;
    if (link === null) return;
    this.link = null;
    this.session = null;
    this.stopPings();
    link.drop(reason);
    log(this.label, `disconnected (${reason})`);
    if (this.state === 'connected') {
      // firmware readvertise_allowed(): only while P1 ACTIVE
      this.state = this.power === 'active' ? 'advertising' : 'off';
      if (this.state === 'advertising') radio.kick();
    }
  }

  private startPings(): void {
    this.stopPings();
    this.pingTimer = setInterval(() => {
      const link = this.link;
      if (link === null) return;
      const up = (Date.now() - this.bootedAt) >>> 0;
      const p = new Uint8Array(5);
      p[0] = up & 0xff;
      p[1] = (up >> 8) & 0xff;
      p[2] = (up >> 16) & 0xff;
      p[3] = (up >>> 24) & 0xff;
      p[4] = 0;
      link.notify('liveness', p);
    }, 800);
  }

  private stopPings(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  // ── magnet ───────────────────────────────────────────────────────
  detach(): void {
    this.attached = false;
    log(this.label, 'magnet removed');
    this.at(300, () => {
      if (this.attached) return;
      this.power = 'detaching';
      // NOTIFY step
      const s = this.session;
      if (s !== null && s.stage === 'ready' && this.link !== null) {
        const ct = gcm(s.key, nonce(1, s.m2a)).encrypt(new Uint8Array([0x01, 0x61]));
        s.m2a += 1n;
        this.link.notify('liveness', ct);
        log(this.label, 'DETACH_IMMINENT sent');
      }
      this.at(150, () => {
        if (this.attached) return;
        this.onLinkDown('detach');
        this.state = 'off';
        this.at(200, () => {
          if (this.attached) return;
          this.state = 'off';
          log(this.label, 'System OFF');
        });
      });
    });
  }

  attach(): void {
    this.attached = true;
    log(this.label, 'magnet attached');
    if (this.power === 'detaching' && this.state !== 'off') {
      this.power = 'active';
      log(this.label, 'detach aborted (link kept)');
      return;
    }
    if (this.state === 'off') {
      this.clearSeq();
      this.state = 'booting';
      this.at(this.bootMs, () => {
        this.power = 'active';
        this.session = null;
        this.boots += 1;
        this.bootedAt = Date.now();
        this.state = 'advertising';
        log(this.label, `boot #${this.boots} · advertising`);
        radio.kick();
      });
    }
  }

  /** silent crash/reset while connected (fatal handler / WDT): phone only sees supervision timeout */
  crashAndReboot(supervisionMs: number): void {
    const link = this.link;
    this.link = null;
    this.session = null;
    this.stopPings();
    this.state = 'booting';
    log(this.label, 'CRASH → reboot');
    this.at(supervisionMs, () => link?.drop('supervision timeout'));
    this.at(this.bootMs, () => {
      this.boots += 1;
      this.bootedAt = Date.now();
      this.state = 'advertising';
      log(this.label, `boot #${this.boots} after crash · advertising`);
      radio.kick();
    });
  }

  private at(ms: number, fn: () => void): void {
    this.seq.push(setTimeout(fn, ms));
  }

  private clearSeq(): void {
    for (const t of this.seq) clearTimeout(t);
    this.seq = [];
  }

  // ── GATT writes ───────────────────────────────────────────────────
  onWrite(link: Link, name: CharName, bytes: Uint8Array): void {
    if (!link.open || this.link !== link) return;
    if (name === 'auth') {
      this.onAuthWrite(link, bytes);
      return;
    }
    this.onSealedWrite(link, name, bytes);
  }

  private respondPlain(link: Link, op: number, status: number, payload: Uint8Array): void {
    const frame = new Uint8Array(4 + payload.length);
    frame[0] = 0x01;
    frame[1] = op;
    frame[2] = status;
    frame[3] = payload.length;
    frame.set(payload, 4);
    const delay = this.opDelayMs.get(op) ?? 5;
    setTimeout(() => {
      if (this.link === link) link.notify('auth', frame);
    }, delay);
  }

  private onAuthWrite(link: Link, bytes: Uint8Array): void {
    const op = bytes[1];
    const payload = bytes.subarray(4);
    this.handled.push(`0x${op.toString(16)}`);
    if (op === 0x10) {
      const eAPub = payload.slice(0, 32);
      const eMPriv = x25519.utils.randomSecretKey();
      const eMPub = x25519.getPublicKey(eMPriv);
      const shared = x25519.getSharedSecret(eMPriv, eAPub);
      const key = hkdf(
        sha256,
        shared,
        new Uint8Array(32),
        new TextEncoder().encode('binu_ob_session_v1'),
        32,
      );
      const msg = new Uint8Array(64);
      msg.set(eMPub, 0);
      msg.set(sha256(eAPub), 32);
      const sig = ed25519.sign(msg, this.identityPriv);
      this.session = {
        stage: 'init',
        key,
        eAPub,
        eMPub,
        a2m: 0n,
        m2a: 0n,
        peer: 'unbound',
        devicePub: null,
      };
      const resp = new Uint8Array(144);
      resp.set(eMPub, 0);
      resp.set(this.fingerprint, 32);
      resp.set(this.identityPub, 48);
      resp.set(sig, 80);
      this.respondPlain(link, 0x10, ST.ok, resp);
      return;
    }
    if (op === 0x11) {
      const s = this.session;
      if (s === null || s.stage !== 'init' || !eq(s.eAPub, payload.slice(0, 32))) {
        this.respondPlain(link, 0x11, ST.authFail, new Uint8Array(0));
        return;
      }
      const devicePub = payload.slice(32, 64);
      const appSig = payload.slice(64, 128);
      const ok = ed25519.verify(
        appSig,
        buildAppAuthMsg(s.eAPub, s.eMPub, this.identityPub),
        devicePub,
      );
      if (!ok) {
        this.respondPlain(link, 0x11, ST.authFail, new Uint8Array(0));
        return;
      }
      s.stage = 'ready';
      s.devicePub = devicePub;
      s.peer =
        this.binding === null
          ? 'unbound'
          : eq(this.binding.devicePub, devicePub)
            ? 'owner'
            : 'stranger';
      log(this.label, `VERIFY ok · peer=${s.peer}`);
      this.respondPlain(
        link,
        0x11,
        ST.ok,
        new Uint8Array([s.peer === 'owner' ? 0 : s.peer === 'unbound' ? 1 : 2]),
      );
    }
  }

  private onSealedWrite(link: Link, name: CharName, bytes: Uint8Array): void {
    const op = bytes[1];
    const s = this.session;
    if (s === null || s.stage !== 'ready') {
      // firmware: no active session → plain reject on the same char
      this.handled.push(`0x${op.toString(16)}:nosession`);
      return;
    }
    let plain: Uint8Array;
    try {
      plain = gcm(s.key, nonce(0, s.a2m)).decrypt(bytes.subarray(4));
    } catch {
      // firmware returns BT_GATT_ERR — invisible for write-without-response → no notify at all
      this.handled.push(`0x${op.toString(16)}:decrypt-fail`);
      return;
    }
    s.a2m += 1n;
    this.sealedWritesSeen += 1;
    let status: number = ST.ok;
    let out = new Uint8Array(0);
    if (this.power !== 'active') {
      status = ST.notConnected;
    } else {
      switch (op) {
        case 0x20:
          if (s.peer === 'owner') out = this.kSeal.slice();
          else status = s.peer === 'unbound' ? ST.notBound : ST.notOwner;
          break;
        case 0x33:
          out = this.identityPub.slice();
          break;
        case 0x70:
          if (s.peer !== 'unbound' || this.binding !== null) status = ST.alreadyBound;
          else {
            this.binding = {
              devicePub: s.devicePub as Uint8Array,
              accountHash: plain.slice(0, 32),
            };
            s.peer = 'owner';
            log(this.label, 'ENROLL_OWNER · bound');
          }
          break;
        case 0x72:
          out = new Uint8Array(5);
          out[0] = this.binding === null ? 0 : 1;
          break;
        case 0x74: {
          if (s.peer !== 'owner') {
            status = ST.notOwner;
            break;
          }
          const n = Math.min(5, this.faultRecords);
          out = new Uint8Array(17 + n * 24);
          out[0] = 1;
          out.set(this.serial, 9);
          out[15] = this.faultRecords > 5 ? 1 : 0;
          out[16] = n;
          for (let i = 0; i < n; i += 1) {
            const at = 17 + i * 24;
            out[at] = i + 1;
          }
          break;
        }
        case 0x75:
          this.faultRecords = 0;
          break;
        default:
          status = ST.malformed;
      }
    }
    this.handled.push(`0x${op.toString(16)}:${status}`);
    const ct = gcm(s.key, nonce(1, s.m2a)).encrypt(out);
    s.m2a += 1n;
    const frame = new Uint8Array(4 + ct.length);
    frame[0] = 0x01;
    frame[1] = op;
    frame[2] = status;
    frame[3] = ct.length;
    frame.set(ct, 4);
    if (this.dropResponseOps.has(op)) {
      this.dropResponseOps.delete(op);
      log(this.label, `response 0x${op.toString(16)} sealed but LOST`);
      return;
    }
    if (this.dropAlwaysOps.has(op)) {
      log(this.label, `response 0x${op.toString(16)} sealed but LOST (always)`);
      return;
    }
    const delay = this.opDelayMs.get(op) ?? 5;
    setTimeout(() => {
      if (this.link === link) link.notify(name, frame);
    }, delay);
  }
}

interface Pending {
  id: string;
  resolve: (d: FakeDevice) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
  latencyMs?: number;
  label?: string;
}

/** The fake controller + BleManager backend shared by the ble-plx mock. */
class FakeRadio {
  modules: FakeModule[] = [];
  scanCb: ((err: unknown, device: unknown) => void) | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  pending: Pending[] = [];
  connectLatencyMs = 60;
  /** test knob: make the next iOS pending connect fail immediately (e.g. RxBluetoothKit
   *  peripheralIsAlreadyObservingConnection / peripheral not retrievable) */
  failNextPendingConnect: Error | null = null;
  calls: string[] = [];
  appSuspended = false;
  /** iOS foreground-only app: events queued while suspended, delivered on resume */
  deferred: (() => void)[] = [];
  powered = true;
  stateListeners: ((s: string) => void)[] = [];

  resume(): void {
    this.appSuspended = false;
    const q = this.deferred.splice(0);
    for (const fn of q) fn();
  }

  setPower(on: boolean): void {
    this.powered = on;
    log('radio', on ? 'Bluetooth ON' : 'Bluetooth OFF');
    if (!on) {
      for (const m of this.modules) if (m.link !== null) m.onLinkDown('bluetooth off');
      for (const p of [...this.pending]) {
        this.pending = this.pending.filter((x) => x !== p);
        if (p.timer !== null) clearTimeout(p.timer);
        p.reject(Object.assign(new Error('BluetoothPoweredOff'), { errorCode: 102 }));
      }
      const cb = this.scanCb;
      this.stopDeviceScan();
      if (cb !== null)
        cb(Object.assign(new Error('BluetoothPoweredOff'), { errorCode: 102 }), null);
    }
    for (const l of [...this.stateListeners]) l(on ? 'PoweredOn' : 'PoweredOff');
    if (on) this.kick();
  }

  /** the rival phone's app releases the link (killed / cancels) */
  releaseRival(id: string): void {
    this.pending = this.pending.filter((p) => !(p.id === id && p.label !== undefined));
    const m = this.modules.find((x) => x.id === id);
    if (m !== undefined && m.link !== null) m.onLinkDown('rival released');
  }

  reset(): void {
    this.modules = [];
    this.scanCb = null;
    if (this.scanTimer !== null) clearInterval(this.scanTimer);
    this.scanTimer = null;
    this.pending = [];
    this.failNextPendingConnect = null;
    this.calls = [];
    this.appSuspended = false;
    this.deferred = [];
    this.powered = true;
    this.stateListeners = [];
    trace.length = 0;
  }

  startDeviceScan(cb: (err: unknown, device: unknown) => void): void {
    this.calls.push('startScan');
    if (!this.powered) {
      setTimeout(
        () => cb(Object.assign(new Error('BluetoothPoweredOff'), { errorCode: 102 }), null),
        0,
      );
      return;
    }
    this.scanCb = cb;
    if (this.scanTimer !== null) clearInterval(this.scanTimer);
    this.scanTimer = setInterval(() => this.emitAdvertisements(), 40);
  }

  stopDeviceScan(): void {
    this.scanCb = null;
    if (this.scanTimer !== null) clearInterval(this.scanTimer);
    this.scanTimer = null;
  }

  private emitAdvertisements(): void {
    for (const m of this.modules) {
      if (!m.advertising()) continue;
      const cb = this.scanCb;
      if (cb === null) return;
      cb(null, new FakeDevice(m, null));
    }
  }

  /** a module started advertising → satisfy pending connects */
  kick(): void {
    if (!this.powered) return;
    for (const p of [...this.pending]) {
      const m = this.modules.find((x) => x.id === p.id);
      if (m === undefined || !m.advertising()) continue;
      this.complete(p, m);
    }
  }

  private complete(p: Pending, m: FakeModule): void {
    this.pending = this.pending.filter((x) => x !== p);
    if (p.timer !== null) clearTimeout(p.timer);
    // connection establishment takes a few connection events; module must still be advertising
    setTimeout(() => {
      if (!m.advertising()) {
        this.pending.push(p); // keep waiting (iOS keeps the request)
        return;
      }
      const link = m.acceptConnection();
      if (p.label !== undefined) log(m.label, `captured by ${p.label}`);
      const dev = new FakeDevice(m, link);
      // iOS completes the connection at system level even while the app is suspended
      if (this.appSuspended && p.label === undefined) this.deferred.push(() => p.resolve(dev));
      else p.resolve(dev);
    }, p.latencyMs ?? this.connectLatencyMs);
  }

  /** another phone (stale anchor) with its own iOS pending connect that never lets go */
  rivalPendingConnect(id: string, latencyMs: number, label: string): void {
    const m = this.modules.find((x) => x.id === id);
    const p: Pending = {
      id,
      resolve: () => undefined,
      reject: () => undefined,
      timer: null,
      latencyMs,
      label,
    };
    this.pending.push(p);
    if (m !== undefined && m.advertising()) this.complete(p, m);
  }

  connectToDevice(id: string, options?: { timeout?: number } | undefined): Promise<FakeDevice> {
    this.calls.push(
      options === undefined ? `pendingConnect(${id})` : `connect(${id},${JSON.stringify(options)})`,
    );
    if (!this.powered) {
      return Promise.reject(Object.assign(new Error('BluetoothPoweredOff'), { errorCode: 102 }));
    }
    if (options === undefined && this.failNextPendingConnect !== null) {
      const err = this.failNextPendingConnect;
      this.failNextPendingConnect = null;
      return Promise.reject(err);
    }
    const m = this.modules.find((x) => x.id === id);
    return new Promise<FakeDevice>((resolve, reject) => {
      const p: Pending = { id, resolve, reject, timer: null };
      if (options?.timeout !== undefined) {
        p.timer = setTimeout(() => {
          this.pending = this.pending.filter((x) => x !== p);
          reject(Object.assign(new Error('Operation timed out'), { errorCode: 3 }));
        }, options.timeout);
      }
      this.pending.push(p);
      if (m !== undefined && m.advertising()) this.complete(p, m);
    });
  }

  async cancelDeviceConnection(id: string): Promise<void> {
    this.calls.push(`cancel(${id})`);
    const p = this.pending.find((x) => x.id === id && x.label === undefined); // our central only
    if (p !== undefined) {
      this.pending = this.pending.filter((x) => x !== p);
      if (p.timer !== null) clearTimeout(p.timer);
      p.reject(new Error('Operation was cancelled'));
      return;
    }
    const m = this.modules.find((x) => x.id === id);
    if (m !== undefined && m.link !== null) {
      // central-initiated disconnect; module re-advertises if P1 ACTIVE
      setTimeout(() => m.onLinkDown('central cancel'), 20);
    }
  }
}

export const radio = new FakeRadio();

export const bleMockFactory = () => ({
  BleManager: class {
    startDeviceScan(_u: unknown, _o: unknown, cb: (err: unknown, device: unknown) => void): void {
      radio.startDeviceScan(cb);
    }
    stopDeviceScan(): void {
      radio.stopDeviceScan();
    }
    connectToDevice(id: string, options?: { timeout?: number }): Promise<unknown> {
      return radio.connectToDevice(id, options);
    }
    cancelDeviceConnection(id: string): Promise<void> {
      return radio.cancelDeviceConnection(id);
    }
    onStateChange(listener: (s: string) => void, emitCurrent?: boolean): { remove(): void } {
      radio.stateListeners.push(listener);
      if (emitCurrent === true) {
        setTimeout(() => listener(radio.powered ? 'PoweredOn' : 'PoweredOff'), 0);
      }
      return {
        remove() {
          radio.stateListeners = radio.stateListeners.filter((l) => l !== listener);
        },
      };
    }
    async state(): Promise<string> {
      return radio.powered ? 'PoweredOn' : 'PoweredOff';
    }
  },
  ScanMode: { LowLatency: 2 },
  ConnectionPriority: { Balanced: 0, High: 1, LowPower: 2 },
  Device: class {},
});
