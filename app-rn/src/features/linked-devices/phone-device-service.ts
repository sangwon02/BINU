/**
 * PC 비누 · 휴대폰 쪽 기기 서비스 (설계2 7 · 8단계).
 *
 * - 시작: 이 휴대폰을 기기 목록에 올리고 `/v2/normal/subscribe` 를 연다. 서버 기능이 꺼져 있으면(404)
 *   아무것도 하지 않는다 — 지금 운영 서버와 섞여도 동작이 그대로다.
 * - 받기: 다른 사람의 PC 가 보낸 1:1 을 열어 **기존 1:1 수신 경로**(`onDecodedMessage`)로 넘긴다.
 *   저장 · 중복 거름 · 차단 거름 · 알림이 휴대폰끼리 온 메시지와 같다. 내 PC 가 보낸 1:1(own)은 내 대화에
 *   '보낸 메시지' 로 남긴다.
 * - 보내기(보낼 목록 · `phone-device-outbox`): 휴대폰에서 보낸 일반 1:1 은 상대의 PC 들(direct)과 내 PC 들(own)에,
 *   휴대폰이 받은 일반 1:1 은 내 PC 들에 전달(forward)한다. 옛 앱 친구는 PC 로 직접 못 보내므로 휴대폰 앱이
 *   열려 있을 때 이 전달로 PC 에 닿는다. 상대 휴대폰은 기존 경로 그대로다.
 * - 대신 보내기(10단계): 내 PC 가 옛 앱 상대에게 쓴 글(send_command)을 휴대폰 앱이 열릴 때 기존 1:1 로 보낸다.
 * - 단톡에서 내 PC 가 쓴 글은 새 앱 멤버에게 PC 가 바로 보내고, 옛 앱 멤버(relay)에게는 이 휴대폰이 대신 보낸다. 단톡
 *   만들기 · 초대 · 나가기(room_command)도 열쇠가 휴대폰에만 있어 여기서 한다(2026-12-10).
 * - 이전 대화(12단계): 연결한 PC 가 요청하면(history_request) 휴대폰 DB 의 일반 1:1 을 묶음으로 그 PC 에 보낸다.
 *
 * 세션은 기존 저장소에 `md2/…` 키로 따로 둔다(기존 `peerUserId` 키와 겹치지 않는다).
 */

import { NormalMessageSocket, resolveServerWsUrl } from '@/api/ws/normal-message-socket';
import type { NormalDeliveryFrame } from '@/api/ws/normal-message-socket';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { randomBytes } from '@/crypto/normal/primitives/random';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import type { DecodedNormalMessage } from '@/features/chats/normal-message-ws';
import { parseBubblePayload } from '@/features/chats/chat-card';
import { isMediaBodyText, messageIdBytesToHex } from '@/features/chats/normal-media-body-codec';
import { isEditableNormalBody } from '@/features/chats/normal-message-editable';
import { isReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { isSealedBodyText } from '@/features/chats/normal-sealed-envelope';
import {
  decodeTtlBodyText,
  encodeTtlBodyText,
  isTtlBodyText,
  stripTtlBodyText,
} from '@/features/chats/normal-ttl-body-codec';
import { buildDefaultRespondPrekeyMaterial } from '@/features/chats/respond-prekey-material';
import { ApiRequestError } from '@/api/client';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { isStickerBody } from '@/features/stickers/sticker-body';
import { useAuthStore } from '@/store/auth-store';

import {
  DevicesChangedError,
  fetchDeviceBundle,
  fetchDeviceList,
  fetchReadCursors,
  registerPhoneDevice,
  submitDeviceEnvelopes,
} from './device-api';
import {
  devicePrincipal,
  openFromDevice,
  sealForDevice,
  type DeviceAddress,
  type DeviceCrypto,
} from './device-crypto';
import { DeviceDirectory, PHONE_DEVICE_ID } from './device-directory';
import {
  decodeDeviceBody,
  decodeDeviceSignal,
  encodeDeviceBody,
  isNormalGroupId,
  type DeviceBody,
  type DeviceHistoryBody,
  type DeviceHistoryRow,
  type DevicePokeKeyBody,
  type DeviceRoomCommandBody,
  type DeviceScheduleBody,
  type DeviceSettingsBody,
  type DeviceSignal,
  type DeviceTtl,
} from './device-message-protocol';
import {
  loadPcOutbox,
  loadPcSyncActive,
  savePcOutbox,
  savePcSyncActive,
  type PcSyncItem,
} from './phone-device-outbox';

let socket: NormalMessageSocket | null = null;

/** 기기 메시지함 소켓 — 처음 쓸 때 만든다(서버 기능이 꺼져 있으면 끝까지 안 만든다). */
export function phoneDeviceSocket(): NormalMessageSocket {
  socket ??= new NormalMessageSocket({
    // signals=1 — 내 PC 가 한 반응 · 삭제도 받겠다(모르는 옛 앱에는 서버가 주지 않는다).
    url: resolveServerWsUrl('/v2/normal/subscribe?signals=1'),
    getToken: () => useAuthStore.getState().token,
  });
  return socket;
}

/** 앱이 뒤에 오래 있다 — 연결만 쉰다 (`NormalMessageSocket.park`). */
export function parkPhoneDeviceSocket(): void {
  socket?.park();
}

/** 앱이 다시 앞으로 나왔을 때 — 열어 둔 소켓을 확인하고 못 보낸 것을 다시 보낸다. */
export function checkPhoneDeviceSocket(): void {
  socket?.unpark();
  socket?.checkAlive();
  flushPcOutbox();
}

export interface PhoneDeviceDeps {
  username: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  onDecodedMessage: (msg: DecodedNormalMessage) => Promise<void> | void;
  /**
   * 내 PC 가 보낸 1:1 을 내 대화에 '보낸 메시지' 로 남긴다. 이미 있으면 아무것도 안 한다. ttlSec = 사라지는 메시지 —
   * 보낸 때부터 세고, 이미 다 됐으면 남기지 않는다.
   */
  recordOwnSent: (m: {
    messageId: string;
    peer: string;
    text: string;
    timestamp: number;
    ttlSec?: number;
  }) => Promise<void>;
  /** 보낼 목록이 원문을 읽는 곳(암호화된 메시지 DB). 지워졌으면 null. */
  loadMessageText: (messageId: string) => Promise<{ bodyText: string; timestamp: number } | null>;
  /**
   * 내 PC 가 옛 앱 상대에게 대신 보내 달라고 한 글 — 기존 1:1 로 보내고 내 대화에 내 메시지로 남긴다. 이미
   * 보낸 id 면 다시 보내지 않는다. 나머지 값은 PC 에 줄 사본(`pcCopyOf` · 이 방이 모듈 보호면 원문을 안 준다).
   */
  sendForPc: (m: {
    messageId: string;
    peer: string;
    text: string;
    timestamp: number;
  }) => Promise<{ ok: boolean } & PcCopy>;
  /** 콕 채팅 열쇠 — of = 내가 찌른 사람이면 그때 만든 키쌍, 방 id 면 방 열쇠. 없으면 null(방이 닫혔다). */
  loadPokeKey: (of: string) => Promise<PokeKey | null>;
  /** 내 PC 가 찌르거나 반응해 만든 열쇠를 넣고, 열려 있는 콕 채팅을 다시 연다. */
  savePokeKey: (body: DevicePokeKeyBody) => Promise<void>;
  /** 이전 대화(일반 1:1) — 상대마다 최근 메시지를 PC 에 줄 모양으로(`historyRowsOf`) + 상대가 읽은 곳. */
  loadHistory: () => Promise<{ peer: string; rows: DeviceHistoryRow[]; peerReadTs?: number }[]>;
  /**
   * 기기 봉투로 온 일반 단톡 글(다른 멤버의 기기 · 내 PC) — 단톡 수신 경로에 넣는다. senderId 가 나면 내가 보낸
   * 글로 남긴다. 이미 있는 id 면 아무것도 안 한다. held = 옛 앱 멤버에게 넘길 글 — 사라지는 메시지면 다 넘긴
   * 뒤(`releaseGroupTtl`)부터 센다.
   */
  onGroupMessage: (m: {
    groupId: string;
    senderId: string;
    messageId: string;
    timestamp: number;
    text: string;
    held?: true;
  }) => Promise<void>;
  releaseGroupTtl: (groupId: string, messageId: string, sec: number) => void;
  /** 내 PC 에서 본 받은 사라지는 메시지 — 이 휴대폰에서도 세기 시작한다. */
  startTtlSeenOnPc: (room: string, messageId: string) => void;
  /** 내 PC 가 쓴 단톡 글을 기기 봉투를 못 받는 멤버에게 단톡 열쇠로 보낸다. 연결 문제로 못 보낸 사람을 돌려준다. */
  relayGroupMessage: (
    m: { groupId: string; messageId: string; timestamp: number; text: string },
    to: string[],
  ) => Promise<string[]>;
  /** PC 가 새 단톡에 쓰라고 준 방 열쇠를 안전한 곳에 둔다. */
  saveRoomKey: (room: string, key: string) => Promise<void>;
  /** 내 PC 가 부탁한 단톡 만들기 · 초대 · 나가기. 연결 문제면 던진다(나중에 다시 한다). */
  runRoomCommand: (c: DeviceRoomCommandBody) => Promise<{ ok: boolean; failed?: string[] }>;
  /** 보낼 목록이 단톡 원문을 읽는 곳. 지워졌으면 null. */
  loadGroupMessageText: (
    groupId: string,
    messageId: string,
  ) => Promise<{ bodyText: string; timestamp: number; senderId: string } | null>;
  /** 이전 단톡 대화 — 방마다 최근 메시지(`historyRowsOf` 모양). */
  loadGroupHistory: () => Promise<
    { group: string; rows: DeviceHistoryRow[]; groupReads?: Record<string, number> }[]
  >;
  /** 내 PC 가 알아야 하는 휴대폰 설정 — 가리기를 켠 방 · 내 모듈 번호 · 다가올 일정. */
  loadPcSettings: () => Promise<Pick<DeviceSettingsBody, 'hide' | 'module' | 'events'>>;
  /** 내 PC 의 라임이 카드로 넣은 일정. 같은 것이 다시 와도 한 번만 들어간다. */
  applyPcSchedule: (body: DeviceScheduleBody) => Promise<void>;
  /** 내 PC 에서 그 상대와의 일반 1:1 을 upTo(메시지 시각)까지 읽었다 — 이 휴대폰도 읽음으로. */
  applySelfRead: (peer: string, upTo: number) => Promise<void>;
  /** 위와 같다 — 일반 단톡. */
  applyGroupSelfRead: (groupId: string, upTo: number) => Promise<void>;
  /** 서버가 아는 내 읽은 곳(방 id 소문자 → 메시지 시각)보다 더 읽은 방을 서버에 올린다. */
  pushSelfReads: (known: ReadonlyMap<string, number>) => Promise<void>;
  /** 내가 PC 에서 단 반응 · 모두에게 삭제한 내 글 — 이 휴대폰에도. 방 = `group ?? to`. */
  applyOwnSignal: (signal: DeviceSignal) => Promise<void>;
}

/** 콕 채팅 열쇠(`features/poke/poke-key-vault`). */
export type PokeKey = Pick<DevicePokeKeyBody, 'key' | 'publicKey'>;

/** PC 에 줄 사본 — 원문을 줘도 되는가 · 사라지는 메시지면 몇 초. */
export type PcCopy = Pick<PcSyncItem, 'plain' | 'ttlSec'>;

interface Running {
  deps: PhoneDeviceDeps;
  directory: DeviceDirectory;
  crypto: DeviceCrypto;
}

let running: Running | null = null;
/** 지금 로그인한 계정 — 등록이 끝나기 전에 온 메시지도 보낼 목록에 넣으려고 따로 둔다. */
let currentUser: string | null = null;

/** 기기 세션을 읽고 고치는 일은 하나씩 — 받기와 보내기가 같은 세션을 동시에 고치지 않게. */
let lane: Promise<unknown> = Promise.resolve();
function inDeviceLane<T>(work: () => Promise<T>): Promise<T> {
  const run = lane.then(work, work);
  lane = run.catch(() => undefined);
  return run;
}

const REGISTER_RETRY_MS = [0, 2_000, 5_000, 15_000, 60_000];
const READS_AGAIN_MS = 5_000;

/** 시작하고 멈추는 함수를 돌려준다. 같은 로그인에서 다시 불러도 된다(이전 것을 멈추고 새로). */
export function startPhoneDevices(deps: PhoneDeviceDeps): () => void {
  let stopped = false;
  currentUser = deps.username;
  const self: DeviceAddress = { userId: deps.username, deviceId: PHONE_DEVICE_ID };
  const directory = new DeviceDirectory({
    self,
    ownPhoneIdentity: deps.identityPub,
    fetchList: fetchDeviceList,
    now: Date.now,
    // 상대가 방금 연결한 PC 를 1분 안에 알아챈다(보낼 때마다 묻지는 않는다).
    maxAgeMs: 60_000,
  });
  const respond = buildDefaultRespondPrekeyMaterial({
    identityPub: deps.identityPub,
    prekeyStore: deps.prekeyStore,
  });
  const me: Running = {
    deps,
    directory,
    crypto: {
      self,
      identityProvider: deps.identityProvider,
      identityPub: deps.identityPub,
      sessionStore: deps.sessionStore,
      prekeyStore: deps.prekeyStore,
      loadRespondMaterial: () => respond.loadRespondMaterial(),
      fetchBundle: fetchDeviceBundle,
      verifiedIdentityOf: (peer, opening) => directory.verifiedIdentityOf(peer, opening),
      now: Date.now,
    },
  };

  const offDelivery = phoneDeviceSocket().onDelivery((frame) => {
    if (stopped) return;
    void inDeviceLane(() => handleFrame(me, frame));
  });
  // 내가 PC 에서 읽은 곳 — 서버가 기기 소켓으로 알려 주고, 붙을 때 한 번 조회해 꺼져 있던 동안의 몫을 맞춘다.
  const selfRead = (reader: unknown, peer: unknown, upTo: unknown) => {
    if (stopped || reader !== deps.username || typeof peer !== 'string' || peer === deps.username)
      return;
    if (!Number.isSafeInteger(upTo) || (upTo as number) <= 0) return;
    const apply = isNormalGroupId(peer) ? deps.applyGroupSelfRead : deps.applySelfRead;
    void apply(peer, upTo as number).catch((err: unknown) => {
      console.warn('[linked-devices] PC 읽음 반영 실패:', (err as Error).message);
    });
  };
  const offTyped = phoneDeviceSocket().onTypedFrame((f) => {
    if (f.type === 'read_cursor') selfRead(f.reader_user_id, f.peer_user_id, f.up_to_ts);
    if (f.type === 'group_read_cursor') selfRead(f.reader_user_id, f.group_id, f.up_to_ts);
  });
  const syncReads = () => {
    if (stopped) return;
    void fetchReadCursors()
      .then(async ({ items, groups }) => {
        const known = new Map<string, number>();
        const take = (reader: string, room: string, upTo: number) => {
          selfRead(reader, room, upTo);
          if (reader === deps.username) known.set(room.toLowerCase(), upTo);
        };
        for (const x of items) take(x.reader_user_id, x.peer_user_id, x.up_to_ts);
        for (const x of groups) take(x.reader_user_id, x.group_id, x.up_to_ts);
        // 반대로 이 휴대폰만 아는 읽음(인터넷이 끊긴 사이 읽음 등)은 올린다 — 맞출 PC 가 있을 때만.
        const own = await directory.devicesOf(deps.username);
        if (!stopped && own !== null && own.devices.length > 1) await deps.pushSelfReads(known);
      })
      .catch(() => undefined);
  };
  // shortcut: 휴대폰이 꺼진 사이 PC 에서 이미 읽은 글도 밀린 글로 들어오며 안 읽은 수를 올린다 — 잠시 뒤 한 번 더
  // 맞춘다. 밀린 글이 5초보다 오래 걸려 들어오면 다음에 붙을 때 맞는다(문제가 되면 다 받은 시점에 맞춘다).
  let readsAgain: ReturnType<typeof setTimeout> | undefined;
  const offOpen = phoneDeviceSocket().onOpen(() => {
    void flushPcOutbox(); // 인터넷이 끊긴 사이 기기 목록을 못 받아 멈춘 것(가리기 설정 등)
    syncReads();
    clearTimeout(readsAgain);
    readsAgain = setTimeout(syncReads, READS_AGAIN_MS);
  });

  void (async () => {
    for (let i = 0; !stopped; i++) {
      const wait = REGISTER_RETRY_MS[Math.min(i, REGISTER_RETRY_MS.length - 1)] ?? 60_000;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (stopped) return;
      try {
        const r = await registerPhoneDevice(toBase64(deps.identityPub));
        if (r === 'off') {
          // 서버에 PC 기능이 없다 — 보낼 목록도 쌓지 않는다.
          setPcSyncActive(deps.username, false);
          return;
        }
        if (r === 'ok' && !stopped) {
          setPcSyncActive(deps.username, true);
          running = me;
          phoneDeviceSocket().connect();
          flushPcOutbox();
          return;
        }
        // 'not-ready' — 신원 키 등록(crypto-store)이 아직이다. 잠시 뒤 다시.
      } catch (err) {
        console.warn('[linked-devices] 휴대폰 기기 등록 실패 · 다시 시도:', (err as Error).message);
      }
    }
  })();

  return () => {
    stopped = true;
    offDelivery();
    offTyped();
    offOpen();
    clearTimeout(readsAgain);
    if (running === me) running = null;
    if (currentUser === deps.username) currentUser = null;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    phoneDeviceSocket().disconnect();
  };
}

/**
 * 다른 사람의 기기가 보낸 1:1(direct)과 내 PC 가 보낸 것(own)을 연다. 단톡은 다음 단계라 **열지 않고 둔다** —
 * 열면 세션이 앞으로 가서 나중에 처리할 수 없다.
 */
async function handleFrame(me: Running, frame: NormalDeliveryFrame): Promise<void> {
  const username = me.deps.username;
  const sender = frame.sender_user_id;
  const senderDevice = frame.sender_device_id;
  if (!sender || !senderDevice) return;
  const direct = frame.route === 'direct' && sender !== username;
  const own = frame.route === 'own' && sender === username && senderDevice !== PHONE_DEVICE_ID;
  const group = frame.route === 'group' && sender !== username;
  const signal = frame.route === 'signal' && sender === username;
  if (!direct && !own && !group && !signal) return;
  try {
    if (signal) {
      const s = decodeDeviceSignal(fromBase64(frame.envelope_base64));
      if (s !== null) await me.deps.applyOwnSignal(s);
      phoneDeviceSocket().ack(frame.delivery_receipt_id);
      return;
    }
    const opened = await openFromDevice(me.crypto, fromBase64(frame.envelope_base64), {
      userId: sender,
      deviceId: senderDevice,
    });
    const body = decodeDeviceBody(opened.plaintext);
    if (direct && body?.type === 'text' && body.to === username) {
      await me.deps.onDecodedMessage({
        conversationId: sender,
        senderId: sender,
        messageId: body.id,
        timestamp: body.ts,
        plaintext: new TextEncoder().encode(body.text),
        serverConversationId: null,
        serverMessageKind: null,
        viaLinkedDevice: true,
      });
    }
    if (own && body?.type === 'text' && body.to !== username) {
      await me.deps.recordOwnSent({
        messageId: body.id,
        peer: body.to,
        text: body.text,
        timestamp: body.ts,
      });
    }
    if (own && body?.type === 'unsupported' && body.ttl !== undefined && body.to !== username) {
      await me.deps.recordOwnSent({
        messageId: body.id,
        peer: body.to,
        text: body.ttl.text,
        timestamp: body.ts,
        ttlSec: body.ttl.sec,
      });
    }
    if (own && body?.type === 'send_command' && body.to !== username) {
      // 옛 앱 상대에게 대신 보낸다. 결과는 보낼 목록으로 — 성공이면 평소 사본(PC 가 '보냄' 으로 바꾼다), 실패면 알림.
      const { ok, ...copy } = await me.deps.sendForPc({
        messageId: body.id,
        peer: body.to,
        text: body.text,
        timestamp: body.ts,
      });
      const kind = ok ? ('direct' as const) : ('failed' as const);
      queuePcSync({ kind, peer: body.to, id: body.id, ...copy });
    }
    // 일반 단톡 — 멤버의 기기가 보낸 그 사람 글, 또는 내 PC 가 보낸 내 글만.
    // 내 PC 의 사라지는 메시지는 ttl 칸으로 온다(이 칸을 모르는 옛 휴대폰이 안 사라지는 글로 남기지 않게).
    const groupText =
      body?.type !== 'group_text'
        ? null
        : own && body.ttl !== undefined
          ? encodeTtlBodyText(body.ttl.sec, body.ttl.text)
          : body.text;
    if (
      body?.type === 'group_text' &&
      groupText !== null &&
      ((group && body.from === sender) || (own && body.from === username))
    ) {
      await me.deps.onGroupMessage({
        groupId: body.group,
        senderId: body.from,
        messageId: body.id,
        timestamp: body.ts,
        text: groupText,
        ...(own && body.relay !== undefined && { held: true as const }),
      });
      if (own && body.relay !== undefined) {
        queuePcSync({
          kind: 'relay',
          peer: body.group,
          id: body.id,
          ...pcCopyOf(groupText, false),
          members: body.relay,
        });
      }
    }
    if (own && body?.type === 'poke_key') await me.deps.savePokeKey(body);
    if (own && body?.type === 'schedule') await me.deps.applyPcSchedule(body);
    if (own && body?.type === 'ttl_read') {
      for (const id of body.ids) me.deps.startTtlSeenOnPc(body.room, id);
    }
    if (own && body?.type === 'room_command') {
      const { key, ...command } = body;
      if (key !== undefined) {
        // 못 넣어도 부탁은 남긴다 — 만들 때 열쇠가 없어 PC 에 실패로 알린다.
        await me.deps.saveRoomKey(body.room, key).catch((err: unknown) => {
          console.warn('[linked-devices] 방 열쇠 저장 실패:', (err as Error).message);
        });
      }
      queuePcSync({ kind: 'command', peer: body.room, id: body.id, plain: true, command });
    }
    if (own && body?.type === 'history_request') {
      // 다 보낸 뒤에 ACK 한다 — 도중에 앱이 꺼지면 다음에 요청이 다시 와서 처음부터 보낸다(PC 가 id 로 합친다).
      await exportHistory(me, { userId: sender, deviceId: senderDevice });
    }
    // 모르는 본문 · 남에게 갈 본문은 저장하지 않고 ACK 만 한다(큐가 막히지 않게).
    phoneDeviceSocket().ack(frame.delivery_receipt_id);
  } catch (err) {
    // ACK 하지 않는다 — 다시 붙을 때 서버가 다시 보낸다(기존 1:1 수신과 같은 규칙).
    console.warn(
      `[linked-devices] 기기 메시지 처리 실패 · from=${sender}/${senderDevice}:`,
      (err as Error).message,
    );
  }
}

/**
 * PC 에 줄 본문 — 평범한 글 · 일반 사진 · 영상(2026-12-01) · 이모티콘 · 답장(2026-12-04) · 댓글 · 수정본(12-10)은
 * 원문, 모듈 보호 · 타이머 등은 자리만. 댓글 · 수정본은 답장 모양이라 모르는 옛 PC 는 인용 답장으로 보여 준다.
 * 미디어 원문은 휴대폰끼리 쓰는 그 문자열(열쇠 포함)이다 — 기기 봉투가 E2EE 라 그대로 싣는다.
 * 카드(친구 · 연락처 · 비밀 대화)는 옛 PC 가 태그 글자를 보이지 않게 `card` 칸으로 따로 간다.
 */
export function pcBodyFor(
  bodyText: string,
  protectedOnWire: boolean,
): { type: 'text' | 'card'; text: string } | { type: 'unsupported' } {
  if (protectedOnWire || isTtlBodyText(bodyText) || isSealedBodyText(bodyText)) {
    return { type: 'unsupported' };
  }
  if (parseBubblePayload(bodyText).kind !== 'plain') return { type: 'card', text: bodyText };
  const plain =
    isEditableNormalBody(bodyText) ||
    isStickerBody(bodyText) ||
    isReplyBodyText(bodyText) ||
    isMediaBodyText(bodyText) ||
    decodeMediaRefPayloadOrNull(bodyText) !== null;
  return plain ? { type: 'text', text: bodyText } : { type: 'unsupported' };
}

/** 보낼 목록에 넣을 때 정하는 사본. `wire` = 보낸 · 받은 그대로의 글(타이머 껍질 포함). */
export function pcCopyOf(wire: string, protectedOnWire: boolean): PcCopy {
  const ttl = decodeTtlBodyText(wire);
  const plain = pcBodyFor(ttl?.body ?? wire, protectedOnWire).type !== 'unsupported';
  return { plain, ...(ttl !== null && { ttlSec: ttl.sec }) };
}

// ── 보낼 목록 ────────────────────────────────────────────────────────────────

const activeFlags = new Map<string, boolean>();

function isPcSyncActive(username: string): boolean {
  if (!activeFlags.has(username)) activeFlags.set(username, loadPcSyncActive(username));
  return activeFlags.get(username) === true;
}

function setPcSyncActive(username: string, on: boolean): void {
  activeFlags.set(username, on);
  savePcSyncActive(username, on);
  if (!on) savePcOutbox(username, []);
}

const GIVE_UP_MS = 7 * 24 * 60 * 60_000;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60_000;

let flushing: Promise<void> | null = null;
let flushAgain = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * PC 로 보낼 것을 목록에 넣고 보내기를 시작한다. 기다리지 않는다.
 * shortcut: 서버 기능을 한 번도 확인 못 한 첫 실행(설치 직후 등록 전)에 오간 메시지는 넣지 않는다,
 * PC 는 12단계 이력 가져오기로 받는다.
 */
export function queuePcSync(
  item: Pick<
    PcSyncItem,
    'kind' | 'peer' | 'id' | 'plain' | 'ttlSec' | 'members' | 'result' | 'command' | 'forPc'
  >,
): void {
  const username = running?.deps.username ?? currentUser;
  if (username === null || !isPcSyncActive(username)) return;
  const items = loadPcOutbox(username);
  if (items.some((x) => x.kind === item.kind && x.id === item.id && x.peer === item.peer)) return;
  items.push({ ...item, at: Date.now(), tries: 0, nextAt: 0 });
  savePcOutbox(username, items);
  flushPcOutbox();
}

/** 가리기 설정 · 모듈 번호가 바뀌었다 — 내 PC 들에 알린다. 아직 안 나간 것이 있으면 그걸 대신한다. */
export function syncPcSettings(): void {
  const username = running?.deps.username ?? currentUser;
  if (username === null || !isPcSyncActive(username)) return;
  const items = loadPcOutbox(username);
  const rest = items.filter((x) => x.kind !== 'settings' || x.sealed !== undefined);
  if (rest.length !== items.length) savePcOutbox(username, rest);
  queuePcSync({ kind: 'settings', peer: username, id: newBodyId(), plain: true });
}

/** 콕 채팅 열쇠가 생겼다 — 내 PC 에서도 그 방의 글이 열리게. of = 내가 찌른 사람 · 콕 채팅 방 id. */
export function syncPokeKey(of: string): void {
  queuePcSync({ kind: 'poke', peer: of, id: newBodyId(), plain: true });
}

const newBodyId = () => messageIdBytesToHex(randomBytes(16));

async function settingsBody(me: Running, id: string): Promise<DeviceSettingsBody> {
  return { v: 1, type: 'settings', id, ts: Date.now(), ...(await me.deps.loadPcSettings()) };
}

/**
 * 보낼 목록을 앞에서부터 보낸다(순서를 지킨다 — 앞의 것이 막히면 뒤의 것도 기다린다). PC 가 부탁한 일이 막히면 그
 * 방의 다음 부탁만 기다린다.
 */
export function flushPcOutbox(): Promise<void> {
  const me = running;
  if (me === null) return Promise.resolve();
  if (flushing !== null) {
    flushAgain = true;
    return flushing;
  }
  flushing = (async () => {
    do {
      flushAgain = false;
      await flushOnce(me);
    } while (flushAgain && running === me);
  })()
    .catch((err: unknown) => {
      console.warn('[linked-devices] 보낼 목록 처리 실패:', (err as Error).message);
    })
    .finally(() => {
      flushing = null;
    });
  return flushing;
}

function updateItem(username: string, item: PcSyncItem, remove = false): void {
  const items = loadPcOutbox(username);
  const at = items.findIndex(
    (x) => x.kind === item.kind && x.id === item.id && x.peer === item.peer,
  );
  if (at < 0) return;
  if (remove) items.splice(at, 1);
  else items[at] = item;
  savePcOutbox(username, items);
}

async function flushOnce(me: Running): Promise<void> {
  const username = me.deps.username;
  const held = new Set<string>(); // 부탁이 막힌 방
  let wake = Infinity;
  for (const item of loadPcOutbox(username)) {
    if (running !== me) return;
    const job = item.kind === 'relay' || item.kind === 'command';
    if (job && held.has(item.peer)) continue;
    const now = Date.now();
    if (now - item.at > GIVE_UP_MS) {
      await dropSessions(me, item.sealed?.fresh ?? []);
      updateItem(username, item, true);
      if (item.kind === 'command') reportRoomResult(item, { ok: false });
      continue;
    }
    if (item.nextAt <= now) {
      let outcome = await inDeviceLane(() => (job ? runJob(me, item) : sendItem(me, item)));
      if (outcome === 'reseal') outcome = await inDeviceLane(() => sendItem(me, item));
      if (outcome === 'done') {
        updateItem(username, item, true);
        continue;
      }
      item.tries += 1;
      item.nextAt = now + Math.min(FIRST_RETRY_MS * 2 ** (item.tries - 1), MAX_RETRY_MS);
      updateItem(username, item);
    }
    wake = Math.min(wake, item.nextAt - now);
    if (!job) break;
    held.add(item.peer);
  }
  if (wake !== Infinity) scheduleRetry(wake);
}

function reportRoomResult(item: PcSyncItem, result: NonNullable<PcSyncItem['result']>): void {
  queuePcSync({ kind: 'room', peer: item.peer, id: item.id, plain: true, result });
}

/** 내 PC 가 부탁한 일을 하고 결과를 보낼 목록에 넣는다. 'later' = 연결 문제. */
async function runJob(me: Running, item: PcSyncItem): Promise<'done' | 'later'> {
  try {
    if (item.kind === 'command') {
      reportRoomResult(item, await me.deps.runRoomCommand(item.command!));
      return 'done';
    }
    const g = await me.deps.loadGroupMessageText(item.peer, item.id);
    if (g === null) return 'done'; // 그사이 지웠다
    // DB 에는 타이머 껍질이 없다 — 다시 씌워야 옛 앱 멤버에게도 사라지는 메시지로 간다.
    const text = encodeTtlBodyText(item.ttlSec ?? 0, stripTtlBodyText(g.bodyText));
    item.members = await me.deps.relayGroupMessage(
      { groupId: item.peer, messageId: item.id, timestamp: g.timestamp, text },
      item.members ?? [],
    );
    if (item.members.length > 0) return 'later';
    // 다 보냈다 — 사본이 돌아가면 PC 가 '휴대폰이 전달해요' 를 지운다.
    const { peer, id, plain, ttlSec } = item;
    const ttl = ttlSec !== undefined && { ttlSec };
    queuePcSync({ kind: 'group', peer, id, plain, ...ttl, members: [], forPc: true });
    if (ttlSec !== undefined) me.deps.releaseGroupTtl(peer, id, ttlSec);
    return 'done';
  } catch (err) {
    console.warn(`[linked-devices] PC 부탁 미룸 · ${item.kind}:`, (err as Error).message);
    return 'later';
  }
}

function scheduleRetry(ms: number): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushPcOutbox();
  }, ms);
}

async function dropSessions(me: Running, keys: string[]): Promise<void> {
  for (const key of keys) await me.crypto.sessionStore.deleteSession(key);
}

/** 본문의 글 칸 — 원문을 못 주면 null, 사라지는 메시지면 `ttl` 칸으로, 카드면 `card` 칸으로. */
function textFields(
  item: PcSyncItem,
  raw: string,
): { text: string | null; ttl?: DeviceTtl; card?: string } {
  const inner = stripTtlBodyText(raw);
  const { type } = item.plain ? pcBodyFor(inner, false) : { type: 'unsupported' as const };
  if (type === 'unsupported') return { text: null };
  if (type === 'card') return { text: null, ...(item.ttlSec === undefined && { card: inner }) };
  return item.ttlSec !== undefined
    ? { text: null, ttl: { sec: item.ttlSec, text: inner } }
    : { text: inner };
}

/**
 * 이 PC 들에게 보낼 본문. 원문은 DB 에서 읽는다 — 그 사이 지워졌으면 null(보내지 않는다). 사라지는 메시지는 빈
 * 글로라도 알린다 — PC 가 부탁한 글이면 안 그러면 '휴대폰 앱을 열면 전송돼요' 로 영영 남는다(모르는 글이면 PC 가 버린다).
 */
async function bodyFor(me: Running, item: PcSyncItem): Promise<DeviceBody | null> {
  if (item.kind === 'failed') {
    return { v: 1, type: 'send_failed', id: item.id, to: item.peer, ts: item.at };
  }
  if (item.kind === 'settings') return settingsBody(me, item.id);
  if (item.kind === 'poke') {
    const key = await me.deps.loadPokeKey(item.peer);
    return key && { v: 1, type: 'poke_key', id: item.id, ts: item.at, of: item.peer, ...key };
  }
  if (item.kind === 'room') {
    const result = item.result ?? { ok: false };
    return { v: 1, type: 'room_result', id: item.id, room: item.peer, ts: item.at, ...result };
  }
  const gone =
    item.ttlSec !== undefined && (item.kind === 'direct' || item.forPc === true)
      ? { text: null, ttl: { sec: item.ttlSec, text: '' } }
      : null;
  if (item.kind === 'group' || item.kind === 'group_forward') {
    const g = await me.deps.loadGroupMessageText(item.peer, item.id);
    const fields = g === null ? gone : textFields(item, g.bodyText);
    if (fields === null) return null;
    return {
      v: 1,
      type: 'group_text',
      id: item.id,
      group: item.peer,
      from: g?.senderId ?? me.deps.username,
      ts: g?.timestamp ?? item.at,
      ...fields,
    };
  }
  const row = await me.deps.loadMessageText(item.id);
  const fields = row === null ? gone : textFields(item, row.bodyText);
  if (fields === null) return null;
  const { text, ...rest } = fields;
  const ts = row?.timestamp ?? item.at;
  if (item.kind === 'forward') {
    return { v: 1, type: 'forward', id: item.id, from: item.peer, ts, text, ...rest };
  }
  const base = { v: 1 as const, id: item.id, to: item.peer, ts };
  return text === null
    ? { ...base, type: 'unsupported', ...rest }
    : { ...base, type: 'text', text };
}

/**
 * 한 항목 보내기. 'done' = 끝(보냈거나 보낼 곳이 없다), 'reseal' = 서버가 기기 목록이 바뀌었다며 안 받았다(새로
 * 봉인), 'later' = 연결 문제 — 같은 봉투로 나중에 다시.
 */
async function sendItem(me: Running, item: PcSyncItem): Promise<'done' | 'reseal' | 'later'> {
  const username = me.deps.username;
  if (item.sealed === undefined) {
    const body = await bodyFor(me, item);
    if (body === null) return 'done';
    // 상대(1:1) · 멤버들(단톡)의 PC — 휴대폰은 이미 기존 경로로 받았다.
    const peers =
      item.kind === 'direct'
        ? [item.peer]
        : item.kind === 'group'
          ? (item.members ?? []).filter((m) => m !== username)
          : [];
    const peerRoute = item.kind === 'group' ? ('group' as const) : ('direct' as const);
    const targets: { addr: DeviceAddress; route: 'direct' | 'own' | 'group'; etag: string }[] = [];
    for (const peer of peers) {
      const set = await me.directory.devicesOf(peer);
      for (const addr of set?.devices ?? []) {
        if (addr.deviceId !== PHONE_DEVICE_ID)
          targets.push({ addr, route: peerRoute, etag: set!.etag });
      }
    }
    const ownSet = await me.directory.devicesOf(username);
    for (const addr of ownSet?.devices ?? []) {
      if (addr.deviceId !== PHONE_DEVICE_ID)
        targets.push({ addr, route: 'own', etag: ownSet!.etag });
    }
    const plaintext = encodeDeviceBody(body);
    const sealed: NonNullable<PcSyncItem['sealed']> = { etags: {}, envelopes: [], fresh: [] };
    for (const t of targets) {
      try {
        const out = await sealForDevice(me.crypto, t.addr, plaintext);
        if (out.initiated) sealed.fresh.push(devicePrincipal(t.addr));
        sealed.envelopes.push({
          recipient_user_id: t.addr.userId,
          recipient_device_id: t.addr.deviceId,
          client_envelope_id: item.id,
          route: t.route,
          ...(t.route === 'group' && { group_id: item.peer }),
          envelope_base64: toBase64(out.wire),
        });
        sealed.etags[t.addr.userId] = t.etag;
      } catch (err) {
        // 그 기기만 건너뛴다(키 묶음이 없다 · 인증서가 안 맞는다).
        console.warn(
          `[linked-devices] ${devicePrincipal(t.addr)} 봉인 실패 · 건너뜀:`,
          (err as Error).message,
        );
      }
    }
    if (sealed.envelopes.length === 0) return 'done';
    // shortcut: 봉인(세션 저장)과 이 저장 사이에 앱이 죽으면 새로 맺은 세션이 남는다, 아주 짧은 틈이라 그대로 둔다.
    item.sealed = sealed;
    updateItem(username, item);
  }
  const sealed = item.sealed;
  let results: { status: string }[];
  try {
    results = await submitDeviceEnvelopes(sealed.etags, sealed.envelopes);
  } catch (err) {
    const rejected =
      err instanceof DevicesChangedError ||
      (err instanceof ApiRequestError && [400, 403, 404, 413, 422].includes(err.status));
    if (!rejected) return 'later'; // 연결 · 서버 문제 — 서버가 받았을 수도 있어 같은 봉투로 다시.
    // 서버가 확실히 안 받았다 — 새로 맺은 세션을 지우고(남기면 상대가 못 연다) 새 목록으로 다시 봉인.
    await dropSessions(me, sealed.fresh);
    delete item.sealed;
    updateItem(username, item);
    if (!(err instanceof DevicesChangedError)) return 'done';
    await me.directory.list(username, true);
    if (item.kind === 'direct') await me.directory.list(item.peer, true);
    for (const m of item.kind === 'group' ? (item.members ?? []) : []) {
      if (m !== username) await me.directory.list(m, true);
    }
    return 'reseal';
  }
  // 이번 봉투가 상대에게 안 가는 경우 — 안 받았거나(skipped · 차단 등) 서버가 예전 것을 이미 갖고 있다
  // (duplicate) — 새로 맺은 세션은 지운다. 지워도 다음 봉투가 새 연결로 나가므로 늘 안전하다.
  await dropSessions(
    me,
    sealed.envelopes
      .filter((_, i) => results[i]?.status === 'skipped' || results[i]?.status === 'duplicate')
      .map((e) => devicePrincipal({ userId: e.recipient_user_id, deviceId: e.recipient_device_id }))
      .filter((key) => sealed.fresh.includes(key)),
  );
  return 'done';
}

// ── 이전 대화 보내기 (12단계) ──────────────────────────────────────────────────

/** 상대별로 PC 에 보내는 최근 메시지 수. */
export const HISTORY_PER_PEER = 500;
/** 묶음 하나의 본문 크기 — 서버 봉투 상한(base64 128KB)보다 넉넉히 작게. */
const HISTORY_CHUNK_BYTES = 48_000;

/**
 * 휴대폰 DB 의 1:1 행 → PC 에 줄 이전 대화 줄. 보내는 중 · 실패한 내 글은 빼고(PC 가 다시 보내지 않게),
 * 평범한 글만 원문을 준다 — 미디어 · 타이머 · 보호(상대가 가린 글 · 가리기를 켠 방의 내 글) 등은 자리만.
 */
export function historyRowsOf(
  rows: readonly {
    messageId: string;
    senderId: string;
    bodyText: string | null;
    timestamp: number;
    status: string;
  }[],
  opts: {
    me: string;
    roomGated: boolean;
    isTtl: (messageId: string) => boolean;
    reactionsOf?: (messageId: string) => Record<string, string>;
  },
): DeviceHistoryRow[] {
  const out: DeviceHistoryRow[] = [];
  for (const r of rows) {
    const mine = r.senderId === opts.me;
    if (mine && (r.status === 'pending' || r.status === 'sending' || r.status === 'failed')) {
      continue;
    }
    if (!/^[0-9a-f]{32}$/.test(r.messageId) || r.senderId === '') continue;
    const hidden = opts.isTtl(r.messageId) || (mine && opts.roomGated);
    const body = r.bodyText === null ? null : pcBodyFor(r.bodyText, hidden);
    const reactions = opts.reactionsOf?.(r.messageId) ?? {};
    out.push({
      id: r.messageId,
      from: r.senderId,
      ts: r.timestamp,
      text: body?.type === 'text' ? body.text : null,
      ...(body?.type === 'card' && { card: body.text }),
      ...(Object.keys(reactions).length > 0 && { reactions }),
    });
  }
  return out;
}

/** 이전 대화를 크기 제한에 맞춰 묶는다. 마지막 묶음만 done. 대화가 없으면 빈 묶음 하나. */
export function historyChunks(
  convs: readonly {
    peer?: string;
    group?: string;
    rows: DeviceHistoryRow[];
    peerReadTs?: number;
    groupReads?: Record<string, number>;
  }[],
  newId: () => string,
  now: number,
): DeviceHistoryBody[] {
  const out: DeviceHistoryBody[] = [];
  const size = (b: DeviceHistoryBody) => encodeDeviceBody(b).length;
  for (const c of convs) {
    let cur: DeviceHistoryBody | null = null;
    for (const row of c.rows) {
      if (cur !== null && size({ ...cur, rows: [...cur.rows, row] }) > HISTORY_CHUNK_BYTES) {
        out.push(cur);
        cur = null;
      }
      cur ??= {
        v: 1,
        type: 'history',
        id: newId(),
        ts: now,
        peer: c.group !== undefined ? null : (c.peer ?? null),
        ...(c.group !== undefined && { group: c.group }),
        rows: [],
        done: false,
        ...(c.peerReadTs !== undefined && c.peerReadTs > 0 && { peer_read_ts: c.peerReadTs }),
        ...(c.groupReads !== undefined && { group_reads: c.groupReads }),
      };
      cur.rows.push(row);
    }
    if (cur !== null) out.push(cur);
  }
  if (out.length === 0) {
    out.push({ v: 1, type: 'history', id: newId(), ts: now, peer: null, rows: [], done: false });
  }
  out[out.length - 1]!.done = true;
  return out;
}

/**
 * 연결한 PC 가 이전 대화를 달라고 했다 — 그 PC 에만 묶음으로 보낸다. 하나라도 못 보내면 던진다(요청을 ACK 하지
 * 않아 다음 접속 때 다시 온다).
 * shortcut: 상대별 최근 HISTORY_PER_PEER 개만, 더 오래된 쪽은 안 보낸다 — 필요하면 쪽 단위로 이어 보내기.
 */
async function exportHistory(me: Running, pc: DeviceAddress): Promise<void> {
  const username = me.deps.username;
  await me.directory.list(username, true); // 방금 연결한 PC 라 목록을 새로 받는다
  const ownSet = await me.directory.devicesOf(username);
  // 그 사이 연결이 풀린 PC 면 보내지 않는다(요청은 ACK 해서 버린다).
  if (ownSet === null || !ownSet.devices.some((d) => d.deviceId === pc.deviceId)) return;
  const chunks = historyChunks(
    [...(await me.deps.loadHistory()), ...(await me.deps.loadGroupHistory())],
    newBodyId,
    Date.now(),
  );
  // 설정 먼저 — 방이 보이기 전에 가리기를 켠 방을 알아야 한다.
  for (const body of [await settingsBody(me, newBodyId()), ...chunks]) {
    const out = await sealForDevice(me.crypto, pc, encodeDeviceBody(body));
    try {
      await submitDeviceEnvelopes({ [username]: ownSet.etag }, [
        {
          recipient_user_id: username,
          recipient_device_id: pc.deviceId,
          client_envelope_id: body.id,
          route: 'own',
          envelope_base64: toBase64(out.wire),
        },
      ]);
    } catch (err) {
      if (out.initiated) await dropSessions(me, [devicePrincipal(pc)]);
      throw err;
    }
  }
}
