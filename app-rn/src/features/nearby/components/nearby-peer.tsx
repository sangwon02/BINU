import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { MASTICON_COLOR, type MasticonId } from '@/features/chats/veil-masticon';
import { MasticonFigure } from '@/features/friend-qr/components/masticon-figure';
import { useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { NEARBY_PEER_STATE, shortName, type NearbyPeerState } from '../nearby-model';

/** 마스티콘 자리 한 변(pt) — 캐릭터는 그 절반 크기로 그려진다(`MasticonFigure`). */
export const NEARBY_PEER_SIZE = 64;

/** 팡 한 번에 튀는 조각 수 · 거리. */
const SPARKS = 8;
const SPARK_DISTANCE = 34;
const POP_MS = 420;
/** 이름표까지 들어가는 폭. */
const SLOT_WIDTH = 96;

/**
 * 레이더 위의 주변 사람 하나 — 무작위 마스티콘 + 이름. 누르면 마스티콘이 **팡 팡**(두 번 부풀며
 * 픽셀 조각이 튄다) 하고 추가 · 요청이 나간다. 누를 수 있을 때(`idle`)만 반응한다.
 *
 * 이름 아래에는 관계가 붙는다(2026-10-29 한쪽 추가) — 요청됨(비공개 계정 승인 대기) · 추가됨(공개
 * 계정 한쪽 추가) · 친구(방금 서로 추가) · 차단됨. 말은 아이디 검색 결과의 관계 칩
 * (`add-friend-view` 의 `RELATION_CHIP`) · 프로필 버튼과 같다 — 같은 사람이 화면마다 다르게 읽히지
 * 않게. 차단한 사람은 마스티콘을 흐리게 그린다 — 누를 수 없다는 표시.
 *
 * 나타날 때는 작게 시작해 퐁 하고 커진다 — 새로 잡힌 사람이 눈에 띄게.
 */
export function NearbyPeer({
  username,
  name,
  masticon,
  x,
  y,
  state,
  needsApproval = null,
  onPress,
}: {
  username: string;
  name: string;
  masticon: MasticonId;
  /** 마스티콘 가운데가 설 자리 — 레이더 왼쪽 위 기준(pt). */
  x: number;
  y: number;
  state: NearbyPeerState;
  /** 누르면 승인 대기 요청이 되나(`NearbyRadarPeer.needsApproval`). 모르면 null — 예전 문구. */
  needsApproval?: boolean | null;
  onPress: (username: string) => void;
}) {
  const t = useT();
  const idle = state === NEARBY_PEER_STATE.idle;
  // 친구는 눌러서 프로필로 간다(2026-10-30) — 팡 없이 바로.
  const friend = state === NEARBY_PEER_STATE.friend;
  // 공개 계정(바로 추가)이면 "추가" 라고 말한다. 비공개 · 모름(옛 서버)은 예전처럼 "친구 요청".
  const instantAdd = needsApproval === false;
  const status = statusLabel(state, instantAdd, t);
  const scale = useSharedValue(0.2);
  const pop1 = useSharedValue(0);
  const pop2 = useSharedValue(0);

  useEffect(() => {
    scale.set(withTiming(1, { duration: 260, easing: Easing.out(Easing.back(2)) }));
  }, [scale]);

  const press = () => {
    if (friend) {
      onPress(username);
      return;
    }
    if (!idle) return;
    // 팡 · 팡 — 부풀었다 줄었다 두 번, 그때마다 조각이 튄다.
    scale.set(
      withSequence(
        withTiming(1.35, { duration: 110 }),
        withTiming(0.92, { duration: 100 }),
        withTiming(1.3, { duration: 110 }),
        withTiming(1, { duration: 140 }),
      ),
    );
    pop1.set(0);
    pop2.set(0);
    pop1.set(withTiming(1, { duration: POP_MS, easing: Easing.out(Easing.quad) }));
    pop2.set(withDelay(210, withTiming(1, { duration: POP_MS, easing: Easing.out(Easing.quad) })));
    onPress(username);
  };

  const bodyStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  const color = MASTICON_COLOR[masticon];

  return (
    <View
      style={[styles.slot, { left: x - SLOT_WIDTH / 2, top: y - NEARBY_PEER_SIZE / 2 }]}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={press}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={a11yLabel(name, state, instantAdd, status, t)}
        accessibilityState={{ disabled: !idle && !friend }}
        testID={`nearby-peer-${username}`}
        style={styles.press}
      >
        <View style={[styles.figureBox, state === NEARBY_PEER_STATE.blocked && styles.dimmed]}>
          <Spark progress={pop1} color={color} />
          <Spark progress={pop2} color={color} rotate />
          <Animated.View style={bodyStyle}>
            <MasticonFigure id={masticon} size={NEARBY_PEER_SIZE} />
          </Animated.View>
        </View>
        <Text style={styles.name} numberOfLines={1}>
          {shortName(name)}
        </Text>
        {status === null ? null : (
          <Text
            style={[styles.status, state === NEARBY_PEER_STATE.blocked && styles.statusMuted]}
            testID={`nearby-peer-status-${username}`}
          >
            {status}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

/** 읽기 도구 문구 — 누를 수 있으면 누른 결과를, 아니면 이름 아래 한 줄을 읽는다. */
function a11yLabel(
  name: string,
  state: NearbyPeerState,
  instantAdd: boolean,
  status: string | null,
  t: Translate,
): string {
  if (state === NEARBY_PEER_STATE.idle) {
    return instantAdd
      ? t(`Add ${name}`, `${name} 추가하기`)
      : t(`Send a friend request to ${name}`, `${name}에게 친구 요청 보내기`);
  }
  if (state === NEARBY_PEER_STATE.sent) {
    return t(`Friend request sent to ${name}`, `${name}에게 친구 요청을 보냈어요`);
  }
  if (state === NEARBY_PEER_STATE.friend) {
    return t(`${name} · Friend · Open profile`, `${name} · 친구 · 프로필 보기`);
  }
  return status === null ? name : `${name} · ${status}`;
}

/**
 * 이름 아래 한 줄 — 누를 수 있으면 없다. 보내는 중을 뺀 말은 아이디 검색의 관계 칩 · 프로필 버튼과
 * 같다(요청됨 · 추가됨 · 친구 · 차단됨). #195 의 "요청함 / Sent" 는 칩 · 프로필의 "요청됨 /
 * Requested" 와 어긋나 2026-10-29 에 맞췄다.
 */
function statusLabel(state: NearbyPeerState, instantAdd: boolean, t: Translate): string | null {
  switch (state) {
    case NEARBY_PEER_STATE.sending:
      return instantAdd ? t('Adding…', '추가하는 중…') : t('Sending…', '보내는 중…');
    case NEARBY_PEER_STATE.sent:
      return t('Requested', '요청됨');
    case NEARBY_PEER_STATE.added:
      return t('Added', '추가됨');
    case NEARBY_PEER_STATE.friend:
      return t('Friend', '친구');
    case NEARBY_PEER_STATE.blocked:
      return t('Blocked', '차단됨');
    default:
      return null;
  }
}

/** 팡 — 가운데에서 픽셀 조각 8개가 사방으로 튀며 사라진다. 두 번째 팡은 반 칸 돌려 겹치지 않게. */
function Spark({
  progress,
  color,
  rotate = false,
}: {
  progress: SharedValue<number>;
  color: string;
  rotate?: boolean;
}) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {Array.from({ length: SPARKS }, (_, i) => (
        <SparkBit
          key={i}
          progress={progress}
          color={color}
          angle={((i + (rotate ? 0.5 : 0)) / SPARKS) * 2 * Math.PI}
        />
      ))}
    </View>
  );
}

function SparkBit({
  progress,
  color,
  angle,
}: {
  progress: SharedValue<number>;
  color: string;
  angle: number;
}) {
  const style = useAnimatedStyle(() => {
    const p = progress.get();
    const d = 8 + p * SPARK_DISTANCE;
    return {
      opacity: p === 0 || p === 1 ? 0 : 1 - p,
      transform: [{ translateX: Math.cos(angle) * d }, { translateY: Math.sin(angle) * d }],
    };
  });
  return <Animated.View style={[styles.bit, { backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  slot: {
    position: 'absolute',
    width: SLOT_WIDTH,
    alignItems: 'center',
  },
  press: { alignItems: 'center' },
  figureBox: {
    width: NEARBY_PEER_SIZE,
    height: NEARBY_PEER_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bit: {
    position: 'absolute',
    left: NEARBY_PEER_SIZE / 2 - 3,
    top: NEARBY_PEER_SIZE / 2 - 3,
    width: 6,
    height: 6,
  },
  name: {
    marginTop: -6,
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    maxWidth: SLOT_WIDTH,
  },
  status: {
    marginTop: 2,
    color: redesignColors.lime,
    fontSize: 11,
    fontFamily: fontFamily.semibold,
  },
  // 차단됨 — 할 일이 남은 것처럼 라임으로 띄우지 않는다.
  statusMuted: { color: redesignColors.onDarkSecondary },
  dimmed: { opacity: 0.4 },
});
