import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { EyeIcon, EyeOffIcon, FormField, FormLabel } from '@/components/form-field';
import { NumberKeypad } from '@/components/number-keypad';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 채팅방 비밀번호를 **확인하는** 화면 한 벌 — 2026-09-29 목업 "Remove Password" 모양.
 * 제목(Michroma) · Password 칸 · 안내/오류 한 줄 · 앱 자체 키패드 · 아래 링크.
 *
 * 세 곳이 쓴다: 비밀번호 해제(Remove Password), 잠긴 방 입장(`RoomPinGate`), 잠긴 비밀방
 * 입장(`SecretModuleGate`). 예전 입장 화면(`PinEntry` — 가운데 작은 칸 + 확인 버튼)은
 * 2026-09-29 에 지웠다 — 같은 비밀번호를 화면마다 다른 모양으로 묻고 있었다.
 *
 * 제출 버튼이 없다 — 4자리가 차면 바로 확인한다. 목업 이전 규칙(4–8자리)으로 5자리 이상을
 * 걸어 둔 방이 있어서, 4자리에서 틀려도 **지우지 않고** 더 누를 수 있게 둔다(8자리까지 누를
 * 때마다 다시 확인). 오류 문구는 다음 입력에서 사라진다.
 */
export interface PasswordKeypadFormProps {
  /** 두 줄 제목 — 예: 'Remove\nPassword'. */
  title: string;
  /** 칸 아래 안내(오류가 없을 때만 보인다). */
  hint?: string;
  /**
   * 비밀번호 확인. 맞으면 true — 그 뒤 할 일(해제 · 입장)도 여기서 한다. 던지면 "알 수 없는
   * 오류" 문구를 보인다.
   */
  onSubmit: (pin: string) => Promise<boolean>;
  backLabel: string;
  onBack: () => void;
  /**
   * 입장 화면 목업의 "Forgot your password? **Remove password**" 줄. 주면 칸 아래에
   * 그린다(오류가 떠도 남는다 — 잊어버린 사람이 가장 필요로 하는 순간이 틀린 직후다).
   */
  onForgot?: () => void;
}

/** 비밀번호 화면(설정 · 해제) 경로. 잠긴 방이면 그 화면이 "Remove Password" 로 뜬다. */
export function removePasswordRoute(conversationId: string) {
  return { pathname: '/secret-pin/[conversationId]', params: { conversationId } } as const;
}

export const PASSWORD_MIN_LENGTH = 4;
export const PASSWORD_MAX_LENGTH = 8;

export const PASSWORD_ERROR = {
  incorrect: 'Incorrect password.',
  unknown: 'Something went wrong. Please try again later.',
} as const;

const PASSWORD_ERROR_KO: Record<keyof typeof PASSWORD_ERROR, string> = {
  incorrect: '비밀번호가 맞지 않아요.',
  unknown: '문제가 생겼어요. 잠시 후 다시 시도해 주세요.',
};

/** 목업 실측 — 입력칸 placeholder · 눈 아이콘 회색. */
const MUTED = redesignColors.onDarkMuted;
/** 오류 빨강(목업 실측 #DF6566) — 채팅 설정 시트의 Leave Chat 과 같다. */
export const PASSWORD_DANGER = dsColor.accent.red.a500;

export function PasswordKeypadForm({
  title,
  hint,
  onSubmit,
  backLabel,
  onBack,
  onForgot,
}: PasswordKeypadFormProps) {
  const [pin, setPin] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useT();

  const trySubmit = async (candidate: string) => {
    setBusy(true);
    try {
      if (!(await onSubmit(candidate)))
        setError(t(PASSWORD_ERROR.incorrect, PASSWORD_ERROR_KO.incorrect));
    } catch {
      setError(t(PASSWORD_ERROR.unknown, PASSWORD_ERROR_KO.unknown));
    } finally {
      setBusy(false);
    }
  };

  const onDigit = (digit: string) => {
    if (pin.length >= PASSWORD_MAX_LENGTH) return;
    const next = pin + digit;
    setPin(next);
    setError(null);
    if (next.length >= PASSWORD_MIN_LENGTH) void trySubmit(next);
  };

  const onBackspace = () => {
    setPin((p) => p.slice(0, -1));
    setError(null);
  };

  return (
    <>
      <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
        <Text style={styles.title}>{title}</Text>

        <View style={styles.label}>
          <FormLabel text={t('Password', '비밀번호')} required />
        </View>
        <View style={styles.labelGap} />
        <FormField
          testID="pin-current-input"
          value={pin}
          onChangeText={() => {}}
          // 값은 아래 키패드가 채운다 — 시스템 키보드를 띄우지 않는다.
          editable={false}
          placeholder={t('Enter a 4-digit password', '4자리 비밀번호를 입력하세요')}
          placeholderTextColor={MUTED}
          secureTextEntry={!visible}
          rightSlot={
            <MaskToggle
              testID="pin-current-toggle"
              visible={visible}
              onPress={() => setVisible((v) => !v)}
            />
          }
        />
        {error ? (
          <Text testID="pin-error" style={styles.error}>
            {error}
          </Text>
        ) : hint ? (
          <Text style={styles.hint}>{hint}</Text>
        ) : null}
        {onForgot ? (
          <View style={styles.forgotRow}>
            <Text style={styles.forgotText}>
              {t('Forgot your password? ', '비밀번호를 잊으셨나요? ')}
            </Text>
            <Pressable
              testID="pin-forgot"
              onPress={onForgot}
              accessibilityRole="button"
              hitSlop={8}
            >
              <Text style={styles.forgotLink}>{t('Remove password', '비밀번호 해제')}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      <NumberKeypad onDigit={onDigit} onBackspace={onBackspace} disabled={busy} />
      <View style={styles.actions}>
        <BackLink label={backLabel} onPress={onBack} />
      </View>
    </>
  );
}

export function MaskToggle({
  testID,
  visible,
  onPress,
}: {
  testID: string;
  visible: boolean;
  onPress: () => void;
}) {
  const t = useT();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        visible ? t('Hide password', '비밀번호 숨기기') : t('Show password', '비밀번호 보기')
      }
      hitSlop={8}
    >
      {/* 목업: 가려져 있으면 eye-off, 보이면 eye. */}
      {visible ? <EyeIcon color={MUTED} /> : <EyeOffIcon color={MUTED} />}
    </Pressable>
  );
}

/** 문구는 목업마다 다르다 — 설정 화면은 "Back to Chat Settings", 해제 · 입장은 "Back". */
export function BackLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      testID="pin-back"
      onPress={onPress}
      accessibilityRole="button"
      style={styles.linkRow}
    >
      <Text style={styles.backText}>{label}</Text>
    </Pressable>
  );
}

/**
 * 비밀번호 화면들이 같이 쓰는 치수(목업 실측 · 375pt 프레임): 제목 Michroma 40/60 ·
 * 좌우 20(화면 루트가 준다).
 */
export const passwordScreenStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background, paddingHorizontal: 20 },
  title: {
    fontFamily: fontFamily.display,
    fontSize: 40,
    lineHeight: 60,
    color: redesignColors.lime,
  },
});

const styles = StyleSheet.create({
  body: { flex: 1 },
  bodyContent: { paddingTop: 20, paddingBottom: 16 },
  title: passwordScreenStyles.title,
  label: { marginTop: 38 },
  labelGap: { height: 10 },
  error: { marginTop: 8, color: PASSWORD_DANGER, fontSize: 12, fontFamily: fontFamily.medium },
  // 목업 실측 #C5C6CA 14/20 — 입력칸 바로 아래 안내.
  hint: {
    marginTop: 10,
    color: dsColor.neutral.n300,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.regular,
  },
  // 목업: 회색 안내 + 라임 링크 한 줄(welcome 의 "Don't have an account? Sign up" 과 같은 짜임).
  forgotRow: { marginTop: 10, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  forgotText: { color: dsColor.neutral.n300, fontSize: 14, fontFamily: fontFamily.regular },
  forgotLink: { color: redesignColors.lime, fontSize: 14, fontFamily: fontFamily.semibold },
  actions: { paddingTop: 8, paddingBottom: 8 },
  linkRow: { alignItems: 'center', justifyContent: 'center', height: 48 },
  backText: { color: dsColor.neutral.n300, fontSize: 16, fontFamily: fontFamily.medium },
});
