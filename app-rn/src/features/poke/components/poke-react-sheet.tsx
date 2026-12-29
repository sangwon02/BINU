import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsSheet, dsType } from '@/theme/design-system';

import { dismissPoke, reactToPoke, type PokeReaction } from '../poke-actions';
import { usePokeStore } from '../poke-store';
import { PokeHandIcon } from './poke-hand-icon';

/**
 * 받은 콕 반응 시트 (2026-11-11 목업).
 *
 * 반응하는 순간 둘만의 콕 채팅이 열리고 그 방으로 간다. "나중에 할게" 는 내 목록에서만 내린다 —
 * 찌른 사람에게는 알리지 않는다. 바깥을 눌러 닫으면 콕은 그대로 남는다(친구 줄의 "콕!" 칩).
 */
export function PokeReactSheet() {
  const sheetPokeId = usePokeStore((s) => s.sheetPokeId);
  const poke = usePokeStore((s) => s.incoming.find((p) => p.pokeId === s.sheetPokeId) ?? null);
  const nameOf = useUserDisplayName();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const jab = useSharedValue(0);
  const jabStyle = useAnimatedStyle(() => ({ transform: [{ translateX: jab.get() }] }));

  const visible = sheetPokeId !== null && poke !== null;
  useEffect(() => {
    if (!visible) return;
    jab.set(
      withRepeat(
        withSequence(withTiming(4, { duration: 350 }), withTiming(0, { duration: 350 })),
        -1,
      ),
    );
    return () => cancelAnimation(jab);
  }, [visible, jab]);

  const name = poke ? nameOf(poke.fromUserId) : '';
  const texts: Record<Exclude<PokeReaction, 'poke'>, string> = {
    what: t("What's up?", '무슨 일이야?'),
    why: t('lol why', 'ㅋㅋ 왜 불러'),
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={() => usePokeStore.getState().closeSheet()}
      testID="poke-react-sheet"
    >
      {({ close, pan }) => {
        const react = (reaction: PokeReaction) => {
          if (!poke || busy) return;
          setBusy(true);
          reactToPoke(poke, reaction, reaction === 'poke' ? '' : texts[reaction])
            .then((roomId) => close(() => router.push(`/poke/${roomId}`)))
            .catch(() => {
              Alert.alert(
                t("Couldn't open poke chat", '콕 채팅을 열지 못했어요'),
                t('The poke may have expired.', '콕이 사라졌을 수 있어요.'),
              );
              close();
            })
            .finally(() => setBusy(false));
        };
        const later = () => {
          if (!poke) return;
          const id = poke.pokeId;
          close(() => {
            dismissPoke(id).catch(() => undefined);
          });
        };
        return (
          <View style={styles.sheet}>
            <GestureDetector gesture={pan}>
              <View style={styles.handleArea} collapsable={false}>
                <View style={styles.handle} />
              </View>
            </GestureDetector>
            <View style={styles.top}>
              <Animated.View style={jabStyle}>
                <PokeHandIcon size={46} color={dsColor.primary.p300} />
              </Animated.View>
            </View>
            <Text style={styles.title}>{t(`${name} poked you`, `${name}님이 콕 찔렀어요`)}</Text>
            <Text style={styles.body}>
              {t(
                'React to open a poke chat just for you two.\nIf either of you leaves, the chat disappears.',
                '반응하면 둘만 보는 콕 채팅이 열려요.\n한 명이라도 나가면 대화는 사라져요.',
              )}
            </Text>
            <View style={styles.reacts}>
              <Pressable
                testID="poke-react-poke"
                accessibilityRole="button"
                disabled={busy}
                onPress={() => react('poke')}
                style={[styles.react, styles.reactPrimary]}
              >
                <PokeHandIcon size={22} color={dsColor.neutral.n800} />
                <Text style={[styles.reactText, styles.reactTextPrimary]}>
                  {t('Poke back', '콕 되찌르기')}
                </Text>
              </Pressable>
              {(['what', 'why'] as const).map((reaction) => (
                <Pressable
                  key={reaction}
                  testID={`poke-react-${reaction}`}
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => react(reaction)}
                  style={styles.react}
                >
                  <Text style={styles.reactText}>{texts[reaction]}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              testID="poke-react-later"
              accessibilityRole="button"
              onPress={later}
              style={styles.later}
              hitSlop={8}
            >
              <Text style={styles.laterText}>{t('Maybe later', '나중에 할게')}</Text>
            </Pressable>
          </View>
        );
      }}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  top: { height: 64, alignItems: 'center', justifyContent: 'center' },
  title: {
    ...dsType.ko.titleStrong18,
    color: dsColor.neutral.n0,
    textAlign: 'center',
    marginTop: 8,
  },
  body: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.neutral.n300,
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 18,
  },
  reacts: { gap: 8 },
  react: {
    height: 50,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: dsColor.neutral.n600,
  },
  reactPrimary: { backgroundColor: dsColor.primary.p300 },
  reactText: { ...dsType.ko.bodyStrong16, color: dsColor.neutral.n0 },
  reactTextPrimary: { color: dsColor.neutral.n800 },
  later: { alignSelf: 'center', marginTop: 14, padding: 6 },
  laterText: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n400 },
});
