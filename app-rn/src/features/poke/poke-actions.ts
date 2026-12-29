import { apiClient, ApiRequestError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  pokeListSchema,
  pokeMessageSchema,
  pokeRoomSchema,
  pokeSendResponseSchema,
  type IncomingPokeWire,
  type PokeMessageWire,
  type PokeRoomWire,
  type PokeSendResponse,
} from '@/api/schemas/poke';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { DevicePokeKeyBody } from '@/features/linked-devices/device-message-protocol';
import { syncPokeKey, type PokeKey } from '@/features/linked-devices/phone-device-service';
import { useAuthStore } from '@/store/auth-store';

import { derivePokeRoomKey, generatePokeKeyPair, openPokeText, sealPokeText } from './poke-crypto';
import {
  forgetRoomKey,
  getOutgoingKey,
  getRoomKey,
  pruneRoomKeys,
  saveOutgoingKey,
  saveRoomKey,
} from './poke-key-vault';
import {
  newStageCue,
  usePokeStore,
  type IncomingPoke,
  type PokeChatMessage,
  type PokeRoomState,
} from './poke-store';

/**
 * 콕 찌르기 동작 (2026-11-11) — 서버 호출 · 봉인/열기 · 스토어 반영을 한곳에 둔다.
 * 화면과 실시간 동기화(`use-poke-sync.ts`)가 같은 함수를 쓴다.
 */

/** 반응 시트의 고른 문구. 되찌르기는 `poke`. */
export type PokeReaction = 'poke' | 'what' | 'why';

export const POKE_TEXT_MAX = 500;

const SEND_TIMEOUT_MS = 15_000;

function myUsername(): string {
  return useAuthStore.getState().username;
}

export function toIncomingPoke(wire: IncomingPokeWire): IncomingPoke {
  return {
    pokeId: wire.poke_id,
    fromUserId: wire.from_user_id,
    publicKey: wire.public_key,
    at: wire.at,
  };
}

function openMessage(wire: PokeMessageWire, roomKey: Uint8Array | null): PokeChatMessage {
  const text =
    wire.kind === 'text' && wire.ciphertext && wire.nonce && roomKey
      ? openPokeText(wire.ciphertext, wire.nonce, roomKey)
      : null;
  return { id: wire.id, fromUserId: wire.from_user_id, kind: wire.kind, text, at: wire.at };
}

/**
 * 방 열쇠를 찾는다 — 저장해 둔 게 있으면 그것, 없으면 내가 찌를 때 만든 키로 지금 만든다.
 * 둘 다 없으면 null(다른 기기에서 찔렀거나 키를 잃음 — 글은 "열 수 없음" 으로 보인다).
 */
async function roomKeyFor(wire: PokeRoomWire): Promise<Uint8Array | null> {
  const saved = await getRoomKey(wire.room_id);
  if (saved) return fromBase64(saved);
  const me = myUsername();
  if (wire.opened_by === me) return null; // 반응한 쪽은 반응하면서 저장한다.
  const out = await getOutgoingKey(wire.peer_user_id);
  if (!out || out.publicKey !== wire.my_public_key) return null;
  const key = derivePokeRoomKey({
    myPrivateKey: out.privateKey,
    peerPublicKey: wire.peer_public_key,
    pokerPublicKey: wire.my_public_key,
    reactorPublicKey: wire.peer_public_key,
  });
  await saveRoomKey(wire.room_id, toBase64(key), wire.peer_user_id);
  return key;
}

async function toRoomState(wire: PokeRoomWire): Promise<PokeRoomState> {
  const key = await roomKeyFor(wire);
  const wires = wire.messages ?? (wire.last_message ? [wire.last_message] : []);
  return {
    roomId: wire.room_id,
    peerUserId: wire.peer_user_id,
    openedBy: wire.opened_by,
    createdAt: wire.created_at,
    messages: wires.map((m) => openMessage(m, key)),
    lastPoke: null,
    lastSpeak: null,
  };
}

/** `GET /pokes` — 앱을 켤 때 · 소켓이 다시 붙을 때. */
export async function refreshPokes(): Promise<void> {
  const list = await apiClient.request(endpoints.pokes, { schema: pokeListSchema });
  const rooms = await Promise.all(list.rooms.map(toRoomState));
  const outgoing: Record<string, string> = {};
  for (const p of list.outgoing) outgoing[p.to_user_id] = p.at;
  usePokeStore.getState().setSnapshot({
    incoming: list.incoming.map(toIncomingPoke),
    outgoing,
    rooms,
  });
  await pruneRoomKeys(new Set(list.rooms.map((r) => r.room_id)));
}

/** 친구를 콕 찌른다. 이미 열린 방이 있으면 그 방 id 를 돌려준다. */
export async function sendPoke(peerId: string): Promise<PokeSendResponse> {
  const pair = (await getOutgoingKey(peerId)) ?? generatePokeKeyPair();
  await saveOutgoingKey(peerId, pair);
  const res = await apiClient.request(endpoints.pokes, {
    method: 'POST',
    body: { to_user_id: peerId, public_key: pair.publicKey },
    schema: pokeSendResponseSchema,
    timeoutMs: SEND_TIMEOUT_MS,
  });
  if (res.status === 'sent') {
    usePokeStore.getState().markOutgoing(peerId, res.at);
    syncPokeKey(peerId);
  }
  return res;
}

/** 내 PC 에 줄 열쇠 — 아직 반응이 없으면 키쌍, 방이 열렸으면 방 열쇠. */
export async function pokeKeyFor(of: string): Promise<PokeKey | null> {
  const room = await getRoomKey(of);
  if (room !== null) return { key: room };
  const out = await getOutgoingKey(of);
  return out && { key: out.privateKey, publicKey: out.publicKey };
}

/** 내 PC 가 만든 열쇠 — 넣고, 먼저 열려 '열 수 없는 메시지' 로 보이던 방을 다시 연다. */
export async function learnPokeKey(b: DevicePokeKeyBody): Promise<void> {
  if (b.publicKey === undefined) await saveRoomKey(b.of, b.key, '');
  else await saveOutgoingKey(b.of, { privateKey: b.key, publicKey: b.publicKey });
  for (const id of Object.keys(usePokeStore.getState().rooms)) {
    loadPokeRoom(id).catch(() => undefined);
  }
}

/** 받은 콕에 반응한다 → 방이 열린다. 방 id 를 돌려준다. */
export async function reactToPoke(
  poke: IncomingPoke,
  reaction: PokeReaction,
  reactionText: string,
): Promise<string> {
  const pair = generatePokeKeyPair();
  const key = derivePokeRoomKey({
    myPrivateKey: pair.privateKey,
    peerPublicKey: poke.publicKey,
    pokerPublicKey: poke.publicKey,
    reactorPublicKey: pair.publicKey,
  });
  const sealed = reaction === 'poke' ? null : sealPokeText(reactionText, key);
  const wire = await apiClient.request(endpoints.pokeReact(poke.pokeId), {
    method: 'POST',
    body: {
      public_key: pair.publicKey,
      kind: reaction === 'poke' ? 'poke' : 'text',
      ciphertext: sealed?.ciphertextBody,
      nonce: sealed?.bodyNonce,
    },
    schema: pokeRoomSchema,
    timeoutMs: SEND_TIMEOUT_MS,
  });
  await saveRoomKey(wire.room_id, toBase64(key), poke.fromUserId);
  syncPokeKey(wire.room_id);
  await applyRoomOpened(wire);
  return wire.room_id;
}

/** "나중에 할게" — 내 목록에서만 내린다. 찌른 사람에게는 알리지 않는다. */
export async function dismissPoke(pokeId: string): Promise<void> {
  usePokeStore.getState().removeIncoming(pokeId);
  await apiClient.request(endpoints.pokeDismiss(pokeId), { method: 'POST' });
}

/** 방이 열렸다(내가 반응했거나 · WS `poke.room.opened`). 첫 콕이면 무대에서 한 번 찌른다. */
export async function applyRoomOpened(wire: PokeRoomWire): Promise<PokeRoomState> {
  const room = await toRoomState(wire);
  const first = room.messages[0];
  const cue = first ? newStageCue(first.fromUserId) : null;
  const opened: PokeRoomState = {
    ...room,
    lastPoke: first?.kind === 'poke' ? cue : null,
    lastSpeak: first?.kind === 'text' ? cue : null,
  };
  usePokeStore.getState().upsertRoom(opened);
  return opened;
}

/** 방 하나를 다시 받는다(방 화면을 열 때). 없는 방이면 스토어에서 내린다. */
export async function loadPokeRoom(roomId: string): Promise<PokeRoomState | null> {
  try {
    const wire = await apiClient.request(endpoints.pokeRoom(roomId), { schema: pokeRoomSchema });
    const room = await toRoomState(wire);
    const before = usePokeStore.getState().rooms[roomId];
    const merged = before
      ? { ...room, lastPoke: before.lastPoke, lastSpeak: before.lastSpeak }
      : room;
    usePokeStore.getState().upsertRoom(merged);
    return merged;
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) {
      usePokeStore.getState().removeRoom(roomId);
      await forgetRoomKey(roomId);
      return null;
    }
    throw error;
  }
}

/** WS `poke.room.message` · 내가 보낸 글의 응답. */
export async function applyRoomMessage(roomId: string, wire: PokeMessageWire): Promise<void> {
  const saved = await getRoomKey(roomId);
  usePokeStore
    .getState()
    .appendMessage(roomId, openMessage(wire, saved ? fromBase64(saved) : null));
}

export async function sendPokeText(roomId: string, text: string): Promise<void> {
  const saved = await getRoomKey(roomId);
  if (!saved) throw new Error('poke room key missing');
  const sealed = sealPokeText(text.slice(0, POKE_TEXT_MAX), fromBase64(saved));
  const wire = await apiClient.request(endpoints.pokeRoomMessages(roomId), {
    method: 'POST',
    body: { kind: 'text', ciphertext: sealed.ciphertextBody, nonce: sealed.bodyNonce },
    schema: pokeMessageSchema,
    timeoutMs: SEND_TIMEOUT_MS,
  });
  await applyRoomMessage(roomId, wire);
}

/** 무대의 캐릭터를 눌러 다시 콕. */
export async function sendStagePoke(roomId: string): Promise<void> {
  const wire = await apiClient.request(endpoints.pokeRoomMessages(roomId), {
    method: 'POST',
    body: { kind: 'poke' },
    schema: pokeMessageSchema,
    timeoutMs: SEND_TIMEOUT_MS,
  });
  await applyRoomMessage(roomId, wire);
}

/** 나가기 — 방과 글이 두 사람 모두에게서 사라진다. */
export async function leavePokeRoom(roomId: string): Promise<void> {
  try {
    await apiClient.request(endpoints.pokeRoomLeave(roomId), {
      method: 'POST',
      timeoutMs: SEND_TIMEOUT_MS,
    });
  } catch (error) {
    // 이미 닫힌 방(상대가 먼저 나감)이면 그대로 지운다.
    if (!(error instanceof ApiRequestError && error.status === 404)) throw error;
  }
  await applyRoomClosed(roomId);
}

export async function applyRoomClosed(roomId: string): Promise<void> {
  usePokeStore.getState().removeRoom(roomId);
  await forgetRoomKey(roomId);
}
