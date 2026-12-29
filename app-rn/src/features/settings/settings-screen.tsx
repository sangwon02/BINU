import { Image } from 'expo-image';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useMe } from '@/api/hooks/useProfile';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { isSocialCapable } from '@/features/friends/use-social-capability';
import { APP_LANGUAGE_LABEL, useLanguageStore, useT } from '@/features/i18n/language-store';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import { BatteryLowBanner } from '@/features/module/components/battery-low-banner';
import { MODULE_STATUS } from '@/features/module/types';
import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';
import { unregisterPushToken } from '@/features/notifications/push-registration';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { usePolicyStore } from '@/features/policy/policy-store';
import { SignOutDialog } from '@/features/profile/components/sign-out-dialog';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { LanguageSheet } from '@/features/settings/components/language-sheet';
import { SecurityModuleSection } from '@/features/settings/components/security-module-section';
import { SettingsLinkRow, settingsStyles } from '@/features/settings/components/settings-subpage';
import { loadPcSyncActive } from '@/features/linked-devices/phone-device-outbox';
import { logoutErrorMessage, performLogout } from '@/features/settings/settings-model';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import {
  redesignColors,
  redesignLayout,
  redesignRadius,
  redesignSurfaces,
  redesignType,
} from '@/theme/redesign';

/**
 * Global settings screen — ported from the legacy GlobalSettingsScreen / GlobalSettingsViewModel.
 *
 * 2026-09 리디자인: 헤더 줄 대신 `my-profile-screen.tsx` 와 같은 틀 — 라임 Michroma 큰 제목 + 카드들 +
 * 맨 아래 "Back" 링크.
 *
 * 2026-11-09 설정 묶기 — 한 화면에 모든 스위치를 늘어놓아 난잡하던 것을, 같은 기능끼리 묶어 한 단계
 * 안으로 넣었다("차단한 사용자" 에 들어가는 것과 같은 방식 · 상단 탭은 사용자가 거절). 보안 모듈은
 * 사용자 요청으로 예전처럼 메인에 바로 펼쳐 둔다(`SecurityModuleSection` — 카드 · 연결 기록 · 모듈 등록). 나머지는 묶음 줄:
 *   개인정보(`/settings-privacy`) · 채팅(`/settings-chat`) ·
 *   알림 및 소리(`/settings-notifications`) · 라임이(`/settings-lime`) · 보안 파일(`/settings-policy`) ·
 *   앱 언어(시트)
 * 줄마다 지금 상태 · 안에 든 것을 한 줄로 보여 줘 들어가지 않아도 알 수 있게 한다.
 */
/** 설정 제목을 몇 번 누르면 마스티콘 만들기가 열리나 · 누름 사이 최대 간격. */
const MAKER_TAP_COUNT = 10;
const MAKER_TAP_GAP_MS = 2000;

export function SettingsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const t = useT();

  const username = useAuthStore((s) => s.username);
  const nickname = useAuthStore((s) => s.nickname);
  const handle = useAuthStore((s) => s.handle);

  const meQuery = useMe();

  const titleTaps = useRef({ count: 0, at: 0 });
  const onTitlePress = useCallback(() => {
    const now = Date.now();
    const taps = titleTaps.current;
    // 2초 넘게 쉬면 처음부터 센다 — 우연히 몇 번 누른 게 쌓여 열리지 않게.
    taps.count = now - taps.at > MAKER_TAP_GAP_MS ? 1 : taps.count + 1;
    taps.at = now;
    if (taps.count < MAKER_TAP_COUNT) return;
    taps.count = 0;
    router.push('/masticon-maker');
  }, [router]);
  const me = meQuery.data;
  // 서버가 비공개 계정 · 차단을 아는가(`/me` 에 `is_private`) — 개인정보 줄의 요약 문구만 가른다.
  const socialCapable = isSocialCapable(me);
  // PC 비누 — 서버에 PC 기능이 켜진 걸 확인한 계정만(지금 운영 서버에서는 안 보인다).
  const pcLinkAvailable = loadPcSyncActive(username);
  const displayName = me?.nickname || nickname || username || 'Me';
  const displayHandle = me?.handle || handle || username || '';
  const displayBio = me?.bio || '';
  const avatarUri = resolveProfileImageUri(me?.profile_image_url ?? null);

  const setEnabled = useModuleStore((s) => s.setEnabled);
  const setStatus = useModuleStore((s) => s.setStatus);
  const wipeAllRoomKeys = useModuleStore((s) => s.wipeAllRoomKeys);
  const clearMediaCache = useSecretMediaCache((s) => s.clearAll);
  // 알림 및 소리 줄의 지금 값 — 알림을 다 꺼 뒀다는 걸 들어가지 않아도 보이게.
  const allNotificationsOff = useNotificationMuteStore((s) => s.allOff);
  useEffect(() => {
    void useNotificationMuteStore.getState().hydrate();
  }, []);
  // 보안 파일 줄의 지금 값 — 들어가지 않아도 어떤 파일을 쓰는지 보이게.
  const policy = usePolicyStore((s) => s.policy);
  useEffect(() => {
    if (username) void usePolicyStore.getState().hydrate(username);
  }, [username]);

  // 표시 언어 — Michroma 제목(Settings 등)은 한글 글리프가 없어 영어로 남는다.
  const language = useLanguageStore((s) => s.language);
  const setLanguage = useLanguageStore((s) => s.setLanguage);
  const [languageSheetOpen, setLanguageSheetOpen] = useState(false);

  // 내 프로필 화면의 Sign Out 과 같은 규칙: 확인 창을 거치고, 진행 중 연타는 동기 빗장으로
  // 막고(state 는 다음 렌더부터라 같은 tick 의 두 번째 탭을 못 막는다), 실패하면 알린다.
  const [showSignOutDialog, setShowSignOutDialog] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);

  const onLogout = useCallback(async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    try {
      await performLogout({
        unregisterPush: () => unregisterPushToken(),
        resetModule: () => {
          wipeAllRoomKeys();
          setEnabled(false);
          setStatus(MODULE_STATUS.off);
        },
        clearQueries: () => queryClient.clear(),
        clearMediaCache: () => clearMediaCache(),
        // Sign out last → status becomes unauthenticated → the (app) guard
        // redirects to /welcome. Read the action lazily to avoid a stale closure.
        signOut: () => useAuthStore.getState().signOut(),
      });
    } catch (err) {
      signingOutRef.current = false;
      setSigningOut(false);
      setShowSignOutDialog(false);
      useToastStore.getState().show(logoutErrorMessage(err), {
        variant: TOAST_VARIANT.error,
        placement: TOAST_PLACEMENT.top,
      });
    }
  }, [queryClient, wipeAllRoomKeys, setEnabled, setStatus, clearMediaCache, setShowSignOutDialog]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body}>
        {/* 숨은 문 — 제목을 연달아 10번 누르면 마스티콘 만들기(박람회 콘테스트). */}
        <Text style={styles.screenTitle} onPress={onTitlePress} testID="settings-title">
          Settings
        </Text>

        {/* 모듈 배터리 경고 — 저전압인 동안에만 그려진다(아니면 null). 맨 위에 두는 이유: 배터리가
            다하면 모듈이 멈추고 비밀 대화가 통째로 잠긴다. 보안 모듈 화면을 열어야 보이는 자리면 늦다. */}
        <BatteryLowBanner style={styles.batteryBanner} />

        {/* Profile card — 본인 아바타 원칙(스펙 §4.3): 탭하면 MY_PROFILE 로. */}
        <Text style={settingsStyles.sectionLabel}>{t('Profile', '프로필')}</Text>
        <Pressable
          testID="settings-profile-card"
          accessibilityRole="button"
          onPress={() => router.push('/profile')}
          style={settingsStyles.card}
        >
          <View style={styles.profileTop}>
            <View style={styles.avatar}>
              {avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.avatarImage} contentFit="cover" />
              ) : (
                <OnboardingPixelMark width={19} height={20} color="#5A5A5A" />
              )}
            </View>
            <LucideIcon name="settings" size={20} color={redesignColors.onDarkSecondary} />
          </View>
          <Text style={styles.profileName} numberOfLines={1}>
            {displayName}
            {displayHandle ? <Text style={styles.profileHandle}> @{displayHandle}</Text> : null}
          </Text>
          <Text style={styles.profileBio} numberOfLines={1}>
            {displayBio || t('No status message', '상태 메시지 없음')}
          </Text>
        </Pressable>

        {/* 화면 캡처 스위치는 없앴다 (2026-09-04) — 캡처가 기본 허용. 다시 잠글 땐 빌드 플래그 하나:
            `EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE=1` (screen-capture-guard.ts 주석 참고). */}
        <SecurityModuleSection />

        <Text style={settingsStyles.sectionLabel}>{t('Settings', '설정')}</Text>

        {/* 개인정보 — 처리방침이 들어 있어 늘 보인다. 옛 서버면 안의 비공개 계정 · 연락처 · 차단만 빠진다. */}
        <SettingsLinkRow
          testID="settings-open-privacy"
          icon="shieldUser"
          label={t('Privacy', '개인정보')}
          value={
            socialCapable
              ? t(
                  'Private account · Contacts · Blocked users · Privacy policy',
                  '비공개 계정 · 연락처 · 차단한 사용자 · 처리방침',
                )
              : t('Privacy policy', '개인정보 처리방침')
          }
          onPress={() => router.push('/settings-privacy')}
        />
        <SettingsLinkRow
          testID="settings-open-chat"
          icon="messageCircle"
          label={t('Chat', '채팅')}
          value={t(
            'Blind theme · Hide without module · Avatar motions',
            '블라인드 테마 · 모듈 없으면 가리기 · 아바타 모션',
          )}
          onPress={() => router.push('/settings-chat')}
        />
        {pcLinkAvailable ? (
          <SettingsLinkRow
            testID="settings-open-pc-link"
            icon="qrCode"
            label={t('PC link', 'PC 연결')}
            value={t('Link a PC with a QR code · Linked PCs', 'QR로 PC 연결 · 연결된 PC')}
            onPress={() => router.push('/pc-link')}
          />
        ) : null}
        <SettingsLinkRow
          testID="settings-open-notifications"
          icon={allNotificationsOff ? 'bellOff' : 'bell'}
          label={t('Notifications & Sounds', '알림 및 소리')}
          value={
            allNotificationsOff
              ? t('Notifications off', '알림 꺼짐')
              : t('Notifications on', '알림 켜짐')
          }
          onPress={() => router.push('/settings-notifications')}
        />
        <SettingsLinkRow
          testID="settings-open-lime"
          icon="sparkles"
          label={t('Lime (AI)', '라임이 (AI)')}
          value={t('Suggestions · Reminders · AI model', '제안 · 약속 전 알림 · AI 모델')}
          onPress={() => router.push('/settings-lime')}
        />
        {/* 보안 파일 — 올린 파일이 없어도 BINU 기본 항목은 늘 켜져 있어, 그 사실을 값으로 보여 준다. */}
        <SettingsLinkRow
          testID="settings-open-policy"
          icon="shieldAlert"
          label={t('Security file', '보안 파일')}
          value={
            policy !== null
              ? t(
                  `${policy.name} · ${policy.cards.length} ${policy.cards.length === 1 ? 'item' : 'items'}`,
                  `${policy.name} · 항목 ${policy.cards.length}개`,
                )
              : t('BINU basic items only', 'BINU 기본 항목만')
          }
          onPress={() => router.push('/settings-policy')}
        />
        {/* 표시 언어 — 영어 / 한국어. 고르면 앱 전체 Pretendard 문구가 바로 바뀐다. */}
        <SettingsLinkRow
          testID="settings-language"
          icon="languages"
          label={t('App Language', '앱 언어')}
          value={APP_LANGUAGE_LABEL[language]}
          onPress={() => setLanguageSheetOpen(true)}
        />

        {/* Sign out — full-width surface card, matches my-profile-screen's ctaSurface. */}
        <Pressable
          testID="settings-logout"
          onPress={() => setShowSignOutDialog(true)}
          accessibilityRole="button"
          style={styles.signOut}
        >
          <Text style={styles.signOutText}>{t('Sign Out', '로그아웃')}</Text>
        </Pressable>

        <Pressable
          testID="settings-back"
          accessibilityRole="button"
          onPress={() => router.back()}
          style={styles.backLink}
        >
          <Text style={styles.backLinkText}>{t('Back', '뒤로가기')}</Text>
        </Pressable>
      </ScrollView>

      <SignOutDialog
        visible={showSignOutDialog}
        isPending={signingOut}
        onConfirm={() => void onLogout()}
        onDismiss={() => setShowSignOutDialog(false)}
      />

      <LanguageSheet
        visible={languageSheetOpen}
        value={language}
        onSelect={setLanguage}
        onClose={() => setLanguageSheetOpen(false)}
      />
    </SafeAreaView>
  );
}

/** Sign Out / destructive text — matches my-profile-screen's DANGER (already used on this dark bg). */
const DANGER = dsColor.accent.red.a500;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  body: { padding: redesignLayout.screenPaddingX, paddingTop: 8, paddingBottom: 28, gap: 10 },
  screenTitle: {
    ...redesignType.displayHero,
    color: redesignColors.onDarkAccent,
    marginBottom: 14,
  },
  // 배너는 제목과 'Profile' 라벨 사이에 끼므로 아래쪽에만 숨을 준다(body 의 gap 10 에 더해진다).
  batteryBanner: { marginBottom: 4 },
  profileTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignSurfaces.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: { width: 44, height: 44, borderRadius: redesignRadius.sm },
  profileName: { fontSize: 16, fontFamily: fontFamily.bold, color: redesignColors.onDarkPrimary },
  profileHandle: {
    fontSize: 14,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  profileBio: {
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  signOut: {
    marginTop: 4,
    height: redesignLayout.ctaHeight,
    borderRadius: redesignRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.surface,
  },
  signOutText: { ...redesignType.ctaLabel, color: DANGER },
  backLink: { paddingVertical: 8, alignItems: 'center' },
  backLinkText: { ...redesignType.label, color: redesignColors.onDarkPrimary },
});
