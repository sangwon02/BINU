import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  InMemoryPrekeyStore,
  generateOneTimePrekeyBatch,
  generateSignedPrekey,
} from '@/crypto/normal/prekeys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import {
  devicePrincipal,
  openFromDevice,
  parseDevicePrincipal,
  sealForDevice,
  type DeviceAddress,
  type DeviceCrypto,
} from '@/features/linked-devices/device-crypto';

interface TestDevice {
  crypto: DeviceCrypto;
  bundle: () => PreKeyBundle | null;
}

const text = (s: string) => new TextEncoder().encode(s);
const read = (b: Uint8Array) => new TextDecoder().decode(b);

/** 서버 · 기기 목록 · 인증서 확인을 흉내 내는 작은 세계. */
function world() {
  const devices = new Map<string, TestDevice>();
  const identities = new Map<string, Uint8Array>();
  async function add(addr: DeviceAddress): Promise<DeviceCrypto> {
    const kp = ed25519GenerateKeyPair();
    const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
    const prekeyStore = new InMemoryPrekeyStore();
    const spk = generateSignedPrekey(1, kp.priv, 1_000);
    await prekeyStore.saveSignedPrekey(spk);
    const otks = generateOneTimePrekeyBatch(1, 3);
    await prekeyStore.saveOneTimePrekeys(otks);
    const serverOtks = otks.map((o) => ({ id: o.id, publicKey: o.publicKey }));
    identities.set(devicePrincipal(addr), kp.pub);
    const crypto: DeviceCrypto = {
      self: addr,
      identityProvider: provider,
      identityPub: kp.pub,
      sessionStore: new InMemorySessionStore(),
      prekeyStore,
      loadRespondMaterial: async () => ({
        bobIdentityPub: kp.pub,
        bobSignedPrekeyPriv: spk.privateKey.slice(),
        bobSignedPrekeyPub: spk.publicKey,
      }),
      fetchBundle: async (peer) => devices.get(devicePrincipal(peer))?.bundle() ?? null,
      verifiedIdentityOf: async (peer) => identities.get(devicePrincipal(peer)) ?? null,
      now: () => 5_000,
    };
    devices.set(devicePrincipal(addr), {
      crypto,
      bundle: () => {
        const otk = serverOtks.shift() ?? null;
        return {
          userId: devicePrincipal(addr),
          identityPub: kp.pub,
          signedPrekeyPub: spk.publicKey,
          signedPrekeySignature: spk.signature,
          signedPrekeyTimestamp: spk.timestamp,
          oneTimePrekeyPub: otk?.publicKey ?? null,
          oneTimePrekeyId: otk?.id ?? null,
        };
      },
    });
    return crypto;
  }
  return { add, identities };
}

describe('device-crypto', () => {
  it('principal round-trips any username', () => {
    const addr = { userId: '김/민 재', deviceId: '9f1c' };
    expect(parseDevicePrincipal(devicePrincipal(addr))).toEqual(addr);
    expect(parseDevicePrincipal('alice')).toBeNull();
  });

  it('PC and a peer phone talk both ways, many messages, each device its own session', async () => {
    const w = world();
    const pc = await w.add({ userId: 'alice', deviceId: 'pc-1' });
    const bob = await w.add({ userId: 'bobby', deviceId: 'phone' });

    const { wire: first } = await sealForDevice(pc, bob.self, text('안녕 from PC'));
    const opened = await openFromDevice(bob, first, pc.self);
    expect(read(opened.plaintext)).toBe('안녕 from PC');
    expect(opened.sender).toEqual(pc.self);

    for (let i = 0; i < 3; i++) {
      const { wire: reply } = await sealForDevice(bob, pc.self, text(`reply ${i}`));
      expect(read((await openFromDevice(pc, reply, bob.self)).plaintext)).toBe(`reply ${i}`);
      const { wire: again } = await sealForDevice(pc, bob.self, text(`again ${i}`));
      expect(read((await openFromDevice(bob, again, pc.self)).plaintext)).toBe(`again ${i}`);
    }
  });

  it('refuses a sender the device list does not vouch for, or a spoofed server sender', async () => {
    const w = world();
    const pc = await w.add({ userId: 'alice', deviceId: 'pc-1' });
    const bob = await w.add({ userId: 'bobby', deviceId: 'phone' });
    const { wire } = await sealForDevice(pc, bob.self, text('x'));

    await expect(openFromDevice(bob, wire, { userId: 'alice', deviceId: 'phone' })).rejects.toThrow(
      'sender principal mismatch',
    );
    w.identities.set(devicePrincipal(pc.self), ed25519GenerateKeyPair().pub); // 서버가 바꿔치기
    await expect(openFromDevice(bob, wire, pc.self)).rejects.toThrow('unverified sender device');
  });

  it('opens what an unlinked PC sent before, and sends it nothing new', async () => {
    const w = world();
    const pc = await w.add({ userId: 'alice', deviceId: 'pc-1' });
    const bob = await w.add({ userId: 'bobby', deviceId: 'phone' });
    const { wire } = await sealForDevice(pc, bob.self, text('해제 전에 쓴 글'));
    bob.verifiedIdentityOf = async (_peer, opening) => (opening === true ? pc.identityPub : null);

    expect(read((await openFromDevice(bob, wire, pc.self)).plaintext)).toBe('해제 전에 쓴 글');
    await expect(sealForDevice(bob, pc.self, text('새 글'))).rejects.toThrow('unknown device');
  });

  it('a replayed envelope does not open twice', async () => {
    const w = world();
    const pc = await w.add({ userId: 'alice', deviceId: 'pc-1' });
    const bob = await w.add({ userId: 'bobby', deviceId: 'phone' });
    await openFromDevice(bob, (await sealForDevice(pc, bob.self, text('one'))).wire, pc.self);
    const { wire: second } = await sealForDevice(pc, bob.self, text('two'));
    await openFromDevice(bob, second, pc.self);
    await expect(openFromDevice(bob, second, pc.self)).rejects.toThrow();
  });
});
