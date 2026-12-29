import { create } from 'zustand';

/**
 * 콕 찌르기 상태 (2026-11-11). 서버(`/pokes`)가 원본이고 여기는 화면이 읽는 사본이다 —
 * 방 글은 이 기기에서 연 평문이라 TanStack Query 캐시가 아니라 여기에만 둔다(디스크에 쓰지 않는다).
 */

export interface IncomingPoke {
  pokeId: string;
  fromUserId: string;
  publicKey: string;
  at: string;
}

export interface PokeChatMessage {
  id: string;
  fromUserId: string;
  kind: 'text' | 'poke';
  /** 연 글. 열 수 없으면 null(키를 잃음). `kind='poke'` 는 늘 null. */
  text: string | null;
  at: string;
}

export interface PokeRoomState {
  roomId: string;
  peerUserId: string;
  openedBy: string;
  createdAt: string;
  messages: PokeChatMessage[];
  /** 무대 연출 — 콕이 들어올 때마다 바뀐다(찌른 사람 · 시작 시각 ms). */
  lastPoke: StageCue | null;
  /** 마지막 글을 쓴 사람 — 그 캐릭터 입이 잠깐 움직인다. */
  lastSpeak: StageCue | null;
}

export interface StageCue {
  by: string;
  token: number;
  /** `Date.now()` — 무대가 이 시각부터 연출을 잰다. */
  startedAt: number;
}

export type PokeBannerInput =
  | { kind: 'poke'; pokeId: string; fromUserId: string }
  | { kind: 'opened'; roomId: string; fromUserId: string };
export type PokeBanner = PokeBannerInput & { token: number };

interface PokeStore {
  incoming: IncomingPoke[];
  /** 내가 찌른 사람(username) → 찌른 시각. 친구 줄의 "찔렀어요" 표시. */
  outgoing: Record<string, string>;
  rooms: Record<string, PokeRoomState>;
  /** 반응 시트에 띄운 받은 콕. */
  sheetPokeId: string | null;
  banner: PokeBanner | null;

  setSnapshot(input: {
    incoming: IncomingPoke[];
    outgoing: Record<string, string>;
    rooms: PokeRoomState[];
  }): void;
  addIncoming(poke: IncomingPoke): void;
  removeIncoming(pokeId: string): void;
  markOutgoing(peerId: string, at: string): void;
  upsertRoom(room: PokeRoomState): void;
  appendMessage(roomId: string, message: PokeChatMessage): void;
  removeRoom(roomId: string): void;
  openSheet(pokeId: string): void;
  closeSheet(): void;
  showBanner(banner: PokeBannerInput): void;
  dismissBanner(): void;
  reset(): void;
}

let token = 0;
const nextToken = () => ++token;

const initial = {
  incoming: [] as IncomingPoke[],
  outgoing: {} as Record<string, string>,
  rooms: {} as Record<string, PokeRoomState>,
  sheetPokeId: null as string | null,
  banner: null as PokeBanner | null,
};

/** 쪽마다 머리 위에 보이는 글은 3개다. 따라잡기용으로 조금 더 기억한다. */
const ROOM_MESSAGE_KEEP = 60;

export const usePokeStore = create<PokeStore>((set) => ({
  ...initial,

  setSnapshot: ({ incoming, outgoing, rooms }) =>
    set((state) => {
      const next: Record<string, PokeRoomState> = {};
      for (const room of rooms) {
        const before = state.rooms[room.roomId];
        // 이미 보고 있던 방이면 연출 토큰을 잇는다 — 새로 받은 목록에 같은 글이 있어도 다시 튀지 않게.
        next[room.roomId] = before
          ? { ...room, lastPoke: before.lastPoke, lastSpeak: before.lastSpeak }
          : room;
      }
      return {
        incoming,
        outgoing,
        rooms: next,
        sheetPokeId:
          state.sheetPokeId && incoming.some((p) => p.pokeId === state.sheetPokeId)
            ? state.sheetPokeId
            : null,
      };
    }),

  addIncoming: (poke) =>
    set((state) => ({
      incoming: [...state.incoming.filter((p) => p.fromUserId !== poke.fromUserId), poke],
    })),

  removeIncoming: (pokeId) =>
    set((state) => ({
      incoming: state.incoming.filter((p) => p.pokeId !== pokeId),
      sheetPokeId: state.sheetPokeId === pokeId ? null : state.sheetPokeId,
      banner: state.banner?.kind === 'poke' && state.banner.pokeId === pokeId ? null : state.banner,
    })),

  markOutgoing: (peerId, at) => set((state) => ({ outgoing: { ...state.outgoing, [peerId]: at } })),

  upsertRoom: (room) =>
    set((state) => {
      const outgoing = { ...state.outgoing };
      delete outgoing[room.peerUserId];
      return {
        rooms: { ...state.rooms, [room.roomId]: room },
        outgoing,
        incoming: state.incoming.filter((p) => p.fromUserId !== room.peerUserId),
      };
    }),

  appendMessage: (roomId, message) =>
    set((state) => {
      const room = state.rooms[roomId];
      if (!room || room.messages.some((m) => m.id === message.id)) return state;
      const cue = newStageCue(message.fromUserId);
      return {
        rooms: {
          ...state.rooms,
          [roomId]: {
            ...room,
            messages: [...room.messages, message].slice(-ROOM_MESSAGE_KEEP),
            lastPoke: message.kind === 'poke' ? cue : room.lastPoke,
            lastSpeak: message.kind === 'text' ? cue : room.lastSpeak,
          },
        },
      };
    }),

  removeRoom: (roomId) =>
    set((state) => {
      if (!(roomId in state.rooms)) return state;
      const rooms = { ...state.rooms };
      delete rooms[roomId];
      return {
        rooms,
        banner:
          state.banner?.kind === 'opened' && state.banner.roomId === roomId ? null : state.banner,
      };
    }),

  openSheet: (pokeId) =>
    set((state) => ({
      sheetPokeId: pokeId,
      banner: state.banner?.kind === 'poke' && state.banner.pokeId === pokeId ? null : state.banner,
    })),
  closeSheet: () => set({ sheetPokeId: null }),

  showBanner: (banner) => set({ banner: { ...banner, token: nextToken() } }),
  dismissBanner: () => set({ banner: null }),

  reset: () => set({ ...initial }),
}));

/** 연출 신호 — 방을 처음 열 때 첫 콕(되찌르기)도 한 번 보여 주려고 밖에서도 쓴다. */
export function newStageCue(by: string): StageCue {
  return { by, token: nextToken(), startedAt: Date.now() };
}

/** 이 사람과 열린 방(있으면). 한 사람과는 방이 하나뿐이다(서버 규칙). */
export function roomWithPeer(
  rooms: Record<string, PokeRoomState>,
  peerId: string,
): PokeRoomState | null {
  for (const room of Object.values(rooms)) if (room.peerUserId === peerId) return room;
  return null;
}
