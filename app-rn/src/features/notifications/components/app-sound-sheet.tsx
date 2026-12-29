import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';

import { playAppSoundPreview } from '@/features/chats/send-sound';
import { useT, type Translate } from '@/features/i18n/language-store';
import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import {
  APP_SOUND_IDS,
  appSoundDescription,
  appSoundLabel,
  type AppSoundId,
  type AppSoundSlot,
} from '@/features/notifications/app-sounds';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { dsColor, dsSheet } from '@/theme/design-system';

/** 자리 이름 — 설정 행 · 시트 제목. */
export function appSoundSlotTitle(slot: AppSoundSlot, t: Translate): string {
  switch (slot) {
    case 'send':
      return t('Sending Sound', '보낼 때 소리');
    case 'receive':
      return t('Receiving Sound', '받을 때 소리');
    default:
      return t('Notification Sound', '알림음');
  }
}

function slotHint(slot: AppSoundSlot, t: Translate): string {
  switch (slot) {
    case 'send':
      return t('Plays softly when you send a message.', '메시지를 보낼 때 작게 나요.');
    case 'receive':
      return t(
        'Plays softly when a message arrives while the app is open.',
        '앱을 보고 있을 때 메시지가 오면 작게 나요.',
      );
    default:
      return t('Plays with new message notifications.', '새 메시지 알림이 올 때 나요.');
  }
}

/**
 * 앱 소리 선택 시트 (2026-10-30) — 설정 탭의 '알림음' · '보낼 때 소리' · '받을 때 소리' 행에서 연다.
 * 1번 ~ 6번 중 하나를 고른다. `VeilPatternSheet` 와 같은 하단 모달 모양이다. 다른 점: 고르면 그 소리를
 * 바로 한 번 들려주고 **시트는 닫지 않는다** — 소리는 들어 봐야 고를 수 있어서 번갈아 눌러 보게 둔다.
 * '완료' · 바깥 · 아래로 끌기로 닫는다(무음 모드면 미리듣기도 울리지 않는다).
 *
 * 알림음 자리에서, 고른 소리의 안드로이드 채널이 예전에 꺼 두거나 무음으로 해 둔 설정으로 되살아났으면
 * (`notifyChannelQuieted` · 2026-10-31) 안내와 '설정 열기' 를 띄운다 — 앱은 사용자가 정한 채널 설정을
 * 바꿀 수 없어서 알려만 준다.
 */
export function AppSoundSheet({
  visible,
  slot,
  values,
  onSelect,
  onClose,
}: {
  visible: boolean;
  /** 고르는 자리 — 닫힌 뒤에도 부모가 그대로 두어 내려가는 동안 제목 · ✓ 가 바뀌지 않는다. */
  slot: AppSoundSlot;
  /** 세 자리의 지금 값 — 연 자리의 값에 ✓ 를 단다. */
  values: Record<AppSoundSlot, AppSoundId>;
  onSelect: (slot: AppSoundSlot, id: AppSoundId) => void;
  onClose: () => void;
}) {
  const t = useT();
  const insets = useSafeInsets();
  const value = values[slot];
  const quieted = useAppSoundStore((s) => s.notifyChannelQuieted);
  const setQuieted = useAppSoundStore((s) => s.setNotifyChannelQuieted);
  const showChannelNotice = slot === 'notify' && quieted !== null && quieted === value;
  return (
    <BottomSheetModal visible={visible} onClose={onClose}>
      {({ close, pan }) => (
        <View
          testID="app-sound-sheet"
          style={[styles.sheet, { paddingBottom: 28 + insets.bottom }]}
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <Text style={styles.header}>{appSoundSlotTitle(slot, t)}</Text>
          <Text style={styles.subheader}>
            {slotHint(slot, t)} {t('Tap to hear.', '누르면 들려줘요.')}
          </Text>
          {showChannelNotice ? (
            <View testID="app-sound-channel-notice" style={styles.notice}>
              <Text style={styles.noticeText}>
                {t(
                  'This sound still has notifications turned off or silenced from before, so alerts may not ring.',
                  '이 알림음은 예전에 끄거나 무음으로 해 둔 설정이 남아 있어 알림이 울리지 않을 수 있어요.',
                )}
              </Text>
              <Pressable
                testID="app-sound-open-settings"
                onPress={() => {
                  // 한 번 알려 줬으면 내린다 — 설정에서 켜고 돌아와도 안내가 남아 있지 않게.
                  setQuieted(null);
                  void Linking.openSettings().catch(() => undefined);
                }}
                accessibilityRole="button"
                hitSlop={8}
              >
                <Text style={styles.noticeAction}>{t('Open Settings', '설정 열기')}</Text>
              </Pressable>
            </View>
          ) : null}
          {APP_SOUND_IDS.map((id) => (
            <SoundRow
              key={id}
              testID={`app-sound-${id}`}
              label={appSoundLabel(id, t)}
              description={appSoundDescription(id, t)}
              selected={value === id}
              onPress={() => {
                onSelect(slot, id);
                playAppSoundPreview(id);
              }}
            />
          ))}
          <Pressable
            testID="app-sound-done"
            onPress={() => close()}
            style={styles.done}
            accessibilityRole="button"
          >
            <Text style={styles.doneText}>{t('Done', '완료')}</Text>
          </Pressable>
        </View>
      )}
    </BottomSheetModal>
  );
}

function SoundRow({
  testID,
  label,
  description,
  selected,
  onPress,
}: {
  testID: string;
  label: string;
  description: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={styles.row}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      {/* 장식 — 행에 이미 이름이 있어 스크린리더가 두 번 읽지 않게 숨긴다. */}
      <View style={styles.badge} accessibilityElementsHidden importantForAccessibility="no">
        <Text style={styles.badgeText}>♪</Text>
      </View>
      <View style={styles.texts}>
        <Text style={[styles.label, selected ? styles.labelSelected : null]}>{label}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
      {selected ? <Text style={styles.check}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 다른 시트와 같은 그랩바 — 아래로 끌면 닫힌다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: 16,
    paddingTop: dsSheet.paddingTop,
    paddingBottom: 28,
  },
  header: { color: palette.binuChatDarkText, fontSize: 16, fontFamily: fontFamily.semibold },
  subheader: {
    color: dsColor.neutral.n400,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    marginTop: 4,
    marginBottom: 4,
  },
  notice: {
    backgroundColor: dsColor.neutral.n600,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
    marginBottom: 4,
    gap: 6,
  },
  noticeText: { color: palette.binuChatDarkText, fontSize: 13, fontFamily: fontFamily.regular },
  noticeAction: { color: palette.binuLime, fontSize: 14, fontFamily: fontFamily.semibold },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
  },
  badge: {
    width: 46,
    height: 28,
    borderRadius: 6,
    backgroundColor: dsColor.neutral.n600,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: palette.binuLime, fontSize: 16, fontFamily: fontFamily.semibold },
  texts: { flex: 1 },
  label: {
    color: palette.binuChatDarkText,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  labelSelected: { color: palette.binuLime },
  description: {
    color: dsColor.neutral.n400,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    marginTop: 2,
  },
  check: { color: palette.binuLime, fontSize: 16, fontFamily: fontFamily.semibold },
  done: { paddingVertical: 14, alignItems: 'center', marginTop: 4 },
  doneText: { color: dsColor.neutral.n400, fontSize: 16, fontFamily: fontFamily.semibold },
});
