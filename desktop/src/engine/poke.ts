/**
 * 콕 찌르기 — 휴대폰 `features/poke/poke-actions.ts` 와 같은 서버 규칙 · 같은 봉인. 방의 글은 메모리에만 둔다.
 *
 * 열쇠는 찌르거나 반응한 기기가 만든다. 만든 쪽이 내 다른 기기에 나눠 줘야(`poke_key`) 휴대폰 · PC 어디서든 같은 방의
 * 글이 열린다. 열쇠가 늦게 와도 되게 글은 봉인된 채로 들고 있다가 화면에 줄 때 연다.
 */

import {
  incomingPokeSchema,
  pokeListSchema,
  pokeMessageSchema,
  pokeRoomClosedEventSchema,
  pokeRoomMessageEventSchema,
  pokeRoomSchema,
  pokeSendResponseSchema,
  type IncomingPokeWire,
  type PokeMessageWire,
  type PokeRoomWire,
} from '@/api/schemas/poke';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { DevicePokeKeyBody } from '@/features/linked-devices/device-message-protocol';
import {
  derivePokeRoomKey,
  generatePokeKeyPair,
  openPokeText,
  sealPokeText,
} from '@/features/poke/poke-crypto';

/** 상대가 반응할 때까지 들고 있는 시간 — 서버가 콕을 지우는 때와 같다. */
const OUT_TTL_MS = 24 * 60 * 60_000;
const KEEP = 60;

/** 상태 파일(암호화)에 남는 것 — out: 내가 찌른 사람 → 키쌍, room: 방 id → 방 열쇠. */
export interface PokeKeys {
  out: Record<string, { publicKey: string; privateKey: string; at: number }>;
  room: Record<string, string>;
}

export interface PcPokeRoom {
  id: string;
  peer: string;
  name: string;
  /** 내가 반응해서 열린 방인가(아니면 상대가 내 콕에 반응했다). */
  openedByMe: boolean;
  /** kind='poke' 는 글 없는 콕. text 가 null 인 글은 이 PC 에 열쇠가 없다. */
  messages: { id: string; mine: boolean; kind: 'text' | 'poke'; text: string | null; at: number }[];
}

export interface PcPokes {
  incoming: { id: string; from: string; name: string }[];
  /** 내가 찔렀고 아직 반응이 없는 사람. */
  sent: string[];
  rooms: PcPokeRoom[];
}

interface Deps {
  me: () => string | null;
  now: () => number;
  nameOf: (user: string) => string;
  api: (path: string, opts?: { body?: unknown }) => Promise<{ status: number; json: any }>;
  keys: () => PokeKeys;
  save: () => void;
  changed: () => void;
  /** 내 다른 기기에 열쇠를 나눠 준다. */
  share: (key: Pick<DevicePokeKeyBody, 'of' | 'key' | 'publicKey'>) => void;
  alert: (from: string, body: string, pokeRoom: string | null) => void;
}

export class Pokes {
  /** 서버가 PC 의 콕을 받는가 — 옛 서버면 화면이 콕을 숨긴다. */
  private available = false;
  private incoming: IncomingPokeWire[] = [];
  private sent = new Set<string>();
  private rooms = new Map<string, PokeRoomWire>();
  /** 바뀔 때마다 오른다 — 서버에서 받는 사이 바뀌었는지(`refresh`). */
  private version = 0;

  constructor(private readonly d: Deps) {}

  private changed(): void {
    this.version += 1;
    this.d.changed();
  }

  reset(): void {
    this.available = false;
    this.incoming = [];
    this.sent.clear();
    this.rooms.clear();
  }

  view(): PcPokes | null {
    const me = this.d.me();
    if (!this.available || me === null) return null;
    return {
      incoming: this.incoming.map((p) => ({
        id: p.poke_id,
        from: p.from_user_id,
        name: this.d.nameOf(p.from_user_id),
      })),
      sent: [...this.sent],
      rooms: [...this.rooms.values()].map((r) => {
        const key = this.roomKey(r);
        return {
          id: r.room_id,
          peer: r.peer_user_id,
          name: this.d.nameOf(r.peer_user_id),
          openedByMe: r.opened_by === me,
          messages: (r.messages ?? []).map((m) => ({
            id: m.id,
            mine: m.from_user_id === me,
            kind: m.kind,
            text:
              m.kind === 'text' && m.ciphertext && m.nonce && key !== null
                ? openPokeText(m.ciphertext, m.nonce, key)
                : null,
            at: Date.parse(m.at) || 0,
          })),
        };
      }),
    };
  }

  /** 받은 콕 · 보낸 콕 · 열린 방을 다시 맞춘다(소켓에 붙을 때). */
  async refresh(tries = 3): Promise<void> {
    const version = this.version;
    const r = await this.d.api('/pokes');
    const list = pokeListSchema.safeParse(r.json);
    this.available = r.status === 200 && list.success;
    if (!list.success || r.status !== 200) return this.changed();
    const rooms = await Promise.all(
      list.data.rooms.map(async (w) => {
        const full = await this.d.api(`/pokes/rooms/${w.room_id}`).catch(() => null);
        const parsed = pokeRoomSchema.safeParse(full?.status === 200 ? full.json : null);
        return parsed.success ? parsed.data : w;
      }),
    );
    // 받는 사이 방이 열리거나 닫혔다 — 옛 목록으로 덮으면 그 방과 열쇠를 잃는다.
    if (version !== this.version && tries > 0) return this.refresh(tries - 1);
    this.incoming = list.data.incoming;
    this.sent = new Set(list.data.outgoing.map((p) => p.to_user_id));
    this.rooms = new Map(rooms.map((w) => [w.room_id, w]));
    const keys = this.d.keys();
    // 방 열쇠부터 만들어 둔다 — 아래에서 오래된 콕 열쇠를 지우면 그 콕에 열린 방을 다시는 못 연다.
    for (const w of this.rooms.values()) this.roomKey(w);
    for (const id of Object.keys(keys.room)) if (!this.rooms.has(id)) delete keys.room[id];
    for (const [who, k] of Object.entries(keys.out)) {
      if (this.d.now() - k.at > OUT_TTL_MS) delete keys.out[who];
    }
    this.d.save();
    this.changed();
  }

  /** 소켓이 알려 준 콕 소식. */
  onFrame(type: string, payload: unknown): void {
    const me = this.d.me();
    if (me === null) return;
    if (type === 'poke.received') {
      const p = incomingPokeSchema.safeParse(payload);
      if (!p.success) return;
      const from = p.data.from_user_id;
      this.incoming = [...this.incoming.filter((x) => x.from_user_id !== from), p.data];
      this.d.alert(from, `${this.d.nameOf(from)}님이 콕 찔렀어요`, null);
    } else if (type === 'poke.room.opened') {
      const w = pokeRoomSchema.safeParse(payload);
      if (!w.success) return;
      this.open(w.data);
      const peer = w.data.peer_user_id;
      if (w.data.opened_by !== me)
        this.d.alert(
          peer,
          `${this.d.nameOf(peer)}님이 콕에 반응했어요 · 콕 채팅이 열렸어요`,
          w.data.room_id,
        );
    } else if (type === 'poke.room.message') {
      const m = pokeRoomMessageEventSchema.safeParse(payload);
      if (!m.success || !this.add(m.data.room_id, m.data.message)) return;
      // 서버 알림처럼 글 내용은 싣지 않는다 — 나가면 사라지는 방이다.
      if (m.data.message.from_user_id !== me)
        this.d.alert(m.data.message.from_user_id, '콕 채팅에 새 메시지', m.data.room_id);
    } else if (type === 'poke.room.closed') {
      const c = pokeRoomClosedEventSchema.safeParse(payload);
      if (!c.success) return;
      this.close(c.data.room_id);
    } else return;
    this.changed();
  }

  /** 친구를 찌른다. 이미 열린 방이 있으면 그 방 id, 찔렀으면 'sent', 못 했으면 null. */
  async poke(user: string): Promise<string | null> {
    const keys = this.d.keys();
    const old = keys.out[user];
    // 서버는 1분 안에 다시 찌르면 처음 콕을 돌려준다 — 같은 열쇠여야 맞는다(휴대폰과 같다).
    const pair =
      old !== undefined && this.d.now() - old.at <= OUT_TTL_MS ? old : generatePokeKeyPair();
    const { publicKey, privateKey } = pair;
    keys.out[user] = { publicKey, privateKey, at: this.d.now() };
    this.d.save();
    const r = await this.d.api('/pokes', { body: { to_user_id: user, public_key: publicKey } });
    const res = pokeSendResponseSchema.safeParse(r.json);
    if (r.status !== 200 || !res.success) return null;
    if (res.data.status === 'room_open') {
      if (!this.rooms.has(res.data.room_id)) await this.refresh();
      return res.data.room_id;
    }
    this.d.share({ of: user, key: privateKey, publicKey });
    this.sent.add(user);
    this.changed();
    return 'sent';
  }

  /** 받은 콕에 반응 — text 가 null 이면 되찌르기. 열린 방 id, 못 했으면 null. */
  async react(pokeId: string, text: string | null): Promise<string | null> {
    const p = this.incoming.find((x) => x.poke_id === pokeId);
    if (p === undefined) return null;
    const pair = generatePokeKeyPair();
    const key = derivePokeRoomKey({
      myPrivateKey: pair.privateKey,
      peerPublicKey: p.public_key,
      pokerPublicKey: p.public_key,
      reactorPublicKey: pair.publicKey,
    });
    const r = await this.d.api(`/pokes/${pokeId}/react`, {
      body: { public_key: pair.publicKey, ...sealed(text, key) },
    });
    const w = pokeRoomSchema.safeParse(r.json);
    if (r.status !== 200 || !w.success) {
      if (r.status === 404 || r.status === 409) await this.refresh(); // 그사이 사라졌다 · 다른 기기가 열었다
      return null;
    }
    this.d.keys().room[w.data.room_id] = toBase64(key);
    this.open(w.data);
    this.d.share({ of: w.data.room_id, key: toBase64(key) });
    this.changed();
    return w.data.room_id;
  }

  /** 나중에 할게 — 내 목록에서만 내린다. 찌른 사람에게는 알리지 않는다. */
  async dismiss(pokeId: string): Promise<void> {
    this.incoming = this.incoming.filter((x) => x.poke_id !== pokeId);
    this.changed();
    await this.d.api(`/pokes/${pokeId}/dismiss`, { body: {} });
  }

  /** 방에 한 통 — text 가 null 이면 다시 콕. */
  async send(roomId: string, text: string | null): Promise<boolean> {
    const w = this.rooms.get(roomId);
    const key = w === undefined ? null : this.roomKey(w);
    if (w === undefined || (text !== null && key === null)) return false;
    const r = await this.d.api(`/pokes/rooms/${roomId}/messages`, { body: sealed(text, key) });
    const m = pokeMessageSchema.safeParse(r.json);
    if (r.status === 404) this.close(roomId);
    if (r.status === 200 && m.success) this.add(roomId, m.data);
    this.changed();
    return r.status === 200;
  }

  /** 나가기 — 방과 글이 두 사람 모두에게서 사라진다. */
  async leave(roomId: string): Promise<boolean> {
    const r = await this.d.api(`/pokes/rooms/${roomId}/leave`, { body: {} });
    if (r.status !== 200 && r.status !== 404) return false;
    this.close(roomId);
    this.changed();
    return true;
  }

  /** 내 다른 기기가 나눠 준 열쇠. */
  learn(b: DevicePokeKeyBody): void {
    const keys = this.d.keys();
    if (b.publicKey === undefined) keys.room[b.of] = b.key;
    else keys.out[b.of] = { publicKey: b.publicKey, privateKey: b.key, at: b.ts };
    this.d.save();
    this.changed();
  }

  private open(w: PokeRoomWire): void {
    this.rooms.set(w.room_id, w);
    this.incoming = this.incoming.filter((x) => x.from_user_id !== w.peer_user_id);
    this.sent.delete(w.peer_user_id);
  }

  /** 새 글이면 true(내가 보낸 글은 응답과 소켓으로 두 번 온다). */
  private add(roomId: string, m: PokeMessageWire): boolean {
    const w = this.rooms.get(roomId);
    if (w === undefined || w.messages?.some((x) => x.id === m.id)) return false;
    w.messages = [...(w.messages ?? []), m].slice(-KEEP);
    return true;
  }

  private close(roomId: string): void {
    this.rooms.delete(roomId);
    delete this.d.keys().room[roomId];
    this.d.save();
  }

  /** 저장해 둔 방 열쇠, 없으면 내가 찌를 때 만든 키쌍으로 만든다. 둘 다 없으면 null. */
  private roomKey(w: PokeRoomWire): Uint8Array | null {
    const keys = this.d.keys();
    const saved = keys.room[w.room_id];
    if (saved !== undefined) return fromBase64(saved);
    const out = keys.out[w.peer_user_id];
    if (w.opened_by === this.d.me() || out?.publicKey !== w.my_public_key) return null;
    const key = derivePokeRoomKey({
      myPrivateKey: out.privateKey,
      peerPublicKey: w.peer_public_key,
      pokerPublicKey: w.my_public_key,
      reactorPublicKey: w.peer_public_key,
    });
    keys.room[w.room_id] = toBase64(key);
    delete keys.out[w.peer_user_id];
    this.d.save();
    return key;
  }
}

function sealed(text: string | null, key: Uint8Array | null) {
  if (text === null || key === null) return { kind: 'poke' as const };
  const s = sealPokeText(text, key);
  return { kind: 'text' as const, ciphertext: s.ciphertextBody, nonce: s.bodyNonce };
}
