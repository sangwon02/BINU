import { Pressable, StyleSheet, Text } from 'react-native';

import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignRadius } from '@/theme/redesign';

export interface AuthInlineButtonProps {
  text: string;
  enabled: boolean;
  onPress: () => void;
  testID?: string;
}

/**
 * 입력칸 옆 보조 버튼(인증번호 받기/확인/랜덤). AuthTextField 와 한 줄에 나란히
 * 놓이므로 높이·라운드를 그 칸과 **같은 값**으로 묶어 둔다(56 / 라운드 12).
 * 리디자인으로 입력칸이 48→56 으로 커질 때 여기만 48로 남으면 줄이 어긋난다.
 *
 * 원래 signup-view 안의 로컬 컴포넌트였는데, 로그인 2단계·아이디 찾기·비밀번호 찾기가
 * 모두 같은 모양을 써야 해서 공용으로 끌어올렸다(네 화면이 시각적으로 한 몸이어야 한다).
 *
 * 글자만 14pt 로 남겼다. 리디자인 label 토큰(16)을 쓰면 "인증번호 받기" 7글자가
 * 버튼 폭을 30px 넘게 밀어내서 옆의 번호 입력칸이 눈에 띄게 좁아진다.
 */
export function AuthInlineButton({ text, enabled, onPress, testID }: AuthInlineButtonProps) {
  return (
    <Pressable
      testID={testID}
      disabled={!enabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={[styles.button, enabled ? styles.buttonEnabled : styles.buttonDisabled]}
    >
      <Text style={[styles.label, enabled ? styles.labelEnabled : styles.labelDisabled]}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    height: redesignLayout.ctaHeight,
    borderRadius: redesignRadius.sm,
    borderWidth: 1,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonEnabled: {
    backgroundColor: redesignColors.ctaBackground,
    borderColor: redesignColors.ctaBackground,
  },
  // 비활성은 **라임 아웃라인(고스트)** 이다. 예전엔 배경 surface + divider 테두리라
  // 옆 입력칸과 픽셀 단위로 똑같아져서, 사용자가 "인증번호 받기" 버튼을 두 번째
  // 입력칸으로 오해하고 눌러 타이핑했다. 채워진 라임(활성) vs 라임 테두리(대기)로
  // 갈리고, 입력칸(surface 배경)과도 확실히 구분된다.
  buttonDisabled: {
    backgroundColor: 'transparent',
    borderColor: redesignColors.lime,
  },
  label: { fontFamily: fontFamily.semibold, fontSize: 14 },
  labelEnabled: { color: redesignColors.ctaText },
  labelDisabled: { color: redesignColors.lime },
});
