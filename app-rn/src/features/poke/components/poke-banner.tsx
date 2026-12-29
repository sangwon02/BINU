import { router } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsType } from '@/theme/design-system';

import { usePokeStore } from '../poke-store';
import { PokeHandIcon } from './poke-hand-icon';

const AUTO_DISMISS_MS = 5000;

/**
 * 콕 배너 (2026-11-11 목업) — 앱이 앞에 있을 때 받은 콕 · 열린 콕 채팅을 알린다.
 * 받은 콕은 누르면 반응 시트, 열린 방은 누르면 그 방. 생김새는 앱 안 메시지 배너와 같다.
 */
export function PokeBanner() {
  const banner = usePokeStore((s) => s.banner);
  const nameOf = useUserDisplayName();
  const insets = useSafeAreaInsets();
  const t = useT();

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => usePokeStore.getState().dismissBanner(), AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [banner]);

  if (!banner) return null;
  const name = nameOf(banner.fromUserId);
  const title =
    banner.kind === 'poke'
      ? t(`${name} poked you`, `${name}님이 콕 찔렀어요`)
      : t(`${name} reacted to your poke`, `${name}님이 콕에 반응했어요`);
  const sub =
    banner.kind === 'poke'
      ? t('Tap to react', '눌러서 반응하기')
      : t('Poke chat is open. Tap to join', '콕 채팅이 열렸어요. 눌러서 들어가기');

  const open = () => {
    const store = usePokeStore.getState();
    store.dismissBanner();
    if (banner.kind === 'poke') store.openSheet(banner.pokeId);
    else router.push(`/poke/${banner.roomId}`);
  };

  return (
    <View style={[styles.overlay, { top: insets.top + 1 }]} pointerEvents="box-none">
      <Pressable
        testID="poke-banner"
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`${title}. ${sub}`}
        style={styles.card}
      >
        <View style={styles.icon}>
          <PokeHandIcon size={24} color={dsColor.neutral.n800} />
        </View>
        <View style={styles.textBox}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.body} numberOfLines={1}>
            {sub}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 11,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: 360,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  icon: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: dsColor.primary.p300,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBox: { flex: 1 },
  title: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n0 },
  body: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n300 },
});
