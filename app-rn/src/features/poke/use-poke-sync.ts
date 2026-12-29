import { useEffect } from 'react';

import { chatSocket } from '@/api/ws/socket-client';
import {
  incomingPokeSchema,
  pokeRoomClosedEventSchema,
  pokeRoomMessageEventSchema,
  pokeRoomSchema,
} from '@/api/schemas/poke';
import { useAuthStore } from '@/store/auth-store';

import {
  applyRoomClosed,
  applyRoomMessage,
  applyRoomOpened,
  refreshPokes,
  toIncomingPoke,
} from './poke-actions';
import { usePokeStore } from './poke-store';

/**
 * 콕 찌르기 실시간 동기화 (2026-11-11) — 인증된 셸에 한 번 마운트한다.
 *
 * - 처음 · 소켓이 다시 붙을 때 `GET /pokes` 로 받은 콕 · 보낸 콕 · 열린 방을 맞춘다.
 * - `poke.received` → 받은 콕 + 배너, `poke.room.opened` → 방 + (찌른 쪽이면) 배너,
 *   `poke.room.message` → 글, `poke.room.closed` → 방과 열쇠를 지운다.
 */
export function usePokeSync(): void {
  const username = useAuthStore((s) => s.username);
  useEffect(() => {
    if (!username) return;
    const refresh = () => {
      refreshPokes().catch(() => undefined);
    };
    refresh();
    const payloadOf = (frame: Record<string, unknown>) => frame.payload;
    const offs = [
      chatSocket.onType('ws_open', refresh),
      chatSocket.onType('poke.received', (frame) => {
        const parsed = incomingPokeSchema.safeParse(payloadOf(frame));
        if (!parsed.success) return;
        const poke = toIncomingPoke(parsed.data);
        const store = usePokeStore.getState();
        store.addIncoming(poke);
        if (store.sheetPokeId === null) {
          store.showBanner({ kind: 'poke', pokeId: poke.pokeId, fromUserId: poke.fromUserId });
        }
      }),
      chatSocket.onType('poke.room.opened', (frame) => {
        const parsed = pokeRoomSchema.safeParse(payloadOf(frame));
        if (!parsed.success) return;
        const wire = parsed.data;
        // 내가 반응한 방은 반응 응답으로 이미 넣었다 — 배너는 찌른 쪽에만.
        applyRoomOpened(wire)
          .then(() => {
            if (wire.opened_by !== username) {
              usePokeStore.getState().showBanner({
                kind: 'opened',
                roomId: wire.room_id,
                fromUserId: wire.peer_user_id,
              });
            }
          })
          .catch(() => undefined);
      }),
      chatSocket.onType('poke.room.message', (frame) => {
        const parsed = pokeRoomMessageEventSchema.safeParse(payloadOf(frame));
        if (!parsed.success) return;
        applyRoomMessage(parsed.data.room_id, parsed.data.message).catch(() => undefined);
      }),
      chatSocket.onType('poke.room.closed', (frame) => {
        const parsed = pokeRoomClosedEventSchema.safeParse(payloadOf(frame));
        if (!parsed.success) return;
        applyRoomClosed(parsed.data.room_id).catch(() => undefined);
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [username]);
}
