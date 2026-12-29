import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { useFriends } from '@/api/hooks/useFriends';
import { PersonRow } from '@/features/friends/components/friend-row';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { useAuthStore } from '@/store/auth-store';
import { dsColor, dsType } from '@/theme/design-system';

import { usePokeStore, type PokeRoomState } from '../poke-store';

/**
 * 채팅 목록 맨 위의 열린 콕 채팅 (2026-11-11 목업) — "콕 1회성" 꼬리표를 단 줄.
 * 일반 대화 목록(서버 대화)과 섞지 않고 그 위에 따로 둔다 — 나가면 바로 사라지는 방이라서.
 */
export function PokeRoomRows() {
  const rooms = usePokeStore(useShallow((s) => Object.values(s.rooms)));
  const selfId = useAuthStore((s) => s.username);
  const nameOf = useUserDisplayName();
  const friends = useFriends();
  const t = useT();
  if (rooms.length === 0) return null;

  const previewOf = (room: PokeRoomState) => {
    const last = room.messages[room.messages.length - 1];
    if (!last) return t('Poke chat is open', '콕 채팅이 열렸어요');
    const prefix = last.fromUserId === selfId ? t('Me: ', '나: ') : '';
    if (last.kind === 'poke') return `${prefix}${t('Poke!', '콕!')}`;
    return `${prefix}${last.text ?? t("Can't open this message", '열 수 없는 메시지')}`;
  };

  return (
    <View testID="poke-room-rows">
      {rooms.map((room) => {
        const friend = friends.data?.find((f) => f.username === room.peerUserId);
        return (
          <View key={room.roomId} style={styles.row}>
            <PersonRow
              testID={`poke-room-row-${room.roomId}`}
              name={nameOf(room.peerUserId)}
              status={previewOf(room)}
              imageUri={resolveProfileImageUri(friend?.profile_image_url)}
              online={friend?.is_online ?? false}
              onPress={() => router.push(`/poke/${room.roomId}`)}
              trailing={
                <View style={styles.tag}>
                  <Text style={styles.tagText}>{t('Poke · one-time', '콕 1회성')}</Text>
                </View>
              }
            />
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { backgroundColor: 'rgba(216,248,89,0.06)' },
  tag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: dsColor.primary.p300,
  },
  tagText: { ...dsType.ko.captionMedium10, color: dsColor.neutral.n800 },
});
