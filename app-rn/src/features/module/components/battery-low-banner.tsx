import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { fontFamily } from '@/theme';
import { redesignRadius } from '@/theme/redesign';

/**
 * 모듈 배터리 교체 경고 — 배너(①)와 뱃지(②).
 *
 * ## 왜 이 경고가 필요한가
 *
 * CR2032 가 죽으면 자석이 붙어 있어도 모듈이 멈춘다. 모듈이 멈추면 생존 증명이
 * 끊기고, 그러면 상대 폰이 K_author 를 폐기해 **비밀 대화를 못 읽게 된다**
 * (fail-closed). 즉 배터리는 "편의" 가 아니라 기능이 통째로 멈추는 축이다 —
 * 스마트락과 같은 부류다. 사용자가 "왜 갑자기 안 되지" 를 겪기 **전에** 알려야 한다.
 *
 * ## 왜 토스트가 아니라 배너인가
 *
 * 저전압은 **지속되는 상태**이지 한순간의 이벤트가 아니다. 토스트로 한 번 띄우고
 * 사라지면 그 순간 화면을 안 보고 있던 사용자에게는 아무 일도 없었던 것과 같다.
 * 그래서 저전압인 동안 계속 떠 있고, 펌웨어가 회복(2.75V 이상 3회 연속)을 알리면
 * 저절로 사라진다.
 *
 * ## 색을 빨강으로 쓰지 않는 이유
 *
 * 이 화면의 빨강(`DANGER #FE5151`)은 로그아웃 같은 **파괴적 행동**에 쓰는 색이다.
 * 배터리는 "지금 망가졌다" 가 아니라 "곧 갈아야 한다" 라서 호박색이 맞다. 빨강을
 * 쓰면 두 뜻이 같은 색을 나눠 갖게 되어 진짜 위험이 묻힌다.
 *
 * ## 임계는 앱이 정하지 않는다
 *
 * 2.60V(알람) · 2.75V(회복) · 3회 연속 확인은 전부 **펌웨어**가 판정한다
 * (`firmware_optb/src/liveness_ping.c` § 배터리 감시). 앱은 이미 걸러져 온 결론
 * 한 비트를 그릴 뿐이다 — 여기서 또 디바운스하면 알람만 늦어진다.
 */

/**
 * 경고 호박색. 이 팔레트에 warning 토큰이 아직 없어 지역 상수로 둔다
 * (settings-screen.tsx 의 `const DANGER` 와 같은 선례). 경고 계열이 두 군데
 * 이상에서 필요해지면 그때 `redesignColors` 로 올린다.
 */
const WARN = '#F5A524';
/** 같은 호박색의 저채도 배경. 검정 위에서 카드와 구분되되 튀지 않는 정도. */
const WARN_SURFACE = 'rgba(245, 165, 36, 0.12)';

export interface BatteryLowBannerProps {
  /** 바깥 여백 조정용. 색·모양은 컴포넌트가 소유한다. */
  style?: StyleProp<ViewStyle>;
}

/**
 * ① 상태 배너 — 화면 상단에 상시 표시. 저전압이 아니면 아무것도 그리지 않는다.
 *
 * 스스로 store 를 읽는다. 호출부가 조건을 쓰지 않아도 되므로 여러 화면에 그냥
 * 얹을 수 있고, "어떤 화면은 조건을 빠뜨려서 경고가 안 뜨는" 일이 생기지 않는다.
 */
export function BatteryLowBanner({ style }: BatteryLowBannerProps) {
  const t = useT();
  const batteryLow = useSecretModuleStore((s) => s.batteryLow);
  if (!batteryLow) return null;

  return (
    <View
      testID="battery-low-banner"
      // 'alert' 은 스크린리더가 지금 읽던 것을 멈추고 먼저 알리는 역할이다. 배터리
      // 경고는 그만한 무게가 맞다 — 놓치면 대화가 통째로 잠긴다.
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.banner, style]}
    >
      <LucideIcon name="batteryLow" size={20} color={WARN} />
      <View style={styles.bannerText}>
        <Text style={styles.bannerTitle}>
          {t('Replace the module battery', '모듈 배터리를 갈아 주세요')}
        </Text>
        <Text style={styles.bannerBody}>
          {t(
            'The voltage is low. When the battery runs out, the module stops and secret chats lock.',
            '전압이 낮습니다. 배터리가 다하면 모듈이 멈추고 비밀 대화가 잠깁니다.',
          )}
        </Text>
      </View>
    </View>
  );
}

/**
 * ② 뱃지 — 모듈 카드 안처럼 배너를 놓기엔 좁은 자리용. 한 줄짜리 축약형이다.
 *
 * 배너와 같은 상태를 보되 문구를 줄인다. 둘이 같은 화면에 함께 떠도 중복으로
 * 읽히지 않도록, 뱃지는 접근성 트리에서 배너를 보조하는 위치에 둔다
 * (`accessibilityRole` 을 주지 않아 일반 텍스트로 읽힌다).
 */
export function BatteryLowBadge({ style }: BatteryLowBannerProps) {
  const t = useT();
  const batteryLow = useSecretModuleStore((s) => s.batteryLow);
  if (!batteryLow) return null;

  return (
    <View testID="battery-low-badge" style={[styles.badge, style]}>
      <LucideIcon name="batteryLow" size={14} color={WARN} />
      <Text style={styles.badgeText}>{t('Low Battery', '배터리 부족')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
    borderRadius: redesignRadius.sm,
    backgroundColor: WARN_SURFACE,
    // 저채도 배경만으로는 검정 위에서 경계가 흐려서 테두리를 한 겹 준다.
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: WARN,
  },
  // 아이콘이 첫 줄 높이에 맞도록 텍스트 블록을 따로 감싼다 (아이콘은 위 정렬).
  bannerText: { flex: 1, gap: 2 },
  bannerTitle: { fontSize: 14, fontFamily: fontFamily.semibold, color: WARN },
  bannerBody: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: fontFamily.regular,
    color: WARN,
    // 본문은 제목보다 한 단계 물러나야 제목이 먼저 읽힌다. 색을 따로 만들지 않고
    // 같은 호박색의 투명도를 낮춰 쓴다 — 색이 하나 더 늘지 않는다.
    opacity: 0.85,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 5,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: WARN_SURFACE,
  },
  badgeText: { fontSize: 11, fontFamily: fontFamily.semibold, color: WARN },
});
