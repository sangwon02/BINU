import { Pressable, StyleSheet, Text, View } from 'react-native';

import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { MasticonFigure } from '@/features/friend-qr/components/masticon-figure';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import type { GameChallenge, GameMessage } from '../game-body';
import { useGameBoard } from '../game-board-context';
import { gameName } from '../game-names';
import { useAnswered } from '../game-played-store';
import { PixelText } from './pixel-text';

/**
 * 대화방의 게임 카드 — 게임 화면(검정 카드 · 픽셀 숫자)과 같은 결.
 *
 * - 도전장: 누가 · 어떤 게임 · 몇 점. 받은 사람에게만 [도전하기] — 한 번 하고 나면 "도전 완료".
 * - 결과: 도전한 사람의 점수 vs 도전장 점수, 이겼다 / 졌다 / 비겼다.
 *
 * 카드의 마스티콘 · 색은 **내** 마스티콘이다(상대 마스티콘 색은 폰에 없다).
 */
export function GameCard({
  game,
  mine,
  senderName,
  onPlay,
  onLongPress,
  testID,
}: {
  game: GameMessage;
  /** 내가 보낸 카드인가. */
  mine: boolean;
  /** 보낸 사람 이름(나면 "나"). */
  senderName: string;
  onPlay?: (challenge: GameChallenge, challengerName: string) => void;
  onLongPress?: () => void;
  testID?: string;
}) {
  const t = useT();
  const masticon = useVeilPatternStore((st) => st.pattern);
  const color = MASTICON_COLOR[masticon];
  const answered = useAnswered(game.cid);
  const boardCtx = useGameBoard();
  // 이 도전장에 누가 도전했나 — 주인 말고 한 명이라도 있어야 순위다.
  const ranking = boardCtx?.board.byCid.get(game.cid)?.rows ?? [];

  if (game.kind === 'challenge') {
    const canPlay = !mine && !answered && onPlay !== undefined;
    return (
      <Pressable
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        style={styles.card}
        testID={testID}
        accessibilityLabel={t(
          `${senderName} challenged you: ${gameName(game.game)} ${game.score}`,
          `${senderName}의 도전장: ${gameName(game.game)} ${game.score}점`,
        )}
      >
        <View style={styles.head}>
          <MasticonFigure id={masticon} size={36} />
          <View style={styles.headText}>
            <Text style={[styles.game, { color }]}>{gameName(game.game)}</Text>
            <Text style={styles.caption}>
              {mine
                ? t('Your challenge', '내 도전장')
                : t(`From ${senderName}`, `${senderName}의 도전장`)}
            </Text>
          </View>
          <PixelText text={String(game.score)} cell={3} color={color} />
        </View>
        {boardCtx && ranking.length > 1 ? (
          <View style={styles.ranking} testID={`${testID ?? 'game'}-ranking`}>
            {ranking.slice(0, 5).map((row, i) => (
              <View key={row.userId} style={styles.rankRow}>
                <Text style={[styles.rankNo, i === 0 && { color }]}>{i + 1}</Text>
                <Text style={styles.rankName} numberOfLines={1}>
                  {boardCtx.nameOf(row.userId)}
                </Text>
                <Text style={[styles.rankScore, i === 0 && { color }]}>{row.score}</Text>
              </View>
            ))}
            {ranking.length > 5 ? (
              <Text style={styles.footnote}>
                {t(`+${ranking.length - 5} more`, `외 ${ranking.length - 5}명`)}
              </Text>
            ) : null}
          </View>
        ) : null}
        {canPlay ? (
          <Pressable
            onPress={() => onPlay(game, senderName)}
            accessibilityRole="button"
            testID={`${testID ?? 'game'}-play`}
            style={[styles.button, { backgroundColor: color }]}
          >
            <Text style={styles.buttonLabel}>{t('Take the challenge', '도전하기')}</Text>
          </Pressable>
        ) : (
          <Text style={styles.footnote}>
            {mine
              ? t('Waiting for a challenger…', '친구의 도전을 기다리는 중')
              : t('You played this one.', '도전 완료')}
          </Text>
        )}
      </Pressable>
    );
  }

  const tie = game.score === game.rival;
  const senderWon = game.score > game.rival;
  // 보는 사람 쪽에서 이겼나 — 1:1 이면 보낸 사람이 아닌 쪽이 도전장 주인이다.
  const iWon = mine ? senderWon : !senderWon;
  const verdict = tie
    ? t('Tie!', '비겼어요!')
    : mine
      ? senderWon
        ? t('You win!', '이겼어요!')
        : t('You lose…', '졌어요…')
      : senderWon
        ? t(`${senderName} wins!`, `${senderName} 승리!`)
        : t(`${senderName} loses`, `${senderName} 패배`);
  return (
    <Pressable
      {...(onLongPress && { onLongPress })}
      delayLongPress={280}
      style={styles.card}
      testID={testID}
      accessibilityLabel={`${gameName(game.game)} ${game.score} vs ${game.rival} · ${verdict}`}
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text style={[styles.game, { color }]}>{gameName(game.game)}</Text>
          <Text style={styles.caption}>
            {mine
              ? t('Your result', '내 결과')
              : t(`${senderName}'s result`, `${senderName}의 결과`)}
          </Text>
        </View>
      </View>
      <View style={styles.versus}>
        <PixelText text={String(game.score)} cell={3} color={color} />
        <Text style={styles.vs}>vs</Text>
        <PixelText text={String(game.rival)} cell={3} color={redesignColors.onDarkSecondary} />
      </View>
      <Text style={[styles.verdict, { color: tie || iWon ? color : redesignColors.onDarkPrimary }]}>
        {verdict}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: 240,
    padding: 14,
    gap: 12,
    borderRadius: 12,
    backgroundColor: '#000000',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#3D3D3D',
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headText: { flex: 1, gap: 2 },
  game: { fontSize: 16, fontFamily: fontFamily.display },
  caption: { color: redesignColors.onDarkSecondary, fontSize: 12, fontFamily: fontFamily.regular },
  button: { height: 40, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  buttonLabel: { color: redesignColors.ctaText, fontSize: 15, fontFamily: fontFamily.semibold },
  footnote: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  ranking: {
    gap: 6,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#3D3D3D',
  },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rankNo: {
    width: 16,
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.bold,
  },
  rankName: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  rankScore: {
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  versus: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14 },
  vs: { color: redesignColors.onDarkSecondary, fontSize: 13, fontFamily: fontFamily.medium },
  verdict: { fontSize: 18, fontFamily: fontFamily.bold, textAlign: 'center' },
});
