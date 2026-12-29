/**
 * PC 비누 엔진 — Electron 없이도 돈다(Electron main 과 시험 스크립트가 같이 쓴다).
 *
 * QR 연결 · 내 키 · 기기 메시지함 소켓 · 1:1 받기/보내기 · 보낼 목록 · 철회 처리. 암호는 휴대폰 앱의 공용 모듈
 * (`@/features/linked-devices/*`)을 그대로 쓴다. 옛 앱 상대 · 단톡의 옛 앱 멤버에게는 내 휴대폰이 대신 보내고, 연결하면
 * 휴대폰의 이전 대화를 한 번 받아 온다(history). 단톡 만들기 · 초대 · 나가기는 열쇠가 있는 내 휴대폰에 부탁한다.
 */

import { EventEmitter } from 'node:events';
import { open, rename, rm } from 'node:fs/promises';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity/mock-identity-provider';
import {
  ed25519GenerateKeyPair,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import { generateOneTimePrekeyBatch, generateSignedPrekey } from '@/crypto/normal/prekeys/prekeys';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import {
  devicePrincipal,
  openFromDevice,
  sealForDevice,
  type DeviceAddress,
  type DeviceCrypto,
} from '@/features/linked-devices/device-crypto';
import {
  DeviceDirectory,
  PHONE_DEVICE_ID,
  type DeviceList,
} from '@/features/linked-devices/device-directory';
import { generateGroupIdentity } from '@/crypto/group/group-identity';
import { foldMessageEdits } from '@/features/chats/message-edit';
import { applyReaction, isReactionEmoji, nextReaction } from '@/features/chats/reactions';
import {
  decodeDeviceBody,
  decodeDeviceSignal,
  encodeDeviceBody,
  type DeviceBody,
  type DeviceHistoryBody,
  type DevicePokeKeyBody,
  type DeviceScheduleBody,
  type DeviceRoomCommandBody,
  type DeviceSettingsBody,
  type DeviceSignal,
  type DeviceTtl,
  type DeviceTtlReadBody,
  isNormalGroupId,
} from '@/features/linked-devices/device-message-protocol';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { buildPairingQr, openApproval } from '@/features/linked-devices/pairing-crypto';

import { foundText, queryOf, type PcFound } from './find';
import { emptyKeyState, StatePrekeyStore, StateSessionStore, type KeyState } from './key-stores';
import {
  editOf,
  mediaOf,
  openSmallMedia,
  previewOf,
  uploadSmallMedia,
  type MediaView,
  type OutgoingMedia,
} from './media';
import { fetchLargeCiphertext, LARGE_CHUNK, largeReader, largeRefOf, uploadLargeVideo } from './large-media';
import { emptyLime, Lime, type LimeState, type PcLime } from './lime';
import { Pokes, type PcPokes, type PokeKeys } from './poke';
import type { EncryptedFileStore } from './store';

export const UNSUPPORTED_TEXT = '휴대폰에서 확인하세요';

interface LinkState {
  userId: string;
  deviceId: string;
  token: string;
  /** QR 승인 상자에서 받은 내 휴대폰 신원 키 — 서버 목록이 이것과 다르면 내 계정 기기를 안 믿는다. */
  phoneIdentity: string;
  expiresAt: string;
}

interface EnvelopeOut {
  recipient_user_id: string;
  recipient_device_id: string;
  client_envelope_id: string;
  route: 'direct' | 'own' | 'group';
  group_id?: string;
  envelope_base64: string;
}

type RoomOp = DeviceRoomCommandBody['op'];

interface OutItem {
  id: string;
  /** 1:1 상대. 이전 대화 요청이면 ''. */
  room: string;
  /**
   * 없으면 내 메시지, 'history' = 내 휴대폰에 이전 대화 요청, 'room' = 내 휴대폰에 부탁(command), 'poke' = 내 다른
   * 기기에 콕 채팅 열쇠, 'schedule' = 내 휴대폰에 일정 넣기 · 고치기 · 지우기, 'ttl_read' = 여기서 본 사라지는
   * 메시지를 내 휴대폰에.
   */
  kind?: 'history' | 'room' | 'poke' | 'schedule' | 'ttl_read';
  poke?: Pick<DevicePokeKeyBody, 'ts' | 'of' | 'key' | 'publicKey'>;
  schedule?: Pick<DeviceScheduleBody, 'ts' | 'room' | 'was' | 'title' | 'event'>;
  ttlRead?: Pick<DeviceTtlReadBody, 'ts' | 'room' | 'ids'>;
  command?: Pick<DeviceRoomCommandBody, 'op' | 'ts' | 'title' | 'key' | 'members'>;
  /** 상대가 옛 앱이라 내 휴대폰에 대신 보내 달라고 봉인했다. */
  relay?: boolean;
  /** 단톡 글 — 멤버 기기(route=group)가 받아야 보낸 것. missing = 옛 앱이라 내 휴대폰이 대신 보낼 멤버 수. */
  group?: boolean;
  missing?: number;
  /** 내 휴대폰 앱이 옛 버전이라 missing 에게 못 넘긴다(사라지는 메시지). */
  unrelayed?: boolean;
  tries: number;
  nextAt: number;
  sealed?: { etags: Record<string, string>; envelopes: EnvelopeOut[]; fresh: string[] };
}

/** 이전 대화 가져오기 — request(요청 보내는 중) → waiting(휴대폰이 열리길) → importing → done. */
interface HistoryState {
  phase: 'request' | 'waiting' | 'importing' | 'done';
  count: number;
}

interface RoomMeta {
  last: string;
  ts: number;
  unread: number;
  /** 일반 단톡이면(방 키 = `g_…`) — 서버 단톡 목록에서 받는다. left = 목록에 더 없다(나갔다). */
  group?: {
    title: string | null;
    members: string[];
    canPost: boolean;
    /** 방장 · 부방장 — 방 이름 · 설명을 바꿀 수 있다. */
    canManage?: boolean;
    description?: string;
    left?: boolean;
    /** 멤버(소문자) → 들어온 시각. 옛 서버는 주지 않는다. */
    joined?: Record<string, number>;
  };
  /** 이 PC 에서만 알림을 끈 방. 안 읽은 수는 그대로 센다(휴대폰과 같다). */
  muted?: boolean;
  /** 이 PC 의 목록에서 맨 위에 고정한 시각. 나중에 고정한 방이 위(휴대폰과 같다). */
  pinned?: number;
  /** 내 휴대폰에 부탁하고 결과를 기다리는 일. invited = 초대한 사람. */
  pending?: { id: string; op: RoomOp; invited?: string[] };
}

interface PcState {
  v: 1;
  identity: { pub: string; priv: string } | null;
  link: LinkState | null;
  keys: KeyState;
  rooms: Record<string, RoomMeta>;
  outbox: OutItem[];
  /** 아이디 → 닉네임(친구 목록에서 받아 둔다 — 대화 목록에 아이디 대신 이름을 보여 주려고). */
  names?: Record<string, string>;
  history?: HistoryState;
  /** 상대마다 읽음 커서(메시지 시각 ms) — self = 내 계정이 읽은 곳, peer = 상대가 읽은 곳. 커지기만 한다. */
  reads?: Record<string, { self: number; peer: number }>;
  /** 서버에 아직 못 올린 내 읽음(방 → 커서). */
  readOut?: Record<string, number>;
  /** 단톡마다 멤버가 읽은 곳(아이디 소문자 → 메시지 시각). 커지기만 한다. */
  groupReads?: Record<string, Record<string, number>>;
  /**
   * 휴대폰 설정 — '모듈 없으면 가리기' 를 켠 방 · 내 모듈 번호. 휴대폰이 바뀔 때마다 전체를 보낸다. ttl = 사라지는
   * 메시지를 대신 보낼 줄 아는 휴대폰이다(일정 칸도 같은 버전부터 온다).
   */
  settings?: Pick<DeviceSettingsBody, 'ts' | 'hide' | 'module'> & { ttl?: true };
  /** 내가 차단한 사람(계정 공통). 서버가 아직 PC 에 안 열었으면 없다 — 화면이 차단 메뉴를 숨긴다. */
  blocked?: PcFriend[];
  /**
   * 단톡 읽음을 처음 맞춘 시각 — 이보다 오래된 글은, 읽은 곳을 모르는 멤버를 읽은 것으로 친다(서버 표는 이
   * 기능 뒤의 읽음만 알아서, 안 그러면 이미 다 읽은 옛 글에 숫자가 남는다).
   */
  groupReadsFrom?: number;
  /** 서버에 아직 못 올린 내 반응 · 모두에게 삭제 — 차례대로. */
  signalOut?: { type: 'reaction' | 'delete'; id: string; room: string; emoji?: string | null }[];
  /**
   * 글보다 먼저 온 반응(`방/글 id` → 아이디 소문자 → 종류) — 옛 앱 멤버의 글은 내 휴대폰이 나중에 넘겨줘서
   * 반응이 앞설 수 있다. 글이 오면 붙인다.
   */
  lateReactions?: Record<string, Record<string, string | null>>;
  /** 세기 시작한 사라지는 메시지 — 껐다 켜도 지워지게 남긴다. */
  ttlDue?: { room: string; id: string; from: string; at: number }[];
  /** 콕 채팅 열쇠. */
  pokeKeys?: PokeKeys;
  /** 라임이 — 켠 방 · 일정 · 제안 · 방마다의 기억. */
  lime?: LimeState;
  /** 이 PC 의 알림 · 알림 소리를 껐나(없으면 켜짐). */
  alertsOff?: { popup?: boolean; sound?: boolean };
}

/**
 * 메시지 말고 띄울 알림 — 친구 · 단톡 초대 · 콕. 누르면 열 방(콕 채팅은 `pk_…`) · '' = 친구 탭 · null = 창만.
 * `quiet` = 창을 보고 있으면 안 띄운다.
 */
export interface PcAlert {
  title: string;
  body: string;
  room: string | null;
  quiet?: boolean;
}

export interface PcMessage {
  id: string;
  from: string;
  /** null = 휴대폰에서만 볼 수 있는 메시지(모듈 보호 등). */
  text: string | null;
  /** 사라지는 메시지 — 몇 초. 내 글은 보낸 때부터, 받은 글은 읽은 때부터 센다(휴대폰과 같다). */
  ttl?: number;
  ts: number;
  mine: boolean;
  /** relay = 옛 앱 상대라 내 휴대폰에 맡겼다(휴대폰 앱이 열리면 나간다). */
  status: 'sending' | 'relay' | 'sent' | 'failed' | 'received';
  note?: string;
  /** 달린 반응(아이디 소문자 → 종류 · 휴대폰 `reactions.ts` 와 같은 값). */
  reactions?: Record<string, string>;
  /** 지운 글의 자리 — 늦게 온 사본 · 이전 대화가 되살리지 않게 남긴다. `messages()` 는 주지 않는다. */
  deleted?: true;
  /** 화면에 줄 때만(main 이 채운다) — 단톡에서 아직 안 읽은 사람 수(0 · 모르면 없음). */
  unread?: number;
  /** 화면에 줄 때만(main 이 채운다) — 사진 · 영상이면 종류 · 비율, 그땐 text 는 null. */
  media?: MediaView | null;
  /** 화면에 줄 때만(main 이 채운다) — 보낸 사람 닉네임(단톡 말풍선 위 이름). */
  name?: string;
}

/** 지금 글을 쓰는 사람 — 휴대폰 '작성 중' 표시와 같다. */
export interface PcTyper {
  name: string;
  masticon: string;
}

export interface PcSnapshot {
  phase: 'unpaired' | 'pairing' | 'linked';
  server: string;
  me: string | null;
  qr: { text: string; expiresAt: string } | null;
  online: boolean;
  /** 화면 위 안내 한 줄(만료 · 철회 · 연결 문제). */
  notice: string | null;
  rooms: {
    peer: string;
    name: string;
    last: string;
    ts: number;
    unread: number;
    /** 단톡이면 멤버 아이디(나 포함) · 글을 쓸 수 있는가. */
    group: {
      members: string[];
      canPost: boolean;
      canManage: boolean;
      description: string;
      /** 방장이 붙인 이름. 없으면 null — `name` 은 그때 멤버 이름으로 지은 것이라 저장하면 안 된다. */
      title: string | null;
    } | null;
    muted: boolean;
    pinned: boolean;
    /** 휴대폰 앱이 열리면 처리될 일. */
    pending: RoomOp | null;
  }[];
  /** '모듈 없으면 가리기' 를 켠 방 — PC 에서는 글을 쓸 수 없다. rooms 에 없는 방은 all. */
  hide: DeviceSettingsBody['hide'];
  /** 내가 차단한 사람. null = 이 서버는 아직 PC 에서 차단할 수 없다. */
  blocked: PcFriend[] | null;
  /** 받은 친구 요청 수. */
  requests: number;
  /** 콕 찌르기. null = 이 서버는 아직 PC 에서 찌를 수 없다. */
  pokes: PcPokes | null;
  /** 라임이(일정 잡아주기) · 내 일정. */
  lime: PcLime;
  /** 이 PC 의 알림 · 알림 소리가 켜져 있나. */
  alerts: { popup: boolean; sound: boolean };
  /** 상대가 읽은 곳(메시지 시각) — 내 메시지 중 이보다 늦은 것에 "1". */
  peerReads: Record<string, number>;
  /** 이전 대화 가져오기가 아직 안 끝났으면 그 상태. */
  history: { phase: 'waiting' | 'importing'; count: number } | null;
}

export interface PcFriend {
  username: string;
  nickname: string;
  handle: string;
}

export interface PcPerson extends PcFriend {
  /** friend = 서로 친구, incoming = 나를 추가함, requested = 내가 추가함, none = 모름. */
  relation: 'friend' | 'incoming' | 'requested' | 'none';
}

export interface PcFriendRequest extends PcFriend {
  requestId: string;
}

export interface PcProfile {
  nickname: string;
  /** 내 사진(data: 주소). 없으면 null. */
  photo: string | null;
}

const personOf = (x: any): PcFriend => ({
  username: String(x.username),
  nickname: x.nickname ? String(x.nickname) : String(x.username),
  handle: x.handle ? String(x.handle) : '',
});

export interface PcEngineOptions {
  server: string;
  store: EncryptedFileStore;
  label: string;
  now?: () => number;
  log?: (...args: unknown[]) => void;
}

interface Pairing {
  text: string;
  expiresAt: string;
  pairingId: string;
  claimSecret: string;
  pairingPriv: Uint8Array;
  pairingPub: string;
  qrSecret: string;
}

const freshState = (): PcState => ({
  v: 1,
  identity: null,
  link: null,
  keys: emptyKeyState(),
  rooms: {},
  outbox: [],
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const RECONNECT_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60_000;
const OTK_BATCH = 50;
const OTK_REFILL_BELOW = 20;
// 작성 중 — 휴대폰 `typing.ts` 와 같은 값(그 파일은 휴대폰 화면 · 소켓을 불러 여기선 못 쓴다).
const TYPING_SHOW_MS = 6_000;
const TYPING_RESTART_GUARD_MS = 1_500;
const TYPING_MAX_PEERS = 100;

/** 받은 본문에서 보일 글 — 사라지는 메시지는 `ttl` 칸, 카드는 `card` 칸에 들어 있다. */
const shown = (b: {
  text: string | null;
  ttl?: DeviceTtl;
  card?: string;
}): Pick<PcMessage, 'text' | 'ttl'> =>
  b.ttl === undefined ? { text: b.text ?? b.card ?? null } : { text: b.ttl.text, ttl: b.ttl.sec };

/** 말풍선이 없는, 내 기기에만 알리는 것 — 실패해도 화면에 보이지 않으니 버리지 않는다. */
const toOwnOnly = (item: OutItem): boolean =>
  item.kind === 'poke' || item.kind === 'schedule' || item.kind === 'ttl_read';

const isMyPhone =
  (link: LinkState) =>
  (e: { recipient_user_id: string; recipient_device_id: string }): boolean =>
    e.recipient_user_id === link.userId && e.recipient_device_id === PHONE_DEVICE_ID;

export class PcEngine extends EventEmitter {
  private state: PcState;
  private pairing: Pairing | null = null;
  private pairingTimer: ReturnType<typeof setTimeout> | null = null;
  private notice: string | null = null;
  private online = false;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;
  private crypto: DeviceCrypto | null = null;
  private directory: DeviceDirectory | null = null;
  private lane: Promise<unknown> = Promise.resolve();
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private readonly recentAcks = new Set<string>();
  private readonly roomCache = new Map<string, PcMessage[]>();
  /** 받아 연 사진 · 영상(작은 첨부) — 최근 몇 개만 메모리에. */
  private readonly mediaCache = new Map<string, Promise<{ mime: string; bytes: Uint8Array }>>();
  /** 큰 영상 받기 — 같은 영상을 동시에 두 번 받지 않게. */
  private readonly largeFetches = new Map<string, Promise<string>>();
  /** 이번 연결에서 이름을 찾아본 상대 · 친구 목록 받기(`lookupName`). */
  private readonly nameAsked = new Set<string>();
  private friendsLoaded: Promise<unknown> | null = null;
  private requestCount = 0;
  /** 이번 연결에서 이미 알린 친구 소식 — 요청 · 취소를 되풀이해도 한 번만 알린다. */
  private readonly friendAlerted = new Set<string>();
  private nameLane: Promise<void> = Promise.resolve();
  readonly pokes = new Pokes({
    me: () => this.state.link?.userId ?? null,
    now: () => this.now(),
    nameOf: (user) => this.nameOf(user),
    api: (path, opts) => this.api(path, opts),
    keys: () => (this.state.pokeKeys ??= { out: {}, room: {} }),
    save: () => this.save(),
    changed: () => this.changed(),
    share: (key) => this.queueOwn({ kind: 'poke', poke: { ts: this.now(), ...key } }),
    alert: (from, body, room) => {
      const alert: PcAlert = { title: this.nameOf(from), body, room, quiet: true };
      this.emit('alert', alert);
    },
  });
  readonly lime = new Lime({
    now: () => this.now(),
    state: () => (this.state.lime ??= emptyLime()),
    rows: (room) => this.messages(room),
    roomOf: (room) => ({
      name: this.roomName(room),
      group: (this.state.rooms[room]?.group?.members.length ?? 0) > 2,
    }),
    save: () => this.save(),
    changed: () => this.changed(),
    share: (body) => this.queueOwn({ kind: 'schedule', schedule: { ts: this.now(), ...body } }),
    alert: (title, body, room) => this.emit('alert', { title, body, room } satisfies PcAlert),
  });
  private limeTimer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly log: (...args: unknown[]) => void;

  constructor(private readonly opts: PcEngineOptions) {
    super();
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((...a) => console.warn('[pc-engine]', ...a));
    this.state = opts.store.read<PcState>('state') ?? freshState();
  }

  get server(): string {
    return this.opts.server.replace(/\/+$/, '');
  }

  // ── 시작 · 멈춤 · 화면에 줄 것 ─────────────────────────────────────────────

  async start(): Promise<void> {
    this.stopped = false;
    this.sweepTtl(); // 꺼져 있던 동안 다 된 것
    this.limeTimer ??= setInterval(() => this.lime.tick(), 30_000);
    if (this.state.link === null) return;
    await this.initCrypto();
    this.requestHistoryOnce(); // 이 기능 전에 연결한 PC 도 한 번 받아 온다
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cancelPairing();
    this.closeSocket();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.readRetryTimer !== null) clearTimeout(this.readRetryTimer);
    this.readRetryTimer = null;
    if (this.ttlTimer !== null) clearTimeout(this.ttlTimer);
    this.ttlTimer = null;
    if (this.limeTimer !== null) clearInterval(this.limeTimer);
    this.limeTimer = null;
    this.lime.reset();
  }

  snapshot(): PcSnapshot {
    const link = this.state.link;
    const h = this.state.history;
    const pinnedAt = (room: string) => this.state.rooms[room]?.pinned ?? 0;
    return {
      phase: link !== null ? 'linked' : this.pairing !== null ? 'pairing' : 'unpaired',
      server: this.server,
      me: link?.userId ?? null,
      qr: this.pairing ? { text: this.pairing.text, expiresAt: this.pairing.expiresAt } : null,
      online: this.online,
      notice: this.notice,
      rooms: Object.entries(this.state.rooms)
        .filter(([, r]) => r.group?.left !== true)
        .map(([peer, r]) => ({
          peer,
          name: this.roomName(peer),
          last: r.last,
          ts: r.ts,
          unread: r.unread,
          group:
            r.group === undefined
              ? null
              : {
                  members: r.group.members,
                  canPost: r.group.canPost,
                  canManage: r.group.canManage === true,
                  description: r.group.description ?? '',
                  title: r.group.title,
                },
          muted: r.muted === true,
          pinned: r.pinned !== undefined,
          pending: r.pending?.op ?? null,
        }))
        .sort((a, b) => pinnedAt(b.peer) - pinnedAt(a.peer) || b.ts - a.ts),
      hide: this.state.settings?.hide ?? { all: false, rooms: {} },
      blocked: this.state.blocked ?? null,
      requests: this.requestCount,
      pokes: this.pokes.view(),
      lime: this.lime.view(),
      alerts: {
        popup: this.state.alertsOff?.popup !== true,
        sound: this.state.alertsOff?.sound !== true,
      },
      peerReads: Object.fromEntries(
        Object.entries(this.state.reads ?? {}).map(([peer, r]) => [peer, r.peer]),
      ),
      history:
        link === null || h === undefined || h.phase === 'done'
          ? null
          : { phase: h.phase === 'importing' ? 'importing' : 'waiting', count: h.count },
    };
  }

  /** 화면 · 알림에 보일 글(지운 자리는 뺀다). 수정본 · 댓글 줄도 그대로 주고 화면이 접는다. */
  messages(room: string): PcMessage[] {
    return this.rowsOf(room).filter((m) => m.deleted !== true);
  }

  /**
   * 대화 찾기 — 방마다 하나(방 이름, 아니면 맞은 글 중 가장 최근). 이름이 맞은 방이 먼저, 그다음은 최근 순.
   * shortcut: 켠 뒤 첫 검색은 모든 방을 파일에서 읽는다, 글이 아주 많아 창이 멈칫하면 색인을 만든다.
   */
  find(query: string): PcFound[] {
    const q = queryOf(query);
    if (q === '') return [];
    const found = this.snapshot().rooms.flatMap((r): PcFound[] => {
      if (r.name.toLowerCase().includes(q)) return [{ room: r.peer, text: null, ts: r.ts }];
      const { rows } = foldMessageEdits(
        this.messages(r.peer).map((m) => ({
          messageId: m.id,
          senderId: m.from,
          bodyText: m.text,
          timestamp: m.ts,
          status: m.status,
        })),
      );
      for (const m of rows.reverse()) {
        const text = foundText(m.bodyText, q);
        if (text !== null) return [{ room: r.peer, text, ts: m.timestamp }];
      }
      return [];
    });
    return found.sort((a, b) => Number(a.text !== null) - Number(b.text !== null) || b.ts - a.ts);
  }

  private saveRows(room: string): void {
    this.opts.store.write(this.opts.store.roomFile(room), this.rowsOf(room));
  }

  private rowsOf(room: string): PcMessage[] {
    let rows = this.roomCache.get(room);
    if (rows === undefined) {
      rows = this.opts.store.read<PcMessage[]>(this.opts.store.roomFile(room)) ?? [];
      this.roomCache.set(room, rows);
    }
    return rows;
  }

  /**
   * 그 방을 화면에서 봤다(창이 앞에 있을 때만 부른다). 안 읽은 수를 비우고, 본 글까지 읽음 커서를 올려
   * 상대 · 내 다른 기기에 알린다. '휴대폰에서 확인하세요' 자리만 보이는 글은 본 것으로 치지 않는다.
   */
  markRead(room: string): void {
    const meta = this.state.rooms[room];
    let dirty = false;
    if (meta !== undefined && meta.unread !== 0) {
      meta.unread = 0;
      dirty = true;
    }
    const upTo = this.messages(room).reduce(
      (max, m) => (!m.mine && m.text !== null ? Math.max(max, m.ts) : max),
      0,
    );
    const r = this.readsOf(room);
    if (upTo > r.self) {
      r.self = upTo;
      (this.state.readOut ??= {})[room] = upTo;
      dirty = true;
    }
    const seen = this.startReadTtl(room);
    if (seen.length > 0) {
      this.queueOwn({ kind: 'ttl_read', ttlRead: { ts: this.now(), room, ids: seen } });
    }
    this.lime.look(room);
    if (!dirty) return;
    this.save();
    this.changed();
    void this.flushReads();
  }

  private readsOf(room: string): { self: number; peer: number } {
    return ((this.state.reads ??= {})[room] ??= { self: 0, peer: 0 });
  }

  /** 서버 · 기기 소켓이 알려 준 읽음 커서 하나. 내 것이면 안 읽은 수를 줄이고, 상대 것이면 "1" 을 지운다. */
  private applyReadCursor(reader: unknown, peer: unknown, upTo: unknown): void {
    const me = this.state.link?.userId;
    if (me === undefined || typeof reader !== 'string' || typeof peer !== 'string') return;
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo <= 0) return;
    if (reader === me && peer !== me) {
      const r = this.readsOf(peer);
      if (upTo <= r.self) return;
      r.self = upTo;
      this.startReadTtl(peer);
      this.shrinkUnread(peer);
      this.save();
      this.changed();
    } else if (peer === me && reader !== me) {
      const r = this.readsOf(reader);
      if (upTo <= r.peer) return;
      r.peer = upTo;
      this.save();
      this.changed();
      this.emit('room', reader);
    }
  }

  // ── 사라지는 메시지 ────────────────────────────────────────────────────────

  private ttlTimer: ReturnType<typeof setTimeout> | null = null;

  /** 세기 시작한다. 이미 세고 있으면 그대로 두고 false. */
  private startTtl(room: string, m: PcMessage, from: number): boolean {
    if (m.ttl === undefined || m.deleted === true) return false;
    const list = (this.state.ttlDue ??= []);
    if (list.some((x) => x.room === room && x.id === m.id && x.from === m.from)) return false;
    list.push({ room, id: m.id, from: m.from, at: from + m.ttl * 1000 });
    this.save();
    this.sweepTtl();
    return true;
  }

  /** 받은 글 — 내가 읽은 곳까지 센다(이 PC 에서 봤거나 내 휴대폰에서 읽었다). 이번에 세기 시작한 글 id 를 준다. */
  private startReadTtl(room: string): string[] {
    const self = this.state.reads?.[room]?.self ?? 0;
    return this.messages(room)
      .filter((m) => !m.mine && m.ts <= self && this.startTtl(room, m, this.now()))
      .map((m) => m.id);
  }

  /** 다 된 것을 지우고 다음 것에 타이머를 다시 건다. */
  private sweepTtl(): void {
    if (this.ttlTimer !== null) clearTimeout(this.ttlTimer);
    this.ttlTimer = null;
    const now = this.now();
    const due = (this.state.ttlDue ?? []).filter((x) => x.at <= now);
    if (due.length > 0) {
      this.state.ttlDue = this.state.ttlDue!.filter((x) => x.at > now);
      for (const room of new Set(due.map((x) => x.room))) {
        const gone = due.filter((x) => x.room === room);
        this.bury(
          room,
          this.messages(room).filter((m) => gone.some((x) => x.id === m.id && x.from === m.from)),
        );
      }
    }
    const next = Math.min(...(this.state.ttlDue ?? []).map((x) => x.at));
    if (next !== Infinity) {
      // setTimeout 상한(24일)보다 짧게 끊어 다시 본다.
      this.ttlTimer = setTimeout(() => this.sweepTtl(), Math.min(next - now, 86_400_000));
    }
  }

  /** 안 읽은 수를 남은 글만큼으로 줄이기만 한다 — PC 에서 이미 본 글(자리만 보인 글 포함)을 되살리지 않는다. */
  private shrinkUnread(room: string): void {
    const meta = this.state.rooms[room];
    if (meta === undefined) return;
    const self = this.state.reads?.[room]?.self ?? 0;
    const left = this.messages(room).filter(
      (m) => !m.mine && m.ts > self && editOf(m.text) === null,
    ).length;
    meta.unread = Math.min(meta.unread, left);
  }

  /** 단톡 멤버 하나가 읽은 곳. 나면 안 읽은 수도 줄인다. */
  private applyGroupRead(reader: unknown, room: unknown, upTo: unknown): void {
    const me = this.state.link?.userId;
    if (me === undefined || typeof reader !== 'string' || !isNormalGroupId(room)) return;
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo <= 0) return;
    if (reader.toLowerCase() === me.toLowerCase()) return this.applyReadCursor(me, room, upTo);
    const reads = ((this.state.groupReads ??= {})[room] ??= {});
    const who = reader.toLowerCase();
    if (upTo <= (reads[who] ?? 0)) return;
    reads[who] = upTo;
    this.save();
    this.emit('room', room);
  }

  /**
   * 단톡 글마다 아직 안 읽은 사람 수 — 휴대폰처럼 모든 글에(쓴 사람 · 나는 빼고). 글을 쓴 사람은 그때까지 읽은
   * 것으로 친다. 멤버 · 읽은 곳을 아직 못 받았으면 빈 것(틀린 숫자를 보이지 않는다).
   */
  groupUnread(room: string): Map<string, number> {
    const out = new Map<string, number>();
    const me = this.state.link?.userId;
    const group = this.state.rooms[room]?.group;
    const from = this.state.groupReadsFrom;
    if (me === undefined || from === undefined || !group || group.members.length === 0) return out;
    const rows = this.messages(room);
    const reads: Record<string, number> = { ...this.state.groupReads?.[room] };
    for (const m of rows) {
      const who = m.from.toLowerCase();
      reads[who] = Math.max(reads[who] ?? 0, m.ts);
    }
    const others = group.members.map((u) => u.toLowerCase()).filter((u) => u !== me.toLowerCase());
    for (const m of rows) {
      if (m.status !== 'sent' && m.status !== 'received') continue;
      const author = m.from.toLowerCase();
      const n = others.filter((u) => {
        // 글을 쓴 사람 · 그 글보다 나중에 들어온 사람은 세지 않는다(휴대폰과 같다).
        if (u === author || (group.joined?.[u] ?? 0) >= m.ts) return false;
        const at = reads[u];
        return at === undefined ? m.ts >= from : at < m.ts;
      }).length;
      if (n > 0) out.set(`${m.from}/${m.id}`, n);
    }
    return out;
  }

  /** 꺼져 있던 동안의 읽음 커서를 한 번 맞춘다(소켓에 붙을 때). 실패해도 다음 연결에서 다시. */
  private async syncReads(): Promise<void> {
    const r = await this.api('/v2/normal/read-cursors').catch(() => null);
    if (r?.status !== 200 || !Array.isArray(r.json?.items)) return;
    for (const x of r.json.items) this.applyReadCursor(x?.reader_user_id, x?.peer_user_id, x?.up_to_ts);
    if (!Array.isArray(r.json.groups)) return;
    for (const x of r.json.groups) this.applyGroupRead(x?.reader_user_id, x?.group_id, x?.up_to_ts);
    if (this.state.groupReadsFrom === undefined) {
      this.state.groupReadsFrom = this.now();
      this.save();
    }
  }

  /** 일반 1:1 · 단톡 신호 하나 — 휴대폰이 보내는 것과 같은 모양이라 옛 앱 상대도 받는다. false = 나중에 다시. */
  private async postSignal(
    type: 'read_cursor' | 'reaction' | 'delete',
    room: string,
    id: string,
    payload?: Record<string, unknown>,
  ): Promise<boolean> {
    const r = await this.api('/signals', {
      body: {
        type,
        local_message_id: id,
        ...(isNormalGroupId(room) ? { room_id: room } : { peer_user_id: room }),
        ...(payload && { payload }),
      },
    }).catch(() => null);
    // 네트워크 · 서버 오류 · 너무 잦음(429)이면 남겨 두고 다음에. 나머지 4xx 는 이 서버가 안 받는 것 — 버린다.
    if (r !== null && r.status < 500 && r.status !== 429) return true;
    this.scheduleReadRetry();
    return false;
  }

  /** 못 올린 내 읽음을 올린다. */
  private async flushReads(): Promise<void> {
    const out = this.state.readOut;
    if (out === undefined || this.state.link === null) return;
    for (const [room, upTo] of Object.entries(out)) {
      if (!(await this.postSignal('read_cursor', room, room, { up_to_ts: upTo }))) return;
      if (this.state.readOut?.[room] === upTo) delete this.state.readOut[room];
      this.save();
    }
  }

  private signalsFlushing = false;

  /** 못 올린 내 반응 · 삭제를 차례대로 올린다. */
  private async flushSignals(): Promise<void> {
    if (this.signalsFlushing) return;
    this.signalsFlushing = true;
    try {
      for (let s; this.state.link !== null && (s = this.state.signalOut?.[0]) !== undefined; ) {
        const payload = s.type === 'reaction' ? { emoji: s.emoji ?? null } : undefined;
        if (!(await this.postSignal(s.type, s.room, s.id, payload))) return;
        if (this.state.signalOut?.[0] === s) this.state.signalOut.shift();
        this.save();
      }
    } finally {
      this.signalsFlushing = false;
    }
  }

  private queueSignal(s: NonNullable<PcState['signalOut']>[number]): void {
    (this.state.signalOut ??= []).push(s);
    this.save();
    void this.flushSignals();
  }

  private readRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private scheduleReadRetry(): void {
    if (this.readRetryTimer !== null || this.stopped) return;
    this.readRetryTimer = setTimeout(() => {
      this.readRetryTimer = null;
      void this.flushReads();
      void this.flushSignals();
    }, FIRST_RETRY_MS);
  }

  // ── QR 연결 ────────────────────────────────────────────────────────────────

  async startPairing(): Promise<void> {
    this.cancelPairing();
    this.notice = null;
    if (this.state.link !== null) return;
    if (this.state.identity === null) {
      const kp = ed25519GenerateKeyPair();
      this.state.identity = { pub: toBase64(kp.pub), priv: toBase64(kp.priv) };
      this.save();
    }
    const kp = x25519GenerateKeyPair();
    const pairingPub = toBase64(kp.pub);
    const qrSecret = toBase64(randomBytes(32));
    let r: { status: number; json: any };
    try {
      r = await this.api('/pc/pairings', {
        auth: false,
        body: {
          pc_identity_pub_base64: this.state.identity.pub,
          pc_pairing_pub_base64: pairingPub,
          label: this.opts.label.slice(0, 64),
        },
      });
    } catch {
      return this.say('인터넷 연결을 확인해 주세요');
    }
    if (r.status !== 201) {
      return this.say(
        r.status === 404
          ? '이 서버는 PC 연결을 지원하지 않아요'
          : r.status === 429
            ? '잠시 뒤 다시 시도해 주세요'
            : 'QR 코드를 만들지 못했어요. 다시 시도해 주세요',
      );
    }
    this.pairing = {
      text: buildPairingQr({
        server: this.server,
        pairing_id: r.json.pairing_id,
        pc_identity_pub: this.state.identity.pub,
        pc_pairing_pub: pairingPub,
        qr_secret: qrSecret,
        expires_at: r.json.expires_at,
      }),
      expiresAt: r.json.expires_at,
      pairingId: r.json.pairing_id,
      claimSecret: r.json.claim_secret,
      pairingPriv: kp.priv,
      pairingPub,
      qrSecret,
    };
    this.changed();
    this.pollClaim(this.pairing);
  }

  cancelPairing(): void {
    if (this.pairingTimer !== null) clearTimeout(this.pairingTimer);
    this.pairingTimer = null;
    this.pairing?.pairingPriv.fill(0);
    this.pairing = null;
  }

  private pollClaim(p: Pairing): void {
    this.pairingTimer = setTimeout(() => {
      void (async () => {
        if (this.pairing !== p) return;
        let r: { status: number; json: any };
        try {
          r = await this.api(`/pc/pairings/${encodeURIComponent(p.pairingId)}/claim`, {
            auth: false,
            body: { claim_secret: p.claimSecret },
          });
        } catch {
          return this.pollClaim(p); // 잠깐 끊겼다 — 계속 기다린다.
        }
        if (this.pairing !== p) return;
        if (r.status === 202) return this.pollClaim(p);
        if (r.status === 200) return this.finishPairing(p, r.json);
        this.cancelPairing();
        this.say('QR 코드가 만료됐어요. 새 QR을 만들어 주세요');
      })();
    }, 2_000);
  }

  private async finishPairing(p: Pairing, c: any): Promise<void> {
    const identity = this.state.identity!;
    const contents = openApproval(c.approval_capsule, p.qrSecret, p.pairingPriv, {
      server: this.server,
      pairingId: p.pairingId,
      pcIdentityPub: identity.pub,
      pcPairingPub: p.pairingPub,
      phonePairingPub: c.phone_pairing_pub_base64,
    });
    this.cancelPairing();
    if (contents === null || contents.user_id !== c.user_id) {
      return this.say('연결을 확인하지 못했어요. 다시 시도해 주세요');
    }
    this.state.link = {
      userId: c.user_id,
      deviceId: c.device_id,
      token: c.pc_token,
      phoneIdentity: contents.phone_identity_pub,
      expiresAt: c.expires_at,
    };
    this.state.keys = emptyKeyState();
    delete this.state.history; // 새 연결 — 이전 대화를 새로 받는다
    this.requestHistoryOnce();
    this.save();
    await this.initCrypto();
    if (!(await this.uploadKeys())) this.log('first key upload failed — will retry on connect');
    this.changed();
    this.connect();
  }

  /** 휴대폰 앱이 아니라 PC 에서 연결을 끊는다. */
  async unlink(): Promise<void> {
    if (this.state.link !== null)
      await this.api('/pc/self', { method: 'DELETE' }).catch(() => null);
    this.wipe(null);
  }

  // ── 키 ────────────────────────────────────────────────────────────────────

  private async initCrypto(): Promise<void> {
    const link = this.state.link!;
    const identity = this.state.identity!;
    const pub = fromBase64(identity.pub);
    const self: DeviceAddress = { userId: link.userId, deviceId: link.deviceId };
    const directory = new DeviceDirectory({
      self,
      ownPhoneIdentity: fromBase64(link.phoneIdentity),
      fetchList: async (user) => {
        const r = await this.api(`/v2/normal/users/${encodeURIComponent(user)}/devices`);
        return r.status === 200 ? (r.json as DeviceList) : null;
      },
      now: this.now,
      maxAgeMs: 60_000,
    });
    const keys = () => this.state.keys;
    const persist = () => this.save();
    const prekeyStore = new StatePrekeyStore(keys, persist);
    this.directory = directory;
    this.crypto = {
      self,
      identityProvider: await MockIdentityKeyProvider.fromExisting(fromBase64(identity.priv), pub),
      identityPub: pub,
      sessionStore: new StateSessionStore(keys, persist),
      prekeyStore,
      loadRespondMaterial: async () => {
        const spk = await prekeyStore.loadCurrentSignedPrekey();
        if (spk === null) throw new Error('no signed prekey');
        return {
          bobIdentityPub: pub,
          bobSignedPrekeyPriv: spk.privateKey.slice(),
          bobSignedPrekeyPub: spk.publicKey,
        };
      },
      fetchBundle: (peer) => this.fetchBundle(peer),
      verifiedIdentityOf: (peer, opening) => directory.verifiedIdentityOf(peer, opening),
      now: this.now,
    };
  }

  /** 서명 prekey(없으면 만든다) + 일회용 키 한 묶음을 올린다. */
  private async uploadKeys(): Promise<boolean> {
    const store = this.crypto!.prekeyStore;
    let spk = await store.loadCurrentSignedPrekey();
    if (spk === null) {
      spk = generateSignedPrekey(1, fromBase64(this.state.identity!.priv), this.now());
      await store.saveSignedPrekey(spk);
    }
    const otks = generateOneTimePrekeyBatch(await store.getNextOneTimePrekeyId(), OTK_BATCH);
    await store.saveOneTimePrekeys(otks);
    const r = await this.api('/v2/normal/devices/self/keys', {
      method: 'PUT',
      body: {
        signed_prekey_key_id: spk.id,
        signed_prekey_pub_base64: toBase64(spk.publicKey),
        signed_prekey_signature_base64: toBase64(spk.signature),
        signed_prekey_timestamp_ms: spk.timestamp,
        one_time_prekeys: otks.map((o) => ({
          key_id: o.id,
          public_key_base64: toBase64(o.publicKey),
        })),
      },
    }).catch(() => null);
    return r?.status === 200;
  }

  private async replenish(): Promise<void> {
    const r = await this.api('/v2/normal/devices/self/prekeys/inventory').catch(() => null);
    if (r?.status === 200 && (r.json?.one_time_count ?? 0) < OTK_REFILL_BELOW)
      await this.uploadKeys();
  }

  private async fetchBundle(peer: DeviceAddress): Promise<PreKeyBundle | null> {
    const r = await this.api(
      `/v2/normal/users/${encodeURIComponent(peer.userId)}/devices/${encodeURIComponent(peer.deviceId)}/prekeys`,
    );
    if (r.status !== 200) return null;
    const b = r.json;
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

  // ── 소켓 · 받기 ────────────────────────────────────────────────────────────

  private connect(): void {
    if (this.stopped || this.state.link === null || this.ws !== null) return;
    const url = `${this.server.replace(/^http/, 'ws')}/v2/normal/subscribe?signals=1`;
    // Node · Electron main 의 WebSocket 은 두 번째 인자로 헤더를 받는다(브라우저와 다르다).
    const ws = new WebSocket(url, {
      headers: { authorization: `Bearer ${this.state.link.token}` },
    } as unknown as string[]);
    this.ws = ws;
    ws.onopen = () => {
      this.online = true;
      this.reconnectAttempt = 0;
      // 이름 — 친구 탭을 열기 전에도 대화 목록이 닉네임으로 보이게. 못 찾았던 상대도 다시 묻는다.
      this.nameAsked.clear();
      this.friendAlerted.clear();
      this.typingRefused = false;
      this.friendsLoaded = this.friends().catch(() => null);
      // 쌓여 있던 글보다 먼저 — 휴대폰에서 이미 읽은 글이 안 읽음 · 알림으로 뜨지 않게(handleFrame 이 기다린다).
      this.readsSynced = this.syncReads().catch(() => undefined);
      void this.flushReads();
      void this.flushSignals();
      this.changed();
      this.pingTimer = setInterval(() => ws.send(JSON.stringify({ type: 'ping' })), 25_000);
      void this.flush();
      void this.replenish();
      void this.friends().catch(() => null); // 이름 받아 두기
      void this.friendRequests().catch(() => null);
      this.emit('friends'); // 꺼져 있던 동안 바뀐 것
      void this.groups().catch(() => null);
      void this.blocks().catch(() => null);
      void this.pokes.refresh().catch(() => null);
    };
    ws.onmessage = (ev) => {
      let frame: any;
      try {
        frame = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (frame?.type === 'read_cursor') {
        this.applyReadCursor(frame.reader_user_id, frame.peer_user_id, frame.up_to_ts);
        return;
      }
      if (frame?.type === 'group_read_cursor') {
        this.applyGroupRead(frame.reader_user_id, frame.group_id, frame.up_to_ts);
        return;
      }
      if (frame?.type === 'typing') {
        this.onTyping(frame);
        return;
      }
      if (frame?.type === 'group_changed') {
        void this.onGroupChanged(frame.group_id, frame.actor).catch(() => null);
        return;
      }
      if (typeof frame?.type === 'string' && frame.type.startsWith('poke.')) {
        this.pokes.onFrame(frame.type, frame.payload);
        return;
      }
      if (typeof frame?.type === 'string' && frame.type.startsWith('friend.')) {
        this.onFriendChanged(frame);
        return;
      }
      if (typeof frame?.delivery_receipt_id !== 'string' || !frame.envelope_base64) return;
      void this.inLane(() => this.handleFrame(frame));
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.online = false;
      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.changed();
      if (this.stopped || this.state.link === null) return;
      // 1008 = 토큰이 더 안 통한다(해제 · 다른 휴대폰 로그인). 확인 요청이 401 이면 api() 가 정리한다.
      if (ev.code === 1008) void this.replenish();
      const wait = RECONNECT_MS[Math.min(this.reconnectAttempt++, RECONNECT_MS.length - 1)];
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, wait);
    };
  }

  private closeSocket(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.online = false;
    ws?.close();
  }

  private ack(receipt: string): void {
    this.recentAcks.add(receipt);
    if (this.recentAcks.size > 512) this.recentAcks.delete(this.recentAcks.values().next().value!);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ delivery_receipt_id: receipt }));
    }
  }

  private readsSynced: Promise<void> = Promise.resolve();

  private async handleFrame(frame: any): Promise<void> {
    await this.readsSynced;
    const link = this.state.link;
    if (link === null || this.crypto === null) return;
    const receipt: string = frame.delivery_receipt_id;
    if (this.recentAcks.has(receipt)) return this.ack(receipt);
    const sender: DeviceAddress = {
      userId: frame.sender_user_id,
      deviceId: frame.sender_device_id,
    };
    const direct = frame.route === 'direct' && sender.userId !== link.userId;
    const own = frame.route === 'own' && sender.userId === link.userId;
    const group = frame.route === 'group' && sender.userId !== link.userId;
    if (frame.route === 'signal') {
      const signal = decodeDeviceSignal(fromBase64(frame.envelope_base64));
      if (signal !== null) this.applySignal(signal, sender.userId);
      return this.ack(receipt);
    }
    if (!direct && !own && !group) return;
    try {
      const opened = await openFromDevice(this.crypto, fromBase64(frame.envelope_base64), sender);
      const body = decodeDeviceBody(opened.plaintext);
      // 단톡 길로는 단톡 글만 받는다.
      if (body !== null && (!group || body.type === 'group_text')) this.apply(body, sender.userId, own);
      this.ack(receipt);
    } catch (err) {
      // ACK 하지 않는다 — 다시 붙을 때 서버가 다시 보낸다.
      this.log(`open failed from ${devicePrincipal(sender)}:`, (err as Error).message);
    }
  }

  private apply(body: DeviceBody, senderUser: string, own: boolean): void {
    const me = this.state.link!.userId;
    // 휴대폰이 할 일(대신 보내기 · 이전 대화 요청)은 PC 가 받을 것이 아니다.
    if (body.type === 'send_command' || body.type === 'history_request') return;
    if (body.type === 'room_command' || body.type === 'schedule' || body.type === 'ttl_read') return;
    if (body.type === 'room_result') {
      if (own) this.applyRoomResult(body.id, body.room, body.ok, body.failed ?? []);
      return;
    }
    if (body.type === 'poke_key') {
      if (own) this.pokes.learn(body);
      return;
    }
    if (body.type === 'settings') {
      if (!own || body.ts <= (this.state.settings?.ts ?? 0)) return;
      this.state.settings = {
        ts: body.ts,
        hide: body.hide,
        module: body.module,
        ...(body.events !== undefined && { ttl: true as const }),
      };
      this.lime.learn(body.events);
      this.save();
      this.changed();
      return;
    }
    if (body.type === 'send_failed') {
      // 내 휴대폰이 옛 앱 상대에게 대신 보내지 못했다. 이미 '보냄' 이면 그대로(다른 길로 나갔다).
      const row = this.messages(body.to).find((m) => m.id === body.id && m.mine);
      if (own && row !== undefined && row.status !== 'sent') {
        this.setStatus(body.to, body.id, 'failed', '보내지 못했어요');
      }
      return;
    }
    if (body.type === 'history') {
      if (own) this.importHistory(body);
      return;
    }
    if (body.type === 'group_text') {
      // 남의 기기는 자기 글만, 내 기기(휴대폰 · 다른 PC)는 내 글과 휴대폰이 받아 넘긴 남의 글.
      if (!own && body.from !== senderUser) return;
      this.ensureGroup(body.group);
      this.addMessage(body.group, {
        id: body.id,
        from: body.from,
        ...shown(body),
        ts: body.ts,
        mine: body.from === me,
        status: body.from === me ? 'sent' : 'received',
      });
      return;
    }
    if (body.type === 'forward') {
      // 내 휴대폰이 받은 1:1 을 넘겨줬다(옛 앱 친구 등). 내 기기에서 온 것만 믿는다.
      if (own)
        this.addMessage(body.from, {
          id: body.id,
          from: body.from,
          ...shown(body),
          ts: body.ts,
          mine: false,
          status: 'received',
        });
      return;
    }
    const seen = shown(body.type === 'text' ? body : { ...body, text: null });
    if (own) {
      // 내 휴대폰 · 다른 PC 가 보낸 1:1 — 내 말풍선으로.
      if (body.to !== me) {
        this.addMessage(body.to, {
          id: body.id,
          from: me,
          ...seen,
          ts: body.ts,
          mine: true,
          status: 'sent',
        });
      }
      return;
    }
    if (body.to === me) {
      this.addMessage(senderUser, {
        id: body.id,
        from: senderUser,
        ...seen,
        ts: body.ts,
        mine: false,
        status: 'received',
      });
    }
  }

  private addMessage(room: string, m: PcMessage): void {
    const rows = this.rowsOf(room);
    const dup = rows.find((x) => x.id === m.id && x.from === m.from);
    if (dup !== undefined) {
      // 두 길로 온 같은 메시지. 내 휴대폰이 대신 보낸 뒤 돌려준 사본이면 '보냄' 으로(단톡의 안내도 지운다).
      if (dup.mine && m.status === 'sent' && (dup.status !== 'sent' || dup.note !== undefined))
        this.setStatus(room, m.id, 'sent');
      // 옛 버전 휴대폰은 댓글 · 수정본을 자리만(null) 보낸다 — 내 휴대폰이 넘긴 원문이 오면 채운다.
      if (dup.text === null && m.text && dup.deleted !== true) {
        dup.text = m.text;
        if (m.ttl !== undefined) dup.ttl = m.ttl;
        this.startTtlOf(room, dup);
        this.saveRows(room);
        this.shrinkUnread(room);
        this.refreshLast(room);
        this.save();
        this.emit('room', room);
        this.changed();
      }
      return;
    }
    if (m.ttl !== undefined && m.text === '') return; // 이 PC 에 온 적 없는, 벌써 사라진 글
    this.takeLateReactions(room, m);
    if (!m.mine) this.stopTyping(m.from);
    rows.push(m);
    rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
    this.saveRows(room);
    const meta = (this.state.rooms[room] ??= { last: '', ts: 0, unread: 0 });
    this.refreshLast(room);
    // 내 다른 기기에서 이미 읽은 곳까지는 안 읽음 · 알림이 아니다(늦게 도착한 글). 수정본은 새 글이 아니다.
    const fresh =
      !m.mine && m.ts > (this.state.reads?.[room]?.self ?? 0) && editOf(m.text) === null;
    if (fresh) meta.unread += 1;
    this.save();
    this.emit('room', room);
    this.changed();
    if (fresh && meta.muted !== true) this.emit('incoming', room, m);
    this.startTtlOf(room, m);
  }

  /** 막 들어온 글 — 내 다른 기기가 보낸 것은 보낸 때부터, 이미 읽은 곳의 글은 지금부터 센다. */
  private startTtlOf(room: string, m: PcMessage): void {
    if (m.mine && m.status === 'sent') this.startTtl(room, m, m.ts);
    else if (!m.mine) this.startReadTtl(room);
  }

  // ── 작성 중 ───────────────────────────────────────────────────────────────

  /** 방 → 사람 → 내릴 타이머. */
  private readonly typing = new Map<string, Map<string, { masticon: string; timer: NodeJS.Timeout }>>();
  /** 사람 → 마지막으로 멈춘 시각 — 늦게 닿은 start 가 멈춘 사람을 다시 세우지 않게. */
  private readonly typingStopped = new Map<string, number>();
  /** 이 서버가 PC 의 '작성 중' 을 안 받는다(옛 서버) — 다시 붙을 때까지 보내지 않는다. */
  private typingRefused = false;

  /** 이 방에서 지금 쓰는 사람들. */
  typers(room: string): PcTyper[] {
    return [...(this.typing.get(room) ?? [])].map(([user, t]) => ({
      name: this.nameOf(user),
      masticon: t.masticon,
    }));
  }

  private onTyping(frame: any): void {
    const { sender, conversation_id: conversation, masticon } = frame;
    if (typeof sender !== 'string' || sender === this.state.link?.userId || frame.secret === true) return;
    if (this.state.blocked?.some((b) => b.username === sender)) return;
    // 방 id 는 보낸 사람이 정하는 값이다 — 단톡이면 그 방 멤버만 믿는다. 없으면 보낸 사람과의 1:1.
    const room = typeof conversation === 'string' && conversation !== '' ? conversation : sender;
    if (room !== sender && !this.state.rooms[room]?.group?.members.includes(sender)) return;
    if (frame.state === 'stop') return this.stopTyping(sender, room);
    if (this.now() - (this.typingStopped.get(sender) ?? 0) < TYPING_RESTART_GUARD_MS) return;
    const users = this.typing.get(room) ?? new Map();
    clearTimeout(users.get(sender)?.timer);
    users.set(sender, {
      masticon: typeof masticon === 'string' ? masticon : 'lime',
      timer: setTimeout(() => this.stopTyping(sender, room), TYPING_SHOW_MS),
    });
    this.typing.set(room, users);
    this.emit('typing', room);
  }

  /** 그 사람의 '작성 중' 을 내린다 — `only` 가 없으면 모든 방(글을 보냈다). */
  private stopTyping(user: string, only?: string): void {
    this.typingStopped.set(user, this.now());
    for (const [room, users] of this.typing) {
      const typer = only === undefined || only === room ? users.get(user) : undefined;
      if (typer === undefined) continue;
      clearTimeout(typer.timer);
      users.delete(user);
      this.emit('typing', room);
    }
  }

  /** 내가 쓰는 중 · 멈춤 — 저장하지 않는 신호라 실패하면 그만이다. */
  async sendTyping(room: string, on: boolean): Promise<void> {
    const me = this.state.link?.userId;
    if (me === undefined || this.typingRefused || !this.canWrite(room)) return;
    const group = this.state.rooms[room]?.group;
    const peers = group === undefined ? [room] : group.members.filter((u) => u !== me);
    for (let i = 0; i < peers.length && !this.typingRefused; i += TYPING_MAX_PEERS) {
      const r = await this.api('/typing', {
        body: {
          peer_user_ids: peers.slice(i, i + TYPING_MAX_PEERS),
          conversation_id: group === undefined ? null : room,
          state: on ? 'start' : 'stop',
        },
      }).catch(() => null);
      if (r !== null && [401, 403, 404, 405].includes(r.status)) this.typingRefused = true;
    }
  }

  /** 대화 목록의 마지막 글 · 시각 — 지운 글은 건너뛰고, 고친 글이면 고친 대로. 수정본은 순서를 안 바꾼다. */
  private refreshLast(room: string): void {
    const meta = this.state.rooms[room];
    if (meta === undefined) return;
    const rows = this.messages(room);
    const edits = new Map<string, string>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const m = rows[i]!;
      const edit = editOf(m.text);
      if (edit === null) {
        meta.last = m.text === null ? UNSUPPORTED_TEXT : previewOf(m.text, edits.get(`${m.from}/${m.id}`));
        meta.ts = m.ts;
        return;
      }
      const key = `${m.from}/${edit.targetId}`;
      if (!edits.has(key) && m.status !== 'failed') edits.set(key, edit.text);
    }
    meta.last = '';
  }

  // ── 반응 · 삭제 ────────────────────────────────────────────────────────────

  /** 서버가 넣어 준 반응 · 모두에게 삭제 — 상대 · 멤버 또는 내 다른 기기가 했다. */
  private applySignal(s: DeviceSignal, sender: string): void {
    const me = this.state.link!.userId;
    const room = s.group ?? (sender === me ? s.to! : sender);
    if (s.group === undefined && sender !== me && s.to !== me) return;
    if (s.type === 'delete') return this.removeMessage(room, s.id, sender, true);
    const emoji = s.emoji ?? null;
    if (emoji === null || isReactionEmoji(emoji)) this.setReaction(room, s.id, sender, emoji);
  }

  private setReaction(room: string, id: string, who: string, emoji: string | null): void {
    const row = this.rowsOf(room).find((m) => m.id === id);
    if (row?.deleted === true) return;
    if (row === undefined) {
      const late = (this.state.lateReactions ??= {});
      (late[`${room}/${id}`] ??= {})[who.toLowerCase()] = emoji;
      // 끝내 안 오는 글(이 PC 를 연결하기 전 글 등)의 반응이 쌓이지 않게 최근 것만.
      const keys = Object.keys(late);
      if (keys.length > 200) delete late[keys[0]!];
      this.save();
      return;
    }
    const next = applyReaction(
      (row.reactions ?? {}) as Parameters<typeof applyReaction>[0],
      who,
      emoji as Parameters<typeof applyReaction>[2],
    );
    if (Object.keys(next).length > 0) row.reactions = next;
    else delete row.reactions;
    this.saveRows(room);
    this.emit('room', room);
  }

  private takeLateReactions(room: string, m: PcMessage): void {
    const key = `${room}/${m.id}`;
    const late = this.state.lateReactions?.[key];
    if (late === undefined) return;
    delete this.state.lateReactions![key];
    const all = Object.entries({ ...m.reactions, ...late });
    m.reactions = Object.fromEntries(all.filter((e): e is [string, string] => e[1] !== null));
  }

  /**
   * 글을 지운 자리로 바꾼다(그 사람이 고친 수정본도 — 수정본은 원래 글을 인용하고 있다). 아직 안 온 글이면
   * 자리만 만들어 늦게 온 사본을 막는다(`tombstone`).
   */
  private removeMessage(room: string, id: string, author: string, tombstone: boolean): void {
    const rows = this.rowsOf(room);
    const same = (m: PcMessage) => m.from.toLowerCase() === author.toLowerCase();
    const gone = rows.filter((m) => same(m) && (m.id === id || editOf(m.text)?.targetId === id));
    if (!gone.some((m) => m.id === id)) {
      if (!tombstone) return;
      const mine = author === this.state.link?.userId;
      rows.push({ id, from: author, text: null, ts: 0, mine, status: mine ? 'sent' : 'received', deleted: true });
      rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
    }
    this.bury(room, gone);
  }

  /** 글들을 지운 자리로 — 아이디만 남겨 늦게 온 사본이 되살리지 않게 한다. */
  private bury(room: string, gone: PcMessage[]): void {
    for (const m of gone) {
      m.deleted = true;
      m.text = null;
      delete m.ttl;
      delete m.note;
      delete m.reactions;
      this.mediaCache.delete(`${room}/${m.id}`);
    }
    this.saveRows(room);
    // 아직 안 보낸 글 · 수정본이면 보낼 목록에서도 뺀다.
    const ids = new Set(gone.filter((m) => m.mine).map((m) => m.id));
    const unsent = this.state.outbox.filter((x) => x.room === room && ids.has(x.id));
    this.state.outbox = this.state.outbox.filter((x) => !unsent.includes(x));
    // 봉인하며 새로 맺은 세션도 버린다 — 안 나간 봉투로 맺은 세션을 다음 글에 쓰면 상대가 못 연다.
    if (unsent.length > 0)
      void this.inLane(() => this.dropSessions(unsent.flatMap((x) => x.sealed?.fresh ?? [])));
    this.shrinkUnread(room);
    this.refreshLast(room);
    this.save();
    this.emit('room', room);
    this.changed();
  }

  /** 이 PC 에서만 대화 지우기 — 휴대폰 · 상대에게는 그대로 있다. 아직 보내는 중인 글은 남긴다(지우면 안 나간다). */
  clearRoom(room: string): void {
    this.bury(
      room,
      this.messages(room).filter((m) => m.status !== 'sending'),
    );
  }

  /** 내 반응 — 같은 것을 다시 누르면 취소, 다른 것이면 바꾼다. */
  react(room: string, id: string, emoji: string): void {
    const me = this.state.link?.userId;
    const row = this.messages(room).find((m) => m.id === id);
    if (me === undefined || row === undefined || !isReactionEmoji(emoji)) return;
    if (row.status !== 'sent' && row.status !== 'received') return; // 상대에게 아직 없는 글
    const current = (row.reactions ?? {}) as Parameters<typeof nextReaction>[0];
    const next = nextReaction(current, me, emoji);
    this.setReaction(room, id, me, next);
    this.queueSignal({ type: 'reaction', id, room, emoji: next });
  }

  /** 지우기. `everyone` 은 내가 쓴 글만 — 상대 · 멤버 · 내 다른 기기에서도 지운다. 아니면 이 PC 에서만. */
  deleteMessage(room: string, id: string, from: string, everyone: boolean): void {
    const me = this.state.link?.userId;
    const row = this.messages(room).find((m) => m.id === id && m.from === from);
    if (me === undefined || row === undefined) return;
    if (everyone && row.mine && row.status === 'sent') {
      // 수정본 줄도 각각 지운다 — 옛 앱에는 원래 글을 인용한 답장으로 남아 있다(휴대폰과 같다).
      const edits = this.messages(room).filter((m) => m.mine && editOf(m.text)?.targetId === id);
      for (const m of [row, ...edits]) this.queueSignal({ type: 'delete', id: m.id, room });
    }
    this.removeMessage(room, id, from, false);
  }

  /** 휴대폰이 보낸 이전 대화 한 묶음 — 이미 있는 말풍선은 그대로 두고, 안 읽음 수는 늘리지 않는다. */
  private importHistory(body: DeviceHistoryBody): void {
    const me = this.state.link!.userId;
    const h = this.state.history ?? { phase: 'importing', count: 0 };
    const room = body.group ?? body.peer;
    const isGroup = body.group !== undefined;
    if (room !== null && room !== me) {
      if (isGroup) this.ensureGroup(room);
      const rows = this.rowsOf(room);
      const have = new Set(rows.map((m) => `${m.from}/${m.id}`));
      let added = 0;
      for (const r of body.rows) {
        if ((!isGroup && r.from !== me && r.from !== room) || have.has(`${r.from}/${r.id}`)) {
          continue;
        }
        const mine = r.from === me;
        const { reactions, card, ...row } = r;
        const known = Object.entries(reactions ?? {}).filter(([, e]) => isReactionEmoji(e));
        const m: PcMessage = {
          ...row,
          text: row.text ?? card ?? null,
          mine,
          status: mine ? 'sent' : 'received',
          ...(known.length > 0 && { reactions: Object.fromEntries(known) }),
        };
        this.takeLateReactions(room, m);
        rows.push(m);
        have.add(`${r.from}/${r.id}`);
        added += 1;
      }
      if (added > 0) {
        rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
        this.saveRows(room);
        this.state.rooms[room] ??= { last: '', ts: 0, unread: 0 };
        this.refreshLast(room);
        this.emit('room', room);
      }
      h.count += added;
      // 휴대폰이 아는 '상대가 읽은 곳' — 가져온 내 메시지의 "1" 을 맞춘다(서버 표는 이 기능 뒤의 읽음만 안다).
      if (body.peer_read_ts !== undefined) this.applyReadCursor(room, me, body.peer_read_ts);
      for (const [who, at] of Object.entries(body.group_reads ?? {})) this.applyGroupRead(who, room, at);
    }
    h.phase = body.done ? 'done' : 'importing';
    this.state.history = h;
    this.save();
    this.changed();
  }

  /** 아직 이전 대화를 안 받아 왔으면 내 휴대폰에 요청을 보낼 목록에 넣는다(한 번만). */
  private requestHistoryOnce(): void {
    if (this.state.link === null || this.state.history !== undefined) return;
    this.state.history = { phase: 'request', count: 0 };
    // 맨 뒤에 — 요청이 재시도를 기다리는 동안 앞의 내 메시지가 막히지 않게.
    this.state.outbox.push({
      id: hex(randomBytes(16)),
      room: '',
      kind: 'history',
      tries: 0,
      nextAt: 0,
    });
    this.save();
  }

  private setStatus(room: string, id: string, status: PcMessage['status'], note?: string): void {
    const row = this.messages(room).find((m) => m.id === id && m.mine);
    if (row === undefined) return;
    row.status = status;
    if (note === undefined) delete row.note;
    else row.note = note;
    this.saveRows(room);
    this.emit('room', room);
    if (status === 'sent') this.startTtl(room, row, this.now());
  }

  // ── 보내기 · 보낼 목록 ─────────────────────────────────────────────────────

  /**
   * 이 방에 글을 쓸 수 있나. '모듈 없으면 가리기' 를 켠 방의 내 글은 휴대폰이 싸서 보내야 가려진다 — PC 에서 쓰면
   * 그대로 보여서 막는다(화면도 입력창을 닫는다).
   */
  private canWrite(room: string): boolean {
    const hide = this.state.settings?.hide;
    return room !== this.state.link?.userId && (hide?.rooms[room] ?? hide?.all) !== true;
  }

  /** 곁에 붙어 있는지 들어 볼 내 모듈 번호. 가리기를 켠 방이 없으면(알릴 상대가 없으면) null. */
  moduleToWatch(): string | null {
    const s = this.state.settings;
    if (this.state.link === null || s === undefined) return null;
    return s.hide.all || Object.values(s.hide.rooms).includes(true) ? s.module : null;
  }

  /** 모듈을 들었다 · 이제 안 들린다. 놓치면 서버가 90초 뒤 스스로 잊는다. */
  reportModule(attached: boolean): void {
    if (this.state.link === null) return;
    void this.api('/me/module-seen', { body: { attached } }).catch(() => undefined);
  }

  async sendText(room: string, text: string, ttlSec = 0): Promise<void> {
    const link = this.state.link;
    const body = text.trim();
    if (link === null || body.length === 0 || !this.canWrite(room)) return;
    await this.queueText(room, hex(randomBytes(16)), body, ttlSec);
  }

  /** 사진 · 영상 · 파일 — 먼저 올리고(실패하면 throw, 말풍선 없음), 그 글을 평소 1:1 처럼 보낸다. */
  async sendMedia(room: string, file: OutgoingMedia, ttlSec = 0): Promise<void> {
    const link = this.state.link;
    if (link === null || !this.canWrite(room)) return;
    const id = hex(randomBytes(16));
    await this.queueText(room, id, await uploadSmallMedia(this.server, link.token, id, file), ttlSec);
  }

  private async queueText(room: string, id: string, body: string, ttlSec: number): Promise<void> {
    const link = this.state.link;
    if (link === null) return;
    // 사진 · 영상을 올리는 사이에 휴대폰에서 가리기를 켰다.
    if (!this.canWrite(room)) throw new Error('writing is off in this room');
    const lastTs = this.rowsOf(room).reduce((max, m) => Math.max(max, m.ts), 0);
    this.addMessage(room, {
      id,
      from: link.userId,
      text: body,
      ...(ttlSec > 0 && { ttl: ttlSec }),
      ts: Math.max(this.now(), lastTs + 1),
      mine: true,
      status: 'sending',
    });
    this.state.outbox.push({ id, room, tries: 0, nextAt: 0 });
    this.save();
    await this.flush();
  }

  flush(): Promise<void> {
    if (this.flushing !== null) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.flushAgain = false;
        await this.flushOnce();
      } while (this.flushAgain && this.state.link !== null);
    })()
      .catch((err: unknown) => this.log('flush failed:', (err as Error).message))
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  private async flushOnce(): Promise<void> {
    // 내 기기에 알릴 것이 막혔다(아직 봉인 못 함) — 같은 종류만 차례를 기다리고, 내 글은 먼저 보낸다.
    const held = new Set<OutItem['kind']>();
    let wake = Infinity;
    const wait = (item: OutItem, ms: number): boolean => {
      wake = Math.min(wake, ms);
      this.retryIn(wake); // 뒤의 글이 인터넷 오류로 던져도 다시 한다
      if (!toOwnOnly(item) || item.sealed !== undefined) return false;
      held.add(item.kind);
      return true;
    };
    for (const item of [...this.state.outbox]) {
      if (this.state.link === null || this.stopped) return;
      if (!this.state.outbox.includes(item) || held.has(item.kind)) continue; // 그사이 지웠다 · 앞의 것이 막혔다
      const now = this.now();
      if (item.nextAt > now) {
        if (wait(item, item.nextAt - now)) continue;
        break;
      }
      let outcome = await this.inLane(() => this.sendItem(item));
      if (outcome === 'reseal') outcome = await this.inLane(() => this.sendItem(item));
      if (outcome !== 'done') {
        item.tries += 1;
        item.nextAt = now + Math.min(FIRST_RETRY_MS * 2 ** (item.tries - 1), MAX_RETRY_MS);
        this.save();
        if (wait(item, item.nextAt - now)) continue;
        break;
      }
      this.state.outbox = this.state.outbox.filter((x) => x !== item);
      this.save();
    }
  }

  private retryIn(ms: number): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, ms);
  }

  private async dropSessions(keys: string[]): Promise<void> {
    for (const key of keys) await this.crypto?.sessionStore.deleteSession(key);
  }

  /**
   * 무엇을 누구에게 봉인할지. 신형 상대면 상대 기기 전부 + 내 다른 기기(own 사본), 옛 앱 상대면 내 휴대폰에
   * 대신 보내기(send_command), 이전 대화 요청이면 내 휴대폰. null = 보낼 것이 없다.
   */
  private async planFor(
    item: OutItem,
    link: LinkState,
  ): Promise<{
    relay: boolean;
    main: 'direct' | 'own' | 'group';
    plaintext: Uint8Array;
    /** 사라지는 메시지를 휴대폰 말고 PC · 내 기기에 줄 본문(`ttl` 칸). */
    ttlPlaintext?: Uint8Array;
    targets: { addr: DeviceAddress; route: 'direct' | 'own' | 'group'; etag: string }[];
    missing?: number;
    unrelayed?: boolean;
  } | 'later' | null> {
    const ownSet = await this.directory!.devicesOf(link.userId);
    // 서버가 잠깐 목록을 못 준다 — 버리면 휴대폰이 영영 모른다. 두 시간 넘게 그러면 그만둔다.
    if (ownSet === null && toOwnOnly(item) && item.tries < 10) return 'later';
    const toPhone = (ownSet?.devices ?? [])
      .filter((d) => d.deviceId === PHONE_DEVICE_ID)
      .map((addr) => ({ addr, route: 'own' as const, etag: ownSet!.etag }));
    if (item.kind === 'history') {
      return {
        relay: false,
        main: 'own',
        targets: toPhone,
        plaintext: encodeDeviceBody({ v: 1, type: 'history_request', id: item.id, ts: this.now() }),
      };
    }
    if (item.kind === 'room') {
      return {
        relay: false,
        main: 'own',
        targets: toPhone,
        plaintext: encodeDeviceBody({
          v: 1,
          type: 'room_command',
          id: item.id,
          room: item.room,
          ...item.command!,
        }),
      };
    }
    if (item.kind === 'poke') {
      return {
        relay: false,
        main: 'own',
        targets: (ownSet?.devices ?? [])
          .filter((d) => d.deviceId !== link.deviceId)
          .map((addr) => ({ addr, route: 'own' as const, etag: ownSet!.etag })),
        plaintext: encodeDeviceBody({ v: 1, type: 'poke_key', id: item.id, ...item.poke! }),
      };
    }
    if (item.kind === 'schedule') {
      return {
        relay: false,
        main: 'own',
        targets: toPhone,
        plaintext: encodeDeviceBody({ v: 1, type: 'schedule', id: item.id, ...item.schedule! }),
      };
    }
    if (item.kind === 'ttl_read') {
      return {
        relay: false,
        main: 'own',
        targets: toPhone,
        plaintext: encodeDeviceBody({ v: 1, type: 'ttl_read', id: item.id, ...item.ttlRead! }),
      };
    }
    const msg = this.messages(item.room).find((m) => m.id === item.id && m.mine);
    if (msg === undefined || msg.text === null) return null;
    const { ttl: sec = 0, text } = msg;
    const wire = encodeTtlBodyText(sec, text);
    // 옛 버전 휴대폰은 사라지는 메시지를 넘길 줄 모른다 — 단톡 것은 버리고, 1:1 것은 제 화면에 안 지워지는 글로 남긴다.
    const unrelayed = sec > 0 && this.state.settings?.ttl !== true;
    const group = this.state.rooms[item.room]?.group;
    if (group !== undefined) {
      // 일반 단톡 — 멤버마다 기기 전부(휴대폰 · PC)에 기기 봉투로. 옛 앱 멤버(기기 목록 없음)는 기기 봉투를 못
      // 열어서, 내 휴대폰이 사본(own)을 받을 때 그 사람들에게만 단톡 열쇠로 보낸다(relay).
      const targets: { addr: DeviceAddress; route: 'group' | 'own'; etag: string }[] = [];
      const missing: string[] = [];
      for (const member of group.members) {
        if (member === link.userId) continue;
        const set = await this.directory!.devicesOf(member);
        if (set === null) missing.push(member);
        for (const addr of set?.devices ?? []) targets.push({ addr, route: 'group', etag: set!.etag });
      }
      for (const addr of ownSet?.devices ?? []) {
        if (addr.deviceId !== link.deviceId) targets.push({ addr, route: 'own', etag: ownSet!.etag });
      }
      const onlyRelay = missing.length > 0 && !targets.some((t) => t.route === 'group');
      const body = {
        v: 1 as const,
        type: 'group_text' as const,
        id: item.id,
        group: item.room,
        from: link.userId,
        ts: msg.ts,
        text: wire,
        ...(missing.length > 0 && !unrelayed && { relay: missing }),
      };
      return {
        relay: onlyRelay,
        main: onlyRelay ? 'own' : 'group',
        missing: missing.length,
        unrelayed: unrelayed && missing.length > 0,
        targets: onlyRelay && unrelayed ? [] : targets,
        plaintext: encodeDeviceBody(body),
        ...(sec > 0 && {
          ttlPlaintext: encodeDeviceBody({ ...body, text: null, ttl: { sec, text } }),
        }),
      };
    }
    const peerSet = await this.directory!.devicesOf(item.room);
    if (peerSet === null) {
      // 옛 앱 상대 — PC 는 직접 못 보낸다. 내 휴대폰이 앱을 열 때 기존 1:1 로 대신 보낸다.
      return {
        relay: true,
        main: 'own',
        unrelayed,
        targets: unrelayed ? [] : toPhone,
        plaintext: encodeDeviceBody({
          v: 1,
          type: 'send_command',
          id: item.id,
          to: item.room,
          ts: msg.ts,
          text: wire,
        }),
      };
    }
    const base = { v: 1 as const, id: item.id, to: item.room, ts: msg.ts };
    return {
      relay: false,
      main: 'direct',
      targets: [
        ...peerSet.devices.map((addr) => ({ addr, route: 'direct' as const, etag: peerSet.etag })),
        ...(ownSet?.devices ?? [])
          .filter((d) => d.deviceId !== link.deviceId)
          .map((addr) => ({ addr, route: 'own' as const, etag: ownSet!.etag })),
      ],
      plaintext: encodeDeviceBody({ ...base, type: 'text', text: wire }),
      ...(sec > 0 && {
        ttlPlaintext: encodeDeviceBody({ ...base, type: 'unsupported', ttl: { sec, text } }),
      }),
    };
  }

  /** 더 해 볼 수 없다 — 메시지면 실패 표시, 이전 대화 요청이면 접는다(받을 휴대폰이 없다). */
  private giveUp(item: OutItem, note: string): void {
    if (item.kind === 'history') {
      this.state.history = { phase: 'done', count: this.state.history?.count ?? 0 };
      this.save();
      this.changed();
    } else if (item.kind === 'room') {
      this.applyRoomResult(item.id, item.room, false, []);
    } else if (item.kind === undefined) {
      this.setStatus(item.room, item.id, 'failed', note);
    }
  }

  /**
   * 한 항목 보내기. 같은 봉투를 서버가 받을 때까지 그대로 다시 올린다(응답만 잃었으면 서버가 'duplicate' 로
   * 같은 것을 갖고 있다). 서버가 확실히 안 받은 경우에만 새로 맺은 세션을 지우고 다시 봉인한다.
   */
  private async sendItem(item: OutItem): Promise<'done' | 'reseal' | 'later'> {
    const link = this.state.link;
    if (link === null || this.crypto === null || this.directory === null) return 'later';
    if (item.sealed === undefined) {
      const plan = await this.planFor(item, link);
      if (plan === null) return 'done';
      if (plan === 'later') return 'later';
      const sealed: NonNullable<OutItem['sealed']> = { etags: {}, envelopes: [], fresh: [] };
      for (const t of plan.targets) {
        try {
          const toPeerPhone = t.route !== 'own' && t.addr.deviceId === PHONE_DEVICE_ID;
          const body = toPeerPhone ? plan.plaintext : (plan.ttlPlaintext ?? plan.plaintext);
          const out = await sealForDevice(this.crypto, t.addr, body);
          if (out.initiated) sealed.fresh.push(devicePrincipal(t.addr));
          sealed.envelopes.push({
            recipient_user_id: t.addr.userId,
            recipient_device_id: t.addr.deviceId,
            client_envelope_id: item.id,
            route: t.route,
            ...(t.route === 'group' && { group_id: item.room }),
            envelope_base64: toBase64(out.wire),
          });
          sealed.etags[t.addr.userId] = t.etag;
        } catch (err) {
          this.log(`seal failed for ${devicePrincipal(t.addr)}:`, (err as Error).message);
        }
      }
      if (!sealed.envelopes.some((e) => e.route === plan.main)) {
        // 나 혼자인 단톡이면 보낼 곳이 없을 뿐이다.
        if (plan.main === 'group' && !plan.targets.some((t) => t.route === 'group')) {
          this.setStatus(item.room, item.id, 'sent');
          return 'done';
        }
        this.giveUp(
          item,
          plan.unrelayed === true ? '휴대폰 앱을 최신 버전으로 열면 보낼 수 있어요' : '보내지 못했어요',
        );
        return 'done';
      }
      // 옛 앱 멤버 몫은 내 휴대폰이 받아야 간다. 휴대폰 봉투만 못 만들었으면 몇 번 더 해 본다.
      if ((plan.missing ?? 0) > 0 && !sealed.envelopes.some(isMyPhone(link)) && item.tries < 3) {
        await this.dropSessions(sealed.fresh);
        return 'later';
      }
      item.relay = plan.relay;
      item.group = plan.main === 'group';
      item.missing = plan.missing ?? 0;
      if (plan.unrelayed === true) item.unrelayed = true;
      item.sealed = sealed;
      this.save();
    }
    const sealed = item.sealed;
    const main =
      item.kind !== undefined || item.relay === true ? 'own' : item.group === true ? 'group' : 'direct';
    let r: { status: number; json: any };
    try {
      r = await this.postEnvelopes(sealed);
    } catch {
      return 'later';
    }
    if (r.status === 200) {
      const results: { status: string }[] = r.json.results ?? [];
      await this.dropSessions(
        sealed.envelopes
          .filter((_, i) => results[i]?.status === 'skipped' || results[i]?.status === 'duplicate')
          .map((e) =>
            devicePrincipal({ userId: e.recipient_user_id, deviceId: e.recipient_device_id }),
          )
          .filter((key) => sealed.fresh.includes(key)),
      );
      const delivered = sealed.envelopes.some(
        (e, i) => e.route === main && results[i]?.status !== 'skipped',
      );
      if (!delivered) {
        this.giveUp(item, '보낼 수 없는 상대예요');
      } else if (item.kind === 'history') {
        if (this.state.history?.phase === 'request') {
          this.state.history.phase = 'waiting';
          this.save();
          this.changed();
        }
      } else if (item.kind === undefined) {
        const missing = item.relay === true ? 0 : (item.missing ?? 0);
        const toPhone =
          item.unrelayed !== true &&
          sealed.envelopes.some((e, i) => isMyPhone(link)(e) && results[i]?.status !== 'skipped');
        this.setStatus(
          item.room,
          item.id,
          item.relay === true ? 'relay' : 'sent',
          missing === 0
            ? undefined
            : toPhone
              ? `옛 앱을 쓰는 ${missing}명에게는 휴대폰 앱을 열면 전달돼요`
              : `옛 앱을 쓰는 ${missing}명에게는 보내지 못했어요`,
        );
      }
      return 'done';
    }
    if (![400, 403, 404, 409, 413, 422].includes(r.status)) return 'later';
    // 서버가 확실히 안 받았다.
    await this.dropSessions(sealed.fresh);
    delete item.sealed;
    this.save();
    if (r.status === 409) {
      const group = this.state.rooms[item.room]?.group;
      for (const u of group !== undefined ? group.members : item.room !== '' ? [item.room] : []) {
        if (u !== link.userId) await this.directory.list(u, true);
      }
      await this.directory.list(link.userId, true);
      return 'reseal';
    }
    this.giveUp(item, r.status === 403 ? '보낼 수 없는 상대예요' : '보내지 못했어요');
    return 'done';
  }

  /** 봉투를 32개씩(서버 상한) 올린다. 실패한 묶음이 있으면 그 응답 — 다시 올리면 앞 묶음은 'duplicate'. */
  private async postEnvelopes(
    sealed: NonNullable<OutItem['sealed']>,
  ): Promise<{ status: number; json: any }> {
    const results: unknown[] = [];
    for (let i = 0; i < sealed.envelopes.length; i += 32) {
      const part = sealed.envelopes.slice(i, i + 32);
      const etags = Object.fromEntries(
        [...new Set(part.map((e) => e.recipient_user_id))].map((u) => [u, sealed.etags[u] ?? '']),
      );
      const r = await this.api('/v2/normal/envelopes', {
        body: { device_set_etags: etags, envelopes: part },
      });
      if (r.status !== 200) return r;
      results.push(...(r.json?.results ?? []));
    }
    return { status: 200, json: { results } };
  }

  // ── 단톡 ──────────────────────────────────────────────────────────────────

  /** 대화 목록 · 알림에 쓰는 방 이름 — 단톡은 방 이름(없으면 멤버 이름), 1:1 은 상대 닉네임. */
  roomName(room: string): string {
    const group = this.state.rooms[room]?.group;
    if (group === undefined) return this.nameOf(room);
    if (group.title !== null) return group.title;
    const others = group.members.filter((m) => m !== this.state.link?.userId);
    if (others.length === 0) return '단톡방';
    const names = others.slice(0, 3).map((m) => this.nameOf(m));
    return others.length > 3 ? `${names.join(', ')} 외 ${others.length - 3}명` : names.join(', ');
  }

  /** 단톡 글이 왔는데 모르는 방이면 자리를 만들고 서버 목록을 다시 받는다. */
  private ensureGroup(room: string): void {
    const meta = (this.state.rooms[room] ??= { last: '', ts: 0, unread: 0 });
    if (meta.group === undefined || meta.group.left === true) {
      meta.group = { title: null, members: meta.group?.members ?? [], canPost: true };
      void this.groups().catch(() => null);
    }
  }

  /**
   * 내가 들어 있는 일반 단톡 목록(서버) — 방 이름 · 멤버 · 글쓰기 권한. 목록에 더 없는 방은 나간 것으로 접는다.
   * 서버가 PC 토큰을 아직 안 받으면(옛 서버) 아무것도 안 한다.
   */
  async groups(): Promise<void> {
    if (this.state.link === null) return;
    const r = await this.api('/conversations?type=group');
    if (r.status !== 200 || !Array.isArray(r.json)) return;
    const seen = new Set<string>();
    for (const x of r.json) {
      const id = String(x?.conversation_id ?? '');
      if (!isNormalGroupId(id)) continue;
      seen.add(id);
      const meta = (this.state.rooms[id] ??= { last: '', ts: 0, unread: 0 });
      const title = typeof x.title === 'string' && x.title.trim() !== '' ? x.title.trim() : null;
      meta.group = {
        title,
        members: Array.isArray(x.participant_user_ids) ? x.participant_user_ids.map(String) : [],
        // 휴대폰과 같은 규칙(`canPostMessage`) — 방장 전용 방은 방장 · 부방장만.
        canPost: x.is_owner_only_post !== true || x.my_role === 'owner' || x.my_role === 'admin',
        canManage: x.my_role === 'owner' || x.my_role === 'admin',
        description: typeof x.description === 'string' ? x.description : '',
        joined: Object.fromEntries(
          Object.entries(x.member_joined_at ?? {}).map(([u, at]) => [
            u.toLowerCase(),
            Date.parse(String(at)) || 0,
          ]),
        ),
      };
      // 부탁한 일이 서버에 이미 보이면 결과를 더 기다리지 않는다.
      const { pending, group } = meta;
      const joined = pending?.invited?.every((u) => group.members.includes(u)) === true;
      if (pending?.op === 'create' || joined) delete meta.pending;
    }
    for (const [id, meta] of Object.entries(this.state.rooms)) {
      if (meta.group === undefined || seen.has(id) || meta.pending?.op === 'create') continue;
      meta.group.left = true;
      if (meta.pending?.op === 'leave') this.bury(id, this.messages(id));
      this.lime.forget(id);
      delete meta.pending;
    }
    this.save();
    this.changed();
  }

  /** 단톡 멤버가 바뀌었다(만들기 · 초대 · 내보내기 · 나가기). 남이 나를 넣거나 뺐으면 알린다. */
  private async onGroupChanged(room: unknown, actor: unknown): Promise<void> {
    if (!isNormalGroupId(room)) return;
    const joined = () => {
      const g = this.state.rooms[room]?.group;
      return g !== undefined && g.left !== true;
    };
    const before = joined();
    await this.groups();
    if (typeof actor !== 'string' || actor === this.state.link?.userId || joined() === before) return;
    const body = before ? '단톡방에서 내보내졌어요' : `${this.nameOf(actor)}님이 초대했어요`;
    const alert: PcAlert = { title: this.roomName(room), body, room: before ? null : room };
    this.emit('alert', alert);
  }

  /** 친구 관계가 바뀌었다 — 친구 탭을 다시 읽고, 새 요청 · 수락이면 알린다. */
  private onFriendChanged(frame: any): void {
    void this.friends().catch(() => null);
    void this.friendRequests().catch(() => null);
    this.emit('friends');
    const who = frame.payload?.username;
    const name = frame.payload?.nickname;
    if (frame.alert !== true || typeof who !== 'string' || typeof name !== 'string') return;
    const key = `${frame.type}/${who}`;
    if (this.friendAlerted.has(key)) return;
    this.friendAlerted.add(key);
    const follow = frame.payload.follow_state;
    const body =
      frame.type === 'friend.request.accepted' || follow === 'friend'
        ? `${name}님과 친구가 됐어요`
        : follow === 'following'
          ? `${name}님이 회원님을 추가했어요`
          : `${name}님이 친구 요청을 보냈어요`;
    const alert: PcAlert = { title: '친구', body, room: '' };
    this.emit('alert', alert);
  }

  /** 이 PC 의 알림 · 알림 소리 켜기 · 끄기. */
  setAlerts(kind: 'popup' | 'sound', on: boolean): void {
    this.state.alertsOff = { ...this.state.alertsOff, [kind]: !on };
    this.save();
    this.changed();
  }

  // ── 방 메뉴 · 단톡 만들기 ──────────────────────────────────────────────────

  /** 이 PC 의 방 알림 끄기 · 켜기. 휴대폰 알림은 휴대폰에서 따로 정한다. */
  setMuted(room: string, on: boolean): void {
    const meta = this.state.rooms[room];
    if (meta === undefined) return;
    if (on) meta.muted = true;
    else delete meta.muted;
    this.save();
    this.changed();
  }

  setPinned(room: string, on: boolean): void {
    const meta = this.state.rooms[room];
    if (meta === undefined) return;
    if (on) meta.pinned = this.now();
    else delete meta.pinned;
    this.save();
    this.changed();
  }

  /** 단톡 만들기 — 방 id · 열쇠는 여기서 만들고(그래야 부탁이 다시 가도 방이 하나다) 나머지는 내 휴대폰이 한다. */
  createGroup(title: string, members: string[]): string | null {
    const me = this.state.link?.userId;
    if (me === undefined || title.trim() === '' || members.length === 0) return null;
    const { groupId, masterKey } = generateGroupIdentity('g');
    this.state.rooms[groupId] = {
      last: '',
      ts: this.now(),
      unread: 0,
      group: { title: title.trim(), members: [me, ...members], canPost: false },
    };
    this.askPhone(groupId, 'create', members, { title: title.trim(), key: toBase64(masterKey) });
    return groupId;
  }

  /** 방 이름 · 설명 바꾸기(방장 · 부방장). 멤버 모두의 목록이 바로 바뀐다. */
  /**
   * 단톡 이름 · 설명 바꾸기. `title` 이 null 이면 이름은 보내지 않는다(서버가 그대로 둔다) — 이름 없는 방에서
   * 설명만 바꿀 때. 멤버 이름으로 지은 표시 이름을 여기로 넘기면 그 글자가 모두의 방 이름으로 굳는다(2026-12-22).
   */
  async updateGroupInfo(room: string, title: string | null, description: string): Promise<boolean> {
    if (!isNormalGroupId(room)) return false;
    const r = await this.api(`/conversations/${encodeURIComponent(room)}/info`, {
      method: 'PATCH',
      body: title === null ? { description } : { title, description },
    }).catch(() => null);
    if (r?.status !== 200) return false;
    await this.groups().catch(() => null);
    return true;
  }

  inviteToGroup(room: string, members: string[]): void {
    if (this.state.rooms[room]?.group !== undefined && members.length > 0)
      this.askPhone(room, 'invite', members);
  }

  /**
   * 대화방 나가기. 단톡은 내 휴대폰이 나가면 목록에서 사라진다. 1:1 은 여기서 바로 지우고 휴대폰에도 부탁한다 —
   * 그 사이 새 글이 오면 휴대폰은 그대로 둔다.
   */
  leaveRoom(room: string): void {
    if (this.state.rooms[room]?.group === undefined) {
      this.bury(room, this.messages(room));
      this.lime.forget(room);
      delete this.state.rooms[room];
    }
    this.askPhone(room, 'leave', []);
  }

  private askPhone(
    room: string,
    op: RoomOp,
    usernames: string[],
    extra: { title?: string; key?: string } = {},
  ): void {
    const members = usernames.map((id) => ({ id, name: this.nameOf(id) }));
    const id = hex(randomBytes(16));
    const meta = this.state.rooms[room];
    if (meta !== undefined)
      meta.pending = { id, op, ...(op === 'invite' && { invited: usernames }) };
    this.state.outbox.push({
      id,
      room,
      kind: 'room',
      command: { op, ts: this.now(), ...extra, ...(members.length > 0 && { members }) },
      tries: 0,
      nextAt: 0,
    });
    this.save();
    this.changed();
    void this.flush();
  }

  /** 내 휴대폰이 부탁한 일을 마쳤다(또는 못 했다). */
  private applyRoomResult(id: string, room: string, ok: boolean, failed: string[]): void {
    const meta = this.state.rooms[room];
    if (meta?.pending?.id !== id) {
      // 다른 PC 가 부탁했거나, 그 뒤에 다른 부탁을 했거나, 1:1 나가기다 — 멤버 목록만 다시 맞춘다.
      if (isNormalGroupId(room)) void this.groups().catch(() => null);
      return;
    }
    const { op } = meta.pending;
    delete meta.pending;
    if (op === 'create' && !ok) delete this.state.rooms[room];
    if (op === 'leave' && ok) this.bury(room, this.messages(room));
    if (!ok) {
      this.notice =
        op === 'create'
          ? '단톡방을 만들지 못했어요'
          : op === 'leave'
            ? '단톡방에서 나가지 못했어요'
            : `${failed.map((u) => this.nameOf(u)).join(', ') || '친구'}님을 초대하지 못했어요`;
    }
    this.save();
    this.changed();
    void this.groups().catch(() => null);
  }

  dismissNotice(): void {
    this.notice = null;
    this.changed();
  }

  // ── 내 프로필 · 차단 (계정 공통 — 휴대폰에도 바로 바뀐다) ────────────────────

  /** 내 이름 · 사진. 이 서버가 아직 PC 에 안 열었거나 연결이 없으면 null. */
  async profile(): Promise<PcProfile | null> {
    const r = await this.api('/pc/profile').catch(() => null);
    if (r?.status !== 200) return null;
    const url: unknown = r.json?.profile_image_url;
    const photo = typeof url === 'string' && url !== '' ? await this.photoAt(url) : null;
    return { nickname: String(r.json?.nickname ?? ''), photo };
  }

  /** 친구 카드의 사진. 주소는 보낸 사람이 적은 것이라 우리 서버의 프로필 사진만 연다. */
  async cardPhoto(url: string): Promise<string | null> {
    const at = URL.parse(url, this.server);
    return at?.origin === new URL(this.server).origin && at.pathname.startsWith('/static/profiles/')
      ? this.photoAt(at.href)
      : null;
  }

  private async photoAt(url: string): Promise<string | null> {
    const img = await fetch(new URL(url, this.server), { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    return img?.ok
      ? `data:image/jpeg;base64,${Buffer.from(await img.arrayBuffer()).toString('base64')}`
      : null;
  }

  async setNickname(nickname: string): Promise<boolean> {
    const r = await this.api('/me/nickname', { method: 'PATCH', body: { nickname } }).catch(() => null);
    return r?.status === 200;
  }

  /** 사진 바꾸기(JPEG) · null = 지우기. */
  async setPhoto(jpeg: Uint8Array | null): Promise<boolean> {
    if (jpeg === null) {
      const r = await this.api('/me/profile-image', { method: 'DELETE' }).catch(() => null);
      return r?.status === 200;
    }
    const form = new FormData();
    form.append('file', new Blob([jpeg.slice()], { type: 'image/jpeg' }), 'profile.jpg');
    const r = await fetch(`${this.server}/me/profile-image`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.state.link?.token ?? ''}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    return r?.status === 200;
  }

  private async blocks(): Promise<void> {
    const r = await this.api('/blocks');
    if (r.status !== 200 || !Array.isArray(r.json)) return;
    this.state.blocked = r.json.map(personOf);
    this.save();
    this.changed();
  }

  /** 차단하면 친구가 서로 끊기고, 풀어도 되살아나지 않는다(휴대폰과 같다). */
  async setBlocked(username: string, on: boolean): Promise<boolean> {
    const r = await (on
      ? this.api('/blocks', { body: { target_username: username } })
      : this.api(`/blocks/${encodeURIComponent(username)}`, { method: 'DELETE' })
    ).catch(() => null);
    if (r?.status !== 200) return false;
    await this.blocks().catch(() => null);
    return true;
  }

  // ── 친구 (서버 친구 API 중 PC 토큰을 받는 것만) ─────────────────────────────

  /** 사진 · 영상 · 파일 원본(작은 첨부)을 받아 연다. 큰 영상 · 보호 파일 · 미디어가 아닌 글이면 null. */
  openMedia(room: string, id: string): Promise<{ mime: string; bytes: Uint8Array }> | null {
    const token = this.state.link?.token;
    const text = this.messages(room).find((m) => m.id === id)?.text ?? null;
    const view = mediaOf(text);
    if (token === undefined || text === null || view === null || view.large || view.locked) {
      return null;
    }
    // 파일은 저장할 때 한 번만 연다 — 메모리에 남기지 않는다.
    if (view.kind === 'file') return openSmallMedia(this.server, token, text, id);
    const key = `${room}/${id}`;
    let open = this.mediaCache.get(key);
    if (open === undefined) {
      open = openSmallMedia(this.server, token, text, id);
      open.catch(() => this.mediaCache.delete(key));
      this.mediaCache.set(key, open);
      // shortcut: 메모리에 최근 20개만 · 디스크 캐시 없음(다시 열면 다시 받는다), 느리면 암호화 디스크 캐시.
      if (this.mediaCache.size > 20) this.mediaCache.delete(this.mediaCache.keys().next().value!);
    }
    return open;
  }

  /** 큰 영상 — 암호문을 캐시에 받고(처음 한 번), 원하는 구간을 푸는 함수를 준다. 큰 영상이 아니면 null. */
  async openLargeMedia(
    room: string,
    id: string,
    cacheDir: string,
  ): Promise<{ mime: string; size: number; read: (start: number, end: number) => Promise<Buffer> } | null> {
    const token = this.state.link?.token;
    const ref = largeRefOf(this.messages(room).find((m) => m.id === id)?.text ?? null);
    if (token === undefined || ref === null) return null;
    let fetching = this.largeFetches.get(ref.media_id);
    if (fetching === undefined) {
      fetching = fetchLargeCiphertext(this.server, token, ref, cacheDir).finally(() =>
        this.largeFetches.delete(ref.media_id),
      );
      this.largeFetches.set(ref.media_id, fetching);
    }
    return { mime: ref.mime, size: ref.size, read: largeReader(await fetching, ref) };
  }

  /** 사진 · 영상 원본을 사용자가 고른 자리에 쓴다 — 옆에 임시로 다 쓴 뒤 이름을 바꾼다(도중에 끊겨도 반쪽 파일이 안 남게). */
  async saveMedia(room: string, id: string, cacheDir: string, path: string): Promise<void> {
    const small = await this.openMedia(room, id);
    const large = small === null ? await this.openLargeMedia(room, id, cacheDir) : null;
    if (small === null && large === null) throw new Error('not media');
    const tmp = `${path}.${hex(randomBytes(4))}.part`;
    try {
      const fh = await open(tmp, 'wx');
      try {
        if (small !== null) await fh.writeFile(small.bytes);
        for (let at = 0; large !== null && at < large.size; ) {
          const part = await large.read(at, Math.min(at + LARGE_CHUNK, large.size) - 1);
          if (part.length === 0) throw new Error('short read');
          await fh.writeFile(part);
          at += part.length;
        }
      } finally {
        await fh.close();
      }
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /** 큰 영상 보내기 — 휴대폰과 같은 청크 봉인으로 올린 뒤 media_ref 글을 평소 1:1 처럼 보낸다. */
  async sendLargeVideo(
    room: string,
    file: { path: string; size: number; mime: string; name: string },
    preview?: { bytes: Uint8Array; width: number; height: number },
    ttlSec = 0,
  ): Promise<void> {
    const link = this.state.link;
    if (link === null || !this.canWrite(room)) return;
    const text = await uploadLargeVideo(this.server, link.token, room, file, preview);
    await this.queueText(room, hex(randomBytes(16)), text, ttlSec);
  }

  /** 아이디 소문자 → 꾸민 아바타 조합(없으면 null) · 받은 시각. */
  private readonly recipeCache = new Map<string, { recipe: unknown; at: number }>();

  /**
   * 꾸민 아바타 조합 — 아바타 이모티콘을 보낸 사람의 모습으로 그린다. 없는 사람은 빼고 준다(화면이 기본 아바타).
   * shortcut: 메모리에만 5분, 인터넷 없이 켠 PC 는 붙을 때까지 기본 아바타다 — 거슬리면 상태 파일에 남긴다.
   */
  async recipes(users: string[]): Promise<Record<string, unknown>> {
    const stale = (u: string) =>
      this.now() - (this.recipeCache.get(u.toLowerCase())?.at ?? -Infinity) >= 5 * 60_000;
    const ask = [...new Set(users)].filter(stale).slice(0, 100);
    if (ask.length > 0 && this.state.link !== null) {
      const r = await this.api('/pixel-recipes/query', { body: { usernames: ask } }).catch(() => null);
      if (r?.status === 200 && Array.isArray(r.json?.recipes)) {
        const at = this.now();
        for (const u of ask) this.recipeCache.set(u.toLowerCase(), { recipe: null, at });
        for (const x of r.json.recipes) {
          this.recipeCache.set(String(x?.username).toLowerCase(), { recipe: x?.recipe ?? null, at });
        }
      }
    }
    const out: Record<string, unknown> = {};
    for (const k of users.map((u) => u.toLowerCase())) {
      const recipe = this.recipeCache.get(k)?.recipe ?? null;
      if (recipe !== null) out[k] = recipe;
    }
    return out;
  }

  nameOf(username: string): string {
    const name = this.state.names?.[username];
    if (name === undefined) this.lookupName(username);
    return name ?? username;
  }

  /**
   * 모르는 상대 이름 — 친구 목록을 먼저 받고, 그래도 없으면(친구 아님) 정확한 아이디 검색으로.
   * 한 줄로 차례대로: 검색은 10초에 20번까지라 한꺼번에 묻지 않는다.
   */
  private lookupName(peer: string): void {
    if (this.state.link === null || this.nameAsked.has(peer)) return;
    // shortcut: 못 찾으면(없는 사람 · 오류) 이번 연결에선 다시 안 묻는다, 소켓이 다시 붙으면 또 묻는다.
    this.nameAsked.add(peer);
    this.nameLane = this.nameLane
      .then(async () => {
        await (this.friendsLoaded ??= this.friends().catch(() => null));
        if (this.state.names?.[peer] !== undefined) return;
        const hit = (await this.searchPeople(peer)).find((p) => p.username === peer);
        if (hit !== undefined) this.rememberNames([hit]);
      })
      .catch(() => undefined);
  }

  private rememberNames(people: PcFriend[]): void {
    const names = (this.state.names ??= {});
    let changed = false;
    for (const p of people) {
      if (names[p.username] !== p.nickname) {
        names[p.username] = p.nickname;
        changed = true;
      }
    }
    if (changed) {
      this.save();
      this.changed();
    }
  }

  async friends(): Promise<PcFriend[]> {
    const r = await this.api('/friends');
    if (r.status !== 200 || !Array.isArray(r.json)) return [];
    const list = r.json.map(personOf);
    this.rememberNames(list);
    return list;
  }

  async searchPeople(query: string): Promise<PcPerson[]> {
    const q = query.trim().replace(/^@/, '');
    if (q.length === 0) return [];
    const r = await this.api(`/users/search?q=${encodeURIComponent(q)}&limit=20`);
    if (r.status !== 200 || !Array.isArray(r.json?.items)) return [];
    return r.json.items.map((x: any) => ({
      ...personOf(x),
      relation: ['friend', 'incoming', 'requested'].includes(x.relation) ? x.relation : 'none',
    }));
  }

  async friendRequests(): Promise<PcFriendRequest[]> {
    const r = await this.api('/friends/requests');
    if (r.status !== 200 || !Array.isArray(r.json)) return [];
    if (this.requestCount !== r.json.length) {
      this.requestCount = r.json.length;
      this.changed();
    }
    return r.json.map((x: any) => ({ ...personOf(x), requestId: String(x.request_id) }));
  }

  /** 친구 추가(요청). 상대가 이미 나를 추가했으면 바로 친구가 된다. */
  async addFriend(username: string): Promise<boolean> {
    const r = await this.api('/friends/requests', { body: { target_username: username } });
    return r.status === 200;
  }

  async acceptFriend(requestId: string): Promise<boolean> {
    const r = await this.api(`/friends/requests/${encodeURIComponent(requestId)}/accept`, {
      body: {},
    });
    return r.status === 200;
  }

  // ── 공통 ──────────────────────────────────────────────────────────────────

  private inLane<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lane.then(work, work);
    this.lane = run.catch(() => undefined);
    return run;
  }

  private async api(
    path: string,
    opts: { method?: string; body?: unknown; auth?: boolean } = {},
  ): Promise<{ status: number; json: any }> {
    const token = opts.auth === false ? null : (this.state.link?.token ?? null);
    const res = await fetch(this.server + path, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': 'application/json',
        ...(token !== null && { authorization: `Bearer ${token}` }),
      },
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    // PC 토큰이 더 안 통한다 — 휴대폰에서 해제했거나 다른 휴대폰으로 로그인했다. PC 전용 주소의 401 만 믿는다:
    // 친구 API 처럼 서버 버전에 따라 PC 토큰을 아직 안 받는 주소도 401 을 주기 때문이다(그땐 PC 전용 주소로 다시 확인).
    if (res.status === 401 && token !== null && token === this.state.link?.token) {
      if (path.startsWith('/v2/normal/') || path.startsWith('/pc/')) {
        this.wipe('PC 연결이 해제됐어요. 다시 연결해 주세요');
      } else {
        void this.api('/v2/normal/devices/self/prekeys/inventory').catch(() => null);
      }
    }
    return { status: res.status, json };
  }

  private wipe(notice: string | null): void {
    this.closeSocket();
    this.cancelPairing();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.ttlTimer !== null) clearTimeout(this.ttlTimer);
    this.ttlTimer = null;
    this.opts.store.wipe();
    this.state = freshState();
    this.roomCache.clear();
    this.mediaCache.clear();
    this.recipeCache.clear();
    this.pokes.reset();
    this.lime.reset();
    this.nameAsked.clear();
    this.friendsLoaded = null;
    this.crypto = null;
    this.directory = null;
    this.notice = notice;
    this.changed();
  }

  /** 내 다른 기기에 보낼 것 하나(메시지가 아니다). */
  private queueOwn(item: Pick<OutItem, 'kind' | 'poke' | 'schedule' | 'ttlRead'>): void {
    this.state.outbox.push({ id: hex(randomBytes(16)), room: '', tries: 0, nextAt: 0, ...item });
    this.save();
    void this.flush();
  }

  private say(notice: string): void {
    this.notice = notice;
    this.changed();
  }

  private save(): void {
    this.opts.store.write('state', this.state);
  }

  private changed(): void {
    this.emit('changed');
  }
}
