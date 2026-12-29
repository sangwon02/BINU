import { toBase64 } from '@/crypto/encoding';
import {
  ed25519GenerateKeyPair,
  ed25519Sign,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import {
  buildPairingQr,
  certificateBytes,
  openApproval,
  parsePairingQr,
  sealApproval,
  verifyDeviceCertificate,
} from '@/features/linked-devices/pairing-crypto';

function setup() {
  const pc = x25519GenerateKeyPair();
  const phone = x25519GenerateKeyPair();
  const qrSecret = toBase64(randomBytes(32));
  const t = {
    server: 'https://dev.example.com',
    pairingId: 'p-1',
    pcIdentityPub: toBase64(randomBytes(32)),
    pcPairingPub: toBase64(pc.pub),
    phonePairingPub: toBase64(phone.pub),
  };
  return { pc, phone, qrSecret, t };
}

const contents = { user_id: 'alice', phone_identity_pub: 'ID', link_expires_ms: 9 };

describe('pairing-crypto', () => {
  it('PC opens the phone approval only with the QR secret and the real keys', () => {
    const { pc, phone, qrSecret, t } = setup();
    const capsule = sealApproval(contents, qrSecret, phone.priv, t);
    expect(openApproval(capsule, qrSecret, pc.priv, t)).toEqual(contents);

    expect(openApproval(capsule, toBase64(randomBytes(32)), pc.priv, t)).toBeNull();
    const swapped = { ...t, phonePairingPub: toBase64(x25519GenerateKeyPair().pub) };
    expect(openApproval(capsule, qrSecret, pc.priv, swapped)).toBeNull();
    expect(openApproval(capsule, qrSecret, pc.priv, { ...t, pairingId: 'p-2' })).toBeNull();
  });

  it('certificate verifies with the phone identity and expires', () => {
    const phoneId = ed25519GenerateKeyPair();
    const sig = toBase64(ed25519Sign(phoneId.priv, certificateBytes('alice', 'd1', 'PCID', 1000)));
    const base = {
      userId: 'alice',
      deviceId: 'd1',
      pcIdentityPubB64: 'PCID',
      expiresMs: 1000,
      certificateB64: sig,
      phoneIdentityPub: phoneId.pub,
      now: 10,
    };
    expect(verifyDeviceCertificate(base)).toBe(true);
    expect(verifyDeviceCertificate({ ...base, deviceId: 'd2' })).toBe(false);
    expect(
      verifyDeviceCertificate({ ...base, phoneIdentityPub: ed25519GenerateKeyPair().pub }),
    ).toBe(false);
    expect(verifyDeviceCertificate({ ...base, now: 1000 })).toBe(false);
  });

  it('QR round-trips and ignores other QR codes', () => {
    const qr = {
      server: 's',
      pairing_id: 'p',
      pc_identity_pub: 'a',
      pc_pairing_pub: 'b',
      qr_secret: 'c',
      expires_at: 'e',
    };
    expect(parsePairingQr(buildPairingQr(qr))).toEqual({ v: 1, kind: 'binu_pc', ...qr });
    expect(parsePairingQr('https://binu.app/find/abc')).toBeNull();
    expect(parsePairingQr('{"v":1,"kind":"binu_pc"}')).toBeNull();
  });
});
