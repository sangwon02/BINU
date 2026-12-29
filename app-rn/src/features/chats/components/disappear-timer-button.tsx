/**
 * 전송 버튼 옆 ⏱ 타이머 — **네 방이 함께 쓰는 하나**.
 *
 * 비밀 1:1 안에만 인라인으로 있던 것을 뽑아냈다. 방마다 복사해 두면 그중 하나가
 * 뒤처지는 순간 "어떤 방에서는 펑이 안 된다" 가 된다 — 실제로 비밀 1:1 이 뽑아낸
 * 뒤에도 자기 복사본을 계속 쓰고 있었고, 2026-08-14 에 이리로 합쳤다.
 *
 * ## 동작 (2026-09-29 목업 · 팝오버 → 순환)
 *
 * 누를 때마다 3초 → 10초 → 30초 → 60초 → 끔(OFF) 순으로 바뀐다(`nextDisappearPreset`).
 * 켜져 있으면 시계와 그 왼쪽의 숫자가 라임으로 바뀌어 "켜져 있다 + 몇 초" 를 함께 말한다.
 * 알약 배경 · 테두리는 없다(목업).
 *
 * 2026-08-14 에는 반대로 순환 → 팝오버(3초 · 5초 · 1분 · 3분 · 5분)로 바꿨었다 — 5분을
 * 고르려면 다섯 번 눌러야 해서였다. 목업이 값을 4개로 줄여 다시 순환으로 돌아왔다.
 *
 * ## 이건 **메시지 단위**다
 *
 * 고른 값은 다음에 보내는 **한 통**에만 붙고, 보내고 나면 호출부가 0 으로 되돌린다.
 * 방 전체 설정이 아니다 — 같은 방에서 어떤 말은 3초, 어떤 말은 남길 수 있어야 한다는
 * 게 이 UI 의 목적이다.
 */

import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { Pressable, StyleSheet, Text } from 'react-native';

import { ComposerClockIcon } from '@/components/icons/composer-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { COMPOSER_CONTROL_HEIGHT } from '../composer-metrics';
import {
  disappearPresetBadge,
  disappearPresetLabel,
  nextDisappearPreset,
  type DisappearPreset,
} from '../disappear-presets';
import { dsColor } from '@/theme/design-system';

export interface DisappearTimerButtonProps {
  value: DisappearPreset;
  onChange: (next: DisappearPreset) => void;
  /** 방마다 다르게 — 테스트가 어느 방의 버튼인지 구분한다. */
  testID: string;
}

/** 꺼져 있을 때 시계 회색 — 옆의 `+` · 보내기(비활성)와 같은 값. */
const OFF_COLOR = dsColor.neutral.n400;

export function DisappearTimerButton({ value, onChange, testID }: DisappearTimerButtonProps) {
  const t = useT();
  const accent = useMasticonColor();
  const on = value > 0;
  return (
    <Pressable
      onPress={() => onChange(nextDisappearPreset(value))}
      accessibilityRole="button"
      // 스크린리더가 "타이머" 만 읽으면 몇 초인지 알 수 없다. 현재 값을 말해 준다.
      accessibilityLabel={`${t('Disappearing message', '사라지는 메시지')}: ${disappearPresetLabel(value)}`}
      accessibilityHint={t('Tap to change the timer', '눌러서 타이머 바꾸기')}
      testID={testID}
      hitSlop={{ top: 10, bottom: 10, left: 5, right: 5 }}
      style={styles.button}
    >
      {/* ⚠️ 켜짐을 색으로만 알리지 않는다 — 숫자가 곧 상태 표시다. 목업처럼 숫자가
          시계 **왼쪽**에 온다. */}
      {on ? (
        <Text testID={`${testID}-value`} style={[styles.value, { color: accent }]}>
          {disappearPresetBadge(value)}
        </Text>
      ) : null}
      <ComposerClockIcon color={on ? accent : OFF_COLOR} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    gap: 4,
    // Figma `Time Count`(2537:15701): 안쪽 2. 시계 ↔ 보내기 글리프 사이 = 이 2 + 바 gap 10 +
    // 보내기 안쪽 2 = 14 (2026-11-02, 예전 지시값 12 를 Figma 로 대체).
    paddingHorizontal: 2,
    // 컴포저 한 줄의 네 컨트롤(+ · 입력창 · ⏱ · 보내기)이 같은 높이여야 한 줄로 읽힌다.
    height: COMPOSER_CONTROL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // 목업: 라임 숫자(시계와 같은 색). 활성색은 리디자인 라임 하나만 — 옆의 라임 보내기와
  // 색이 갈라지면 안 된다.
  value: { color: redesignColors.lime, fontSize: 15, fontFamily: fontFamily.medium },
});
