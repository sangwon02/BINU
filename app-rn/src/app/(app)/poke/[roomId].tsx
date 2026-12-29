import { useLocalSearchParams } from 'expo-router';

import { PokeRoomView } from '@/features/poke/components/poke-room-view';

/** 콕 채팅방 (2026-11-11) — 1회성 방. 동작은 `features/poke` 에 있다. */
export default function PokeRoomRoute() {
  const { roomId } = useLocalSearchParams<{ roomId: string }>();
  return <PokeRoomView key={roomId} roomId={String(roomId ?? '')} />;
}
