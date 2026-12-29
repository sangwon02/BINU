import { z } from 'zod';

/**
 * 콕 찌르기 (2026-11-11) — 서버 `services/poke.py` 응답.
 *
 * 글(`ciphertext` · `nonce`)은 방이 열릴 때 주고받은 일회용 X25519 키로 봉인돼 있다 —
 * 서버는 읽지 못한다(`features/poke/poke-crypto.ts`). `kind='poke'` 는 내용 없는 콕이다.
 */
export const pokeMessageSchema = z.object({
  id: z.string(),
  from_user_id: z.string(),
  kind: z.enum(['text', 'poke']),
  ciphertext: z.string().nullish(),
  nonce: z.string().nullish(),
  at: z.string(),
});
export type PokeMessageWire = z.infer<typeof pokeMessageSchema>;

export const pokeRoomSchema = z.object({
  room_id: z.string(),
  peer_user_id: z.string(),
  peer_public_key: z.string(),
  my_public_key: z.string(),
  opened_by: z.string(),
  created_at: z.string(),
  last_message: pokeMessageSchema.nullish(),
  messages: z.array(pokeMessageSchema).optional(),
});
export type PokeRoomWire = z.infer<typeof pokeRoomSchema>;

export const incomingPokeSchema = z.object({
  poke_id: z.string(),
  from_user_id: z.string(),
  public_key: z.string(),
  at: z.string(),
});
export type IncomingPokeWire = z.infer<typeof incomingPokeSchema>;

export const pokeListSchema = z.object({
  incoming: z.array(incomingPokeSchema),
  outgoing: z.array(z.object({ poke_id: z.string(), to_user_id: z.string(), at: z.string() })),
  rooms: z.array(pokeRoomSchema),
});
export type PokeListWire = z.infer<typeof pokeListSchema>;

/** `POST /pokes` — 이미 열린 방이 있으면 `room_open` 과 그 방 id. */
export const pokeSendResponseSchema = z.union([
  z.object({ status: z.literal('sent'), poke_id: z.string(), at: z.string() }),
  z.object({ status: z.literal('room_open'), room_id: z.string() }),
]);
export type PokeSendResponse = z.infer<typeof pokeSendResponseSchema>;

/** WS `poke.room.message` · `poke.room.closed` 의 payload. */
export const pokeRoomMessageEventSchema = z.object({
  room_id: z.string(),
  message: pokeMessageSchema,
});
export const pokeRoomClosedEventSchema = z.object({
  room_id: z.string(),
  by_user_id: z.string(),
});
