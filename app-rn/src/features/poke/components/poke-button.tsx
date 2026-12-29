import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useT } from '@/features/i18n/language-store';
import { dsColor, dsType } from '@/theme/design-system';

import { sendPoke } from '../poke-actions';
import { roomWithPeer, usePokeStore } from '../poke-store';
import { PokeHandIcon } from './poke-hand-icon';

/**
 * 친구 줄 오른쪽의 콕 버튼 (2026-11-11 목업).
 *
 * - 평소: 회색 손가락. 누르면 손가락이 두 번 찌르고 라임으로 바뀐다("찔렀어요").
 * - 이 친구가 나를 찔렀으면: 라임 "콕!" 칩 → 반응 시트.
 * - 이 친구와 콕 채팅이 열려 있으면: 라임 손가락 → 그 방.
 */
export function PokeButton({ peerId, peerName }: { peerId: string; peerName: string }) {
  const t = useT();
  const sent = usePokeStore((s) => peerId in s.outgoing);
  const incoming = usePokeStore((s) => s.incoming.find((p) => p.fromUserId === peerId) ?? null);
  const room = usePokeStore((s) => roomWithPeer(s.rooms, peerId));
  const [busy, setBusy] = useState(false);
  const jab = useSharedValue(0);
  const jabStyle = useAnimatedStyle(() => ({ transform: [{ translateX: jab.get() }] }));

  if (incoming && !room) {
    return (
      <Pressable
        testID={`poke-chip-${peerId}`}
        accessibilityRole="button"
        accessibilityLabel={t(`React to ${peerName}'s poke`, `${peerName}님 콕에 반응하기`)}
        onPress={() => usePokeStore.getState().openSheet(incoming.pokeId)}
        hitSlop={8}
        style={styles.chip}
      >
        <Text style={styles.chipText}>{t('Poke!', '콕!')}</Text>
      </Pressable>
    );
  }

  const lit = sent || room !== null;
  const onPress = () => {
    if (room) {
      router.push(`/poke/${room.roomId}`);
      return;
    }
    if (sent || busy) return;
    setBusy(true);
    jab.set(
      withRepeat(
        withSequence(withTiming(4, { duration: 150 }), withTiming(0, { duration: 150 })),
        2,
      ),
    );
    sendPoke(peerId)
      .then((res) => {
        if (res.status === 'room_open') router.push(`/poke/${res.room_id}`);
      })
      .catch(() => {
        Alert.alert(
          t("Couldn't poke", '콕 찌르지 못했어요'),
          t('Please try again.', '잠시 뒤 다시 해 주세요.'),
        );
      })
      .finally(() => setBusy(false));
  };

  return (
    <Pressable
      testID={`poke-button-${peerId}`}
      accessibilityRole="button"
      accessibilityLabel={
        room
          ? t(`Open poke chat with ${peerName}`, `${peerName}님과의 콕 채팅 열기`)
          : t(`Poke ${peerName}`, `${peerName}에게 콕 찌르기`)
      }
      accessibilityState={{ disabled: sent && !room }}
      onPress={onPress}
      hitSlop={6}
      style={styles.button}
    >
      <Animated.View style={jabStyle}>
        <PokeHandIcon size={24} color={lit ? dsColor.primary.p300 : dsColor.neutral.n400} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  chip: {
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: dsColor.primary.p300,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n800 },
});
