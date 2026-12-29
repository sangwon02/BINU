import { Pressable, StyleSheet, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/**
 * 2026-09-28 목업("Remove Password")의 앱 자체 숫자 키패드 — 1–9 · 빈칸 · 0 · 지우기.
 *
 * 시스템 숫자 키보드를 쓰지 않는 이유: iOS 와 안드로이드 키보드가 서로 다르게 생겼고
 * 목업이 그린 넓은 3열 격자를 어느 쪽도 내지 못한다. 직접 그리면 두 플랫폼이 같다.
 *
 * 값은 들고 있지 않는다 — 누른 키만 알린다. 길이 제한 · 제출은 부모 몫이다.
 */
export interface NumberKeypadProps {
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  disabled?: boolean;
}

const ROWS: readonly (readonly (string | null)[])[] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  [null, '0', 'backspace'],
];

export function NumberKeypad({ onDigit, onBackspace, disabled = false }: NumberKeypadProps) {
  const t = useT();
  return (
    <View style={styles.grid}>
      {ROWS.map((row, r) => (
        <View key={r} style={styles.row}>
          {row.map((key, c) => {
            // 빈칸 key 를 칸 번호(숫자)로 두면 같은 줄의 '0' 키와 겹친다(React 는 key 를
            // 문자열로 비교한다) — 이름을 따로 붙인다.
            if (key === null) return <View key={`empty-${c}`} style={styles.cell} />;
            const isBackspace = key === 'backspace';
            return (
              <Pressable
                key={key}
                testID={`keypad-${key}`}
                disabled={disabled}
                onPress={() => (isBackspace ? onBackspace() : onDigit(key))}
                accessibilityRole="button"
                accessibilityLabel={isBackspace ? t('Delete', '지우기') : key}
                style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
              >
                {isBackspace ? (
                  <LucideIcon name="delete" size={24} color={redesignColors.onDarkMuted} />
                ) : (
                  <Text style={styles.digit}>{key}</Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** 목업 실측(375pt 프레임): 행 간격 71 · 3열 균등 · 숫자 #E8E9EB. */
const styles = StyleSheet.create({
  grid: { alignSelf: 'stretch' },
  row: { flexDirection: 'row' },
  cell: { flex: 1, height: 71, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  pressed: { backgroundColor: 'rgba(255,255,255,0.08)' },
  digit: { color: '#E8E9EB', fontSize: 26, fontFamily: fontFamily.medium },
});
