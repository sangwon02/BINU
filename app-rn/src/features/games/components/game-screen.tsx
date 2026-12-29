import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { MASTICON_COLOR, setMasticonClockPaused } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { translate, useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignType } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import type { TowerLevel } from '../arcade-engines';
import { toArcadePaint } from '../arcade-paint';
import { createDrawPace } from '../draw-pace';
import {
  GAME_KIND,
  FIELD,
  initGame,
  newSeed,
  STEP_MS,
  stepGame,
  type GameInput,
  type GameKind,
  type GameState,
} from '../engines';
import { buildGameBody, newChallengeId, type GameChallenge } from '../game-body';
import { useGameBoard } from '../game-board-context';
import { gameName, GAMES } from '../game-names';
import { markAnswered } from '../game-played-store';
import { closeGameSounds, openGameSounds, playGameSound, type GameSoundId } from '../game-sound';
import { EMPTY_FRAME, renderFrame, type RenderFrame } from '../render-frame';
import { soundCue } from '../sound-cue';
import { GameIcon } from './arcade-scene';
import { GameCanvas } from './game-canvas';

/** 화면에 넘길 값 — 오락실 3종은 경로로 합친다(`arcade-paint`). */
function drawOf(prev: GameState, cur: GameState, alpha: number): RenderFrame {
  const frame = renderFrame(prev, cur, alpha);
  return cur.kind === 'rush' || cur.kind === 'swarm' || cur.kind === 'tower'
    ? toArcadePaint(cur.kind, frame)
    : frame;
}

/**
 * 그리기 사이 가장 짧은 틈(ms) — 초당 60장 안팎. 120Hz 폰(아이폰 Pro 등)에서 화면마다 그리면 JS 가
 * 그리기 값을 두 배로 만들고 UI 스레드로 두 배로 보낸다. 걸음은 초당 25번이라 60장이면 이미 매끄럽고,
 * 남는 시간에 JS 가 밀리지 않아 오히려 덜 끊긴다(2026-11-09). 60Hz 화면의 틈(16.7ms)보다 넉넉히 짧게
 * 잡아, 60Hz 폰에서는 한 장도 빼지 않는다.
 */
const MIN_DRAW_MS = 12;

const isArcade = (kind: GameKind | null | undefined): boolean =>
  kind === 'rush' || kind === 'swarm' || kind === 'tower';

const livesOf = (s: GameState | null): number | undefined =>
  s && 'lives' in s ? s.lives : undefined;
const sceneOf = (s: GameState | null): TowerLevel | null => (s?.kind === 'tower' ? s.scene : null);

/** 게임 화면을 여는 방법 — 새 도전장을 만들거나, 받은 도전장에 도전하거나. */
export type GameLaunch =
  | { mode: 'new' }
  | { mode: 'answer'; challenge: GameChallenge; challengerName: string };

const PHASE = { pick: 'pick', ready: 'ready', playing: 'playing', over: 'over' } as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];

/**
 * 채팅 게임 — 전체 화면. 새 도전: 게임 고르기 → 하기 → "도전장 보내기"(마음에 안 들면 다시).
 * 받은 도전: 같은 판(시드)으로 **한 번** 하고, 끝나면 결과가 바로 간다 — 이겼다 / 졌다.
 *
 * 걸음은 25fps 고정(`STEP_MS`) — 판이 기기 속도와 무관하게 같다. 누름은 다음 걸음에 한 번 반영된다.
 * 그리기는 화면 주사율로 걸음 사이를 메운다(`render-frame` · `game-canvas` 머리말) — React 는 점수 ·
 * 시작 · 끝이 바뀔 때만 다시 그린다.
 *
 * `memo` — 게임 화면은 대화방 안에 떠 있다. 하는 동안 메시지 · 읽음 · 접속 표시로 대화방이 다시 그려질
 * 때마다 게임 화면까지 통째로 다시 그려지면 그만큼 걸음 · 그리기가 밀린다(2026-11-09). 부르는 쪽은
 * `onSend` · `onClose` 를 고정된 함수로 넘긴다.
 */
export const GameScreen = memo(function GameScreen({
  launch,
  onSend,
  onClose,
}: {
  launch: GameLaunch;
  /** 게임 메시지 본문을 이 방에 보낸다(글 메시지와 같은 길 · E2EE). */
  onSend: (body: string) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const board = useGameBoard();
  const insets = useSafeInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const masticon = useVeilPatternStore((s) => s.pattern);
  const color = MASTICON_COLOR[masticon];
  // 판은 세로 고정 비율 — 화면을 꽉 채우되(노치 · 홈 바는 피한다) 길쭉한 폰이면 위아래가,
  // 넓적한 화면(태블릿)이면 양옆이 검정으로 남는다. 판을 화면에 맞춰 늘리면 기기마다 판이 달라
  // 도전이 공정하지 않다.
  const availH = screenH - insets.top - insets.bottom;
  const width = Math.min(screenW, (availH * FIELD.w) / FIELD.h);

  const answering = launch.mode === 'answer';
  const [kind, setKind] = useState<GameKind | null>(answering ? launch.challenge.game : null);
  const [seed, setSeed] = useState(() => (answering ? launch.challenge.seed : newSeed()));
  const [phase, setPhase] = useState<Phase>(answering ? PHASE.ready : PHASE.pick);
  // React 상태는 시작 · 끝에만 바뀐다(결과 · 도전장이 읽는다). 하는 중의 판은 `stateRef` 에만 있다.
  const [state, setState] = useState<GameState | null>(() =>
    answering ? initGame(launch.challenge.game, launch.challenge.seed) : null,
  );
  const [score, setScore] = useState(0);
  // 오락실 3종 — 목숨 · Tower 의 층. 바뀔 때만 다시 그린다.
  const [lives, setLives] = useState<number | undefined>(() => livesOf(state));
  const [scene, setScene] = useState<TowerLevel | null>(() => sceneOf(state));
  const input = useRef<GameInput>({ tap: false, pointerX: null });
  // 걸음 계산은 ref 로 — 매 화면마다 React 를 거치지 않는다.
  const stateRef = useRef<GameState | null>(state);
  // 직전 걸음 — 그리기가 둘 사이를 메운다.
  const prevRef = useRef<GameState | null>(state);
  const frame = useSharedValue<RenderFrame>(state ? drawOf(state, state, 1) : EMPTY_FRAME);
  // 오락실 3종의 하는 중 점수 — UI 스레드가 숫자만 바꾼다(`ArcadeHud`). React 상태 `score` 는 끝날 때 맞춘다.
  const liveScore = useSharedValue(0);
  const sentRef = useRef(false);

  // 소리 플레이어는 게임 화면이 떠 있는 동안만(`game-sound` 머리말).
  useEffect(() => {
    openGameSounds();
    return closeGameSounds;
  }, []);

  // 오락실 게임을 하는 동안 뒤에 깔린 대화방의 마스티콘 시계를 멈춘다 — 1.1초마다 대화방이 다시 그려지며
  // JS 스레드를 나눠 쓰던 것(2026-11-13). 판이 끝나거나 화면을 닫으면 다시 돈다.
  useEffect(() => {
    if (phase !== PHASE.playing || !isArcade(kind)) return undefined;
    setMasticonClockPaused(true);
    return () => setMasticonClockPaused(false);
  }, [phase, kind]);

  // 받은 도전 — 끝나면 결과를 바로 보낸다(한 번만).
  const finish = useEffectEvent((final: GameState) => {
    setPhase(PHASE.over);
    if (launch.mode !== 'answer' || sentRef.current) return;
    sentRef.current = true;
    const c = launch.challenge;
    markAnswered(c.cid);
    void onSend(
      buildGameBody(
        {
          kind: 'result',
          game: c.game,
          cid: c.cid,
          seed: c.seed,
          score: final.score,
          rival: c.score,
        },
        translate(
          `${gameName(c.game)} ${final.score} vs ${c.score}`,
          `${gameName(c.game)} ${final.score}점 vs ${c.score}점`,
        ),
      ),
    );
  });

  const rivalScore = answering ? launch.challenge.score : null;
  // 화면마다 돈다(requestAnimationFrame). 흐른 시간만큼 고정 걸음을 밟고(밀렸으면 여러 걸음), 걸음
  // 사이 자리를 그린다. 끝나면 멈춘다.
  useEffect(() => {
    if (phase !== PHASE.playing) return undefined;
    let raf = 0;
    let last: number | null = null;
    let acc = 0;
    const drawDue = createDrawPace(MIN_DRAW_MS);
    // 마지막으로 화면에 올린 값 — 바뀔 때만 React · 공유 값을 부른다.
    let shownScore = stateRef.current?.score ?? 0;
    let shownLives = livesOf(stateRef.current);
    let shownScene = sceneOf(stateRef.current);
    const tick = (now: number) => {
      let cur = stateRef.current;
      if (!cur) return;
      const dt = last === null ? null : now - last;
      // 앱이 뒤로 갔다 오는 등 크게 밀리면 한꺼번에 따라잡지 않는다(그 사이 판이 몰래 지나간다).
      if (dt !== null) acc += Math.min(dt, 200);
      last = now;
      // 빠른 화면에서 직전 그리기와 너무 가까우면 건너뛴다 — 찬 걸음은 다음 화면에 밟는다(`draw-pace`).
      if (!drawDue(now, dt)) {
        raf = requestAnimationFrame(tick);
        return;
      }
      let prev = prevRef.current ?? cur;
      let cues: GameSoundId[] | null = null;
      while (acc >= STEP_MS && !cur.over) {
        const next = stepGame(cur, input.current);
        input.current = { ...input.current, tap: false };
        const cue = soundCue(cur, next);
        // 받은 도전이 끝나면 '끝' 대신 이김 · 짐 — 결과가 소리로 먼저 온다.
        if (cue === 'over' && rivalScore !== null) {
          (cues ??= []).push(next.score >= rivalScore ? 'win' : 'lose');
        } else if (cue !== null) {
          (cues ??= []).push(cue);
        }
        prev = cur;
        cur = next;
        acc -= STEP_MS;
      }
      prevRef.current = prev;
      stateRef.current = cur;
      frame.set(drawOf(prev, cur, acc / STEP_MS));
      // 소리는 그림을 넘긴 뒤에 — 소리 호출은 네이티브를 다녀오느라 JS 를 잠깐 세운다. 그림보다 앞에 두면
      // 총알이 나가는 걸음마다 그 장이 늦는다(2026-11-13). 같은 tick 안이라 귀로는 차이가 없다.
      if (cues) {
        const queued = cues;
        queueMicrotask(() => queued.forEach(playGameSound));
      }
      // 바뀔 때만 부른다. 오락실 3종의 점수는 공유 값으로 — 맞히는 순간 React 를 거치지 않고 숫자만 바뀐다.
      if (cur.score !== shownScore) {
        shownScore = cur.score;
        if (isArcade(cur.kind)) liveScore.set(cur.score);
        else setScore(cur.score);
      }
      if (livesOf(cur) !== shownLives) {
        shownLives = livesOf(cur);
        setLives(shownLives);
      }
      if (sceneOf(cur) !== shownScene) {
        shownScene = sceneOf(cur);
        setScene(shownScene);
      }
      if (cur.over) {
        setScore(cur.score);
        setState(cur);
        finish(cur);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, rivalScore, frame, liveScore]);

  /** 새 판을 깐다 — 고르기 · 다시 하기. */
  const reset = (fresh: GameState) => {
    stateRef.current = fresh;
    prevRef.current = fresh;
    frame.set(drawOf(fresh, fresh, 1));
    liveScore.set(0);
    setScore(0);
    setLives(livesOf(fresh));
    setScene(sceneOf(fresh));
    setState(fresh);
    setPhase(PHASE.ready);
  };

  const pick = (k: GameKind) => {
    const s = newSeed();
    setKind(k);
    setSeed(s);
    reset(initGame(k, s));
  };

  const onPressIn = useCallback(
    (x: number) => {
      // 시작하는 누름은 시작만 한다 — 점프로도 쓰면 '시작' 소리가 바로 '뿅' 에 끊긴다.
      if (phase === PHASE.ready) {
        input.current = { tap: false, pointerX: x };
        playGameSound('start');
        setPhase(PHASE.playing);
        return;
      }
      // Tower 는 버튼으로만 움직인다 — 판을 눌러도 점프하지 않는다.
      if (kind === 'tower') return;
      input.current = { tap: true, pointerX: x };
    },
    [phase, kind],
  );
  const onPad = useCallback((axis: 'dx' | 'dy', value: number) => {
    const pad = input.current.pad ?? { dx: 0, dy: 0 };
    input.current = { ...input.current, pad: { ...pad, [axis]: value } };
  }, []);
  const onJump = useCallback(() => {
    input.current = { ...input.current, tap: true };
  }, []);
  const onMove = useCallback((x: number) => {
    input.current = { ...input.current, pointerX: x };
  }, []);
  const onRelease = useCallback(() => {
    input.current = { ...input.current, pointerX: null };
  }, []);

  const retry = () => {
    if (!kind) return;
    const s = newSeed();
    setSeed(s);
    reset(initGame(kind, s));
  };

  const sendChallenge = () => {
    if (!kind || !state || sentRef.current) return;
    sentRef.current = true;
    void onSend(
      buildGameBody(
        { kind: 'challenge', game: kind, cid: newChallengeId(), seed, score: state.score },
        translate(
          `${gameName(kind)} ${state.score} — beat me!`,
          `${gameName(kind)} ${state.score}점 — 이겨 봐!`,
        ),
      ),
    );
    onClose();
  };

  const rival = answering ? launch.challenge.score : null;
  // HI-SCORE — 이 방 최고 점수 · 받은 도전장 점수 중 큰 쪽.
  const hiScore = Math.max(kind ? (board?.board.best[kind][0]?.score ?? 0) : 0, rival ?? 0);
  const won = state && rival !== null ? state.score > rival : false;
  const tie = state && rival !== null ? state.score === rival : false;

  // 시작 전 안내 — 고정해 둔다. 화면마다 새로 만들면 점수가 오를 때마다 `GameCanvas`(memo)가 판 전체를
  // 다시 그린다.
  const readyNote = useMemo(
    () =>
      kind === null ? null : (
        <View style={styles.note}>
          <Text style={styles.headline}>
            {launch.mode === 'answer'
              ? t(
                  `${launch.challengerName}: ${launch.challenge.score} — beat it!`,
                  `${launch.challengerName}의 ${launch.challenge.score}점을 넘어라!`,
                )
              : gameName(kind)}
          </Text>
          <Text style={styles.hint}>
            {kind === 'tower'
              ? t(
                  'Use the buttons to walk, climb and jump. Grab every crystal.',
                  '버튼으로 걷고 오르고 뛰어요. 결정을 다 모으면 다음 층',
                )
              : kind === 'bug' || kind === 'rush' || kind === 'swarm'
                ? t(
                    'Drag to move. Shots fire on their own.',
                    '끌어서 움직여요. 총알은 저절로 나가요',
                  )
                : kind === 'ship'
                  ? t('Tap to fly up and dodge the blocks.', '눌러서 날아올라 블록을 피해요')
                  : t('Tap to jump over the pillars.', '눌러서 기둥을 뛰어넘어요')}
          </Text>
        </View>
      ),
    [kind, launch, t],
  );

  // 끝난 뒤 판 아래쪽에 겹치는 결과 · 버튼 — 마지막 장면(어디서 졌는지)은 위에 그대로 보인다.
  const resultPanel = () =>
    !state ? null : answering ? (
      <View style={styles.result} testID="game-result">
        <Text style={[styles.verdict, { color: won ? color : redesignColors.onDarkPrimary }]}>
          {tie
            ? t('Tie!', '비겼어요!')
            : won
              ? t('You win!', '이겼어요!')
              : t('You lose…', '졌어요…')}
        </Text>
        <Text style={styles.sub}>
          {t(
            `${state.score} vs ${rival} — sent to the chat.`,
            `${state.score}점 vs ${rival}점 — 대화방에 결과를 보냈어요`,
          )}
        </Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          testID="game-done"
          style={[styles.primary, { backgroundColor: color }]}
        >
          <Text style={styles.primaryLabel}>{t('Done', '확인')}</Text>
        </Pressable>
      </View>
    ) : (
      <View style={styles.result} testID="game-result">
        <Text style={[styles.verdict, { color }]}>
          {t(`${state.score} ${state.score === 1 ? 'point' : 'points'}`, `${state.score}점`)}
        </Text>
        <Pressable
          onPress={sendChallenge}
          accessibilityRole="button"
          testID="game-send-challenge"
          style={[styles.primary, { backgroundColor: color }]}
        >
          <Text style={styles.primaryLabel}>{t('Send challenge', '도전장 보내기')}</Text>
        </Pressable>
        <Pressable
          onPress={retry}
          accessibilityRole="button"
          testID="game-retry"
          style={styles.textButton}
        >
          <Text style={styles.textButtonLabel}>{t('Play again', '다시 하기')}</Text>
        </Pressable>
      </View>
    );

  // 고르기 말고는 전부 판 화면(시작 전 · 하는 중 · 끝).
  const playing = phase !== PHASE.pick && state !== null && kind !== null;

  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View
        style={[
          styles.root,
          playing ? styles.rootPlay : styles.rootPick,
          {
            paddingTop: insets.top + (playing ? 0 : 24),
            paddingBottom: insets.bottom + (playing ? 0 : 24),
          },
        ]}
        testID="game-screen"
      >
        {!playing || !state || !kind ? (
          <ScrollView style={styles.flex} contentContainerStyle={styles.pick}>
            <Text style={styles.title}>Game</Text>
            <Text style={styles.sub}>
              {t('Pick a game to challenge.', '도전장을 보낼 게임을 골라요')}
            </Text>
            {GAMES.map((g) => (
              <Pressable
                key={g.kind}
                onPress={() => pick(g.kind)}
                accessibilityRole="button"
                testID={`game-pick-${g.kind}`}
                style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
              >
                <View style={styles.optionIcon}>
                  <GameIcon kind={g.kind} />
                </View>
                <View style={styles.optionText}>
                  <Text style={[styles.optionName, { color }]}>{gameName(g.kind)}</Text>
                  <Text style={styles.optionDesc}>{t(g.descEn, g.descKo)}</Text>
                </View>
              </Pressable>
            ))}
            <RoomBoard color={color} />
            <Pressable onPress={onClose} accessibilityRole="button" style={styles.textButton}>
              <Text style={styles.textButtonLabel}>{t('Close', '닫기')}</Text>
            </Pressable>
          </ScrollView>
        ) : (
          <View style={styles.play}>
            <GameCanvas
              kind={kind}
              frame={frame}
              score={score}
              {...(isArcade(kind) && phase === PHASE.playing && { liveScore })}
              hi={hiScore}
              {...(lives !== undefined && { lives })}
              scene={scene}
              onPad={onPad}
              onJump={onJump}
              width={width}
              color={color}
              masticon={masticon}
              ready={phase === PHASE.ready}
              readyNote={readyNote}
              {...(phase === PHASE.over && { overlay: resultPanel() })}
              onPressIn={onPressIn}
              onMove={onMove}
              onRelease={onRelease}
              onClose={onClose}
            />
          </View>
        )}
      </View>
    </Modal>
  );
});

/**
 * 이 방 순위 — 게임별 최고 점수 · 대결 전적. 이 폰에 남은 게임 메시지로만 센다(`game-board`).
 * 아직 한 판도 없으면 그리지 않는다.
 */
function RoomBoard({ color }: { color: string }) {
  const t = useT();
  const ctx = useGameBoard();
  if (!ctx) return null;
  const { board, nameOf } = ctx;
  // 고르기 목록에서 빠진 옛 게임의 기록도 보여 준다 — 새 3종 다음에 옛 3종 순서다.
  const games = Object.values(GAME_KIND).filter((kind) => board.best[kind].length > 0);
  const records = board.records.filter((r) => r.wins + r.losses + r.ties > 0);
  if (games.length === 0 && records.length === 0) return null;
  return (
    <View style={styles.board} testID="game-room-board">
      <Text style={styles.boardTitle}>{t('Room ranking', '이 방 순위')}</Text>
      {games.map((kind) => (
        <View key={kind} style={styles.boardGroup}>
          <Text style={[styles.boardGame, { color }]}>{gameName(kind)}</Text>
          {board.best[kind].slice(0, 3).map((row, i) => (
            <View key={row.userId} style={styles.rankRow}>
              <Text style={[styles.rankNo, i === 0 && { color }]}>{i + 1}</Text>
              <Text style={styles.rankName} numberOfLines={1}>
                {nameOf(row.userId)}
              </Text>
              <Text style={styles.rankScore}>{row.score}</Text>
            </View>
          ))}
        </View>
      ))}
      {records.length > 0 ? (
        <View style={styles.boardGroup}>
          <Text style={[styles.boardGame, { color }]}>{t('Head-to-head', '대결 전적')}</Text>
          {records.slice(0, 5).map((r) => (
            <View key={r.userId} style={styles.rankRow}>
              <Text style={styles.rankName} numberOfLines={1}>
                {nameOf(r.userId)}
              </Text>
              <Text style={styles.rankScore}>
                {t(
                  `${r.wins}W ${r.losses}L${r.ties > 0 ? ` ${r.ties}T` : ''}`,
                  `${r.wins}승 ${r.losses}패${r.ties > 0 ? ` ${r.ties}무` : ''}`,
                )}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  board: {
    marginTop: 8,
    padding: 14,
    gap: 14,
    borderRadius: 8,
    backgroundColor: redesignColors.surface,
  },
  boardTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  boardGroup: { gap: 6 },
  boardGame: { fontSize: 14, fontFamily: fontFamily.display },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rankNo: {
    width: 16,
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.bold,
  },
  rankName: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.medium,
  },
  rankScore: { color: redesignColors.onDarkPrimary, fontSize: 14, fontFamily: fontFamily.semibold },
  rootPick: { backgroundColor: redesignColors.background, paddingHorizontal: 12 },
  // 판 바깥(길쭉한 폰의 위아래)도 판과 같은 검정 — 판 테두리가 보이지 않게.
  rootPlay: { backgroundColor: '#000000' },
  pick: { paddingHorizontal: 12, gap: 12, paddingBottom: 12 },
  title: { ...redesignType.displayHero, color: redesignColors.onDarkAccent },
  sub: { color: redesignColors.onDarkSecondary, fontSize: 14, fontFamily: fontFamily.regular },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: 8,
    backgroundColor: redesignColors.surface,
  },
  optionPressed: { opacity: 0.7 },
  optionIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  optionText: { flex: 1, gap: 2 },
  optionName: { fontSize: 18, fontFamily: fontFamily.display },
  optionDesc: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
  },
  play: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  note: { alignItems: 'center', gap: 8, paddingHorizontal: 24 },
  headline: {
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
    textAlign: 'center',
  },
  hint: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  result: { alignItems: 'center', gap: 10 },
  verdict: { fontSize: 28, fontFamily: fontFamily.bold },
  primary: {
    marginTop: 6,
    height: 52,
    minWidth: 220,
    paddingHorizontal: 24,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryLabel: { color: redesignColors.ctaText, fontSize: 17, fontFamily: fontFamily.semibold },
  textButton: { paddingVertical: 10, alignItems: 'center' },
  textButtonLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
});
