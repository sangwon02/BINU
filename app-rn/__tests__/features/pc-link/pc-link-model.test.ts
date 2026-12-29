import { apiClient, ApiRequestError } from '@/api/client';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ed25519GenerateKeyPair,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import {
  buildPairingQr,
  openApproval,
  verifyDeviceCertificate,
} from '@/features/linked-devices/pairing-crypto';
import { approvePcPairing, PcLinkError, previewPcPairing } from '@/features/pc-link/pc-link-model';

jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  apiClient: { request: jest.fn() },
}));
const request = apiClient.request as jest.Mock;

const SERVER = 'https://dev.example.com';

function pcSide() {
  const identity = ed25519GenerateKeyPair();
  const pairing = x25519GenerateKeyPair();
  const qrSecret = toBase64(randomBytes(32));
  const qr = {
    server: SERVER,
    pairing_id: 'p-1',
    pc_identity_pub: toBase64(identity.pub),
    pc_pairing_pub: toBase64(pairing.pub),
    qr_secret: qrSecret,
    expires_at: '2026-11-25T00:00:00Z',
  };
  const record = {
    pc_identity_pub_base64: qr.pc_identity_pub,
    pc_pairing_pub_base64: qr.pc_pairing_pub,
    label: '사무실 PC',
    link_expires_ms: 9_999_999_999_999,
  };
  return { pairing, qr, raw: buildPairingQr(qr), record };
}

beforeEach(() => request.mockReset());

describe('pc-link-model', () => {
  it('approves with a certificate and a capsule only the scanning PC can open', async () => {
    const pc = pcSide();
    const phone = ed25519GenerateKeyPair();
    const provider = await MockIdentityKeyProvider.fromExisting(phone.priv, phone.pub);
    request.mockResolvedValueOnce(pc.record).mockResolvedValueOnce({ status: 'approved' });

    const preview = await previewPcPairing(pc.raw, `${SERVER}/`);
    expect(preview.label).toBe('사무실 PC');
    await approvePcPairing(preview, {
      username: 'alice',
      identityProvider: provider,
      identityPub: phone.pub,
    });

    const [path, opts] = request.mock.calls[1]!;
    expect(path).toBe('/pc/pairings/p-1/approve');
    const body = opts.body as Record<string, string>;
    const contents = openApproval(body.approval_capsule!, pc.qr.qr_secret, pc.pairing.priv, {
      server: SERVER,
      pairingId: 'p-1',
      pcIdentityPub: pc.qr.pc_identity_pub,
      pcPairingPub: pc.qr.pc_pairing_pub,
      phonePairingPub: body.phone_pairing_pub_base64!,
    });
    expect(contents).toEqual({
      user_id: 'alice',
      phone_identity_pub: toBase64(phone.pub),
      link_expires_ms: pc.record.link_expires_ms,
    });
    expect(
      verifyDeviceCertificate({
        userId: 'alice',
        deviceId: 'p-1',
        pcIdentityPubB64: pc.qr.pc_identity_pub,
        expiresMs: pc.record.link_expires_ms,
        certificateB64: body.device_certificate!,
        phoneIdentityPub: fromBase64(toBase64(phone.pub)),
        now: Date.now(),
      }),
    ).toBe(true);
  });

  it('refuses other QR codes, other servers and a server that swapped the PC keys', async () => {
    const pc = pcSide();
    await expect(previewPcPairing('https://binu.app/find/abc', SERVER)).rejects.toEqual(
      new PcLinkError('not-pc-qr'),
    );
    await expect(previewPcPairing(pc.raw, 'https://example.com')).rejects.toEqual(
      new PcLinkError('other-server'),
    );
    request.mockResolvedValueOnce({
      ...pc.record,
      pc_identity_pub_base64: toBase64(ed25519GenerateKeyPair().pub),
    });
    await expect(previewPcPairing(pc.raw, SERVER)).rejects.toEqual(new PcLinkError('mismatch'));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('maps server answers to what the screen says', async () => {
    const pc = pcSide();
    request.mockRejectedValueOnce(new ApiRequestError(410, 'pairing expired'));
    await expect(previewPcPairing(pc.raw, SERVER)).rejects.toEqual(new PcLinkError('expired'));

    request
      .mockResolvedValueOnce(pc.record)
      .mockRejectedValueOnce(new ApiRequestError(409, 'too many pcs'));
    const preview = await previewPcPairing(pc.raw, SERVER);
    const phone = ed25519GenerateKeyPair();
    const deps = {
      username: 'alice',
      identityProvider: await MockIdentityKeyProvider.fromExisting(phone.priv, phone.pub),
      identityPub: phone.pub,
    };
    await expect(approvePcPairing(preview, deps)).rejects.toEqual(new PcLinkError('too-many'));

    request.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    await expect(approvePcPairing(preview, deps)).rejects.toBeInstanceOf(ApiRequestError);
  });
});
