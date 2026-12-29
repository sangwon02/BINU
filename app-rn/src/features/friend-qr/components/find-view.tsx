import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import type { MasticonId } from '@/features/chats/veil-masticon';
import { useT } from '@/features/i18n/language-store';
import { NearbyPeer } from '@/features/nearby/components/nearby-peer';
import { slotPosition, type NearbyRadarPeer } from '@/features/nearby/nearby-model';
import { fontFamily } from '@/theme';
import { redesignType } from '@/theme/redesign';

import { FIND_COLORS, FIND_LAYOUT } from './find-theme';
import { MasticonFigure } from './masticon-figure';
import { useRadarWander } from './radar-wander';

/** 화면 가운데에 무엇을 보이나 — 레이더(기본) · 내 QR · 스캐너(화면 전체). */
export const FIND_MODE = {
  radar: 'radar',
  myQr: 'myQr',
  scanner: 'scanner',
} as const;
export type FindMode = (typeof FIND_MODE)[keyof typeof FIND_MODE];

export interface FindViewProps {
  mode: FindMode;
  /** 내 마스티콘 — 가림 무늬 설정에서 고른 것. 레이더 안을 돌아다닌다. */
  masticon: MasticonId;
  /**
   * 화면이 보이고 앱이 앞에 있는가. false 면 레이더의 마스티콘이 걷기를 멈춘다. 기본값을 두지
   * 않는다 — 라우트가 빠뜨리면 다른 화면 밑 · 앱이 뒤에 있을 때도 걸으니 tsc 가 잡게 한다.
   */
  active: boolean;
  /** mode === myQr 일 때 중앙에 들어간다. */
  qrSlot?: ReactNode;
  /** mode === scanner 일 때 화면 전체를 덮는다. */
  scannerSlot?: ReactNode;
  /** 확인 · 보냄 모달이 떠 있으면 false — 하단 버튼을 막는다. */
  interactive: boolean;
  onToggleQr: () => void;
  onOpenScanner: () => void;
  onBack: () => void;
  /** 레이더 바깥 링 띠에 서는 주변 사람들(블루투스 주변 찾기). */
  nearbyPeers?: readonly NearbyRadarPeer[];
  /** 레이더 아래 한 줄 — 찾는 중 · 블루투스 꺼짐 같은 안내. 없으면 비운다. */
  nearbyNote?: string | null;
  onNearbyPeerPress?: (username: string) => void;
}

/**
 * Find — QR 로 친구 추가하는 화면의 골격: safe area + 스크롤되는 중앙 + 고정 하단 버튼.
 *
 * 모양은 같은 친구 추가 흐름의 Add Contact 화면을 따른다 — 왼쪽 위 라임 Michroma 제목, 아래
 * 라임 CTA, 그 밑 돌아가기 링크. 나가는 길이 그 링크라 왼쪽 위 ‹ 는 두지 않는다.
 *
 * 문구는 #167 언어 설정을 따른다(`useT`). 제목 `Find` 는 Michroma 라 한글 글리프가 없어 언어와
 * 무관하게 영어다. 돌아가기 링크는 #169 의 Add Contact · 프로필 · 설정과 같은 `뒤로가기 / Back` 이다.
 *
 * 순수 표시 컴포넌트다. 내 QR · 스캐너는 슬롯으로 받고, 스캔 뒤 확인 · 보냄 모달은 라우트가
 * Add Contact 의 모달을 그대로 띄운다. 레이더 안은 내 마스티콘이 돌아다니고(`radar-wander.ts`),
 * 바깥 링 띠에는 블루투스로 잡힌 **주변 사람**이 무작위 마스티콘 + 이름으로 선다 — 누르면 팡팡
 * 하고 추가 · 요청이 나간다(`features/nearby`). 내 마스티콘은 셋째 링 안에서만 걸어 둘이 겹치지 않는다.
 */
export function FindView(props: FindViewProps) {
  const t = useT();
  const showingQr = props.mode === FIND_MODE.myQr;
  // 레이더가 보일 때만 걷는다. 스캐너는 레이더를 그대로 둔 채 위를 덮으므로 그때도 멈춘다.
  const wandering = props.mode === FIND_MODE.radar && props.active;
  return (
    <SafeAreaView testID="find-screen" style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.title} accessibilityRole="header">
          Find
        </Text>
        <Text style={styles.subtitle}>
          {t(
            'Find BINU users nearby, or show and scan QR codes.',
            '주변 BINU 친구를 찾거나 QR로 추가하세요',
          )}
        </Text>

        <View style={styles.center}>
          {showingQr && props.qrSlot ? (
            props.qrSlot
          ) : (
            <Radar
              masticon={props.masticon}
              wandering={wandering}
              peers={props.nearbyPeers ?? []}
              {...(props.onNearbyPeerPress && { onPeerPress: props.onNearbyPeerPress })}
            />
          )}
          {!showingQr && props.nearbyNote ? (
            <Text style={styles.nearbyNote} testID="find-nearby-note">
              {props.nearbyNote}
            </Text>
          ) : null}
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <View style={styles.actions}>
          <Pressable
            testID="find-show-qr"
            onPress={props.onToggleQr}
            disabled={!props.interactive}
            accessibilityRole="button"
            accessibilityState={{ disabled: !props.interactive, expanded: showingQr }}
            style={[styles.mainButton, !props.interactive && styles.mainButtonDisabled]}
          >
            <Text style={[styles.mainButtonText, !props.interactive && styles.mainButtonTextOff]}>
              {showingQr ? t('Hide QR Code', 'QR 숨기기') : t('Show My QR Code', '내 QR 보기')}
            </Text>
          </Pressable>
          <Pressable
            testID="find-scan"
            onPress={props.onOpenScanner}
            disabled={!props.interactive}
            accessibilityRole="button"
            accessibilityLabel={t("Scan a friend's QR code", '친구 QR 스캔')}
            accessibilityState={{ disabled: !props.interactive }}
            style={[styles.scanButton, !props.interactive && styles.disabled]}
          >
            <ScanIcon size={24} color={FIND_COLORS.lime} />
          </Pressable>
        </View>
        <Pressable
          testID="find-back"
          onPress={props.onBack}
          accessibilityRole="button"
          style={styles.link}
        >
          <Text style={styles.linkText}>{t('Back', '뒤로가기')}</Text>
        </Pressable>
      </View>

      {props.mode === FIND_MODE.scanner ? props.scannerSlot : null}
    </SafeAreaView>
  );
}

const RADAR_SIZE = FIND_LAYOUT.ringRadii[FIND_LAYOUT.ringRadii.length - 1] * 2;

/** 주변 사람이 서는 반지름 — 바깥 링 위(내 마스티콘은 셋째 링 안에서만 걷는다). */
const PEER_RADIUS = FIND_LAYOUT.ringRadii[FIND_LAYOUT.ringRadii.length - 1];

/** 링 4개 + 그 안을 돌아다니는 내 마스티콘 + 바깥 링의 주변 사람들. 링은 움직이지 않는다. */
function Radar({
  masticon,
  wandering,
  peers,
  onPeerPress,
}: {
  masticon: MasticonId;
  wandering: boolean;
  peers: readonly NearbyRadarPeer[];
  onPeerPress?: (username: string) => void;
}) {
  const half = RADAR_SIZE / 2;
  const wanderStyle = useRadarWander(wandering);
  return (
    <View style={styles.radar} pointerEvents="box-none">
      {FIND_LAYOUT.ringRadii.map((radius) => (
        <View
          key={radius}
          pointerEvents="none"
          style={[
            styles.ring,
            {
              width: radius * 2,
              height: radius * 2,
              borderRadius: radius,
              left: half - radius,
              top: half - radius,
            },
          ]}
        />
      ))}
      {/* 마스티콘은 장식이라 읽기 도구에서 숨긴다 — testID 는 받침 원에 둔다. */}
      <Animated.View
        testID="find-my-masticon"
        pointerEvents="none"
        style={[styles.disc, wanderStyle]}
      >
        <MasticonFigure id={masticon} size={FIND_LAYOUT.characterDisc} />
      </Animated.View>
      {peers.map((peer) => {
        const at = slotPosition(peer.slot, PEER_RADIUS);
        return (
          <NearbyPeer
            key={peer.username}
            username={peer.username}
            name={peer.name}
            masticon={peer.masticon}
            x={half + at.x}
            y={half + at.y}
            state={peer.state}
            needsApproval={peer.needsApproval ?? null}
            onPress={(username) => onPeerPress?.(username)}
          />
        );
      })}
    </View>
  );
}

/** 스캔 버튼 — 모서리 괄호 네 개. 앱 아이콘 세트에 QR 스캔 모양이 없어 여기서 그린다. */
function ScanIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3.75 8.25v-4.5h4.5M15.75 3.75h4.5v4.5M20.25 15.75v4.5h-4.5M8.25 20.25h-4.5v-4.5M8.5 12h7"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: FIND_COLORS.background },
  // 24 = Add Contact 와 같은 제목 위 여백.
  // flexGrow — 내용이 화면보다 짧으면 남는 높이를 채워, 아래 `center` 가 그 가운데에 선다.
  body: { flexGrow: 1, paddingHorizontal: FIND_LAYOUT.gutter, paddingTop: 24, paddingBottom: 24 },
  // Add Contact · 내 프로필과 같은 디스플레이 토큰(Michroma 40/60).
  title: { ...redesignType.displayHero, color: FIND_COLORS.lime },
  // 안내도 Add Contact 처럼 제목과 같은 라임이다. 크기는 한 줄에 들도록 15 — 내 QR 카드가
  // 한 화면에 다 보여야 해서 제목 아래를 Add Contact(17·두 줄)보다 줄였다.
  subtitle: {
    marginTop: 8,
    color: FIND_COLORS.lime,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    lineHeight: 21,
  },
  // 레이더 · 내 QR 카드는 제목 아래 남은 공간의 세로 가운데. 작은 화면이면 위 여백만 두고 스크롤된다.
  center: { flex: 1, marginTop: 24, alignItems: 'center', justifyContent: 'center' },

  radar: { width: RADAR_SIZE, height: RADAR_SIZE, alignItems: 'center', justifyContent: 'center' },
  // 레이더 아래 안내 — 바깥 링에 선 사람의 이름표와 겹치지 않게 조금 띄운다.
  nearbyNote: {
    marginTop: 40,
    color: FIND_COLORS.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: 13,
    textAlign: 'center',
  },
  ring: { position: 'absolute', borderWidth: 1, borderColor: FIND_COLORS.ring },
  disc: {
    width: FIND_LAYOUT.characterDisc,
    height: FIND_LAYOUT.characterDisc,
    borderRadius: FIND_LAYOUT.characterDisc / 2,
    backgroundColor: FIND_COLORS.disc,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // 아래 여백은 Add Contact(40)보다 작다 — 내 QR 카드가 스크롤 없이 한 화면에 들어오게 하려고
  // 줄였다.
  footer: { paddingHorizontal: FIND_LAYOUT.gutter, paddingTop: 8, paddingBottom: 16 },
  actions: { flexDirection: 'row', gap: 12 },
  // 공용 CTA(`AuthPrimaryButton`)와 같은 높이 · 모서리 · 색. 펼침 상태(expanded)를 알려야 해서
  // 그 컴포넌트를 쓰지 않고 같은 값으로 그린다.
  mainButton: {
    flex: 1,
    height: FIND_LAYOUT.ctaHeight,
    borderRadius: FIND_LAYOUT.radius,
    backgroundColor: FIND_COLORS.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainButtonDisabled: { backgroundColor: FIND_COLORS.disabled },
  mainButtonText: { ...redesignType.ctaLabel, color: FIND_COLORS.onLime },
  mainButtonTextOff: { color: FIND_COLORS.onDisabled },
  // 내 프로필 `Sign Out` 처럼 검정 위 보조 버튼은 서피스 면이다.
  scanButton: {
    width: FIND_LAYOUT.ctaHeight,
    height: FIND_LAYOUT.ctaHeight,
    borderRadius: FIND_LAYOUT.radius,
    backgroundColor: FIND_COLORS.secondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.4 },
  // Add Contact 의 돌아가기 링크와 같은 자리 · 글자 모양.
  link: { marginTop: 22, height: 24, alignItems: 'center', justifyContent: 'center' },
  linkText: { color: FIND_COLORS.textSecondary, fontSize: 17, fontFamily: fontFamily.semibold },
});
