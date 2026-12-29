/**
 * PC 비누 · 휴대폰 앱의 기기 API (`/v2/normal/...`). 서버 기능이 꺼져 있으면 전부 404 다.
 */

import { apiClient, ApiRequestError } from '@/api/client';
import { fromBase64 } from '@/crypto/encoding';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';

import { devicePrincipal, type DeviceAddress } from './device-crypto';
import type { DeviceList } from './device-directory';

const TIMEOUT_MS = 15_000;

export type PhoneRegistration = 'ok' | 'off' | 'not-ready';

/** 이 휴대폰을 기기 목록에 올린다. 꺼진 서버(404)는 'off', 신원 키 등록 전(409)은 'not-ready'. */
export async function registerPhoneDevice(identityPubB64: string): Promise<PhoneRegistration> {
  try {
    await apiClient.request('/v2/normal/devices/phone', {
      method: 'PUT',
      body: { identity_pub_base64: identityPubB64 },
      timeoutMs: TIMEOUT_MS,
    });
    return 'ok';
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return 'off';
    if (err instanceof ApiRequestError && err.status === 409) return 'not-ready';
    throw err;
  }
}

export interface ReadCursorWire {
  reader_user_id: string;
  peer_user_id: string;
  up_to_ts: number;
}

export interface GroupReadCursorWire {
  reader_user_id: string;
  group_id: string;
  up_to_ts: number;
}

/**
 * 읽음 커서 — 일반 1:1(내가 읽은 것 · 상대가 나와의 대화를 읽은 것)과 일반 단톡(멤버마다). 꺼진 서버 · 옛 서버는
 * 빈 목록.
 */
export async function fetchReadCursors(): Promise<{
  items: ReadCursorWire[];
  groups: GroupReadCursorWire[];
}> {
  try {
    const r = await apiClient.request<{
      items?: ReadCursorWire[];
      groups?: GroupReadCursorWire[];
    }>('/v2/normal/read-cursors', { timeoutMs: TIMEOUT_MS });
    return {
      items: Array.isArray(r.items) ? r.items : [],
      groups: Array.isArray(r.groups) ? r.groups : [],
    };
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return { items: [], groups: [] };
    throw err;
  }
}

export async function fetchDeviceList(userId: string): Promise<DeviceList | null> {
  try {
    return await apiClient.request<DeviceList>(
      `/v2/normal/users/${encodeURIComponent(userId)}/devices`,
      { timeoutMs: TIMEOUT_MS },
    );
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}

interface BundleWire {
  identity_pub_base64: string;
  signed_prekey: { public_key_base64: string; signature_base64: string; timestamp_ms: number };
  one_time_prekey?: { key_id: number; public_key_base64: string } | null;
}

export async function fetchDeviceBundle(peer: DeviceAddress): Promise<PreKeyBundle | null> {
  let b: BundleWire;
  try {
    b = await apiClient.request<BundleWire>(
      `/v2/normal/users/${encodeURIComponent(peer.userId)}/devices/${encodeURIComponent(peer.deviceId)}/prekeys`,
      { timeoutMs: TIMEOUT_MS },
    );
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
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

export interface DeviceEnvelopeOut {
  recipient_user_id: string;
  recipient_device_id: string;
  client_envelope_id: string;
  route: 'direct' | 'own' | 'group';
  /** route=group 만 — 일반 단톡 id(서버가 보내는 사람 · 받는 사람이 그 방 멤버인지 본다). */
  group_id?: string;
  envelope_base64: string;
}

/** 서버가 기기 목록이 바뀌었다고 알렸다 — 목록을 새로 받아 다시 만든다. */
export class DevicesChangedError extends Error {}

/** 서버가 한 번에 받는 봉투 수. 단톡은 이보다 많을 수 있어 나눠 올린다. */
const ENVELOPES_PER_POST = 32;

/**
 * 봉투를 올린다(많으면 32개씩 차례로). 중간에 실패하면 던진다 — 다시 부르면 앞에 올라간 것은 서버가 같은
 * client_envelope_id 라 'duplicate' 로 돌려준다.
 */
export async function submitDeviceEnvelopes(
  etags: Record<string, string>,
  envelopes: DeviceEnvelopeOut[],
): Promise<{ status: string }[]> {
  const results: { status: string }[] = [];
  for (let i = 0; i < envelopes.length; i += ENVELOPES_PER_POST) {
    const part = envelopes.slice(i, i + ENVELOPES_PER_POST);
    const partEtags = Object.fromEntries(
      [...new Set(part.map((e) => e.recipient_user_id))].map((u) => [u, etags[u] ?? '']),
    );
    try {
      const r = await apiClient.request<{ results: { status: string }[] }>('/v2/normal/envelopes', {
        method: 'POST',
        body: { device_set_etags: partEtags, envelopes: part },
        timeoutMs: TIMEOUT_MS,
      });
      results.push(...r.results);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        throw new DevicesChangedError(err.detail);
      }
      throw err;
    }
  }
  return results;
}
