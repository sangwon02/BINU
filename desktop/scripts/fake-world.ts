/**
 * 시험용 가짜 세계 — 진짜 서버에 붙는 화면 없는 휴대폰 · PC. `fake-devices.ts` · `engine-smoke.ts` 가 같이 쓴다.
 * 계정 만들기는 서버가 인증번호를 응답으로 주는 모드(BINU_EXPOSE_DEV_SMS_CODE=1)에서만 된다.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity/mock-identity-provider';
import {
  ed25519GenerateKeyPair,
  ed25519Sign,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys/prekey-store';
import { generateOneTimePrekeyBatch, generateSignedPrekey } from '@/crypto/normal/prekeys/prekeys';
import { InMemorySessionStore } from '@/crypto/normal/session-store/in-memory-session-store';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import {
  devicePrincipal,
  openFromDevice,
  sealForDevice,
  type DeviceAddress,
  type DeviceCrypto,
} from '@/features/linked-devices/device-crypto';
import {
  certificateBytes,
  openApproval,
  parsePairingQr,
  sealApproval,
  verifyDeviceCertificate,
} from '@/features/linked-devices/pairing-crypto';

export const BASE = (process.env.BINU_PC_API_URL ?? 'http://127.0.0.1:8765').replace(/\/$/, '');
export const WS_BASE = BASE.replace(/^http/, 'ws');
export const RUN = Date.now().toString(36).slice(-5);

export function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`FAIL · ${what}`);
  console.log(`  ✓ ${what}`);
}

export async function api(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
) {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: {
      'content-type': 'application/json',
      ...(opts.token && { authorization: `Bearer ${opts.token}` }),
    },
    ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

export async function signup(name: string, phone: string): Promise<string> {
  const preset = process.env[`SMOKE_${name.toUpperCase().replace(/\d+$/, '')}_TOKEN`];
  if (preset) return preset;
  const req = await api('/auth/sms/request', { body: { phone } });
  const code = req.json?.dev_code;
  if (!code)
    throw new Error('서버가 인증번호를 응답으로 주지 않는다 — SMOKE_*_TOKEN 을 넣어 주세요');
  await api('/auth/sms/verify', { body: { phone, code } });
  const reg = await api('/register', { body: { username: name, password: `pw-${RUN}`, phone } });
  if (reg.status !== 200) throw new Error(`register ${name}: ${JSON.stringify(reg.json)}`);
  return reg.json.access_token;
}

export interface DeviceList {
  user_id: string;
  normal_md_v2: boolean;
  device_set_etag: string;
  devices: {
    device_id: string;
    kind: string;
    identity_pub_base64: string;
    device_certificate?: string;
    certificate_expires_ms?: number;
  }[];
}

/** 화면 없는 기기 하나 — 휴대폰이든 PC 든 같은 코드. */
export class FakeDevice {
  token = '';
  inbox: { sender: DeviceAddress; body: Record<string, unknown> }[] = [];
  socket: WebSocket | null = null;
  closedWith: number | null = null;
  private lists = new Map<string, DeviceList>();
  /** 계정 → 그 계정 휴대폰 신원 키(처음 본 값을 기억). 내 계정은 QR 승인 상자에서 받은 값. */
  pinnedPhone = new Map<string, string>();
  readonly crypto: DeviceCrypto;

  private constructor(
    readonly addr: DeviceAddress,
    readonly priv: Uint8Array,
    readonly pub: Uint8Array,
    readonly prekeys: InMemoryPrekeyStore,
    provider: MockIdentityKeyProvider,
  ) {
    const spkHolder = this;
    this.crypto = {
      self: addr,
      identityProvider: provider,
      identityPub: pub,
      sessionStore: new InMemorySessionStore(),
      prekeyStore: prekeys,
      async loadRespondMaterial() {
        const spk = await spkHolder.prekeys.loadCurrentSignedPrekey();
        if (!spk) throw new Error('no signed prekey');
        return {
          bobIdentityPub: pub,
          bobSignedPrekeyPriv: spk.privateKey.slice(),
          bobSignedPrekeyPub: spk.publicKey,
        };
      },
      fetchBundle: (peer) => spkHolder.fetchBundle(peer),
      verifiedIdentityOf: (peer) => spkHolder.verifiedIdentityOf(peer),
      now: () => Date.now(),
    };
  }

  static async create(addr: DeviceAddress, kp = ed25519GenerateKeyPair()): Promise<FakeDevice> {
    const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
    return new FakeDevice(addr, kp.priv, kp.pub, new InMemoryPrekeyStore(), provider);
  }

  /** SPK 1개 + OPK 몇 개를 만들어 로컬에 두고 서버 업로드 본문을 돌려준다. */
  async freshPrekeys(count = 5) {
    const spk = generateSignedPrekey(1, this.priv, Date.now());
    await this.prekeys.saveSignedPrekey(spk);
    const otks = generateOneTimePrekeyBatch(1, count);
    await this.prekeys.saveOneTimePrekeys(otks);
    return {
      signed_prekey_key_id: spk.id,
      signed_prekey_pub_base64: toBase64(spk.publicKey),
      signed_prekey_signature_base64: toBase64(spk.signature),
      signed_prekey_timestamp_ms: spk.timestamp,
      one_time_prekeys: otks.map((o) => ({
        key_id: o.id,
        public_key_base64: toBase64(o.publicKey),
      })),
    };
  }

  async list(userId: string, refresh = false): Promise<DeviceList> {
    if (refresh || !this.lists.has(userId)) {
      const r = await api(`/v2/normal/users/${encodeURIComponent(userId)}/devices`, {
        token: this.token,
      });
      if (r.status !== 200) throw new Error(`device list ${userId}: ${r.status}`);
      this.lists.set(userId, r.json);
    }
    return this.lists.get(userId)!;
  }

  async verifiedIdentityOf(peer: DeviceAddress): Promise<Uint8Array | null> {
    const list = await this.list(peer.userId);
    const phone = list.devices.find((d) => d.device_id === 'phone');
    if (!phone) return null;
    const pinned = this.pinnedPhone.get(peer.userId);
    if (pinned === undefined) this.pinnedPhone.set(peer.userId, phone.identity_pub_base64);
    else if (pinned !== phone.identity_pub_base64) return null; // 휴대폰 신원이 바뀌었다 — 확인 전엔 믿지 않는다
    if (peer.deviceId === 'phone') return fromBase64(phone.identity_pub_base64);
    const pc = list.devices.find((d) => d.device_id === peer.deviceId);
    if (!pc?.device_certificate || pc.certificate_expires_ms === undefined) return null;
    const ok = verifyDeviceCertificate({
      userId: peer.userId,
      deviceId: peer.deviceId,
      pcIdentityPubB64: pc.identity_pub_base64,
      expiresMs: pc.certificate_expires_ms,
      certificateB64: pc.device_certificate,
      phoneIdentityPub: fromBase64(phone.identity_pub_base64),
      now: Date.now(),
    });
    return ok ? fromBase64(pc.identity_pub_base64) : null;
  }

  async fetchBundle(peer: DeviceAddress): Promise<PreKeyBundle | null> {
    const r = await api(
      `/v2/normal/users/${encodeURIComponent(peer.userId)}/devices/${peer.deviceId}/prekeys`,
      { token: this.token },
    );
    if (r.status !== 200) return null;
    const b = r.json;
    return {
      userId: devicePrincipal(peer),
      identityPub: fromBase64(b.identity_pub_base64),
      signedPrekeyPub: fromBase64(b.signed_prekey.public_key_base64),
      signedPrekeySignature: fromBase64(b.signed_prekey.signature_base64),
      signedPrekeyTimestamp: b.signed_prekey.timestamp_ms,
      oneTimePrekeyPub: b.one_time_prekey ? fromBase64(b.one_time_prekey.public_key_base64) : null,
      oneTimePrekeyId: b.one_time_prekey?.key_id ?? null,
    };
  }

  /** 한 메시지를 여러 기기에. 기기 목록이 바뀌었으면(409) 새 목록으로 한 번 더. */
  async send(
    targets: { addr: DeviceAddress; route: 'direct' | 'own' | 'group'; group?: string }[],
    body: object,
    id: string,
  ) {
    const plaintext = new TextEncoder().encode(JSON.stringify(body));
    const envelopes = [];
    for (const t of targets) {
      const { wire } = await sealForDevice(this.crypto, t.addr, plaintext);
      envelopes.push({
        recipient_user_id: t.addr.userId,
        recipient_device_id: t.addr.deviceId,
        client_envelope_id: id,
        route: t.route,
        ...(t.group !== undefined && { group_id: t.group }),
        envelope_base64: toBase64(wire),
      });
    }
    const etags: Record<string, string> = {};
    for (const user of new Set(targets.map((t) => t.addr.userId))) {
      etags[user] = (await this.list(user)).device_set_etag;
    }
    const r = await api('/v2/normal/envelopes', {
      token: this.token,
      body: { device_set_etags: etags, envelopes },
    });
    if (r.status !== 200) throw new Error(`send ${id}: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.results as { status: string }[];
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE}/v2/normal/subscribe?signals=1`, {
        headers: { authorization: `Bearer ${this.token}` },
      } as unknown as string[]);
      this.socket = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`${devicePrincipal(this.addr)} socket error`));
      ws.onclose = (ev) => {
        this.closedWith = ev.code;
      };
      ws.onmessage = async (ev) => {
        const frame = JSON.parse(String(ev.data));
        if (!frame.delivery_receipt_id || !frame.envelope_base64) return;
        const sender = { userId: frame.sender_user_id, deviceId: frame.sender_device_id };
        if (frame.route === 'signal') {
          // 반응 · 모두에게 삭제 — 봉투가 아니라 서버가 넣은 JSON 이다.
          const json = new TextDecoder().decode(fromBase64(frame.envelope_base64));
          this.inbox.push({ sender, body: { ...JSON.parse(json), signal: true } });
          ws.send(JSON.stringify({ delivery_receipt_id: frame.delivery_receipt_id }));
          return;
        }
        const opened = await openFromDevice(this.crypto, fromBase64(frame.envelope_base64), sender);
        this.inbox.push({ sender, body: JSON.parse(new TextDecoder().decode(opened.plaintext)) });
        ws.send(JSON.stringify({ delivery_receipt_id: frame.delivery_receipt_id }));
      };
    });
  }

  disconnect(): void {
    this.socket?.close();
    this.socket = null;
  }

  async waitFor(pred: (m: FakeDevice['inbox'][number]) => boolean, what: string) {
    for (let i = 0; i < 50; i++) {
      if (this.inbox.some(pred)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`FAIL · timeout waiting for ${what}`);
  }
}

export async function phoneOf(name: string, phoneNumber: string): Promise<FakeDevice> {
  const d = await FakeDevice.create({ userId: name, deviceId: 'phone' });
  d.token = await signup(name, phoneNumber);
  const identity = toBase64(d.pub);
  await api('/identity/register', {
    token: d.token,
    body: { user_id: name, identity_pub_base64: identity },
  });
  const up = await api('/prekeys/upload', { token: d.token, body: await d.freshPrekeys() });
  if (up.status !== 201) throw new Error(`prekeys ${name}: ${JSON.stringify(up.json)}`);
  const reg = await api('/v2/normal/devices/phone', {
    method: 'PUT',
    token: d.token,
    body: { identity_pub_base64: identity },
  });
  if (reg.status !== 200)
    throw new Error(`md2 register ${name}: ${reg.status} ${JSON.stringify(reg.json)}`);
  return d;
}

/** 휴대폰 앱 'PC 연결' 과 같은 일(pc-link-model.ts)을 가짜 휴대폰이 한다. */
export async function approveFromPhone(phone: FakeDevice, qrText: string): Promise<void> {
  const qr = parsePairingQr(qrText);
  check(qr !== null && qr.server === BASE, 'PC 엔진이 띄운 QR 을 휴대폰이 읽음');
  const seen = await api(`/pc/pairings/${qr!.pairing_id}`, { token: phone.token });
  check(seen.json.pc_identity_pub_base64 === qr!.pc_identity_pub, '서버 기록이 QR 과 같다');
  const phonePairing = x25519GenerateKeyPair();
  const transcript = {
    server: qr!.server,
    pairingId: qr!.pairing_id,
    pcIdentityPub: qr!.pc_identity_pub,
    pcPairingPub: qr!.pc_pairing_pub,
    phonePairingPub: toBase64(phonePairing.pub),
  };
  const expires = seen.json.link_expires_ms;
  const r = await api(`/pc/pairings/${qr!.pairing_id}/approve`, {
    token: phone.token,
    body: {
      phone_pairing_pub_base64: transcript.phonePairingPub,
      approval_capsule: sealApproval(
        {
          user_id: phone.addr.userId,
          phone_identity_pub: toBase64(phone.pub),
          link_expires_ms: expires,
        },
        qr!.qr_secret,
        phonePairing.priv,
        transcript,
      ),
      device_certificate: toBase64(
        ed25519Sign(
          phone.priv,
          certificateBytes(phone.addr.userId, qr!.pairing_id, qr!.pc_identity_pub, expires),
        ),
      ),
    },
  });
  check(r.status === 200, '휴대폰이 PC 연결 승인');
}
