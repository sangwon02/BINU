/**
 * PC 비누 · 기기 메시지 본문 (휴대폰 · PC 공용, RN 의존 없음).
 *
 * `device-crypto` 봉투 안에 싣는 JSON. 받는 쪽은 봉투를 연 뒤 이 본문의 `to` · `id` 를 보고
 * 어느 대화의 어느 말풍선인지 정한다 — 서버가 붙인 값은 쓰지 않는다.
 *
 * - `id`: 말풍선 하나의 id(16바이트 hex). 같은 메시지를 여러 기기에 보내도 같은 값 → 받는 쪽이 합친다.
 * - `to`: 1:1 상대. 남이 보낸 것이면 나(받는 계정), 내 다른 기기가 보낸 것(own)이면 그 대화 상대.
 * - `unsupported`: 미디어 · 모듈 보호 · 타이머처럼 PC 에 원문을 주지 않는 메시지의 자리.
 * - `forward`: 내 휴대폰이 받은 1:1 을 내 PC 로 전달(own 경로로만). 작성자는 `from`, 원문이 없으면 text=null.
 *   옛 앱 친구는 PC 로 직접 못 보내서 휴대폰이 앱을 열 때 넘겨준다. 같은 메시지가 직접도 왔으면 id 로 합친다.
 * - `send_command`: PC → 내 휴대폰. 옛 앱 상대에게는 PC 가 직접 못 보내서 휴대폰이 앱을 열 때 기존 1:1 로 대신
 *   보낸다. 성공은 평소처럼 휴대폰이 내 PC 들에 보내는 사본(`text`, own)으로 알고, 실패만 `send_failed` 로 온다.
 * - `history_request` / `history`: 연결한 PC 가 휴대폰의 이전 1:1 대화를 한 번 받아 간다. 휴대폰은 상대별 최근
 *   메시지를 묶음으로 보내고 마지막 묶음에 `done`. 받는 쪽은 id 로 합쳐서 같은 말풍선이 두 번 생기지 않는다.
 * - `group_text`: 일반 단톡(`g_`) 글 하나(2026-12-04). 방은 `group`, 작성자는 `from`, 원문을 못 주면 text=null.
 *   휴대폰이 보낸 글 → 멤버들의 PC(group) · 내 PC(own), 휴대폰이 받은 글 → 내 PC(own, 옛 앱 멤버 몫),
 *   PC 가 보낸 글 → 멤버 기기 전부(group) · 내 기기(own). 단톡 키(Sender Key)는 쓰지 않는다 — 기기끼리 봉투.
 *   옛 PC · 옛 휴대폰의 해석기는 모르는 종류라 null(ACK 만 하고 버린다).
 * - `ttl` 칸(2026-12-16): 사라지는 메시지. 원문 자리(text)는 비우고 여기에 초 · 원문을 싣는다 — 이 칸을 모르는 옛 PC 는
 *   지금처럼 자리만 보이고, 옛 휴대폰은 내 PC 의 것을 넘긴다(안 사라지는 글로 남기지 않는다). 상대 휴대폰에게는 쓰지
 *   않는다 — 휴대폰끼리 쓰는 타이머 껍질(`normal-ttl-body-codec`)을 옛 앱도 알아서 `text` 에 그대로 싣는다.
 * - `card` 칸(2026-12-21): 친구 · 연락처 · 비밀 대화 카드. `ttl` 처럼 text 는 비우고 여기에 원문을 싣는다 — 이 칸을
 *   모르는 옛 PC 는 태그 글자 대신 지금처럼 자리만 보인다. 사라지는 카드는 싣지 않는다(자리만).
 * - `poke_key`: 내 기기끼리(2026-12-16). 콕 채팅 열쇠 — 찌르거나 반응한 기기에만 생겨서 나눠 준다. 모르는 옛 기기는
 *   ACK 만 하고, 그 방의 글이 지금처럼 '열 수 없는 메시지' 로 보인다.
 * - `settings`: 휴대폰 → 내 PC(2026-12-11). '모듈 없으면 가리기' 를 켠 방(PC 에서 글쓰기를 막는다)과 내 모듈 번호
 *   (PC 가 모듈 신호를 찾는다). 늘 전체 값을 보내고, `ts` 가 더 나중인 것만 쓴다. `events`(2026-12-16) = 다가올 내 일정 —
 *   PC 의 '내 일정' · 겹침 확인. 옛 휴대폰은 이 칸이 없다(PC 가 가진 일정을 그대로 둔다).
 * - `schedule`: PC → 내 휴대폰(2026-12-16). PC 의 라임이 카드로 넣은 일정 — 휴대폰 캘린더 · 알림 · 위젯에도 들어간다.
 * - `ttl_read`: PC → 내 휴대폰(2026-12-16). 이 PC 에서 본(= 세기 시작한) 받은 사라지는 메시지 — 휴대폰도 센다. 읽음
 *   커서로는 알 수 없다: 옛 PC 는 자리만 보여 주고도 그 뒤 글을 읽으면 커서가 지나간다.
 */

/** 일반 단톡 id — `g_` + 64 hex. 비밀 단톡(`sg_`)은 PC 로 가지 않는다. */
export const isNormalGroupId = (v: unknown): v is string =>
  typeof v === 'string' && /^g_[0-9a-f]{64}$/.test(v);

/**
 * 사라지는 메시지 — 보낸 쪽은 보낸 때부터, 받은 쪽은 읽은 때부터 센다(`ttl-schedule`). text 가 빈 글이면 내 휴대폰이
 * 대신 보낸 뒤 벌써 지운 글이다 — 그 글을 가진 PC 만 '보냄' 으로 바꾸고 센다.
 */
export interface DeviceTtl {
  sec: number;
  text: string;
}

export interface DeviceTextBody {
  v: 1;
  type: 'text';
  id: string;
  to: string;
  ts: number;
  text: string;
}

export interface DeviceUnsupportedBody {
  v: 1;
  type: 'unsupported';
  id: string;
  to: string;
  ts: number;
  ttl?: DeviceTtl;
  card?: string;
}

export interface DeviceForwardBody {
  v: 1;
  type: 'forward';
  id: string;
  from: string;
  ts: number;
  text: string | null;
  ttl?: DeviceTtl;
  card?: string;
}

export interface DeviceSendCommandBody {
  v: 1;
  type: 'send_command';
  id: string;
  to: string;
  ts: number;
  text: string;
}

export interface DeviceGroupTextBody {
  v: 1;
  type: 'group_text';
  id: string;
  group: string;
  from: string;
  ts: number;
  text: string | null;
  ttl?: DeviceTtl;
  card?: string;
  /** 내 PC 가 쓴 글에만 — 기기 봉투를 못 받는 옛 앱 멤버. 내 휴대폰이 단톡 열쇠로 대신 보낸다. */
  relay?: string[];
}

/**
 * PC → 내 휴대폰. 서명 열쇠 · 방 열쇠가 휴대폰에만 있어서 단톡 만들기 · 초대 · 나가기는 휴대폰이 한다. `room` 은
 * 단톡 `g_…`, 나가기만 1:1 상대 아이디도 된다. 만들 때는 PC 가 방 열쇠(`key`)와 그걸로 정해지는 방 id 를 준다 —
 * 같은 요청이 다시 와도 방이 하나다.
 */
export interface DeviceRoomCommandBody {
  v: 1;
  type: 'room_command';
  id: string;
  ts: number;
  op: 'create' | 'invite' | 'leave';
  room: string;
  title?: string;
  key?: string;
  members?: { id: string; name: string }[];
}

/**
 * 콕 채팅 열쇠(내 기기끼리). `publicKey` 가 있으면 of = 내가 찌른 사람 · key = 그때 만든 비밀키, 없으면 of = 콕 채팅 방
 * id(`pk_…`) · key = 방 열쇠. 모두 base64 32바이트.
 */
export interface DevicePokeKeyBody {
  v: 1;
  type: 'poke_key';
  id: string;
  ts: number;
  of: string;
  key: string;
  publicKey?: string;
}

/** 휴대폰 → PC. 위 부탁의 결과 — failed = 초대하지 못한 사람. */
export interface DeviceRoomResultBody {
  v: 1;
  type: 'room_result';
  id: string;
  ts: number;
  room: string;
  ok: boolean;
  failed?: string[];
}

/** 일정 한 건. 같은 방(`room` · 개인 일정은 없다) · 같은 시작 시각이면 같은 일정이다. */
export interface DeviceEvent {
  title: string;
  startAt: number;
  endAt: number;
  place?: string;
  room?: string;
}

/**
 * `event` 만 = 넣기, `was` 와 `event` = 그 시작 시각의 일정을 고치기, `was` 만 = 지우기. `title` = `was` 일정의 제목 —
 * 같은 시각에 일정이 둘일 때 고른다.
 */
export interface DeviceScheduleBody {
  v: 1;
  type: 'schedule';
  id: string;
  ts: number;
  room?: string;
  was?: number;
  title?: string;
  event?: DeviceEvent;
}

/** `room` = 1:1 상대 · 단톡 `g_…`, `ids` = 이 PC 에서 본 글들. */
export interface DeviceTtlReadBody {
  v: 1;
  type: 'ttl_read';
  id: string;
  ts: number;
  room: string;
  ids: string[];
}

/** 휴대폰 → 내 PC. `rooms` 는 방에서 따로 정한 값, 없으면 `all`. `module` = 광고에 실리는 번호(hex 8자). */
export interface DeviceSettingsBody {
  v: 1;
  type: 'settings';
  id: string;
  ts: number;
  hide: { all: boolean; rooms: Record<string, boolean> };
  module: string | null;
  events?: DeviceEvent[];
}

export interface DeviceSendFailedBody {
  v: 1;
  type: 'send_failed';
  id: string;
  to: string;
  ts: number;
}

export interface DeviceHistoryRequestBody {
  v: 1;
  type: 'history_request';
  id: string;
  ts: number;
}

/** 이전 대화 한 줄 — text=null 은 휴대폰에서만 볼 수 있는 메시지. */
export interface DeviceHistoryRow {
  id: string;
  from: string;
  ts: number;
  text: string | null;
  card?: string;
  /** 달린 반응(아이디 소문자 → 종류 · `reactions.ts`). 없으면 싣지 않는다. */
  reactions?: Record<string, string>;
}

/**
 * 서버가 기기 메시지함에 넣어 주는 반응 · 모두에게 삭제(route = "signal"). 봉투가 아니라 JSON 이고, 한 사람은
 * 프레임의 보낸 사람이다. `group` 이 없으면 1:1 이고 `to` 가 그 신호의 상대다.
 */
export interface DeviceSignal {
  type: 'reaction' | 'delete';
  id: string;
  to?: string;
  group?: string;
  emoji?: string | null;
}

export interface DeviceHistoryBody {
  v: 1;
  type: 'history';
  id: string;
  ts: number;
  /** 이 묶음의 1:1 상대. 대화가 하나도 없으면 null(빈 마지막 묶음). */
  peer: string | null;
  /** 단톡 묶음이면 그 방(이때 peer 는 null — 옛 PC 는 그냥 넘긴다). */
  group?: string;
  rows: DeviceHistoryRow[];
  done: boolean;
  /** 상대가 이 대화를 읽은 곳(메시지 시각) — PC 가 가져온 내 메시지의 "1" 을 맞춘다. 없으면 모름. */
  peer_read_ts?: number;
  /** 단톡 멤버마다 읽은 곳(아이디 소문자 → 메시지 시각) — 안 읽은 사람 수를 휴대폰과 맞춘다. */
  group_reads?: Record<string, number>;
}

export type DeviceBody =
  | DeviceTextBody
  | DeviceUnsupportedBody
  | DeviceForwardBody
  | DeviceSendCommandBody
  | DeviceSendFailedBody
  | DeviceHistoryRequestBody
  | DeviceHistoryBody
  | DeviceGroupTextBody
  | DeviceRoomCommandBody
  | DeviceRoomResultBody
  | DeviceSettingsBody
  | DevicePokeKeyBody
  | DeviceScheduleBody
  | DeviceTtlReadBody;

const ID_RE = /^[0-9a-f]{32}$/;

const isUser = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isUsers = (v: unknown): v is string[] => Array.isArray(v) && v.every(isUser);

function historyRowOf(r: unknown): DeviceHistoryRow | null {
  if (typeof r !== 'object' || r === null) return null;
  const x = r as Record<string, unknown>;
  if (typeof x.id !== 'string' || !ID_RE.test(x.id) || !isUser(x.from)) return null;
  if (typeof x.ts !== 'number' || !Number.isFinite(x.ts)) return null;
  if (x.text !== null && typeof x.text !== 'string') return null;
  const reactions = mapOf(x.reactions, (v): v is string => typeof v === 'string');
  const base = { id: x.id, from: x.from, ts: x.ts, text: x.text, ...cardOf(x.card) };
  return { ...base, ...(reactions && { reactions }) };
}

const cardOf = (v: unknown): { card?: string } => (isUser(v) ? { card: v } : {});

/** 본문의 `ttl` 칸 — 모양이 이상하면 없는 것으로(자리만 보인다). */
function ttlOf(v: unknown): { ttl?: DeviceTtl } {
  const { sec, text } = (v ?? {}) as Partial<DeviceTtl>;
  const ok = Number.isSafeInteger(sec) && sec! > 0 && sec! <= 86_400 && typeof text === 'string';
  return ok ? { ttl: { sec: sec!, text } } : {};
}

const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

function eventOf(v: unknown): DeviceEvent | null {
  const { title, startAt, endAt, place, room } = (v ?? {}) as Partial<DeviceEvent>;
  if (!isUser(title) || !isTime(startAt) || !isTime(endAt) || endAt < startAt) return null;
  return {
    title,
    startAt,
    endAt,
    ...(isUser(place) && { place }),
    ...(isUser(room) && { room }),
  };
}

/** `{아이디: 값}` 에서 쓸 수 있는 값만 — 하나도 없으면 undefined. */
function mapOf<T>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const out = Object.entries(v).filter((e): e is [string, T] => ok(e[1]));
  return out.length > 0 ? Object.fromEntries(out) : undefined;
}

/** 서버가 넣어 준 반응 · 삭제 — 모르는 모양이면 null. */
export function decodeDeviceSignal(bytes: Uint8Array): DeviceSignal | null {
  try {
    const d = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (d.type !== 'reaction' && d.type !== 'delete') return null;
    if (typeof d.id !== 'string' || !ID_RE.test(d.id)) return null;
    if (d.group !== undefined ? !isNormalGroupId(d.group) : !isUser(d.to)) return null;
    const where = d.group !== undefined ? { group: d.group as string } : { to: d.to as string };
    if (d.type === 'delete') return { type: 'delete', id: d.id, ...where };
    if (d.emoji !== null && typeof d.emoji !== 'string') return null;
    return { type: 'reaction', id: d.id, ...where, emoji: d.emoji };
  } catch {
    return null;
  }
}

export function encodeDeviceBody(body: DeviceBody): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(body));
}

function roomCommandOf(
  d: Record<string, unknown>,
  id: string,
  ts: number,
): DeviceRoomCommandBody | null {
  const { op, room, title, key } = d;
  if (!isUser(room)) return null;
  const base = { v: 1 as const, type: 'room_command' as const, id, ts, room };
  // 비밀방은 휴대폰 전용이다.
  if (op === 'leave')
    return /^(?:s[gd]_[0-9a-f]{64}|sg_e_[0-9a-f]{64}|se_[0-9a-f]{32})$/.test(room)
      ? null
      : { ...base, op };
  if ((op !== 'create' && op !== 'invite') || !isNormalGroupId(room)) return null;
  if (!Array.isArray(d.members) || d.members.length === 0) return null;
  const members = d.members.filter(
    (m): m is { id: string; name: string } => isUser(m?.id) && typeof m?.name === 'string',
  );
  if (members.length !== d.members.length) return null;
  if (op === 'invite') return { ...base, op, members };
  if (!isUser(title) || !isUser(key)) return null;
  return { ...base, op, title, key, members };
}

/** 모르는 종류 · 깨진 본문은 null — 받는 쪽은 ACK 만 하고 넘긴다(새 종류가 큐를 막지 않게). */
export function decodeDeviceBody(bytes: Uint8Array): DeviceBody | null {
  let d: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== 'object' || parsed === null) return null;
    d = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (d.v !== 1 || typeof d.id !== 'string' || !ID_RE.test(d.id)) return null;
  if (typeof d.ts !== 'number' || !Number.isFinite(d.ts)) return null;
  if (d.type === 'forward') {
    if (!isUser(d.from)) return null;
    if (d.text !== null && typeof d.text !== 'string') return null;
    const base = { v: 1 as const, id: d.id, from: d.from, ts: d.ts, text: d.text };
    return { ...base, type: 'forward', ...ttlOf(d.ttl), ...cardOf(d.card) };
  }
  if (d.type === 'history_request') return { v: 1, type: 'history_request', id: d.id, ts: d.ts };
  if (d.type === 'group_text') {
    if (!isNormalGroupId(d.group) || !isUser(d.from)) return null;
    if (d.text !== null && typeof d.text !== 'string') return null;
    return {
      v: 1,
      type: 'group_text',
      id: d.id,
      group: d.group,
      from: d.from,
      ts: d.ts,
      text: d.text,
      ...ttlOf(d.ttl),
      ...cardOf(d.card),
      ...(isUsers(d.relay) && d.relay.length > 0 && { relay: d.relay }),
    };
  }
  if (d.type === 'room_command') return roomCommandOf(d, d.id, d.ts);
  if (d.type === 'poke_key') {
    const isKey = (k: unknown): k is string =>
      typeof k === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(k);
    if (!isUser(d.of) || !isKey(d.key)) return null;
    if (d.publicKey !== undefined && !isKey(d.publicKey)) return null;
    const pub = d.publicKey === undefined ? {} : { publicKey: d.publicKey };
    return { v: 1, type: 'poke_key', id: d.id, ts: d.ts, of: d.of, key: d.key, ...pub };
  }
  if (d.type === 'room_result') {
    if (!isUser(d.room) || typeof d.ok !== 'boolean') return null;
    const failed = isUsers(d.failed) && d.failed.length > 0 ? { failed: d.failed } : {};
    return { v: 1, type: 'room_result', id: d.id, ts: d.ts, room: d.room, ok: d.ok, ...failed };
  }
  if (d.type === 'settings') {
    const hide = d.hide as { all?: unknown; rooms?: unknown } | null | undefined;
    if (typeof hide?.all !== 'boolean') return null;
    const rooms = mapOf(hide.rooms, (v): v is boolean => typeof v === 'boolean') ?? {};
    const module = typeof d.module === 'string' && /^[0-9a-f]{8}$/.test(d.module) ? d.module : null;
    const events = Array.isArray(d.events)
      ? { events: d.events.map(eventOf).filter((e) => e !== null) }
      : {};
    const base = { v: 1 as const, type: 'settings' as const, id: d.id, ts: d.ts };
    return { ...base, hide: { all: hide.all, rooms }, module, ...events };
  }
  if (d.type === 'schedule') {
    const event = d.event === undefined ? undefined : eventOf(d.event);
    if (event === null || (d.was !== undefined && !isTime(d.was))) return null;
    if (event === undefined && d.was === undefined) return null;
    return {
      v: 1,
      type: 'schedule',
      id: d.id,
      ts: d.ts,
      ...(isUser(d.room) && { room: d.room }),
      ...(d.was !== undefined && { was: d.was as number }),
      ...(isUser(d.title) && { title: d.title }),
      ...(event && { event }),
    };
  }
  if (d.type === 'ttl_read') {
    if (!isUser(d.room) || !isUsers(d.ids)) return null;
    return { v: 1, type: 'ttl_read', id: d.id, ts: d.ts, room: d.room, ids: d.ids };
  }
  if (d.type === 'history') {
    if (d.peer !== null && !isUser(d.peer)) return null;
    if (d.group !== undefined && (d.peer !== null || !isNormalGroupId(d.group))) return null;
    if (!Array.isArray(d.rows) || typeof d.done !== 'boolean') return null;
    const rows = d.rows.map(historyRowOf);
    if (rows.some((r) => r === null)) return null;
    const groupReads = mapOf(
      d.group_reads,
      (v): v is number => Number.isSafeInteger(v) && (v as number) > 0,
    );
    return {
      v: 1,
      type: 'history',
      id: d.id,
      ts: d.ts,
      peer: d.peer,
      ...(d.group !== undefined && { group: d.group as string }),
      rows: rows as DeviceHistoryRow[],
      done: d.done,
      ...(Number.isSafeInteger(d.peer_read_ts) &&
        (d.peer_read_ts as number) > 0 && { peer_read_ts: d.peer_read_ts as number }),
      ...(groupReads && { group_reads: groupReads }),
    };
  }
  if (!isUser(d.to)) return null;
  const base = { v: 1 as const, id: d.id, to: d.to, ts: d.ts };
  if (d.type === 'text' && typeof d.text === 'string')
    return { ...base, type: 'text', text: d.text };
  if (d.type === 'send_command' && typeof d.text === 'string')
    return { ...base, type: 'send_command', text: d.text };
  if (d.type === 'unsupported') {
    return { ...base, type: 'unsupported', ...ttlOf(d.ttl), ...cardOf(d.card) };
  }
  if (d.type === 'send_failed') return { ...base, type: 'send_failed' };
  return null;
}
