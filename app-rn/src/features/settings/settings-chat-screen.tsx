import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { LimeToggle } from '@/components/lime-toggle';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { VeilPatternSheet } from '@/features/chats/components/veil-pattern-sheet';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { useModuleGateSwitchUsable } from '@/features/module/option-b/module-registration-history';
import { useVeilPatternStore, veilPatternLabel } from '@/features/chats/veil-pattern-store';
import { useT } from '@/features/i18n/language-store';
import { useJumpJumpSettings } from '@/features/jumpjump/jumpjump-settings';
import { MotionSettings } from '@/features/pixel-character/motion/motion-settings';
import {
  SettingsLinkRow,
  SettingsRowIcon,
  SettingsSubpage,
  settingsStyles,
} from '@/features/settings/components/settings-subpage';

/**
 * 설정 › 채팅 (2026-11-09 설정 묶기) — 채팅방 모양 · 보호에 관한 것: 블라인드 테마 · 모듈 없으면
 * 가리기 · 채팅 아바타 모션 · 점프점프.
 */
export function SettingsChatScreen() {
  const t = useT();

  // 가려지는 메시지 디자인(화면 이름: 블라인드 테마, 2026-10-29) — '눌러서 보기' · 잠긴 메시지를 덮는 무늬.
  const veilPattern = useVeilPatternStore((s) => s.pattern);
  const setVeilPattern = useVeilPatternStore((s) => s.setPattern);
  const [veilSheetOpen, setVeilSheetOpen] = useState(false);

  const jumpJumpOn = useJumpJumpSettings((s) => s.enabled);
  const setJumpJumpOn = useJumpJumpSettings((s) => s.setEnabled);

  // '모듈 없으면 가리기' 전체 스위치 — 모든 일반 채팅방의 기본값(방 설정에서 정한 방은 그대로 · 2026-11-03).
  const moduleGateAll = useModuleGateRoomStore((s) => s.allOn);
  const setModuleGateAll = useModuleGateRoomStore((s) => s.setAll);
  useEffect(() => {
    void useModuleGateRoomStore.getState().hydrate();
  }, []);
  // 실제 모듈을 처음 등록한 뒤부터 쓸 수 있다(2026-11-12). 이미 켜 둔 스위치는 끌 수 있게 둔다.
  const moduleGateUsable = useModuleGateSwitchUsable();
  const moduleGateLocked = !moduleGateUsable && !moduleGateAll;
  const onToggleModuleGateAll = useCallback(
    (next: boolean) => {
      setModuleGateAll(next);
      useToastStore
        .getState()
        .show(
          next
            ? t(
                'Turned on. Others see your messages only while your module is connected.',
                '모듈 없으면 가리기를 켰어요. 내 모듈이 연결돼 있을 때만 내 메시지가 보여요.',
              )
            : t(
                'Turned off. Chats you turned on in their own settings stay hidden.',
                '모듈 없으면 가리기를 껐어요. 방 설정에서 따로 켠 방은 그대로 가려져요.',
              ),
          { variant: TOAST_VARIANT.success, placement: TOAST_PLACEMENT.top },
        );
    },
    [setModuleGateAll, t],
  );

  return (
    <SettingsSubpage
      title={t('Chat', '채팅')}
      testID="settings-chat-screen"
      overlay={
        <VeilPatternSheet
          visible={veilSheetOpen}
          value={veilPattern}
          onSelect={setVeilPattern}
          onClose={() => setVeilSheetOpen(false)}
        />
      }
    >
      <SettingsLinkRow
        testID="settings-veil-pattern"
        icon="eyeOff"
        label={t('Blind Theme', '블라인드 테마')}
        value={veilPatternLabel(veilPattern, t)}
        onPress={() => setVeilSheetOpen(true)}
      />
      <View style={settingsStyles.card}>
        <View style={settingsStyles.softRow}>
          <SettingsRowIcon name="shieldOff" />
          <View style={settingsStyles.rowBody}>
            <Text style={settingsStyles.rowText}>
              {t('Hide without module', '모듈 없으면 가리기')}
            </Text>
            {/* 켜고 끌 때마다 지금 상태가 무엇을 하는지 바로 보이게(2026-11-03 사용자 요청). */}
            <Text style={settingsStyles.rowSubtext} testID="settings-module-gate-all-desc">
              {moduleGateLocked
                ? t(
                    'Available after you register a module. Register a real module in Settings › Security module.',
                    '모듈을 등록하면 쓸 수 있어요. 설정 › 보안 모듈에서 실제 모듈을 등록해 주세요.',
                  )
                : moduleGateAll
                  ? t(
                      'On · In all chats, others see your messages only while your module is connected. Chats set in their own settings keep that setting.',
                      '켜짐 · 모든 일반 채팅에서 내가 보낸 메시지는 내 모듈이 연결돼 있을 때만 상대에게 보여요. 방 설정에서 따로 정한 방은 그대로예요.',
                    )
                  : t(
                      'Off · Chats show as usual. Only chats you turned on in their own settings are hidden.',
                      '꺼짐 · 일반 채팅은 예전처럼 다 보여요. 방 설정에서 따로 켠 방만 가려져요.',
                    )}
            </Text>
          </View>
          <LimeToggle
            testID="settings-module-gate-all"
            accessibilityLabel={t('Hide without module', '모듈 없으면 가리기')}
            value={moduleGateAll}
            onValueChange={onToggleModuleGateAll}
            disabled={moduleGateLocked}
            style={moduleGateLocked ? styles.toggleDisabled : undefined}
          />
        </View>
      </View>
      <MotionSettings />
      <View style={settingsStyles.card}>
        <View style={settingsStyles.softRow}>
          <SettingsRowIcon name="sparkles" />
          <View style={settingsStyles.rowBody}>
            <Text style={settingsStyles.rowText}>{t('JumpJump', '점프점프')}</Text>
            <Text style={settingsStyles.rowSubtext}>
              {t(
                'When the chat sits still for a moment, your masticon hops up the bubbles.',
                '채팅방을 잠깐 그대로 두면 내 마스티콘이 말풍선 위를 깡충깡충 올라가요.',
              )}
            </Text>
          </View>
          <LimeToggle
            testID="settings-jumpjump-toggle"
            accessibilityLabel={t('JumpJump', '점프점프')}
            value={jumpJumpOn}
            onValueChange={setJumpJumpOn}
          />
        </View>
      </View>
    </SettingsSubpage>
  );
}

const styles = StyleSheet.create({
  // 모듈 등록 전 — 눌리지 않는다는 걸 흐리게 보여 준다.
  toggleDisabled: { opacity: 0.4 },
});
