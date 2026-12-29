/**
 * PC 비누 · 계정별 기기 목록과 "믿어도 되는 기기" 판정 (휴대폰 · PC 공용, RN 의존 없음).
 *
 * - 남의 계정: 서버 목록의 휴대폰 신원 키를 믿는다(기존 1:1 이 서버 등록 키를 믿는 것과 같은 수준).
 * - 내 계정: 휴대폰은 내 키, PC 는 QR 승인 상자에서 받은 휴대폰 키로 고정 — 서버 목록과 다르면 아무것도 안 믿는다.
 * - PC: 그 계정 휴대폰 신원 키가 서명한 기기 인증서가 맞고 안 끝났을 때만.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import type { DeviceAddress } from './device-crypto';
import { verifyDeviceCertificate } from './pairing-crypto';

export const PHONE_DEVICE_ID = 'phone';

export interface DeviceListEntry {
  device_id: string;
  kind: string;
  identity_pub_base64: string;
  device_certificate?: string;
  certificate_expires_ms?: number;
}

export interface DeviceList {
  user_id: string;
  normal_md_v2: boolean;
  device_set_etag: string;
  devices: DeviceListEntry[];
  /** 얼마 전 해제 · 만료된 PC — 그 전에 보낸 글을 여는 데만 쓴다. 옛 서버는 안 준다. */
  former_devices?: DeviceListEntry[];
}

export interface DeviceDirectoryOptions {
  self: DeviceAddress;
  /** 내 계정 휴대폰 신원 키 — 휴대폰은 자기 키, PC 는 승인 상자에서 받은 키. */
  ownPhoneIdentity: Uint8Array;
  /** 목록 조회. 없는 계정 · 기능 꺼짐(404)은 null. */
  fetchList(userId: string): Promise<DeviceList | null>;
  now(): number;
  maxAgeMs?: number;
}

/** 목록을 이만큼 재사용한다. 보낼 때 서버가 etag 로 바뀐 걸 알려 주므로 길어도 된다. */
const DEFAULT_MAX_AGE_MS = 5 * 60_000;

/** 서버가 못 받은 글을 들고 있는 동안(정리 여유 포함) — 그 안에 끝난 인증서는 받은 글을 여는 데 쓴다. */
const FORMER_KEEP_MS = 8 * 24 * 60 * 60_000;

export class DeviceDirectory {
  private readonly cache = new Map<string, { list: DeviceList | null; at: number }>();

  constructor(private readonly opts: DeviceDirectoryOptions) {}

  async list(userId: string, refresh = false): Promise<DeviceList | null> {
    const hit = this.cache.get(userId);
    const maxAge = this.opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    if (!refresh && hit !== undefined && this.opts.now() - hit.at < maxAge) return hit.list;
    const list = await this.opts.fetchList(userId);
    this.cache.set(userId, { list, at: this.opts.now() });
    return list;
  }

  /** 서버가 준 새 목록(409 devices_changed)을 그대로 넣는다. */
  remember(list: DeviceList): void {
    this.cache.set(list.user_id, { list, at: this.opts.now() });
  }

  clear(): void {
    this.cache.clear();
  }

  /**
   * 모르는 기기면 목록을 한 번 새로 받아 본다(방금 연결된 PC). `opening` = 받은 글을 여는 중 — 보낸 뒤에 해제 ·
   * 만료된 PC 도 인정한다. 보낼 때는 절대 켜지 않는다(해제한 PC 로 새 글이 간다).
   */
  async verifiedIdentityOf(peer: DeviceAddress, opening = false): Promise<Uint8Array | null> {
    const cached = await this.list(peer.userId);
    if (cached !== null && this.entryOf(cached, peer.deviceId, opening) !== undefined) {
      return this.identityIn(cached, peer.deviceId, opening);
    }
    const fresh = await this.list(peer.userId, true);
    return fresh === null ? null : this.identityIn(fresh, peer.deviceId, opening);
  }

  private entryOf(list: DeviceList, deviceId: string, opening: boolean) {
    const find = (from?: DeviceListEntry[]) => from?.find((d) => d.device_id === deviceId);
    return find(list.devices) ?? (opening ? find(list.former_devices) : undefined);
  }

  /** 그 계정의 믿을 수 있는 기기 전부와 보낼 때 쓸 etag. 신형(md2)이 아니면 null. */
  async devicesOf(userId: string): Promise<{ etag: string; devices: DeviceAddress[] } | null> {
    const list = await this.list(userId);
    if (list === null || !list.normal_md_v2) return null;
    const devices = list.devices
      .filter((d) => this.identityIn(list, d.device_id) !== null)
      .map((d) => ({ userId, deviceId: d.device_id }));
    return { etag: list.device_set_etag, devices };
  }

  private phoneIdentity(list: DeviceList): Uint8Array | null {
    const phone = list.devices.find((d) => d.device_id === PHONE_DEVICE_ID);
    if (phone === undefined) return null;
    if (list.user_id !== this.opts.self.userId) return fromBase64(phone.identity_pub_base64);
    // 내 계정: 서버 목록의 휴대폰이 내가 아는 휴대폰과 같아야 한다.
    return phone.identity_pub_base64 === toBase64(this.opts.ownPhoneIdentity)
      ? this.opts.ownPhoneIdentity
      : null;
  }

  private identityIn(list: DeviceList, deviceId: string, opening = false): Uint8Array | null {
    const phone = this.phoneIdentity(list);
    if (phone === null) return null;
    if (deviceId === PHONE_DEVICE_ID) return phone;
    const pc = this.entryOf(list, deviceId, opening);
    if (!pc?.device_certificate || typeof pc.certificate_expires_ms !== 'number') return null;
    const ok = verifyDeviceCertificate({
      userId: list.user_id,
      deviceId,
      pcIdentityPubB64: pc.identity_pub_base64,
      expiresMs: pc.certificate_expires_ms,
      certificateB64: pc.device_certificate,
      phoneIdentityPub: phone,
      now: this.opts.now() - (opening ? FORMER_KEEP_MS : 0),
    });
    return ok ? fromBase64(pc.identity_pub_base64) : null;
  }
}
