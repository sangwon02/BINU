import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { hapticSuccess } from '@/lib/haptics';
import { fontFamily } from '@/theme';
import { redesignType } from '@/theme/redesign';

import { parseFindUrl } from '../qr-model';

import { FIND_COLORS, FIND_LAYOUT } from './find-theme';

/** 괄호 한 변 32pt · 두께 4pt. */
const BRACKET = 32;
const BRACKET_STROKE = 4;
/** 고정 괄호 상자. bounds 가 없을 때 쓴다. */
const FRAME = 240;
/** BINU QR 이 아닌 코드를 비췄을 때 안내를 다시 띄우기까지. */
const INVALID_HINT_MS = 2_000;
/** 인식 강조: 흰 플래시 최대 35%, 0.3초. */
const FLASH_PEAK = 0.35;
const FLASH_MS = 300;

export interface QrScannerProps {
  /** 화면에 보이고 앱이 포그라운드일 때만 true. 아니면 카메라 세션을 멈춘다. */
  active: boolean;
  /**
   * 부모가 이번 QR 을 처리 중이다(상대 조회 · 확인 모달). 이 값이 true 였다가 false 로 돌아오면
   * (닫기 · 오류 뒤) 스캔 잠금을 푼다.
   */
  locked: boolean;
  /** 친구 QR 에서 꺼낸 상대 username(`parse` 를 주면 그 결과). */
  onScan: (username: string) => void;
  onClose: () => void;
  /** 다른 QR 을 읽을 때(PC 연결) — 우리 QR 이 아니면 null. 기본은 친구 QR. */
  parse?: (data: string) => string | null;
  /** 아래 안내 문구(평소 · 다른 QR 을 비췄을 때). 기본은 친구 QR 문구. */
  hint?: { idle: string; invalid: string };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 친구 QR 스캐너. CameraView 하나, QR 타입만.
 *
 * 중복 콜백은 **ref 로 잠근다.** `onBarcodeScanned` 는 프레임마다 불리므로 state 로 잠그면
 * 리렌더 전에 두 번째 프레임이 들어온다(안전번호 스캐너가 그 방식이다). 첫 유효 후보에서 잠그고,
 * 부모가 처리를 끝내 `locked` 를 풀 때만 다시 받는다. 형식이 틀린 QR 은 잠그지 않는다.
 */
export function QrScanner(props: QrScannerProps) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const lockRef = useRef(false);
  const [found, setFound] = useState<Box | 'fixed' | null>(null);
  const [invalidHint, setInvalidHint] = useState(false);
  const lastInvalidAt = useRef(0);
  const reduceMotion = useReducedMotion();
  const flash = useSharedValue(0);
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.get() }));

  // 화면이 다시 앞에 올 때 권한을 다시 읽는다. 훅은 처음 붙을 때만 읽어서, Android 에서 '설정
  // 열기' 로 카메라를 켜고 돌아와도(앱이 다시 시작되지 않는다) 계속 '권한 꺼짐' 을 보여 줬다.
  const refreshPermission = useEffectEvent(() => {
    if (permission && !permission.granted) void getPermission();
  });
  useEffect(() => {
    if (props.active) refreshPermission();
  }, [props.active]);

  // 부모가 처리를 끝냈다(닫기·오류) — 다음 코드를 받는다.
  useEffect(() => {
    if (!props.locked) lockRef.current = false;
  }, [props.locked]);
  // 강조는 부모가 이 코드를 처리하는 동안만. 인식 콜백에서 부모 상태와 같이 바뀐다.
  const shownBox = props.locked ? found : null;

  useEffect(() => {
    if (!invalidHint) return;
    const timer = setTimeout(() => setInvalidHint(false), INVALID_HINT_MS);
    return () => clearTimeout(timer);
  }, [invalidHint]);

  const handleScanned = (result: BarcodeScanningResult) => {
    if (lockRef.current) return;
    const username = (props.parse ?? parseFindUrl)(result.data);
    if (!username) {
      const now = Date.now();
      if (now - lastInvalidAt.current > INVALID_HINT_MS) {
        lastInvalidAt.current = now;
        setInvalidHint(true);
      }
      return;
    }
    lockRef.current = true;
    setInvalidHint(false);
    setFound(toBox(result) ?? 'fixed');
    hapticSuccess();
    if (!reduceMotion) {
      flash.set(
        withSequence(
          withTiming(FLASH_PEAK, { duration: FLASH_MS / 2, easing: Easing.linear }),
          withTiming(0, { duration: FLASH_MS / 2, easing: Easing.linear }),
        ),
      );
    }
    props.onScan(username);
  };

  const closeButton = (
    <Pressable
      testID="find-scanner-close"
      onPress={props.onClose}
      accessibilityRole="button"
      accessibilityLabel={t('Close scanner', '스캔 닫기')}
      hitSlop={12}
      style={[styles.close, { top: insets.top + 8 }]}
    >
      <UiIcon name="x" size={24} color={FIND_COLORS.textPrimary} />
    </Pressable>
  );

  if (!permission) {
    return (
      <View testID="find-scanner" style={styles.root}>
        <Text style={styles.message}>
          {t('Getting the camera ready…', '카메라를 준비하는 중…')}
        </Text>
        {closeButton}
      </View>
    );
  }

  if (!permission.granted) {
    const canAsk = permission.canAskAgain;
    return (
      <View testID="find-scanner" style={styles.root}>
        <Text style={styles.message}>
          {canAsk
            ? t(
                "Camera access is needed to scan a friend's QR code.",
                '친구 QR을 스캔하려면 카메라 권한이 필요해요.',
              )
            : t(
                'Camera access is turned off. Allow camera access in Settings.',
                '카메라 권한이 꺼져 있어요. 설정에서 카메라를 허용해 주세요.',
              )}
        </Text>
        <Pressable
          testID={canAsk ? 'find-scanner-request-permission' : 'find-scanner-open-settings'}
          onPress={() => {
            if (canAsk) void requestPermission();
            else void Linking.openSettings();
          }}
          accessibilityRole="button"
          style={styles.action}
        >
          <Text style={styles.actionText}>
            {canAsk ? t('Allow Camera', '카메라 허용') : t('Open Settings', '설정 열기')}
          </Text>
        </Pressable>
        {closeButton}
      </View>
    );
  }

  return (
    <View testID="find-scanner" style={styles.cameraRoot}>
      <CameraView
        testID="find-scanner-camera"
        style={StyleSheet.absoluteFill}
        facing="back"
        active={props.active}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={props.active ? handleScanned : undefined}
      />
      <Brackets box={shownBox === 'fixed' ? null : shownBox} highlighted={shownBox !== null} />
      <Animated.View pointerEvents="none" style={[styles.flash, flashStyle]} />
      <View style={[styles.guide, { bottom: insets.bottom + 48 }]} pointerEvents="none">
        <Text style={styles.guideText}>
          {invalidHint
            ? (props.hint?.invalid ??
              t("This isn't a BINU friend QR code.", 'BINU 친구 QR이 아니에요'))
            : (props.hint?.idle ??
              t(
                "Center your friend's QR code on the screen.",
                '친구의 QR을 화면 가운데에 비춰 주세요',
              ))}
        </Text>
      </View>
      {closeButton}
    </View>
  );
}

function toBox(result: BarcodeScanningResult): Box | null {
  const bounds = result.bounds;
  if (!bounds?.size || bounds.size.width <= 0 || bounds.size.height <= 0) return null;
  return {
    x: bounds.origin.x,
    y: bounds.origin.y,
    width: bounds.size.width,
    height: bounds.size.height,
  };
}

/**
 * 모서리 괄호. 인식한 QR 의 위치를 알면 그 자리로 옮기고, 모르면 가운데 고정 괄호를 라임으로
 * 바꾼다. 연속 추적은 하지 않는다.
 */
function Brackets({ box, highlighted }: { box: Box | null; highlighted: boolean }) {
  const color = highlighted ? FIND_COLORS.lime : FIND_COLORS.textPrimary;
  const frame = box
    ? { left: box.x, top: box.y, width: box.width, height: box.height }
    : {
        left: '50%' as const,
        top: '50%' as const,
        width: FRAME,
        height: FRAME,
        marginLeft: -FRAME / 2,
        marginTop: -FRAME / 2,
      };
  const corner = { borderColor: color, width: BRACKET, height: BRACKET };
  return (
    <View testID="find-scanner-brackets" pointerEvents="none" style={[styles.frame, frame]}>
      <View style={[styles.corner, corner, styles.topLeft]} />
      <View style={[styles.corner, corner, styles.topRight]} />
      <View style={[styles.corner, corner, styles.bottomLeft]} />
      <View style={[styles.corner, corner, styles.bottomRight]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    backgroundColor: FIND_COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 16,
  },
  // 카메라 화면은 padding 없이 — bounds 좌표가 CameraView 기준이라 괄호를 그대로 놓는다.
  cameraRoot: { ...StyleSheet.absoluteFill, backgroundColor: FIND_COLORS.background },
  flash: { ...StyleSheet.absoluteFill, backgroundColor: '#FFFFFF' },
  message: {
    color: FIND_COLORS.textPrimary,
    fontFamily: fontFamily.medium,
    fontSize: 16,
    lineHeight: 23,
    textAlign: 'center',
  },
  // 권한 버튼은 공용 CTA 와 같은 높이 · 모서리 · 글자.
  action: {
    alignSelf: 'stretch',
    height: FIND_LAYOUT.ctaHeight,
    borderRadius: FIND_LAYOUT.radius,
    backgroundColor: FIND_COLORS.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { ...redesignType.ctaLabel, color: FIND_COLORS.onLime },
  close: {
    position: 'absolute',
    left: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  guide: { position: 'absolute', left: 24, right: 24, alignItems: 'center' },
  guideText: {
    color: FIND_COLORS.textPrimary,
    fontFamily: fontFamily.medium,
    fontSize: 15,
    textAlign: 'center',
  },
  frame: { position: 'absolute' },
  corner: { position: 'absolute' },
  topLeft: { left: 0, top: 0, borderLeftWidth: BRACKET_STROKE, borderTopWidth: BRACKET_STROKE },
  topRight: { right: 0, top: 0, borderRightWidth: BRACKET_STROKE, borderTopWidth: BRACKET_STROKE },
  bottomLeft: {
    left: 0,
    bottom: 0,
    borderLeftWidth: BRACKET_STROKE,
    borderBottomWidth: BRACKET_STROKE,
  },
  bottomRight: {
    right: 0,
    bottom: 0,
    borderRightWidth: BRACKET_STROKE,
    borderBottomWidth: BRACKET_STROKE,
  },
});
