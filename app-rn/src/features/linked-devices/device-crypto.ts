/**
 * PC 비누 · 기기 대 기기 암호화 (휴대폰 · PC 공용, RN 의존 없음).
 *
 * 기존 1:1 과 같은 X3DH + Double Ratchet + Sealed Sender 를 쓰되, 상대를 계정이 아니라
 * **기기 주소**(`md2/<base64url(userId)>/<deviceId>`)로 부른다. 세션도 그 주소로 따로 저장해서
 * 기존 휴대폰끼리의 세션(`peerUserId` 키)은 건드리지 않는다.
 *
 * 이 파일은 바이트만 다룬다 — 안에 무엇을 싣는지(텍스트 · 보낸 메시지 동기화 · 전달)는
 * `device-message-protocol.ts` 가 정한다.
 */

import { SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { zeroize } from '@/crypto/normal/primitives';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { unsealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import type { SessionState, SessionStore } from '@/crypto/normal/session-store';
import { decodeInnerEnvelope } from '@/crypto/normal/wire';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import {
  encodeFirstEnvelope,
  initiateOutboundSession,
  popOneTimePrekeyForRespond,
  respondInboundSession,
} from '@/features/chats/normal-session-bootstrap';

export interface DeviceAddress {
  userId: string;
  deviceId: string;
}

const PRINCIPAL_PREFIX = 'md2/';

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const bin = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** 세션 저장 키 · Sealed Sender 의 sender/recipient 문자열. username 에 '/' 가 있어도 안전하다. */
export function devicePrincipal(addr: DeviceAddress): string {
  return `${PRINCIPAL_PREFIX}${toBase64Url(addr.userId)}/${addr.deviceId}`;
}

export function parseDevicePrincipal(principal: string): DeviceAddress | null {
  if (!principal.startsWith(PRINCIPAL_PREFIX)) return null;
  const [user, deviceId, ...rest] = principal.slice(PRINCIPAL_PREFIX.length).split('/');
  if (!user || !deviceId || rest.length > 0) return null;
  try {
    return { userId: fromBase64Url(user), deviceId };
  } catch {
    return null;
  }
}

export interface DeviceCrypto {
  self: DeviceAddress;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  /** 기기 주소 키 전용 저장소. 휴대폰은 기존 저장소와 이름이 겹치지 않는다(`md2/` 접두). */
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  loadRespondMaterial(): Promise<{
    bobIdentityPub: Uint8Array;
    bobSignedPrekeyPriv: Uint8Array;
    bobSignedPrekeyPub: Uint8Array;
  }>;
  /** `GET /v2/normal/users/{u}/devices/{d}/prekeys` → PreKeyBundle. 없으면 null. */
  fetchBundle(peer: DeviceAddress): Promise<PreKeyBundle | null>;
  /**
   * 그 기기의 신원 키 — 호출자가 기기 목록과 기기 인증서(휴대폰 서명)를 확인한 값만 돌려준다.
   * 모르는 기기면 null → 열지 않는다. `opening` = 받은 글을 여는 중(그 뒤 해제된 PC 도 인정).
   */
  verifiedIdentityOf(peer: DeviceAddress, opening?: boolean): Promise<Uint8Array | null>;
  now(): number;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** 세션이 지금 그 기기 신원 키로 맺은 것인지 (AD = 보낸쪽 ‖ 받는쪽 identity). */
function sessionBelongsTo(session: SessionState, peerIdentity: Uint8Array): boolean {
  const ad = session.associatedData;
  if (ad.length !== 64) return false;
  return (
    sameBytes(ad.subarray(0, 32), peerIdentity) || sameBytes(ad.subarray(32, 64), peerIdentity)
  );
}

export class DeviceCryptoError extends Error {}

/**
 * 한 기기에게 보낼 봉투(wire). 세션 상태는 여기서 저장한다 — 호출자는 이 wire 를 outbox 에 두고
 * 같은 client_envelope_id 로 다시 올리면 된다(서버가 두 번 넣지 않는다).
 *
 * `initiated` 는 이 봉투가 새 연결의 첫 봉투라는 뜻이다. 서버에 못 넣었으면 호출자가 그 세션을 지워야
 * 한다 — 안 지우면 다음 봉투가 이어지는 봉투로 나가 상대가 영영 못 연다.
 */
export async function sealForDevice(
  c: DeviceCrypto,
  peer: DeviceAddress,
  plaintext: Uint8Array,
  messageId?: Uint8Array,
): Promise<{ wire: Uint8Array; initiated: boolean }> {
  const peerKey = devicePrincipal(peer);
  const me = devicePrincipal(c.self);
  const peerIdentity = await c.verifiedIdentityOf(peer);
  if (peerIdentity === null) throw new DeviceCryptoError(`unknown device ${peerKey}`);

  let session = await c.sessionStore.loadSession(peerKey);
  if (
    session !== null &&
    (session.reinitOnNextSend === true || !sessionBelongsTo(session, peerIdentity))
  ) {
    await c.sessionStore.deleteSession(peerKey);
    session = null;
  }
  if (session === null) {
    const bundle = await c.fetchBundle(peer);
    if (bundle === null) throw new DeviceCryptoError(`no prekeys for ${peerKey}`);
    if (!sameBytes(bundle.identityPub, peerIdentity)) {
      throw new DeviceCryptoError(`bundle identity mismatch for ${peerKey}`);
    }
    const boot = await initiateOutboundSession({
      bundle,
      identityProvider: c.identityProvider,
      identityPub: c.identityPub,
    });
    const first = await encodeFirstEnvelope({
      session: boot.session,
      plaintext,
      ekPub: boot.ekPub,
      usedOneTimePrekeyId: boot.usedOneTimePrekeyId,
      senderId: me,
      senderIdentityPub: c.identityPub,
      senderIdentityProvider: c.identityProvider,
      recipientId: peerKey,
      recipientIdentityPub: peerIdentity,
      timestamp: c.now(),
      ...(messageId !== undefined && { messageId }),
    });
    await c.sessionStore.saveSession(peerKey, first.sessionNext);
    return { wire: first.wire, initiated: true };
  }
  const codec = new SignalEnvelopeCodec({
    identityProvider: c.identityProvider,
    senderId: me,
    recipientLookup: async (id) => (id === peerKey ? peerIdentity : null),
    now: c.now,
  });
  const enc = await codec.encode(
    peerKey,
    plaintext,
    session,
    messageId ? { messageId } : undefined,
  );
  await c.sessionStore.saveSession(peerKey, enc.sessionNext);
  return { wire: enc.wire, initiated: false };
}

export interface OpenedDeviceEnvelope {
  sender: DeviceAddress;
  plaintext: Uint8Array;
  messageIdHex: string;
  timestamp: number;
}

/**
 * 받은 봉투를 연다. 보낸 기기 신원 키가 확인된 목록과 다르면 열지 않는다(사칭 · 서버가 끼운 기기).
 * `serverSender` 는 서버가 붙여 준 보낸 기기 — 봉투 안 인증서와 같아야 한다.
 */
export async function openFromDevice(
  c: DeviceCrypto,
  wire: Uint8Array,
  serverSender: DeviceAddress,
): Promise<OpenedDeviceEnvelope> {
  const unseal = await unsealSenderViaProvider(wire, (pub) => c.identityProvider.dh(pub));
  const sender = parseDevicePrincipal(unseal.cert.senderId);
  if (
    sender === null ||
    sender.userId !== serverSender.userId ||
    sender.deviceId !== serverSender.deviceId
  ) {
    throw new DeviceCryptoError('sender principal mismatch');
  }
  const expected = await c.verifiedIdentityOf(sender, true);
  if (expected === null || !sameBytes(expected, unseal.cert.senderIdentityPub)) {
    throw new DeviceCryptoError(`unverified sender device ${unseal.cert.senderId}`);
  }

  const senderKey = unseal.cert.senderId;
  let session = await c.sessionStore.loadSession(senderKey);
  const inner = decodeInnerEnvelope(unseal.innerEnvelopeBytes);
  const ekPub =
    inner.oneToOne?.ekPub && inner.oneToOne.ekPub.length > 0 ? inner.oneToOne.ekPub : null;
  if (session === null || ekPub !== null) {
    if (ekPub === null) throw new DeviceCryptoError(`no session with ${senderKey}`);
    const usedOtpId = inner.oneToOne?.oneTimePrekeyId ?? null;
    const material = await c.loadRespondMaterial();
    let otpPriv: Uint8Array | null = null;
    try {
      otpPriv = await popOneTimePrekeyForRespond(c.prekeyStore, usedOtpId);
      if (usedOtpId !== null && otpPriv === null) {
        throw new DeviceCryptoError(`one-time prekey ${usedOtpId} already used`);
      }
      session = (
        await respondInboundSession({
          ekPub,
          senderIdentityPub: unseal.cert.senderIdentityPub,
          usedOneTimePrekeyId: usedOtpId,
          bobIdentityProvider: c.identityProvider,
          bobIdentityPub: material.bobIdentityPub,
          bobSignedPrekeyPriv: material.bobSignedPrekeyPriv,
          bobSignedPrekeyPub: material.bobSignedPrekeyPub,
          bobOneTimePrekeyPriv: otpPriv,
        })
      ).session;
    } finally {
      material.bobSignedPrekeyPriv.fill(0);
      if (otpPriv !== null) zeroize(otpPriv);
    }
  }
  const codec = new SignalEnvelopeCodec({
    identityProvider: c.identityProvider,
    senderId: devicePrincipal(c.self),
    recipientLookup: async () => null,
    now: c.now,
  });
  const decoded = await codec.decode(senderKey, wire, session);
  await c.sessionStore.saveSession(senderKey, decoded.sessionNext);
  return {
    sender,
    plaintext: decoded.plaintext,
    messageIdHex: Array.from(unseal.messageId, (b) => b.toString(16).padStart(2, '0')).join(''),
    timestamp: Number(unseal.timestamp),
  };
}
