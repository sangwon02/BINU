/**
 * PC 비누 · QR 연결 암호 (휴대폰 · PC 공용, RN 의존 없음).
 *
 * QR 에는 서버가 모르는 `qr_secret` 이 들어 있다. 휴대폰은 승인할 때 자기 신원 키를 이 비밀값 +
 * 임시 X25519 DH 로 잠근 상자(capsule)에 넣어 서버에 맡기고, PC 는 claim 으로 상자를 받아 연다.
 * 서버가 중간에서 공개키를 바꿔치기해도 qr_secret 이 없어 상자를 만들 수 없다 → PC 는 "내 휴대폰의
 * 진짜 신원 키" 를 알게 되고, 이후 기기 목록의 인증서를 그 키로 검증한다.
 *
 * 기기 인증서 바이트는 서버 `security/pc_tokens.py:certificate_bytes` 와 반드시 같아야 한다.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import {
  aeadDecrypt,
  aeadEncrypt,
  ed25519Verify,
  hkdfSha256,
  randomBytes,
  sha256,
  x25519Dh,
} from '@/crypto/normal/primitives';

export const QR_KIND = 'binu_pc';

export interface PcPairingQr {
  v: 1;
  kind: typeof QR_KIND;
  server: string;
  pairing_id: string;
  pc_identity_pub: string;
  pc_pairing_pub: string;
  qr_secret: string;
  expires_at: string;
}

export function buildPairingQr(input: Omit<PcPairingQr, 'v' | 'kind'>): string {
  return JSON.stringify({ v: 1, kind: QR_KIND, ...input });
}

/** QR 문자열 → 내용. PC 비누 QR 이 아니면 null (친구 QR 등은 그대로 다른 파서로). */
export function parsePairingQr(raw: string): PcPairingQr | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  const keys = [
    'server',
    'pairing_id',
    'pc_identity_pub',
    'pc_pairing_pub',
    'qr_secret',
    'expires_at',
  ];
  if (d.v !== 1 || d.kind !== QR_KIND || keys.some((k) => typeof d[k] !== 'string')) return null;
  return d as unknown as PcPairingQr;
}

export interface PairingTranscript {
  server: string;
  pairingId: string;
  pcIdentityPub: string;
  pcPairingPub: string;
  phonePairingPub: string;
}

function transcriptBytes(t: PairingTranscript): Uint8Array {
  return new TextEncoder().encode(
    [
      'binu-pc-pair-v1',
      t.server,
      t.pairingId,
      t.pcIdentityPub,
      t.pcPairingPub,
      t.phonePairingPub,
    ].join('|'),
  );
}

function capsuleKey(qrSecret: Uint8Array, dh: Uint8Array, t: PairingTranscript): Uint8Array {
  const ikm = new Uint8Array(qrSecret.length + dh.length);
  ikm.set(qrSecret);
  ikm.set(dh, qrSecret.length);
  return hkdfSha256(ikm, sha256(transcriptBytes(t)), 'binu-e2ee-pc-approval-v1', 32);
}

export interface ApprovalContents {
  user_id: string;
  phone_identity_pub: string;
  link_expires_ms: number;
}

/** 휴대폰: 승인 상자 만들기. phonePairingPriv 는 이번 연결에만 쓰는 임시 X25519 개인키. */
export function sealApproval(
  contents: ApprovalContents,
  qrSecretB64: string,
  phonePairingPriv: Uint8Array,
  t: PairingTranscript,
): string {
  const key = capsuleKey(
    fromBase64(qrSecretB64),
    x25519Dh(phonePairingPriv, fromBase64(t.pcPairingPub)),
    t,
  );
  const nonce = randomBytes(12);
  const sealed = aeadEncrypt(
    key,
    nonce,
    new TextEncoder().encode(JSON.stringify(contents)),
    transcriptBytes(t),
  );
  const out = new Uint8Array(nonce.length + sealed.length);
  out.set(nonce);
  out.set(sealed, nonce.length);
  key.fill(0);
  return toBase64(out);
}

/** PC: 승인 상자 열기. 서버가 바꿔치기했거나 깨졌으면 null. */
export function openApproval(
  capsuleB64: string,
  qrSecretB64: string,
  pcPairingPriv: Uint8Array,
  t: PairingTranscript,
): ApprovalContents | null {
  const raw = fromBase64(capsuleB64);
  if (raw.length < 12 + 16) return null;
  const key = capsuleKey(
    fromBase64(qrSecretB64),
    x25519Dh(pcPairingPriv, fromBase64(t.phonePairingPub)),
    t,
  );
  const plain = aeadDecrypt(key, raw.subarray(0, 12), raw.subarray(12), transcriptBytes(t));
  key.fill(0);
  if (plain === null) return null;
  try {
    const c = JSON.parse(new TextDecoder().decode(plain)) as ApprovalContents;
    return typeof c.user_id === 'string' && typeof c.phone_identity_pub === 'string' ? c : null;
  } catch {
    return null;
  }
}

export function certificateBytes(
  userId: string,
  deviceId: string,
  pcIdentityPubB64: string,
  expiresMs: number,
): Uint8Array {
  return new TextEncoder().encode(
    `binu-linked-device-v1|${userId}|${deviceId}|${pcIdentityPubB64}|${expiresMs}`,
  );
}

/** 상대 · 내 PC 가 기기 목록의 PC 를 믿어도 되는지 — 그 계정 휴대폰 신원 키 서명 + 만료. */
export function verifyDeviceCertificate(input: {
  userId: string;
  deviceId: string;
  pcIdentityPubB64: string;
  expiresMs: number;
  certificateB64: string;
  phoneIdentityPub: Uint8Array;
  now: number;
}): boolean {
  if (input.expiresMs <= input.now) return false;
  try {
    return ed25519Verify(
      input.phoneIdentityPub,
      certificateBytes(input.userId, input.deviceId, input.pcIdentityPubB64, input.expiresMs),
      fromBase64(input.certificateB64),
    );
  } catch {
    return false;
  }
}
