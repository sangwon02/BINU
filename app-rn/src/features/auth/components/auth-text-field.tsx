import { type KeyboardTypeOptions, StyleSheet, TextInput, View } from 'react-native';

import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius, redesignSurfaces } from '@/theme/redesign';

export interface AuthTextFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  secureTextEntry?: boolean;
  editable?: boolean;
  returnKeyType?: 'next' | 'done';
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  onSubmitEditing?: () => void;
  testID?: string;
}

/**
 * 로그인·회원가입·아이디 찾기·비밀번호 찾기가 공유하는 입력칸.
 *
 * 예전에는 검은 배경 위에 **흰색 pill**(높이 48/라운드 8)이었다. 레거시 안드로이드
 * 화면을 1:1 이식한 모양인데, 2026-08 리디자인으로 웰컴 화면이 "검정 + 라임 + 큰
 * 타이포" 로 바뀌면서 로그인부터 갑자기 흰 덩어리 네 개가 튀어나오는 꼴이 됐다.
 * 그래서 어두운 서피스(#232321) + 라운드 12 + 흰 글자로 뒤집었다. 높이는 CTA(56)와
 * 맞춰서, 입력칸·인라인 버튼·주 버튼이 한 화면에서 같은 리듬으로 읽히게 했다.
 *
 * `borderColor`/`borderWidth`/`valueColor` prop 은 없앴다. 호출부(로그인 2단계)가
 * 매번 `isVerifyStage ? 읽기전용색 : 보통색` 을 손으로 넘기고 있었는데, 그 조건은
 * 결국 `editable` 과 같은 값이라 여기서 직접 갈라 쓰는 편이 화면 네 개를 동시에
 * 어긋나지 않게 지키기 쉽다.
 */
export function AuthTextField({
  value,
  onChangeText,
  placeholder,
  secureTextEntry = false,
  editable = true,
  returnKeyType,
  keyboardType,
  maxLength,
  onSubmitEditing,
  testID,
}: AuthTextFieldProps) {
  return (
    <View style={[styles.field, editable ? styles.fieldEditable : styles.fieldLocked]}>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        placeholder={placeholder}
        placeholderTextColor={redesignColors.onDarkPlaceholder}
        secureTextEntry={secureTextEntry}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType={returnKeyType}
        keyboardType={keyboardType}
        maxLength={maxLength}
        onSubmitEditing={onSubmitEditing}
        style={[styles.input, editable ? styles.inputEditable : styles.inputLocked]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    // CTA 와 같은 높이 — 입력 → 인라인 버튼 → 주 버튼이 56 하나로 정렬된다.
    // 2026-11-02 디자인 시스템 input large(Figma 2087:3423): 높이 50(위아래 12 + 줄 24 + 테두리) ·
    // 둥글기 8 · 배경 Neutral 600 · 테두리 Neutral 500.
    height: 50,
    borderRadius: redesignRadius.sm,
    borderWidth: 1,
    backgroundColor: redesignSurfaces.field,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  fieldEditable: { borderColor: redesignColors.divider },
  // 잠긴 칸은 테두리를 배경과 같은 색으로 덮어 "평평하게" 보이게 한다. borderWidth 를
  // 0 으로 바꾸면 잠길 때 안쪽 높이가 2px 튀어서 줄이 흔들린다.
  fieldLocked: { borderColor: redesignSurfaces.field },
  input: { fontFamily: fontFamily.medium, fontSize: 16, padding: 0 },
  inputEditable: { color: redesignColors.onDarkPrimary },
  inputLocked: { color: redesignColors.onDarkSecondary },
});
