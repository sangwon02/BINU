import type { ReactNode } from 'react';
import {
  type KeyboardTypeOptions,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 2026-08 목업의 **라벨 + 입력칸** 한 벌 — 흰 라벨 뒤 라임 `*`, 어두운 각진 입력칸,
 * 오른쪽 슬롯(눈 아이콘 · 주사위 등).
 *
 * 원래 회원가입 화면(`signup-view.tsx`) 안에만 있었는데, 채팅방 비밀번호 설정 화면이
 * **같은 목업 부품**이라 두 번째 사본이 생길 참이었다. 칸 높이·라운드·눈 아이콘이
 * 화면마다 조용히 갈리지 않게 여기로 올렸다. 값은 회원가입 화면에서 쓰던 그대로다.
 */

export interface FormLabelProps {
  text: string;
  /** 라임 `*` 를 붙인다. */
  required?: boolean;
}

export function FormLabel({ text, required = false }: FormLabelProps) {
  return (
    <View style={styles.labelRow}>
      <Text style={styles.label}>{text}</Text>
      {required ? <Text style={styles.required}> *</Text> : null}
    </View>
  );
}

export interface FormFieldProps {
  testID?: string;
  value: string;
  onChangeText: (value: string) => void;
  /**
   * 칸에 포커스가 들어왔을 때. 자판이 칸을 가리지 않게 끌어올리는 화면
   * (`useKeyboardFieldScroll`)이 "지금 어느 칸인가" 를 알아야 해서 받는다.
   */
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder: string;
  /** 기본값은 회원가입 목업의 #AAAAAA. 화면마다 목업이 다르면 넘긴다. */
  placeholderTextColor?: string;
  secureTextEntry?: boolean;
  maxLength?: number;
  keyboardType?: KeyboardTypeOptions;
  rightSlot?: ReactNode;
  textContentType?: TextInputProps['textContentType'];
  onSubmitEditing?: () => void;
  /** 기본 'none'. 각인 번호처럼 대문자로 받을 칸만 'characters'. */
  autoCapitalize?: TextInputProps['autoCapitalize'];
  /** 스크린리더 라벨 — 보이는 라벨(FormLabel)과 같은 말을 준다. */
  accessibilityLabel?: string;
  /** 자동완성 — 기본은 OS 판단. 각인 번호 · 초기화 코드처럼 제안이 방해되는 칸만 'off'. */
  autoComplete?: TextInputProps['autoComplete'];
  /**
   * false 면 시스템 키보드를 띄우지 않는다 — 화면이 자체 키패드(`NumberKeypad`)로
   * 값을 채울 때. 보이는 모양은 그대로다.
   */
  editable?: boolean;
}

export function FormField({
  testID,
  value,
  onChangeText,
  onFocus,
  onBlur,
  placeholder,
  placeholderTextColor = redesignColors.onDarkSecondary,
  secureTextEntry,
  maxLength,
  keyboardType,
  rightSlot,
  textContentType,
  onSubmitEditing,
  editable = true,
  autoCapitalize = 'none',
  accessibilityLabel,
  autoComplete,
}: FormFieldProps) {
  return (
    <View style={styles.field}>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        placeholderTextColor={placeholderTextColor}
        secureTextEntry={secureTextEntry}
        textContentType={textContentType}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        autoComplete={autoComplete}
        accessibilityLabel={accessibilityLabel}
        maxLength={maxLength}
        keyboardType={keyboardType}
        onSubmitEditing={onSubmitEditing}
        editable={editable}
        showSoftInputOnFocus={editable}
        style={styles.fieldInput}
      />
      {rightSlot ? <View style={styles.fieldSlot}>{rightSlot}</View> : null}
    </View>
  );
}

const EYE_COLOR = dsColor.neutral.n400;

export function EyeIcon({ size = 20, color = EYE_COLOR }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M1 12C1 12 5 5 12 5C19 5 23 12 23 12C23 12 19 19 12 19C5 19 1 12 1 12Z"
        stroke={color}
        strokeWidth={1.8}
      />
      <Circle cx="12" cy="12" r="3.2" stroke={color} strokeWidth={1.8} />
    </Svg>
  );
}

export function EyeOffIcon({ size = 20, color = EYE_COLOR }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M1 12C1 12 5 5 12 5C19 5 23 12 23 12C23 12 19 19 12 19C5 19 1 12 1 12Z"
        stroke={color}
        strokeWidth={1.8}
      />
      <Circle cx="12" cy="12" r="3.2" stroke={color} strokeWidth={1.8} />
      <Path d="M3 3L21 21" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  labelRow: { flexDirection: 'row', alignItems: 'center' },
  label: { color: redesignColors.onDarkPrimary, fontSize: 16, fontFamily: fontFamily.semibold },
  required: { color: redesignColors.lime, fontSize: 16, fontFamily: fontFamily.semibold },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    // 2026-11-02 디자인 시스템 input large: 높이 50 · 둥글기 8 · 배경 Neutral 600 · 테두리 Neutral 500.
    height: 50,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: dsColor.neutral.n500,
    backgroundColor: dsColor.neutral.n600,
    paddingHorizontal: 16,
  },
  fieldInput: {
    flex: 1,
    fontFamily: fontFamily.medium,
    fontSize: 16,
    color: redesignColors.onDarkPrimary,
    padding: 0,
  },
  fieldSlot: { marginLeft: 8 },
});
