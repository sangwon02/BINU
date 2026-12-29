import type { NormalDeliveryFrame } from '@/api/ws/normal-message-socket';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair, ed25519Sign } from '@/crypto/normal/primitives';
import {
  InMemoryPrekeyStore,
  generateOneTimePrekeyBatch,
  generateSignedPrekey,
} from '@/crypto/normal/prekeys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import { buildContactCardBody, buildFriendCardBody } from '@/features/chats/chat-card';
import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { encodeEditBodyText as encodeEditReply } from '@/features/chats/message-edit';
import { encodeEditBodyText } from '@/features/chats/normal-edit-body-codec';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { buildStickerBody } from '@/features/stickers/sticker-body';
import * as api from '@/features/linked-devices/device-api';
import {
  devicePrincipal,
  openFromDevice,
  sealForDevice,
  type DeviceAddress,
  type DeviceCrypto,
} from '@/features/linked-devices/device-crypto';
import type { DeviceList } from '@/features/linked-devices/device-directory';
import {
  decodeDeviceBody,
  encodeDeviceBody,
  type DeviceHistoryRow,
} from '@/features/linked-devices/device-message-protocol';
import { certificateBytes } from '@/features/linked-devices/pairing-crypto';
import { ApiRequestError } from '@/api/client';
import {
  loadPcOutbox,
  setPcOutboxStorageForTests,
} from '@/features/linked-devices/phone-device-outbox';
import {
  flushPcOutbox,
  historyChunks,
  historyRowsOf,
  pcBodyFor,
  pcCopyOf,
  phoneDeviceSocket,
  queuePcSync,
  startPhoneDevices,
  syncPcSettings,
  syncPokeKey,
  type PokeKey,
} from '@/features/linked-devices/phone-device-service';

jest.mock('@/features/linked-devices/device-api', () => ({
  ...jest.requireActual('@/features/linked-devices/device-api'),
  registerPhoneDevice: jest.fn(),
  fetchDeviceList: jest.fn(),
  fetchDeviceBundle: jest.fn(),
  submitDeviceEnvelopes: jest.fn(),
  fetchReadCursors: jest.fn(),
}));
const mocked = api as jest.Mocked<typeof api>;

const ID1 = '11'.repeat(16);
const ID2 = '22'.repeat(16);
const ID3 = '33'.repeat(16);
const GROUP = 'g_' + 'ab'.repeat(32);
const FAR = Date.now() + 86_400_000;
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Device {
  addr: DeviceAddress;
  kp: ReturnType<typeof ed25519GenerateKeyPair>;
  provider: MockIdentityKeyProvider;
  prekeys: InMemoryPrekeyStore;
  bundle: () => PreKeyBundle;
}

async function device(addr: DeviceAddress): Promise<Device> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  const prekeys = new InMemoryPrekeyStore();
  const spk = generateSignedPrekey(1, kp.priv, 1_000);
  await prekeys.saveSignedPrekey(spk);
  const otks = generateOneTimePrekeyBatch(1, 3);
  await prekeys.saveOneTimePrekeys(otks);
  const left = otks.map((o) => ({ id: o.id, publicKey: o.publicKey }));
  return {
    addr,
    kp,
    provider,
    prekeys,
    bundle: () => {
      const otk = left.shift() ?? null;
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
  };
}

/** 휴대폰 서비스 밖의 기기(PC)가 쓰는 암호 — 상대 신원은 시험이 알려 준다. */
function cryptoOf(d: Device, known: Map<string, Uint8Array>, all: Device[]): DeviceCrypto {
  return {
    self: d.addr,
    identityProvider: d.provider,
    identityPub: d.kp.pub,
    sessionStore: new InMemorySessionStore(),
    prekeyStore: d.prekeys,
    loadRespondMaterial: async () => {
      const spk = await d.prekeys.loadCurrentSignedPrekey();
      return {
        bobIdentityPub: d.kp.pub,
        bobSignedPrekeyPriv: spk!.privateKey.slice(),
        bobSignedPrekeyPub: spk!.publicKey,
      };
    },
    fetchBundle: async (peer) =>
      all.find((x) => devicePrincipal(x.addr) === devicePrincipal(peer))?.bundle() ?? null,
    verifiedIdentityOf: async (peer) => known.get(devicePrincipal(peer)) ?? null,
    now: () => Date.now(),
  };
}

function listOf(phone: Device, pc: Device): DeviceList {
  const user = phone.addr.userId;
  const pcPub = toBase64(pc.kp.pub);
  return {
    user_id: user,
    normal_md_v2: true,
    device_set_etag: `etag-${user}`,
    devices: [
      { device_id: 'phone', kind: 'phone', identity_pub_base64: toBase64(phone.kp.pub) },
      {
        device_id: pc.addr.deviceId,
        kind: 'pc',
        identity_pub_base64: pcPub,
        device_certificate: toBase64(
          ed25519Sign(phone.kp.priv, certificateBytes(user, pc.addr.deviceId, pcPub, FAR)),
        ),
        certificate_expires_ms: FAR,
      },
    ],
  };
}

const memory = new Map<string, string>();
setPcOutboxStorageForTests({
  getString: (k) => memory.get(k),
  set: (k, v) => void memory.set(k, v),
  remove: (k) => void memory.delete(k),
  clearAll: () => memory.clear(),
});

/** alice(휴대폰 = 시험 대상 · PC pcA)와 bobby(휴대폰 · PC pc1). 서버 API 는 흉내 낸다. */
async function setup(registration: 'ok' | 'off' = 'ok') {
  memory.clear();
  jest.restoreAllMocks();
  const alicePhone = await device({ userId: 'alice', deviceId: 'phone' });
  const alicePc = await device({ userId: 'alice', deviceId: 'pcA' });
  const bobbyPhone = await device({ userId: 'bobby', deviceId: 'phone' });
  const bobbyPc = await device({ userId: 'bobby', deviceId: 'pc1' });
  const all = [alicePhone, alicePc, bobbyPhone, bobbyPc];
  const known = new Map(all.map((d) => [devicePrincipal(d.addr), d.kp.pub]));
  const lists = [listOf(alicePhone, alicePc), listOf(bobbyPhone, bobbyPc)];
  mocked.registerPhoneDevice.mockReset().mockResolvedValue(registration);
  mocked.fetchDeviceList
    .mockReset()
    .mockImplementation(async (u) => lists.find((l) => l.user_id === u) ?? null);
  mocked.fetchDeviceBundle
    .mockReset()
    .mockImplementation(
      async (peer) =>
        all.find((x) => devicePrincipal(x.addr) === devicePrincipal(peer))?.bundle() ?? null,
    );
  mocked.submitDeviceEnvelopes.mockReset().mockResolvedValue([]);
  mocked.fetchReadCursors.mockReset().mockResolvedValue({ items: [], groups: [] });
  let typed: ((f: Record<string, unknown>) => void) | null = null;
  let opened: (() => void) | null = null;
  jest.spyOn(phoneDeviceSocket(), 'onTypedFrame').mockImplementation((h) => {
    typed = h;
    return () => {
      typed = null;
    };
  });
  jest.spyOn(phoneDeviceSocket(), 'onOpen').mockImplementation((h) => {
    opened = h;
    return () => {
      opened = null;
    };
  });
  let deliver: ((f: NormalDeliveryFrame) => void) | null = null;
  jest.spyOn(phoneDeviceSocket(), 'onDelivery').mockImplementation((h) => {
    deliver = h;
    return () => {
      deliver = null;
    };
  });
  jest.spyOn(phoneDeviceSocket(), 'connect').mockReturnValue(true);
  jest.spyOn(phoneDeviceSocket(), 'disconnect').mockImplementation(() => undefined);
  const ack = jest.spyOn(phoneDeviceSocket(), 'ack').mockImplementation(() => undefined);
  const rows = new Map<string, { bodyText: string; timestamp: number }>();
  const groupRows = new Map<string, { bodyText: string; timestamp: number; senderId: string }>();
  const deps = {
    username: 'alice',
    identityProvider: alicePhone.provider,
    identityPub: alicePhone.kp.pub,
    sessionStore: new InMemorySessionStore(),
    prekeyStore: alicePhone.prekeys,
    onDecodedMessage: jest.fn(async () => undefined),
    recordOwnSent: jest.fn(async () => undefined),
    loadMessageText: jest.fn(async (id: string) => rows.get(id) ?? null),
    sendForPc: jest.fn(async (m: { messageId: string; text: string; timestamp: number }) => {
      rows.set(m.messageId, { bodyText: m.text, timestamp: m.timestamp });
      return { ok: true, plain: true };
    }),
    loadHistory: jest.fn(
      async () => [] as { peer: string; rows: DeviceHistoryRow[]; peerReadTs?: number }[],
    ),
    applySelfRead: jest.fn(async () => undefined),
    applyGroupSelfRead: jest.fn(async () => undefined),
    pushSelfReads: jest.fn(async (_known: ReadonlyMap<string, number>) => undefined),
    applyOwnSignal: jest.fn(async () => undefined),
    onGroupMessage: jest.fn(async (_m: { messageId: string; senderId: string }) => undefined),
    relayGroupMessage: jest.fn(async () => [] as string[]),
    saveRoomKey: jest.fn(async () => undefined),
    runRoomCommand: jest.fn(async () => ({ ok: true }) as { ok: boolean; failed?: string[] }),
    loadGroupMessageText: jest.fn(async (_group: string, id: string) => {
      const r = groupRows.get(id);
      return r === undefined ? null : r;
    }),
    loadGroupHistory: jest.fn(async () => [] as { group: string; rows: DeviceHistoryRow[] }[]),
    loadPcSettings: jest.fn(async () => ({
      hide: { all: false, rooms: { bobby: true } as Record<string, boolean> },
      module: '0a1b2c3d' as string | null,
    })),
    loadPokeKey: jest.fn(async (_of: string) => null as PokeKey | null),
    savePokeKey: jest.fn(async () => undefined),
    applyPcSchedule: jest.fn(async () => undefined),
    releaseGroupTtl: jest.fn(),
    startTtlSeenOnPc: jest.fn(),
  };
  const stop = startPhoneDevices(deps);
  await tick();
  const frame = async (
    from: Device,
    body: Parameters<typeof encodeDeviceBody>[0],
    route: string,
    crypto = cryptoOf(from, known, all),
  ) => {
    const { wire } = await sealForDevice(crypto, alicePhone.addr, encodeDeviceBody(body));
    const before = ack.mock.calls.length;
    deliver!({
      delivery_receipt_id: `r-${body.id}`,
      envelope_base64: toBase64(wire),
      sender_user_id: from.addr.userId,
      sender_device_id: from.addr.deviceId,
      route,
    });
    for (let i = 0; i < 50 && ack.mock.calls.length === before; i++) await tick();
  };
  const openAt = (
    d: Device,
    envelope: { envelope_base64: string },
    crypto = cryptoOf(d, known, all),
  ) =>
    openFromDevice(crypto, fromBase64(envelope.envelope_base64), alicePhone.addr).then((o) =>
      decodeDeviceBody(o.plaintext),
    );
  const raw = async (f: NormalDeliveryFrame) => {
    deliver!(f);
    await tick();
    await tick();
  };
  const typedFrame = (f: Record<string, unknown>) => typed!(f);
  const socketOpened = () => opened!();
  return {
    stop,
    deps,
    rows,
    groupRows,
    ack,
    frame,
    raw,
    openAt,
    lists,
    bobbyPc,
    alicePc,
    known,
    all,
    typedFrame,
    socketOpened,
    listening: () => typed !== null || opened !== null,
  };
}

describe('phone-device-service', () => {
  it('hands a peer PC message to the 1:1 path and records my own PC message as sent', async () => {
    const w = await setup();
    await w.frame(
      w.bobbyPc,
      { v: 1, type: 'text', id: ID1, to: 'alice', ts: 7, text: 'PC 에서' },
      'direct',
    );
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID1}`);
    expect(w.deps.onDecodedMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'bobby',
        senderId: 'bobby',
        messageId: ID1,
        timestamp: 7,
        plaintext: new TextEncoder().encode('PC 에서'),
        viaLinkedDevice: true,
      }),
    );

    await w.frame(
      w.alicePc,
      { v: 1, type: 'text', id: ID2, to: 'bobby', ts: 8, text: '내 PC' },
      'own',
    );
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID2}`);
    expect(w.deps.recordOwnSent).toHaveBeenCalledWith({
      messageId: ID2,
      peer: 'bobby',
      text: '내 PC',
      timestamp: 8,
    });
    expect(w.deps.onDecodedMessage).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('opens what a PC sent before it was unlinked, and sends that PC nothing', async () => {
    const w = await setup();
    w.lists[1]!.former_devices = w.lists[1]!.devices.splice(1); // bobby 가 PC 연결을 해제했다
    await w.frame(
      w.bobbyPc,
      { v: 1, type: 'text', id: ID1, to: 'alice', ts: 7, text: '해제 전에 쓴 글' },
      'direct',
    );
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID1}`);
    expect(w.deps.onDecodedMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: ID1 }),
    );

    w.rows.set(ID2, { bodyText: '답장', timestamp: 9 });
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID2, plain: true });
    await flushPcOutbox();
    const sentTo = mocked.submitDeviceEnvelopes.mock.calls.flatMap(([, list]) =>
      list.map((e) => e.recipient_device_id),
    );
    expect(sentTo).toEqual(['pcA']); // 내 PC 에만 — 해제된 bobby 의 PC 로는 안 간다
    w.stop();
  });

  it('leaves its read places alone when I have no PC to keep in step', async () => {
    const w = await setup();
    w.lists[0]!.devices.splice(1);
    w.socketOpened();
    await tick();
    await tick();
    expect(mocked.fetchReadCursors).toHaveBeenCalled();
    expect(w.deps.pushSelfReads).not.toHaveBeenCalled();
    w.stop();
  });

  it('sends a phone 1:1 to peer and own PCs, resending the same bytes after a network error', async () => {
    const w = await setup();
    w.rows.set(ID1, { bodyText: '답장', timestamp: 9 });
    mocked.submitDeviceEnvelopes.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID1, plain: true });
    await flushPcOutbox();
    const first = mocked.submitDeviceEnvelopes.mock.calls[0]!;
    expect(first[0]).toEqual({ bobby: 'etag-bobby', alice: 'etag-alice' });
    expect(first[1].map((e) => [e.recipient_user_id, e.recipient_device_id, e.route])).toEqual([
      ['bobby', 'pc1', 'direct'],
      ['alice', 'pcA', 'own'],
    ]);
    expect(loadPcOutbox('alice')).toHaveLength(1); // 남아 있다

    const later = Date.now() + 60_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    await flushPcOutbox();
    const second = mocked.submitDeviceEnvelopes.mock.calls[1]!;
    expect(second[1]).toEqual(first[1]); // 같은 바이트 그대로
    expect(loadPcOutbox('alice')).toHaveLength(0);
    expect(await w.openAt(w.bobbyPc, second[1][0]!)).toEqual({
      v: 1,
      type: 'text',
      id: ID1,
      to: 'bobby',
      ts: 9,
      text: '답장',
    });
    w.stop();
  });

  it('reseals after the server says the device list changed, and the PC can still open it', async () => {
    const w = await setup();
    w.rows.set(ID1, { bodyText: '안녕', timestamp: 3 });
    mocked.submitDeviceEnvelopes.mockRejectedValueOnce(
      new api.DevicesChangedError('devices_changed'),
    );
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID1, plain: true });
    await flushPcOutbox();
    expect(mocked.submitDeviceEnvelopes).toHaveBeenCalledTimes(2);
    const [, rejected] = mocked.submitDeviceEnvelopes.mock.calls[0]!;
    const [, accepted] = mocked.submitDeviceEnvelopes.mock.calls[1]!;
    expect(accepted[0]!.envelope_base64).not.toEqual(rejected[0]!.envelope_base64);
    // 첫 봉투가 버려졌어도 두 번째(새 연결)로 열린다
    expect(await w.openAt(w.bobbyPc, accepted[0]!)).toMatchObject({ type: 'text', text: '안녕' });
    expect(loadPcOutbox('alice')).toHaveLength(0);
    w.stop();
  });

  it('forwards received 1:1 only to my PCs, without text for protected messages', async () => {
    const w = await setup();
    w.rows.set(ID1, { bodyText: '옛 앱 친구', timestamp: 4 });
    w.rows.set(ID2, { bodyText: '가려진 글', timestamp: 5 });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID1, plain: true });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID2, plain: false });
    await flushPcOutbox();
    const sent = mocked.submitDeviceEnvelopes.mock.calls.map((c) => c[1]);
    expect(sent.map((envs) => envs.map((e) => `${e.recipient_user_id}/${e.route}`))).toEqual([
      ['alice/own'],
      ['alice/own'],
    ]);
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    expect(await w.openAt(w.alicePc, sent[0]![0]!, pcCrypto)).toEqual({
      v: 1,
      type: 'forward',
      id: ID1,
      from: 'bobby',
      ts: 4,
      text: '옛 앱 친구',
    });
    expect(await w.openAt(w.alicePc, sent[1]![0]!, pcCrypto)).toMatchObject({
      id: ID2,
      text: null,
    });
    w.stop();
  });

  it('keeps nothing when the server has no PC feature', async () => {
    const w = await setup('off');
    w.rows.set(ID1, { bodyText: 'x', timestamp: 1 });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID1, plain: true });
    await flushPcOutbox();
    expect(loadPcOutbox('alice')).toHaveLength(0);
    expect(mocked.submitDeviceEnvelopes).not.toHaveBeenCalled();
    expect(phoneDeviceSocket().connect).not.toHaveBeenCalled();
    w.stop();
  });

  it('gives PCs a disappearing message apart from text, so old PCs keep showing a placeholder', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const wire = encodeTtlBodyText(3, '펑');
    expect(pcCopyOf(wire, false)).toEqual({ plain: true, ttlSec: 3 });
    expect(pcCopyOf(wire, true)).toEqual({ plain: false, ttlSec: 3 });
    expect(pcCopyOf('안녕', false)).toEqual({ plain: true });
    w.rows.set(ID1, { bodyText: wire, timestamp: 4 }); // 휴대폰의 내 글 줄에는 껍질이 남아 있다
    w.rows.set(ID2, { bodyText: '펑', timestamp: 5 }); // 받은 글 줄에는 없다
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID1, ...pcCopyOf(wire, false) });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID2, ...pcCopyOf(wire, false) });
    w.rows.set(ID3, { bodyText: '펑', timestamp: 6 });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID3, ...pcCopyOf(wire, true) }); // 모듈 보호 방
    await flushPcOutbox();
    const sent = mocked.submitDeviceEnvelopes.mock.calls.map((c) => c[1]);
    const ttl = { sec: 3, text: '펑' };
    expect(await w.openAt(w.bobbyPc, sent[0]![0]!)).toMatchObject({ type: 'unsupported', ttl });
    expect(await w.openAt(w.alicePc, sent[0]![1]!, pcCrypto)).toMatchObject({ to: 'bobby', ttl });
    expect(await w.openAt(w.alicePc, sent[1]![0]!, pcCrypto)).toMatchObject({ text: null, ttl });
    const hidden = await w.openAt(w.alicePc, sent[2]![0]!, pcCrypto);
    expect(hidden).toMatchObject({ type: 'forward', text: null });
    expect(hidden).not.toHaveProperty('ttl');

    // 내 PC 가 보낸 사라지는 메시지 — 원문과 초를 함께 남긴다
    const own = { v: 1 as const, type: 'unsupported' as const, id: ID2, to: 'bobby', ts: 6, ttl };
    await w.frame(w.alicePc, own, 'own', pcCrypto);
    expect(w.deps.recordOwnSent).toHaveBeenCalledWith({
      messageId: ID2,
      peer: 'bobby',
      text: '펑',
      timestamp: 6,
      ttlSec: 3,
    });
    w.stop();
  });

  it('tells my PC a disappearing message went out even when the phone already removed it', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const text = encodeTtlBodyText(3, '펑');
    w.deps.sendForPc.mockResolvedValueOnce({ ok: true, plain: true, ttlSec: 3 } as never); // 줄은 벌써 없다
    const ask = {
      v: 1 as const,
      type: 'send_command' as const,
      id: ID1,
      to: 'bobby',
      ts: 11,
      text,
    };
    await w.frame(w.alicePc, ask, 'own', pcCrypto);
    await flushPcOutbox();
    const own = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1].at(-1)!;
    expect(own).toMatchObject({ recipient_user_id: 'alice', route: 'own' });
    expect(await w.openAt(w.alicePc, own, pcCrypto)).toMatchObject({
      type: 'unsupported',
      id: ID1,
      to: 'bobby',
      ttl: { sec: 3, text: '' },
    });
    // 방을 열 때 휴대폰이 다시 보낸 것 — 평소 길로 목록에 들어와도 알린다
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID2, plain: true, ttlSec: 3 });
    await flushPcOutbox();
    const resent = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1].at(-1)!;
    expect(await w.openAt(w.alicePc, resent, pcCrypto)).toMatchObject({
      type: 'unsupported',
      id: ID2,
      ttl: { sec: 3, text: '' },
    });
    // 단톡에서 휴대폰으로 쓴 글이면 보내지 않는다 — 그 글을 모르는 옛 PC 에 자리만 남는다
    const before = mocked.submitDeviceEnvelopes.mock.calls.length;
    queuePcSync({ kind: 'group', peer: GROUP, id: ID2, plain: true, ttlSec: 3 });
    await flushPcOutbox();
    expect(mocked.submitDeviceEnvelopes).toHaveBeenCalledTimes(before);
    expect(loadPcOutbox('alice')).toHaveLength(0);

    // 단톡 — 옛 앱 멤버에게 넘긴 뒤 사본을 보내기 전에 지워졌다
    w.deps.loadGroupMessageText.mockResolvedValueOnce({
      bodyText: '펑',
      timestamp: 14,
      senderId: 'alice',
    });
    const body = { v: 1 as const, type: 'group_text' as const, id: ID3, group: GROUP, ts: 14 };
    const ttl = { sec: 3, text: '펑' };
    await w.frame(
      w.alicePc,
      { ...body, from: 'alice', text: null, ttl, relay: ['olduser'] },
      'own',
      pcCrypto,
    );
    expect(w.deps.onGroupMessage).toHaveBeenLastCalledWith(expect.objectContaining({ held: true }));
    await flushPcOutbox();
    expect(w.deps.releaseGroupTtl).toHaveBeenCalledWith(GROUP, ID3, 3); // 다 넘긴 뒤에야 센다
    const copy = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(copy.map((e) => `${e.recipient_user_id}/${e.route}`)).toEqual(['alice/own']);
    expect(await w.openAt(w.alicePc, copy[0]!, pcCrypto)).toMatchObject({
      type: 'group_text',
      from: 'alice',
      text: null,
      ttl: { sec: 3, text: '' },
    });
    w.stop();
  });

  it('starts counting what I read on my PC, and nothing another account names', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const seen = { v: 1 as const, type: 'ttl_read' as const, id: ID1, ts: 1, room: 'bobby' };
    await w.frame(w.alicePc, { ...seen, ids: [ID2, ID3] }, 'own', pcCrypto);
    expect(w.deps.startTtlSeenOnPc.mock.calls).toEqual([
      ['bobby', ID2],
      ['bobby', ID3],
    ]);
    await w.frame(w.bobbyPc, { ...seen, id: ID2, ids: [ID3] }, 'direct');
    expect(w.deps.startTtlSeenOnPc).toHaveBeenCalledTimes(2);
    w.stop();
  });

  it('shares poke chat keys with my own PC only, keeping them out of the plain outbox', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const pair = {
      key: toBase64(new Uint8Array(32).fill(1)),
      publicKey: toBase64(new Uint8Array(32).fill(2)),
    };
    w.deps.loadPokeKey.mockResolvedValueOnce(pair);
    mocked.submitDeviceEnvelopes.mockRejectedValueOnce(new ApiRequestError(0, 'offline'));
    syncPokeKey('bobby');
    await flushPcOutbox();
    expect(JSON.stringify(loadPcOutbox('alice'))).not.toContain(pair.key);
    const [, envs] = mocked.submitDeviceEnvelopes.mock.calls.at(-1)!;
    expect(envs.map((e) => `${e.recipient_user_id}/${e.route}`)).toEqual(['alice/own']);
    expect(await w.openAt(w.alicePc, envs[0]!, pcCrypto)).toMatchObject({
      type: 'poke_key',
      of: 'bobby',
      ...pair,
    });

    const room = {
      v: 1 as const,
      type: 'poke_key' as const,
      id: ID1,
      ts: 1,
      of: 'pk_1',
      key: pair.key,
    };
    await w.frame(w.alicePc, room, 'own', pcCrypto);
    expect(w.deps.savePokeKey).toHaveBeenCalledWith(room);
    await w.frame(w.bobbyPc, { ...room, id: ID2 }, 'direct'); // 남이 준 열쇠는 넣지 않는다
    expect(w.deps.savePokeKey).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('takes a schedule from my PC only, and drops a malformed one', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const event = { title: '민재와의 약속', startAt: 2_000, endAt: 3_000, room: 'bobby' };
    const body = { v: 1 as const, type: 'schedule' as const, id: ID1, ts: 1, room: 'bobby', event };
    await w.frame(w.alicePc, body, 'own', pcCrypto);
    expect(w.deps.applyPcSchedule).toHaveBeenCalledWith(body);
    await w.frame(w.bobbyPc, { ...body, id: ID2 }, 'direct');
    expect(w.deps.applyPcSchedule).toHaveBeenCalledTimes(1);
    const decode = (x: object) =>
      decodeDeviceBody(new TextEncoder().encode(JSON.stringify({ ...body, ...x })));
    expect(decode({ event: { ...event, endAt: 1 } })).toBeNull();
    expect(decode({ event: undefined })).toBeNull(); // 무엇을 하라는지 없다
    expect(decode({ event: undefined, was: 2_000 })).toMatchObject({ was: 2_000 });
    w.stop();
  });

  it('ignores a malformed timer', () => {
    const base = { v: 1, type: 'unsupported', id: ID1, to: 'bobby', ts: 1 };
    const decode = (ttl: unknown) =>
      decodeDeviceBody(new TextEncoder().encode(JSON.stringify({ ...base, ttl })));
    for (const ttl of [null, 3, { sec: 0, text: 'x' }, { sec: 1.5, text: 'x' }, { sec: 3 }]) {
      expect(decode(ttl)).toEqual(base);
    }
  });

  it('sends for my PC to an old-app peer and tells my PCs the result', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all); // PC 가 맺은 세션으로 답을 연다
    await w.frame(
      w.alicePc,
      { v: 1, type: 'send_command', id: ID1, to: 'bobby', ts: 11, text: '옛 앱에게' },
      'own',
      pcCrypto,
    );
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID1}`);
    expect(w.deps.sendForPc).toHaveBeenCalledWith({
      messageId: ID1,
      peer: 'bobby',
      text: '옛 앱에게',
      timestamp: 11,
    });
    await flushPcOutbox();
    const ok = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(ok.map((e) => `${e.recipient_user_id}/${e.recipient_device_id}/${e.route}`)).toEqual([
      'bobby/pc1/direct',
      'alice/pcA/own',
    ]);
    // 성공 = 평소 사본(text) — PC 는 이것으로 '보냄' 을 안다
    expect(await w.openAt(w.alicePc, ok[1]!, pcCrypto)).toMatchObject({
      type: 'text',
      id: ID1,
      to: 'bobby',
      text: '옛 앱에게',
    });

    w.deps.sendForPc.mockResolvedValueOnce({ ok: false, plain: true });
    await w.frame(
      w.alicePc,
      { v: 1, type: 'send_command', id: ID2, to: 'bobby', ts: 12, text: '안 감' },
      'own',
      pcCrypto,
    );
    await flushPcOutbox();
    const failed = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(failed.map((e) => `${e.recipient_user_id}/${e.route}`)).toEqual(['alice/own']);
    expect(await w.openAt(w.alicePc, failed[0]!, pcCrypto)).toMatchObject({
      type: 'send_failed',
      id: ID2,
      to: 'bobby',
    });
    w.stop();
  });

  it('does not run a send command that came from another account', async () => {
    const w = await setup();
    await w.frame(
      w.bobbyPc,
      { v: 1, type: 'send_command', id: ID1, to: 'carol', ts: 1, text: '대신 보내' },
      'direct',
    );
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID1}`);
    expect(w.deps.sendForPc).not.toHaveBeenCalled();
    w.stop();
  });

  it('answers a history request with chunks to that PC only, acking after the last one', async () => {
    const w = await setup();
    w.deps.loadHistory.mockResolvedValueOnce([
      {
        peer: 'bobby',
        rows: [
          { id: ID1, from: 'bobby', ts: 1, text: '예전 글' },
          { id: ID2, from: 'alice', ts: 2, text: null },
        ],
      },
    ]);
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    await w.frame(w.alicePc, { v: 1, type: 'history_request', id: ID1, ts: 3 }, 'own', pcCrypto);
    expect(w.ack).toHaveBeenLastCalledWith(`r-${ID1}`);
    const sent = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(sent.map((e) => `${e.recipient_user_id}/${e.recipient_device_id}/${e.route}`)).toEqual([
      'alice/pcA/own',
    ]);
    expect(await w.openAt(w.alicePc, sent[0]!, pcCrypto)).toMatchObject({
      type: 'history',
      peer: 'bobby',
      done: true,
      rows: [
        { id: ID1, from: 'bobby', ts: 1, text: '예전 글' },
        { id: ID2, from: 'alice', ts: 2, text: null },
      ],
    });
    w.stop();
  });

  it('sends the hide settings before history, and again when they change', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    await w.frame(w.alicePc, { v: 1, type: 'history_request', id: ID1, ts: 3 }, 'own', pcCrypto);
    const calls = mocked.submitDeviceEnvelopes.mock.calls;
    expect(await w.openAt(w.alicePc, calls[0]![1][0]!, pcCrypto)).toMatchObject({
      type: 'settings',
      hide: { all: false, rooms: { bobby: true } },
      module: '0a1b2c3d',
    });
    expect(calls).toHaveLength(2);

    // 막힌 동안 여러 번 바뀌면 마지막 값 하나만 나간다.
    w.deps.loadPcSettings.mockResolvedValue({ hide: { all: true, rooms: {} }, module: null });
    queuePcSync({ kind: 'room', peer: GROUP, id: ID2, plain: true, result: { ok: true } });
    syncPcSettings();
    syncPcSettings();
    await flushPcOutbox();
    expect(calls).toHaveLength(4);
    await w.openAt(w.alicePc, calls[2]![1][0]!, pcCrypto);
    const last = calls[3]![1];
    expect(last.map((e) => `${e.recipient_user_id}/${e.recipient_device_id}`)).toEqual([
      'alice/pcA',
    ]);
    expect(await w.openAt(w.alicePc, last[0]!, pcCrypto)).toMatchObject({
      hide: { all: true, rooms: {} },
      module: null,
    });
    expect(loadPcOutbox('alice')).toHaveLength(0);
    w.stop();
  });

  it('does not ack a history request when sending fails, so it comes again', async () => {
    const w = await setup();
    mocked.submitDeviceEnvelopes.mockRejectedValueOnce(new ApiRequestError(0, 'offline'));
    const before = w.ack.mock.calls.length;
    await w.frame(w.alicePc, { v: 1, type: 'history_request', id: ID1, ts: 3 }, 'own');
    for (let i = 0; i < 20; i++) await tick();
    expect(w.ack.mock.calls.length).toBe(before);
    w.stop();
  });

  it('builds history rows: only plain text, no unsent own rows, timers and gated rooms hidden', () => {
    const row = (id: string, senderId: string, bodyText: string | null, status = 'sent') => ({
      messageId: id,
      senderId,
      bodyText,
      timestamp: 1,
      status,
    });
    const ID3 = '33'.repeat(16);
    const ID4 = '44'.repeat(16);
    const rows = [
      row(ID1, 'bobby', '안녕', 'read'),
      row(ID2, 'alice', '보내는 중', 'pending'),
      row(ID3, 'alice', '내 글'),
      row(ID4, 'bobby', null, 'read'),
    ];
    expect(historyRowsOf(rows, { me: 'alice', roomGated: false, isTtl: () => false })).toEqual([
      { id: ID1, from: 'bobby', ts: 1, text: '안녕' },
      { id: ID3, from: 'alice', ts: 1, text: '내 글' },
      { id: ID4, from: 'bobby', ts: 1, text: null },
    ]);
    // 가리기를 켠 방의 내 글 · 타이머 글은 자리만
    expect(
      historyRowsOf(rows, { me: 'alice', roomGated: true, isTtl: (id) => id === ID1 }).map(
        (r) => r.text,
      ),
    ).toEqual([null, null, null]);
  });

  it('splits history by size and marks only the last chunk done', () => {
    let n = 0;
    const id = () => (n++).toString(16).padStart(32, '0');
    const big = 'ㄱ'.repeat(4_000);
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: (i + 100).toString(16).padStart(32, '0'),
      from: 'bobby',
      ts: i,
      text: big,
    }));
    const chunks = historyChunks([{ peer: 'bobby', rows }], id, 5);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flatMap((c) => c.rows)).toEqual(rows);
    expect(chunks.map((c) => c.done)).toEqual(chunks.map((_, i) => i === chunks.length - 1));
    for (const c of chunks) expect(encodeDeviceBody(c).length).toBeLessThanOrEqual(48_000);
    expect(historyChunks([], id, 5)).toEqual([
      expect.objectContaining({ peer: null, rows: [], done: true }),
    ]);
  });

  it('gives PCs only plain text — protected, timer and edit bodies become placeholders', () => {
    expect(pcBodyFor('안녕', false)).toEqual({ type: 'text', text: '안녕' });
    expect(pcBodyFor('안녕', true)).toEqual({ type: 'unsupported' });
    expect(pcBodyFor(encodeTtlBodyText(5, '안녕'), false)).toEqual({ type: 'unsupported' });
    expect(pcBodyFor(encodeEditBodyText(ID1, '고침'), false)).toEqual({ type: 'unsupported' });
  });

  it('gives PCs cards apart from text, so old PCs keep a placeholder instead of raw tags', async () => {
    const card = buildFriendCardBody({ username: 'carol', nickname: '캐럴' });
    const contact = buildContactCardBody('엄마', '010-0000-0000');
    expect(pcBodyFor(card, false)).toEqual({ type: 'card', text: card });
    expect(pcBodyFor(card, true)).toEqual({ type: 'unsupported' });
    expect(pcBodyFor(encodeTtlBodyText(5, card), false)).toEqual({ type: 'unsupported' });
    // 모양이 깨진 카드는 휴대폰도 글로 보인다
    expect(pcBodyFor('[[BINU_FRIEND]]', false)).toMatchObject({ type: 'text' });

    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const bobbyCrypto = cryptoOf(w.bobbyPc, w.known, w.all);
    w.rows.set(ID1, { bodyText: card, timestamp: 4 });
    w.rows.set(ID2, { bodyText: contact, timestamp: 5 });
    w.groupRows.set(ID3, { bodyText: card, timestamp: 6, senderId: 'alice' });
    queuePcSync({ kind: 'direct', peer: 'bobby', id: ID1, ...pcCopyOf(card, false) });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID2, ...pcCopyOf(contact, false) });
    const members = ['alice', 'bobby'];
    queuePcSync({ kind: 'group', peer: GROUP, id: ID3, ...pcCopyOf(card, false), members });
    // 보호된 카드 · 사라지는 카드 — 자리만
    const [ID4, ID5] = ['44'.repeat(16), '55'.repeat(16)];
    for (const id of [ID4, ID5]) w.rows.set(id, { bodyText: contact, timestamp: 7 });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID4, ...pcCopyOf(contact, true) });
    const timed = pcCopyOf(encodeTtlBodyText(5, contact), false);
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID5, ...timed });
    await flushPcOutbox();
    const sent = mocked.submitDeviceEnvelopes.mock.calls.map((c) => c[1]);
    const direct = await w.openAt(w.bobbyPc, sent[0]![0]!, bobbyCrypto);
    expect(direct).toMatchObject({ type: 'unsupported', id: ID1, card });
    expect(direct).not.toHaveProperty('text');
    expect(await w.openAt(w.alicePc, sent[0]![1]!, pcCrypto)).toMatchObject({ to: 'bobby', card });
    const forwarded = { type: 'forward', text: null, card: contact };
    expect(await w.openAt(w.alicePc, sent[1]![0]!, pcCrypto)).toMatchObject(forwarded);
    const grouped = { type: 'group_text', text: null, card };
    expect(await w.openAt(w.bobbyPc, sent[2]![0]!, bobbyCrypto)).toMatchObject(grouped);
    for (const hidden of [sent[3]!, sent[4]!]) {
      const body = await w.openAt(w.alicePc, hidden[0]!, pcCrypto);
      expect(body).toMatchObject({ type: 'forward', text: null });
      expect(body).not.toHaveProperty('card');
      expect(body).not.toHaveProperty('ttl');
    }
    w.stop();
  });

  it('carries cards in history apart from text, except hidden ones', () => {
    const card = buildContactCardBody('엄마', '010-0000-0000');
    const row = (messageId: string, senderId: string) => ({
      messageId,
      senderId,
      bodyText: card,
      timestamp: 1,
      status: 'sent',
    });
    const rows = [row(ID1, 'bobby'), row(ID2, 'alice'), row(ID3, 'bobby')];
    const opts = { me: 'alice', roomGated: true, isTtl: (id: string) => id === ID3 };
    const out = historyRowsOf(rows, opts);
    expect(out).toEqual([
      { id: ID1, from: 'bobby', ts: 1, text: null, card },
      { id: ID2, from: 'alice', ts: 1, text: null },
      { id: ID3, from: 'bobby', ts: 1, text: null },
    ]);
    const [chunk] = historyChunks([{ peer: 'bobby', rows: out }], () => ID1, 5);
    expect(decodeDeviceBody(encodeDeviceBody(chunk!))).toEqual(chunk);
    // 이상한 모양의 칸은 없는 것으로
    const odd = { ...chunk!, rows: [{ ...out[0]!, card: 7 }] } as never;
    expect(decodeDeviceBody(encodeDeviceBody(odd))).toMatchObject({ rows: [{ text: null }] });
  });

  it('gives PCs sticker and reply bodies as they are, but not protected or timer ones', () => {
    const sticker = buildStickerBody({ pack: 'masticon', id: 'hello', tint: 'lime' }, '안녕');
    const reply = encodeReplyBodyText({ messageId: ID1, senderId: 'bob', snippet: '원문' }, '답장');
    expect(pcBodyFor(sticker, false)).toEqual({ type: 'text', text: sticker });
    expect(pcBodyFor(reply, false)).toEqual({ type: 'text', text: reply });
    expect(pcBodyFor(sticker, true)).toEqual({ type: 'unsupported' });
    // 댓글 · 수정본(답장 모양)도 — PC 가 휴대폰처럼 접어서 보여 준다
    const original = { messageId: ID1, senderId: 'alice' };
    const comment = encodeCommentBodyText(original, '원문', '댓글');
    const edit = encodeEditReply(original, '원문', '고친 글');
    expect(pcBodyFor(comment, false)).toEqual({ type: 'text', text: comment });
    expect(pcBodyFor(edit, false)).toEqual({ type: 'text', text: edit });
    expect(pcBodyFor(edit, true)).toEqual({ type: 'unsupported' });
    expect(pcBodyFor(encodeTtlBodyText(5, reply), false)).toEqual({ type: 'unsupported' });
  });

  it('gives PCs plain photo · video bodies as they are, but not protected or timer ones', () => {
    const photo = '\x1EMEDIA\x1E{"b":"AAAA"}';
    expect(pcBodyFor(photo, false)).toEqual({ type: 'text', text: photo });
    expect(pcBodyFor(photo, true)).toEqual({ type: 'unsupported' });
    expect(pcBodyFor(encodeTtlBodyText(5, photo), false)).toEqual({ type: 'unsupported' });
  });

  it('applies only my own read cursors from my PCs — live frames and the catch-up on (re)connect', async () => {
    const w = await setup();
    w.typedFrame({
      type: 'read_cursor',
      reader_user_id: 'alice',
      peer_user_id: 'bobby',
      up_to_ts: 50,
    });
    // 상대가 읽은 것(나와의 대화) · 다른 종류 · 깨진 값 · 나 자신과의 방은 이 휴대폰 안 읽음과 상관없다
    w.typedFrame({
      type: 'read_cursor',
      reader_user_id: 'bobby',
      peer_user_id: 'alice',
      up_to_ts: 60,
    });
    w.typedFrame({
      type: 'ack_result',
      reader_user_id: 'alice',
      peer_user_id: 'bobby',
      up_to_ts: 70,
    });
    w.typedFrame({
      type: 'read_cursor',
      reader_user_id: 'alice',
      peer_user_id: 'bobby',
      up_to_ts: '80',
    });
    w.typedFrame({
      type: 'read_cursor',
      reader_user_id: 'alice',
      peer_user_id: 'alice',
      up_to_ts: 90,
    });
    expect(w.deps.applySelfRead.mock.calls).toEqual([['bobby', 50]]);

    // 단톡은 종류가 따로다 — 내가 읽은 것만
    w.typedFrame({
      type: 'group_read_cursor',
      reader_user_id: 'alice',
      group_id: GROUP,
      up_to_ts: 7,
    });
    w.typedFrame({
      type: 'group_read_cursor',
      reader_user_id: 'bobby',
      group_id: GROUP,
      up_to_ts: 8,
    });
    expect(w.deps.applyGroupSelfRead.mock.calls).toEqual([[GROUP, 7]]);

    mocked.fetchReadCursors.mockResolvedValueOnce({
      items: [
        { reader_user_id: 'alice', peer_user_id: 'carol', up_to_ts: 5 },
        { reader_user_id: 'carol', peer_user_id: 'alice', up_to_ts: 6 },
      ],
      groups: [{ reader_user_id: 'alice', group_id: GROUP, up_to_ts: 9 }],
    });
    w.socketOpened();
    await tick();
    await tick();
    expect(w.deps.applySelfRead.mock.calls).toEqual([
      ['bobby', 50],
      ['carol', 5],
    ]);
    expect(w.deps.applyGroupSelfRead).toHaveBeenLastCalledWith(GROUP, 9);
    // 반대로 — 서버가 아는 내 읽은 곳을 넘겨, 이 휴대폰만 아는 읽음을 올리게 한다(남의 것은 빼고)
    expect(w.deps.pushSelfReads.mock.calls).toEqual([
      [
        new Map([
          ['carol', 5],
          [GROUP, 9],
        ]),
      ],
    ]);

    // 밀린 글이 들어온 뒤 한 번 더 맞춘다(PC 에서 이미 읽은 글이 안 읽은 수를 다시 올리지 않게)
    mocked.fetchReadCursors.mockClear();
    jest.useFakeTimers();
    w.socketOpened();
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
    expect(mocked.fetchReadCursors).toHaveBeenCalledTimes(2);

    w.stop();
    expect(w.listening()).toBe(false); // 멈추면 소켓 알림 구독도 푼다
  });

  it('applies reactions and deletes I made on my PC, and nothing from other accounts', async () => {
    const w = await setup();
    const signal = (id: string, sender: string, body: object) =>
      w.raw({
        delivery_receipt_id: id,
        envelope_base64: toBase64(new TextEncoder().encode(JSON.stringify(body))),
        sender_user_id: sender,
        sender_device_id: 'pcA',
        route: 'signal',
      });
    await signal('s1', 'alice', { type: 'reaction', id: ID1, to: 'bobby', emoji: 'heart' });
    await signal('s2', 'alice', { type: 'delete', id: ID2, group: GROUP });
    await signal('s3', 'alice', { type: 'delete', id: 'bad', to: 'bobby' }); // 깨진 것은 버리고 ACK
    await signal('s4', 'bobby', { type: 'delete', id: ID1, to: 'alice' });
    expect(w.deps.applyOwnSignal.mock.calls).toEqual([
      [{ type: 'reaction', id: ID1, to: 'bobby', emoji: 'heart' }],
      [{ type: 'delete', id: ID2, group: GROUP }],
    ]);
    expect(w.ack.mock.calls.map((c) => c[0])).toEqual(['s1', 's2', 's3']);
    w.stop();
  });

  it('carries reactions and group read places in history and decodes them back', () => {
    const rows = historyRowsOf(
      [{ messageId: ID1, senderId: 'bobby', bodyText: '안녕', timestamp: 1, status: 'read' }],
      {
        me: 'alice',
        roomGated: false,
        isTtl: () => false,
        reactionsOf: () => ({ alice: 'heart' }),
      },
    );
    expect(rows[0]!.reactions).toEqual({ alice: 'heart' });
    const [chunk] = historyChunks(
      [{ group: GROUP, rows, groupReads: { bobby: 5, carol: -1 } }],
      () => ID2,
      9,
    );
    expect(decodeDeviceBody(encodeDeviceBody(chunk!))).toEqual({
      ...chunk,
      group_reads: { bobby: 5 },
    });
  });

  it('carries where the peer has read in each history chunk and decodes it back', () => {
    let n = 0;
    const id = () => (n++).toString(16).padStart(32, '0');
    const rows = [{ id: ID1, from: 'alice', ts: 3, text: '내 글' }];
    const [chunk] = historyChunks([{ peer: 'bobby', rows, peerReadTs: 3 }], id, 5);
    expect(chunk).toEqual(expect.objectContaining({ peer: 'bobby', peer_read_ts: 3, done: true }));
    expect(decodeDeviceBody(encodeDeviceBody(chunk!))).toEqual(chunk);
    // 옛 휴대폰이 보낸 묶음(필드 없음) · 깨진 값은 '모름'
    const [plain] = historyChunks([{ peer: 'bobby', rows }], id, 5);
    expect(plain).not.toHaveProperty('peer_read_ts');
    const broken = { ...chunk!, peer_read_ts: 'x' } as unknown as Parameters<
      typeof encodeDeviceBody
    >[0];
    expect(decodeDeviceBody(encodeDeviceBody(broken))).not.toHaveProperty('peer_read_ts');
  });

  it('copies a phone group message to member PCs (group route) and my PC, never to member phones', async () => {
    const w = await setup();
    w.groupRows.set(ID1, { bodyText: '단톡 글', timestamp: 11, senderId: 'alice' });
    queuePcSync({ kind: 'group', peer: GROUP, id: ID1, plain: true, members: ['alice', 'bobby'] });
    await flushPcOutbox();
    const envs = mocked.submitDeviceEnvelopes.mock.calls[0]![1];
    expect(envs.map((e) => `${e.recipient_user_id}/${e.recipient_device_id}/${e.route}`)).toEqual([
      'bobby/pc1/group',
      'alice/pcA/own',
    ]);
    expect(envs[0]!.group_id).toBe(GROUP);
    expect(envs[1]!.group_id).toBeUndefined();
    expect(mocked.submitDeviceEnvelopes.mock.calls[0]![0]).toEqual({
      bobby: 'etag-bobby',
      alice: 'etag-alice',
    });
    expect(await w.openAt(w.bobbyPc, envs[0]!)).toEqual({
      v: 1,
      type: 'group_text',
      id: ID1,
      group: GROUP,
      from: 'alice',
      ts: 11,
      text: '단톡 글',
    });
    w.stop();
  });

  it('forwards a received group message only to my PCs, without text when protected', async () => {
    const w = await setup();
    w.groupRows.set(ID2, { bodyText: '가려진 글', timestamp: 12, senderId: 'bobby' });
    queuePcSync({ kind: 'group_forward', peer: GROUP, id: ID2, plain: false });
    await flushPcOutbox();
    const envs = mocked.submitDeviceEnvelopes.mock.calls[0]![1];
    expect(envs.map((e) => `${e.recipient_user_id}/${e.route}`)).toEqual(['alice/own']);
    expect(await w.openAt(w.alicePc, envs[0]!, cryptoOf(w.alicePc, w.known, w.all))).toEqual({
      v: 1,
      type: 'group_text',
      id: ID2,
      group: GROUP,
      from: 'bobby',
      ts: 12,
      text: null,
    });
    w.stop();
  });

  it('takes group messages only from their author device or my own PC', async () => {
    const w = await setup();
    const body = (id: string, from: string) => ({
      v: 1 as const,
      type: 'group_text' as const,
      id,
      group: GROUP,
      from,
      ts: 13,
      text: '안녕',
    });
    await w.frame(w.bobbyPc, body(ID1, 'bobby'), 'group');
    await w.frame(w.bobbyPc, body(ID2, 'carol'), 'group'); // 남의 이름 — 버린다
    await w.frame(w.alicePc, body('33'.repeat(16), 'alice'), 'own');
    await w.frame(w.bobbyPc, body('44'.repeat(16), 'bobby'), 'direct'); // 단톡 글은 1:1 길로 안 받는다
    expect(w.deps.onGroupMessage.mock.calls.map((c) => [c[0].messageId, c[0].senderId])).toEqual([
      [ID1, 'bobby'],
      ['33'.repeat(16), 'alice'],
    ]);
    expect(w.ack).toHaveBeenCalledTimes(4);
    w.stop();
  });

  it('relays my PC group text to old-app members, then tells only my PCs', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const body = {
      v: 1 as const,
      type: 'group_text' as const,
      id: ID1,
      group: GROUP,
      from: 'alice',
      ts: 13,
      text: 'PC 글',
      relay: ['olduser'],
    };
    // 봉투는 한 번 열면 다시 못 연다 — 바로 ACK 하고, 못 받은 사람만 내 목록에 남겨 나중에 다시 한다
    w.groupRows.set(ID1, { bodyText: 'PC 글', timestamp: 13, senderId: 'alice' });
    w.deps.relayGroupMessage.mockResolvedValueOnce(['olduser']);
    await w.frame(w.alicePc, { ...body, relay: ['olduser', 'older'] }, 'own', pcCrypto);
    expect(w.ack).toHaveBeenCalledTimes(1);
    await flushPcOutbox();
    const m = { groupId: GROUP, messageId: ID1, timestamp: 13, text: 'PC 글' };
    expect(w.deps.relayGroupMessage.mock.calls).toEqual([[m, ['olduser', 'older']]]);
    expect(w.deps.releaseGroupTtl).not.toHaveBeenCalled();
    expect(loadPcOutbox('alice')).toMatchObject([{ kind: 'relay', members: ['olduser'] }]);
    expect(JSON.stringify(loadPcOutbox('alice'))).not.toContain('PC 글');
    expect(mocked.submitDeviceEnvelopes).not.toHaveBeenCalled();

    const later = Date.now() + 60_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    await flushPcOutbox();
    expect(w.deps.relayGroupMessage).toHaveBeenLastCalledWith(m, ['olduser']);
    expect(loadPcOutbox('alice')).toHaveLength(0);
    const envs = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(envs.map((e) => `${e.recipient_user_id}/${e.route}`)).toEqual(['alice/own']);

    // 사라지는 메시지 — 줄에는 껍질이 없어도 옛 앱 멤버에게는 다시 씌워 보낸다
    const boom = encodeTtlBodyText(5, '펑');
    w.groupRows.set(ID3, { bodyText: '펑', timestamp: 14, senderId: 'alice' });
    const ttl = { sec: 5, text: '펑' };
    await w.frame(w.alicePc, { ...body, id: ID3, ts: 14, text: null, ttl }, 'own', pcCrypto);
    expect(w.deps.onGroupMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ messageId: ID3, text: boom }),
    );
    await flushPcOutbox();
    expect(w.deps.relayGroupMessage).toHaveBeenLastCalledWith(
      { groupId: GROUP, messageId: ID3, timestamp: 14, text: boom },
      ['olduser'],
    );
    const copy = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(await w.openAt(w.alicePc, copy[0]!, pcCrypto)).toMatchObject({ text: null, ttl });

    // 남이 보낸 글의 relay 는 믿지 않는다
    await w.frame(w.bobbyPc, { ...body, id: ID2, from: 'bobby' }, 'group');
    await flushPcOutbox();
    expect(w.deps.relayGroupMessage).toHaveBeenCalledTimes(3);
    w.stop();
  });

  it('runs room requests only for my own PC and reports the result', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const cmd = {
      v: 1 as const,
      type: 'room_command' as const,
      id: ID1,
      ts: 14,
      op: 'invite' as const,
      room: GROUP,
      members: [{ id: 'carol', name: '캐럴' }],
    };
    w.deps.runRoomCommand.mockResolvedValueOnce({ ok: false, failed: ['carol'] });
    await w.frame(w.alicePc, cmd, 'own', pcCrypto);
    await flushPcOutbox();
    expect(w.deps.runRoomCommand).toHaveBeenCalledWith(cmd);
    const envs = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(await w.openAt(w.alicePc, envs[0]!, pcCrypto)).toMatchObject({
      type: 'room_result',
      id: ID1,
      room: GROUP,
      ok: false,
      failed: ['carol'],
    });
    await w.frame(w.bobbyPc, { ...cmd, id: ID2 }, 'direct');
    // 비밀방은 휴대폰 전용이라 PC 가 나가게 하지 못한다
    const secret = { v: 1 as const, type: 'room_command' as const, ts: 15, op: 'leave' as const };
    await w.frame(
      w.alicePc,
      { ...secret, id: '33'.repeat(16), room: 'sg_' + 'ab'.repeat(32) },
      'own',
      pcCrypto,
    );
    await flushPcOutbox();
    expect(w.deps.runRoomCommand).toHaveBeenCalledTimes(1);
    w.stop();
  });

  it('keeps a stuck room request without its key, holding only that room', async () => {
    const w = await setup();
    const pcCrypto = cryptoOf(w.alicePc, w.known, w.all);
    const base = { v: 1 as const, type: 'room_command' as const, ts: 16, room: GROUP };
    const key = toBase64(new Uint8Array(32).fill(9));
    const members = [{ id: 'carol', name: '캐럴' }];
    w.deps.runRoomCommand.mockRejectedValueOnce(new Error('offline'));
    await w.frame(
      w.alicePc,
      { ...base, id: ID1, op: 'create', title: '새 방', key, members },
      'own',
      pcCrypto,
    );
    await w.frame(w.alicePc, { ...base, id: ID2, op: 'leave' }, 'own', pcCrypto);
    expect(w.ack).toHaveBeenCalledTimes(2);
    expect(w.deps.saveRoomKey).toHaveBeenCalledWith(GROUP, key);
    w.rows.set(ID1, { bodyText: '다른 방 글', timestamp: 5 });
    queuePcSync({ kind: 'forward', peer: 'bobby', id: ID1, plain: true });
    await flushPcOutbox();
    expect(w.deps.runRoomCommand).toHaveBeenCalledTimes(1);
    expect(mocked.submitDeviceEnvelopes).toHaveBeenCalledTimes(1); // 다른 글은 나갔다
    expect(loadPcOutbox('alice').map((i) => i.id)).toEqual([ID1, ID2]);
    expect(JSON.stringify(loadPcOutbox('alice'))).not.toContain(key);

    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    await flushPcOutbox();
    expect((w.deps.runRoomCommand.mock.calls as unknown[][]).map((c) => c[0])).toMatchObject([
      { op: 'create' },
      { op: 'create' },
      { op: 'leave' },
    ]);
    expect(loadPcOutbox('alice')).toHaveLength(0);

    // 일주일이 지나도 못 했으면 PC 에 못 했다고 알린다
    w.deps.runRoomCommand.mockRejectedValueOnce(new Error('offline'));
    await w.frame(w.alicePc, { ...base, id: ID1, op: 'leave' }, 'own', pcCrypto);
    await flushPcOutbox();
    clock.mockReturnValue(now + 8 * 24 * 60 * 60_000);
    await flushPcOutbox();
    expect(w.deps.runRoomCommand).toHaveBeenCalledTimes(4);
    const last = mocked.submitDeviceEnvelopes.mock.calls.at(-1)![1];
    expect(await w.openAt(w.alicePc, last[0]!, pcCrypto)).toMatchObject({
      type: 'room_result',
      id: ID1,
      ok: false,
    });
    w.stop();
  });

  it('puts group history in chunks with peer null so old PCs skip them', () => {
    const chunks = historyChunks(
      [
        { peer: 'bobby', rows: [{ id: ID1, from: 'bobby', ts: 1, text: '1:1' }] },
        { group: GROUP, rows: [{ id: ID2, from: 'carol', ts: 2, text: '단톡' }] },
      ],
      () => '55'.repeat(16),
      5,
    );
    expect(chunks.map((c) => [c.peer, c.group, c.done])).toEqual([
      ['bobby', undefined, false],
      [null, GROUP, true],
    ]);
    expect(decodeDeviceBody(encodeDeviceBody(chunks[1]!))).toMatchObject({
      peer: null,
      group: GROUP,
    });
    expect(
      decodeDeviceBody(encodeDeviceBody({ ...chunks[1]!, group: 'sg_' + 'a'.repeat(64) })),
    ).toBeNull();
  });
});
