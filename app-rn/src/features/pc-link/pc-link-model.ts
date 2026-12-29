/**
 * PC 비누 · 휴대폰의 "PC 연결" (설계2 14단계 · §4.2).
 *
 * 1. PC 가 띄운 QR 을 읽는다 → 같은 서버의 QR 인지, 서버 기록(공개키)이 QR 과 같은지 확인한다.
 * 2. 사용자가 승인하면: 내 신원 키로 기기 인증서를 서명하고, QR 비밀값 + 임시 DH 로 승인 상자를 잠가 서버에 맡긴다.
 *    PC 는 그 상자를 열어 "내 휴대폰의 진짜 신원 키" 를 알게 된다(`pairing-crypto`).
 */

import { apiClient, ApiRequestError, serverBaseUrl } from '@/api/client';
import { toBase64 } from '@/crypto/encoding';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  certificateBytes,
  parsePairingQr,
  sealApproval,
  type PcPairingQr,
} from '@/features/linked-devices/pairing-crypto';

const TIMEOUT_MS = 15_000;

export interface PcLink {
  device_id: string;
  label: string;
  created_at: string;
  last_seen_at: string | null;
  expires_at: string;
}

export async function fetchPcLinks(): Promise<PcLink[]> {
  const r = await apiClient.request<{ links: PcLink[] }>('/pc/links', { timeoutMs: TIMEOUT_MS });
  return r.links;
}

export async function revokePcLink(deviceId: string): Promise<void> {
  await apiClient.request(`/pc/links/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
    timeoutMs: TIMEOUT_MS,
  });
}

export async function revokeAllPcLinks(): Promise<void> {
  await apiClient.request('/pc/links/revoke-all', { method: 'POST', timeoutMs: TIMEOUT_MS });
}

/** 화면이 보여 줄 실패 이유. */
export type PcLinkFailure =
  | 'not-pc-qr'
  | 'other-server'
  | 'expired'
  | 'mismatch'
  | 'too-many'
  | 'unavailable';

export class PcLinkError extends Error {
  constructor(readonly reason: PcLinkFailure) {
    super(reason);
  }
}

export interface PcPairingPreview {
  qr: PcPairingQr;
  label: string;
  linkExpiresMs: number;
}

const sameServer = (a: string, b: string) =>
  a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

function failureOf(err: unknown): PcLinkError {
  if (err instanceof PcLinkError) return err;
  if (err instanceof ApiRequestError) {
    if (err.status === 404 || err.status === 410) return new PcLinkError('expired');
    if (err.status === 409 && err.detail.includes('too many')) return new PcLinkError('too-many');
    if (err.status === 409 && err.detail.includes('already')) return new PcLinkError('expired');
    if (err.status === 409) return new PcLinkError('unavailable');
    if (err.status === 400) return new PcLinkError('mismatch');
  }
  throw err;
}

/** QR 을 읽고 서버 기록과 대조한다. 확인 창에 띄울 PC 이름을 돌려준다. */
export async function previewPcPairing(
  raw: string,
  server: string = serverBaseUrl,
): Promise<PcPairingPreview> {
  const qr = parsePairingQr(raw);
  if (qr === null) throw new PcLinkError('not-pc-qr');
  if (!sameServer(qr.server, server)) throw new PcLinkError('other-server');
  try {
    const seen = await apiClient.request<{
      pc_identity_pub_base64: string;
      pc_pairing_pub_base64: string;
      label: string;
      link_expires_ms: number;
    }>(`/pc/pairings/${encodeURIComponent(qr.pairing_id)}`, { timeoutMs: TIMEOUT_MS });
    // 서버가 다른 PC 의 키로 바꿔치기했으면 여기서 멈춘다.
    if (
      seen.pc_identity_pub_base64 !== qr.pc_identity_pub ||
      seen.pc_pairing_pub_base64 !== qr.pc_pairing_pub
    ) {
      throw new PcLinkError('mismatch');
    }
    return { qr, label: seen.label, linkExpiresMs: seen.link_expires_ms };
  } catch (err) {
    throw failureOf(err);
  }
}

export interface ApproveDeps {
  username: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
}

/** 승인 — 기기 인증서 서명 + 승인 상자. */
export async function approvePcPairing(p: PcPairingPreview, deps: ApproveDeps): Promise<void> {
  const { qr } = p;
  const phonePairing = x25519GenerateKeyPair();
  try {
    const certificate = await deps.identityProvider.sign(
      certificateBytes(deps.username, qr.pairing_id, qr.pc_identity_pub, p.linkExpiresMs),
    );
    const transcript = {
      // PC 가 QR 에 적은 그대로 — 상자 열쇠에 들어가므로 한 글자도 바꾸지 않는다.
      server: qr.server,
      pairingId: qr.pairing_id,
      pcIdentityPub: qr.pc_identity_pub,
      pcPairingPub: qr.pc_pairing_pub,
      phonePairingPub: toBase64(phonePairing.pub),
    };
    const capsule = sealApproval(
      {
        user_id: deps.username,
        phone_identity_pub: toBase64(deps.identityPub),
        link_expires_ms: p.linkExpiresMs,
      },
      qr.qr_secret,
      phonePairing.priv,
      transcript,
    );
    await apiClient.request(`/pc/pairings/${encodeURIComponent(qr.pairing_id)}/approve`, {
      method: 'POST',
      body: {
        phone_pairing_pub_base64: transcript.phonePairingPub,
        approval_capsule: capsule,
        device_certificate: toBase64(certificate),
      },
      timeoutMs: TIMEOUT_MS,
    });
  } catch (err) {
    throw failureOf(err);
  } finally {
    phonePairing.priv.fill(0);
  }
}
