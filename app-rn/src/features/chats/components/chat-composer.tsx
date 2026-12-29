import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { ComposerBar } from './composer-bar';

/**
 * 레거시 스레드(`chat-thread-view`)의 입력 바.
 *
 * 모양은 이제 공용 {@link ComposerBar} 가 든다 — 2026-08 목업의 푸터(어두운 알약 +
 * 첨부·타이머·전송)를 라이브 스레드 넷과 **같은 컴포넌트**로 그린다. 여기 남은 것은
 * 이 화면이 물려받은 `chat-*` testID 계약과, 타이머 버튼이 아직 초 단위 라벨이라는
 * 사정뿐이다(라이브 스레드는 `DisappearTimerButton` 팝오버를 쓴다).
 */

import { Pressable, StyleSheet, Text } from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

interface ChatComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  sending?: boolean;
  /** Open the media picker (이슈 #10). Omitted → no attach affordance (e.g. secret rooms). */
  onAttachPress?: () => void;
  /** 사라지는 메시지 시간 선택 시트 열기. Omitted → no timer affordance. */
  onTimerPress?: () => void;
  /** 현재 선택된 사라짐 시간(초), null = 꺼짐. 버튼 하이라이트/라벨에 사용. */
  timerSeconds?: number | null;
  /** Group owner-only mode (#17): block the input + show why. Omitted → normal. */
  disabled?: boolean;
  disabledLabel?: string;
}

export function ChatComposer({
  value,
  onChangeText,
  onSend,
  sending = false,
  onAttachPress,
  onTimerPress,
  timerSeconds = null,
  disabled = false,
  disabledLabel,
}: ChatComposerProps) {
  const accent = useMasticonColor();
  return (
    <ComposerBar
      testIDPrefix="chat"
      value={value}
      onChangeText={onChangeText}
      onSend={onSend}
      sending={sending}
      {...(onAttachPress === undefined ? {} : { onAttachPress })}
      timer={
        onTimerPress ? (
          <Pressable
            testID="chat-timer"
            onPress={onTimerPress}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel={
              timerSeconds != null ? `사라지는 메시지 ${timerSeconds}초` : '사라지는 메시지 설정'
            }
            accessibilityState={{ selected: timerSeconds != null }}
            style={styles.timerButton}
          >
            {timerSeconds != null ? (
              <Text style={[styles.timerActiveLabel, { color: accent }]}>{timerSeconds}s</Text>
            ) : (
              <UiIcon name="clock" size={20} color={TIMER_OFF} />
            )}
          </Pressable>
        ) : null
      }
      timerActive={timerSeconds != null}
      disabled={disabled}
      {...(disabledLabel === undefined ? {} : { disabledLabel })}
    />
  );
}

/** 꺼짐 상태의 ⏱ 색 — 알약 안 다른 아이콘과 같은 회색이다. */
const TIMER_OFF = dsColor.neutral.n400;

const styles = StyleSheet.create({
  timerButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  timerActiveLabel: {
    color: redesignColors.lime,
    fontSize: 12,
    fontWeight: '800',
  },
});
