import { Pressable, StyleSheet, Text, View } from 'react-native';

import { fontFamily } from '@/theme';

import { authTokens } from '../auth-tokens';

interface AuthPillToggleProps<Id extends string> {
  options: readonly { id: Id; label: string }[];
  value: Id;
  onChange: (id: Id) => void;
  /** 칸마다 `{testIDPrefix}-{id}`. */
  testIDPrefix: string;
  /** 잠그기만 한다 — 고른 값을 읽을 수 있게 흐리게 하지 않는다. */
  disabled?: boolean;
}

/** 로그인 전 화면의 작은 알약 전환 — 언어(`AuthLanguageToggle`)와 번호의 나라가 함께 쓴다. */
export function AuthPillToggle<Id extends string>({
  options,
  value,
  onChange,
  testIDPrefix,
  disabled,
}: AuthPillToggleProps<Id>) {
  return (
    <View style={styles.pill} accessibilityRole="radiogroup">
      {options.map(({ id, label }) => {
        const selected = value === id;
        return (
          <Pressable
            key={id}
            testID={`${testIDPrefix}-${id}`}
            onPress={() => {
              if (!selected) onChange(id);
            }}
            disabled={disabled}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
            hitSlop={{ top: 8, bottom: 8 }}
            style={[styles.segment, selected ? styles.segmentSelected : null]}
          >
            <Text style={[styles.label, selected ? styles.labelSelected : null]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    height: 28,
    padding: 2,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: authTokens.fieldBorderReadonly,
    backgroundColor: authTokens.background,
  },
  segment: {
    paddingHorizontal: 10,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentSelected: { backgroundColor: authTokens.lime },
  label: { color: authTokens.subtleGray, fontSize: 12, fontFamily: fontFamily.medium },
  labelSelected: { color: authTokens.enabledButtonText },
});
