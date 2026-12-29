import { toBase64 } from '@/crypto/encoding';
import { ed25519GenerateKeyPair, ed25519Sign } from '@/crypto/normal/primitives';
import { DeviceDirectory, type DeviceList } from '@/features/linked-devices/device-directory';
import {
  decodeDeviceBody,
  encodeDeviceBody,
} from '@/features/linked-devices/device-message-protocol';
import { certificateBytes } from '@/features/linked-devices/pairing-crypto';

const NOW = 1_000_000;
const ID = 'ab'.repeat(16);

function account(userId: string, opts: { certExpires?: number; forgeCert?: boolean } = {}) {
  const phone = ed25519GenerateKeyPair();
  const pc = ed25519GenerateKeyPair();
  const expires = opts.certExpires ?? NOW + 60_000;
  const signer = opts.forgeCert === true ? ed25519GenerateKeyPair().priv : phone.priv;
  const list: DeviceList = {
    user_id: userId,
    normal_md_v2: true,
    device_set_etag: `etag-${userId}`,
    devices: [
      { device_id: 'phone', kind: 'phone', identity_pub_base64: toBase64(phone.pub) },
      {
        device_id: 'pc1',
        kind: 'pc',
        identity_pub_base64: toBase64(pc.pub),
        device_certificate: toBase64(
          ed25519Sign(signer, certificateBytes(userId, 'pc1', toBase64(pc.pub), expires)),
        ),
        certificate_expires_ms: expires,
      },
    ],
  };
  return { phone, pc, list };
}

function directoryFor(lists: DeviceList[], ownPhone: Uint8Array) {
  const fetchList = jest.fn(async (u: string) => lists.find((l) => l.user_id === u) ?? null);
  const dir = new DeviceDirectory({
    self: { userId: 'alice', deviceId: 'phone' },
    ownPhoneIdentity: ownPhone,
    fetchList,
    now: () => NOW,
  });
  return { dir, fetchList };
}

describe('DeviceDirectory', () => {
  it("trusts another account's phone from the server list and its PC only with a phone-signed, live certificate", async () => {
    const alice = account('alice');
    const bob = account('bobby');
    const carol = account('carol', { forgeCert: true });
    const dave = account('dave', { certExpires: NOW });
    const { dir } = directoryFor([alice.list, bob.list, carol.list, dave.list], alice.phone.pub);

    expect(await dir.verifiedIdentityOf({ userId: 'bobby', deviceId: 'phone' })).toEqual(
      bob.phone.pub,
    );
    expect(await dir.verifiedIdentityOf({ userId: 'bobby', deviceId: 'pc1' })).toEqual(bob.pc.pub);
    expect(await dir.verifiedIdentityOf({ userId: 'carol', deviceId: 'pc1' })).toBeNull();
    expect(await dir.verifiedIdentityOf({ userId: 'dave', deviceId: 'pc1' })).toBeNull();
    expect((await dir.devicesOf('carol'))?.devices).toEqual([
      { userId: 'carol', deviceId: 'phone' },
    ]);
  });

  it('trusts nothing on my own account when the server lists a different phone', async () => {
    const alice = account('alice');
    const { dir } = directoryFor([alice.list], ed25519GenerateKeyPair().pub);
    expect(await dir.verifiedIdentityOf({ userId: 'alice', deviceId: 'pc1' })).toBeNull();
    expect((await dir.devicesOf('alice'))?.devices).toEqual([]);
  });

  it('refetches once for a device it has not seen, and skips old-app accounts', async () => {
    const alice = account('alice');
    const bob = account('bobby');
    const lists = [alice.list, { ...bob.list, devices: bob.list.devices.slice(0, 1) }];
    const { dir, fetchList } = directoryFor(lists, alice.phone.pub);
    expect(await dir.devicesOf('bobby')).toEqual({
      etag: 'etag-bobby',
      devices: [{ userId: 'bobby', deviceId: 'phone' }],
    });
    lists[1] = bob.list; // bobby 가 방금 PC 를 연결했다
    expect(await dir.verifiedIdentityOf({ userId: 'bobby', deviceId: 'pc1' })).toEqual(bob.pc.pub);
    expect(fetchList).toHaveBeenCalledTimes(2);

    lists[1] = { ...bob.list, user_id: 'bobby', normal_md_v2: false };
    dir.clear();
    expect(await dir.devicesOf('bobby')).toBeNull();
  });

  it('accepts a recently unlinked PC only for opening what it already sent', async () => {
    const DAY = 24 * 60 * 60_000;
    const alice = account('alice');
    const move = (a: ReturnType<typeof account>): DeviceList => ({
      ...a.list,
      devices: a.list.devices.slice(0, 1),
      former_devices: a.list.devices.slice(1),
    });
    const bob = account('bobby');
    const forged = account('carol', { forgeCert: true });
    const expired = account('dave', { certExpires: NOW - 7 * DAY });
    const longGone = account('erin', { certExpires: NOW - 8 * DAY });
    const lists = [alice.list, ...[bob, forged, expired, longGone].map(move)];
    const { dir } = directoryFor(lists, alice.phone.pub);
    const pcOf = (userId: string) => ({ userId, deviceId: 'pc1' });

    expect(await dir.verifiedIdentityOf(pcOf('bobby'), true)).toEqual(bob.pc.pub);
    expect(await dir.verifiedIdentityOf(pcOf('dave'), true)).toEqual(expired.pc.pub);
    expect(await dir.verifiedIdentityOf(pcOf('carol'), true)).toBeNull();
    expect(await dir.verifiedIdentityOf(pcOf('erin'), true)).toBeNull();

    // 보낼 때는 없는 기기다.
    expect(await dir.verifiedIdentityOf(pcOf('bobby'))).toBeNull();
    expect((await dir.devicesOf('bobby'))?.devices).toEqual([
      { userId: 'bobby', deviceId: 'phone' },
    ]);
  });
});

describe('device-message-protocol', () => {
  it('round-trips text and placeholders and rejects anything else', () => {
    const text = { v: 1, type: 'text', id: ID, to: 'bobby', ts: 5, text: '안녕' } as const;
    expect(decodeDeviceBody(encodeDeviceBody(text))).toEqual(text);
    const ph = { v: 1, type: 'unsupported', id: ID, to: 'bobby', ts: 5 } as const;
    expect(decodeDeviceBody(encodeDeviceBody(ph))).toEqual(ph);

    const enc = (o: object) => new TextEncoder().encode(JSON.stringify(o));
    expect(decodeDeviceBody(enc({ ...text, v: 2 }))).toBeNull();
    expect(decodeDeviceBody(enc({ ...text, id: 'x' }))).toBeNull();
    expect(decodeDeviceBody(enc({ ...text, type: 'history_chunk' }))).toBeNull();
    expect(decodeDeviceBody(new TextEncoder().encode('not json'))).toBeNull();
  });
});
