import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { LimeToggle } from '@/components/lime-toggle';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useT } from '@/features/i18n/language-store';
import { setAllNotificationsOff } from '@/features/notifications/all-notifications-switch';
import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import { appSoundLabel, type AppSoundSlot } from '@/features/notifications/app-sounds';
import {
  AppSoundSheet,
  appSoundSlotTitle,
} from '@/features/notifications/components/app-sound-sheet';
import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';
import {
  SettingsLinkRow,
  SettingsRowIcon,
  SettingsSubpage,
  settingsStyles,
} from '@/features/settings/components/settings-subpage';

/**
 * 설정 › 알림 및 소리 (2026-11-09 설정 묶기).
 *
 * 맨 위 "알림 받기" 를 끄면 알림이 아예 오지 않는다 — 채팅 · 친구 요청 · 일정 알림 모두, 앱이 꺼져
 * 있을 때도(`all-notifications-switch.ts`). 방별로 꺼 둔 목록은 그대로 남아 다시 켜면 예전 상태다.
 * 아래는 앱 소리(2026-10-30) — 알림음 · 보낼 때 · 받을 때 각각 1번 ~ 6번. 보낼 때 소리는 스위치로
 * 아예 끌 수 있다(2026-11-09).
 */
export function SettingsNotificationsScreen() {
  const t = useT();

  const allOff = useNotificationMuteStore((s) => s.allOff);
  useEffect(() => {
    void useNotificationMuteStore.getState().hydrate();
  }, []);
  const onToggle = useCallback(
    (on: boolean) => {
      void setAllNotificationsOff(!on).catch((err: unknown) => {
        console.warn('[settings] notifications switch failed', err);
      });
      useToastStore
        .getState()
        .show(
          on
            ? t('Notifications are on.', '알림을 켰어요.')
            : t('All notifications are off.', '알림을 모두 껐어요.'),
          { variant: TOAST_VARIANT.success, placement: TOAST_PLACEMENT.top },
        );
    },
    [t],
  );

  const appSounds = useAppSoundStore(
    useShallow((s) => ({ notify: s.notify, send: s.send, receive: s.receive })),
  );
  const setAppSound = useAppSoundStore((s) => s.setSound);
  // 보낼 때 소리 켜기/끄기 (2026-11-09) — 끄면 번호 고르기는 흐리게 남겨 둔다(다시 켜면 그 소리).
  const sendOn = useAppSoundStore((s) => s.sendOn);
  const setSendOn = useAppSoundStore((s) => s.setSendOn);
  // 시트를 닫아도 자리는 그대로 둔다 — 내려가는 동안 제목 · ✓ 가 바뀌지 않게.
  const [soundSheetSlot, setSoundSheetSlot] = useState<AppSoundSlot>('notify');
  const [soundSheetOpen, setSoundSheetOpen] = useState(false);

  return (
    <SettingsSubpage
      title={t('Notifications & Sounds', '알림 및 소리')}
      testID="settings-notifications-screen"
      overlay={
        <AppSoundSheet
          visible={soundSheetOpen}
          slot={soundSheetSlot}
          values={appSounds}
          onSelect={setAppSound}
          onClose={() => setSoundSheetOpen(false)}
        />
      }
    >
      <View style={settingsStyles.card}>
        <View style={settingsStyles.softRow}>
          <SettingsRowIcon name={allOff ? 'bellOff' : 'bell'} />
          <View style={settingsStyles.rowBody}>
            <Text style={settingsStyles.rowText}>{t('Allow Notifications', '알림 받기')}</Text>
            <Text style={settingsStyles.rowSubtext} testID="settings-notifications-desc">
              {allOff
                ? t(
                    'Off · No alerts for messages, friend requests or plans. Messages still arrive in your chats.',
                    '꺼짐 · 메시지 · 친구 요청 · 일정 알림이 오지 않아요. 메시지는 채팅방에 그대로 와요.',
                  )
                : t(
                    'On · Get alerts for new messages, friend requests and plans.',
                    '켜짐 · 새 메시지 · 친구 요청 · 일정 알림을 받아요.',
                  )}
            </Text>
          </View>
          <LimeToggle
            testID="settings-notifications-toggle"
            accessibilityLabel={t('Allow Notifications', '알림 받기')}
            value={!allOff}
            onValueChange={onToggle}
          />
        </View>
      </View>

      <Text style={settingsStyles.sectionLabel}>{t('Sounds', '소리')}</Text>
      {(['notify', 'send', 'receive'] as const).map((slot) =>
        slot === 'send' ? (
          <View key={slot} style={[settingsStyles.card, settingsStyles.softRow]}>
            {/* 줄을 누르면 소리 고르기, 오른쪽 스위치는 켜고 끄기. 꺼져 있으면 고르기를 막는다. */}
            <SettingsRowIcon name="sendHorizontal" />
            <Pressable
              testID="settings-sound-send"
              accessibilityRole="button"
              accessibilityState={{ disabled: !sendOn }}
              disabled={!sendOn}
              onPress={() => {
                setSoundSheetSlot(slot);
                setSoundSheetOpen(true);
              }}
              style={[settingsStyles.rowBody, sendOn ? null : { opacity: 0.4 }]}
            >
              <Text style={settingsStyles.rowText}>{appSoundSlotTitle(slot, t)}</Text>
              <Text style={settingsStyles.rowSubtext}>
                {sendOn ? appSoundLabel(appSounds[slot], t) : t('Off', '꺼짐')}
              </Text>
            </Pressable>
            <LimeToggle
              testID="settings-sound-send-toggle"
              accessibilityLabel={appSoundSlotTitle(slot, t)}
              value={sendOn}
              onValueChange={setSendOn}
            />
          </View>
        ) : (
          <SettingsLinkRow
            key={slot}
            testID={`settings-sound-${slot}`}
            icon={slot === 'notify' ? 'bellRing' : 'volume2'}
            label={appSoundSlotTitle(slot, t)}
            value={appSoundLabel(appSounds[slot], t)}
            onPress={() => {
              setSoundSheetSlot(slot);
              setSoundSheetOpen(true);
            }}
          />
        ),
      )}
    </SettingsSubpage>
  );
}
