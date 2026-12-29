import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { MasticonFigure } from '@/features/friend-qr/components/masticon-figure';
import { BUBBLE_AVATAR, BUBBLE_AVATAR_GAP, THREAD_PAD_X } from '@/features/chats/bubble-metrics';
import { activeTypers, useTypingStore } from '@/features/chats/typing';
import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import { redesignColors } from '@/theme/redesign';

/** 한 번에 보이는 마스티콘 수 — 단톡에서 여럿이 쓰면 앞에서부터 이만큼만 겹쳐 세운다. */
const MAX_FACES = 3;
/** 마스티콘 한 마리 자리(캐릭터는 자리의 절반 크기로 그려진다 — `MasticonFigure`). */
const FACE = BUBBLE_AVATAR;
/** 시간이 지나 저절로 내릴 때를 살피는 간격. */
const TICK_MS = 1000;

/**
 * '작성 중' 표시 (2026-10-30) — 채팅방 맨 아래, 상대 말풍선 자리에 그 사람이 고른 마스티콘이 작게 서고
 * 옆 말풍선에서 점 세 개가 움직인다(인스타 DM 처럼). 아무도 안 쓰면 아무것도 그리지 않는다.
 *
 * 목록(`inverted` FlatList)의 header 에 넣는다 — inverted 라 header 가 화면 **맨 아래**다.
 * 표시 · 내림 규칙은 `typing.ts`.
 *
 * `allow` (2026-10-31) — 이 방에 그려도 되는 사람(1:1 은 `[상대]`, 단톡은 멤버). 방 id 는 보낸 사람이
 * 정하는 값이라, 이 방 사람이 아닌데 이 방 id 를 실어 보낸 신호를 여기서 거른다(`activeTypers`).
 * 안 주면 거르지 않는다.
 *
 * 내가 차단한 사람은 그릴 때도 거른다 (2026-10-31) — 새 신호는 `applyTypingEvent` 가 버리지만, 차단하기
 * 전에 이미 서 있던 사람은 stop 이 안 와(서버가 더는 건네지 않는다) 시간이 지날 때까지 남았다.
 */
export function TypingIndicator({
  typingKey,
  selfId,
  allow,
  onShowingChange,
}: {
  typingKey: string;
  selfId: string;
  allow?: readonly string[];
  /** 표시가 뜨고 질 때만 부른다(2026-11-12) — 목록 맨 아래가 밀리므로 점프점프가 숨는다. */
  onShowingChange?: (showing: boolean) => void;
}) {
  const t = useT();
  const room = useTypingStore((s) => s.byKey[typingKey]);
  const blocked = useBlockedUsersStore((s) => s.usernames);
  const [now, setNow] = useState(() => Date.now());
  const typers = activeTypers(room, now, selfId, allow).filter(
    (typer) => !blocked.has(typer.userId.toLowerCase()),
  );
  const showing = typers.length > 0;
  const wasShowing = useRef(showing);
  useEffect(() => {
    if (wasShowing.current === showing) return;
    wasShowing.current = showing;
    onShowingChange?.(showing);
  }, [showing, onShowingChange]);

  // 누가 쓰는 동안만 시계를 돌린다 — 다음 start 가 안 오면 시간이 지나 저절로 내린다.
  useEffect(() => {
    if (!room || Object.keys(room).length === 0) return undefined;
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [room]);

  if (!showing) return null;
  const faces = typers.slice(0, MAX_FACES);
  return (
    <View
      testID="typing-indicator"
      style={styles.row}
      accessible
      accessibilityLabel={t('Typing…', '입력 중…')}
    >
      <View style={[styles.faces, { width: FACE + (faces.length - 1) * (FACE / 3) }]}>
        {faces.map((typer, i) => (
          <View key={typer.userId} style={[styles.face, { left: i * (FACE / 3) }]}>
            <MasticonFigure
              id={typer.masticon}
              size={FACE}
              testID={`typing-indicator-face-${typer.userId}`}
            />
          </View>
        ))}
      </View>
      <View style={styles.bubble}>
        <TypingDots />
      </View>
    </View>
  );
}

/** 점 세 개가 차례로 떠올랐다 내려앉는다. */
function TypingDots() {
  const [phase] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration: 1200,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [phase]);
  return (
    <View style={styles.dots}>
      {[0, 1, 2].map((i) => {
        // 점마다 1/6 씩 늦게 — 0→1 사이 자기 차례에 떠올랐다 내려온다.
        const start = i / 6;
        const opacity = phase.interpolate({
          inputRange: [0, start, start + 0.17, start + 0.34, 1],
          outputRange: [0.35, 0.35, 1, 0.35, 0.35],
          extrapolate: 'clamp',
        });
        const translateY = phase.interpolate({
          inputRange: [0, start, start + 0.17, start + 0.34, 1],
          outputRange: [0, 0, -3, 0, 0],
          extrapolate: 'clamp',
        });
        return (
          <Animated.View key={i} style={[styles.dot, { opacity, transform: [{ translateY }] }]} />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: THREAD_PAD_X,
    paddingTop: 6,
    paddingBottom: 4,
    gap: BUBBLE_AVATAR_GAP - FACE / 4,
  },
  faces: { height: FACE },
  face: { position: 'absolute', top: 0 },
  bubble: {
    backgroundColor: redesignColors.surface,
    borderRadius: 8,
    borderTopLeftRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: redesignColors.onDarkSecondary,
  },
});
