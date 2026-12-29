import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';
import { SettingsRowIcon } from '@/features/settings/components/settings-subpage';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';

/**
 * 설정의 "개인정보" 구역 (2026-10-27) — 비공개 계정 스위치 + 차단한 사용자 목록 입구.
 *
 * 데이터를 묻지 않는 순수 컴포넌트다. 서버가 이 기능을 아는지(`useSocialCapability`) ·
 * 스위치 값 · 바꾸는 호출은 설정 화면이 들고 와 넘긴다 — 옛 서버면 설정 화면이 이 구역을 아예
 * 안 그린다(그 서버에서 두 행은 404 로 실패한다).
 *
 * 모양은 설정 화면의 다른 구역(라벨 + 어두운 카드)과 같다 — 같은 토큰을 쓴다.
 */
export interface PrivacySectionProps {
  /** 지금 비공개 계정인가(`GET /me` 의 `is_private`). */
  isPrivate: boolean;
  /** 바꾸는 중 — 스위치를 잠근다(값은 이미 낙관적으로 바뀌어 있다). */
  updating: boolean;
  onTogglePrivate: (next: boolean) => void;
  onOpenBlockedUsers: () => void;
  /** 연락처로 친구 자동 추가가 켜져 있나 (2026-10-30 · `contact-sync.ts`). */
  contactAutoAdd?: boolean;
  /** 켜는 중(권한 · 첫 맞추기) — 스위치를 잠근다. */
  contactAutoAddBusy?: boolean;
  /**
   * 켜 두었는데 OS 연락처 권한이 꺼져 있다 (2026-10-31) — 안내 문장 대신 "권한 꺼짐" 을 보이고, 누르면
   * `onOpenContactSettings`(설정 앱)로 간다. 예전엔 스위치만 켜진 채 아무것도 맞추지 않았다.
   */
  contactPermissionOff?: boolean;
  onOpenContactSettings?: () => void;
  /** 없으면 행을 그리지 않는다 — 서버가 연락처 자동 추가를 모른다(`/me` 의 `features`). */
  onToggleContactAutoAdd?: (next: boolean) => void;
  /** "개인정보" 라벨을 그리지 않는다 — 화면 제목이 이미 "개인정보" 일 때(설정 › 개인정보 · 2026-11-09). */
  hideLabel?: boolean;
}

export function PrivacySection(props: PrivacySectionProps) {
  const t = useT();
  return (
    <>
      {props.hideLabel === true ? null : (
        <Text style={styles.sectionLabel}>{t('Privacy', '개인정보')}</Text>
      )}
      <View style={styles.card}>
        <View style={styles.softRow}>
          <SettingsRowIcon name="lockKeyhole" />
          <View style={styles.rowBody}>
            <Text style={styles.rowText}>{t('Private Account', '비공개 계정')}</Text>
            <Text style={styles.rowSubtext}>
              {t(
                'When on, people need your approval to add you.',
                '켜면 나를 추가할 때 내 승인이 필요해요',
              )}
            </Text>
          </View>
          <Switch
            testID="settings-private-account"
            accessibilityLabel={t('Private Account', '비공개 계정')}
            value={props.isPrivate}
            disabled={props.updating}
            onValueChange={props.onTogglePrivate}
          />
        </View>
      </View>
      {props.onToggleContactAutoAdd ? (
        <View style={styles.card}>
          <View style={styles.softRow}>
            <SettingsRowIcon name="contactRound" />
            <View style={styles.rowBody}>
              <Text style={styles.rowText}>
                {t('Add Friends from Contacts', '연락처로 친구 자동 추가')}
              </Text>
              {props.contactAutoAdd === true && props.contactPermissionOff === true ? (
                <Text
                  testID="settings-contact-permission-off"
                  accessibilityRole="link"
                  onPress={props.onOpenContactSettings}
                  style={[styles.rowSubtext, styles.rowWarning]}
                >
                  {t(
                    'Contacts permission is off. Tap to open Settings.',
                    '연락처 권한 꺼짐 · 눌러서 설정에서 켜 주세요',
                  )}
                </Text>
              ) : (
                <Text style={styles.rowSubtext}>
                  {t(
                    'Adds people in your contacts who use BINU. They aren’t notified.',
                    '연락처에 있는 BINU 사용자를 친구로 추가해요. 상대에게 알림은 가지 않아요',
                  )}
                </Text>
              )}
            </View>
            <Switch
              testID="settings-contact-auto-add"
              accessibilityLabel={t('Add Friends from Contacts', '연락처로 친구 자동 추가')}
              value={props.contactAutoAdd === true}
              disabled={props.contactAutoAddBusy === true}
              onValueChange={props.onToggleContactAutoAdd}
            />
          </View>
        </View>
      ) : null}
      <Pressable
        testID="settings-blocked-users"
        accessibilityRole="button"
        onPress={props.onOpenBlockedUsers}
        style={[styles.card, styles.linkRow]}
      >
        <SettingsRowIcon name="ban" />
        <Text style={[styles.rowText, styles.rowBody]}>{t('Blocked Users', '차단한 사용자')}</Text>
        {/* `›` 는 장식이다 — 행에 이미 접근성 레이블이 있다(설정 화면의 다른 행과 같은 규율). */}
        <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
      </Pressable>
    </>
  );
}

// 설정 화면(`settings-screen.tsx`)의 같은 이름 스타일과 같은 값이다 — 구역끼리 모양이 갈리지 않게.
const styles = StyleSheet.create({
  sectionLabel: {
    fontSize: 14,
    fontFamily: fontFamily.semibold,
    marginTop: 6,
    color: redesignColors.onDarkPrimary,
  },
  card: {
    borderRadius: redesignRadius.sm,
    padding: 16,
    gap: 8,
    backgroundColor: redesignColors.surface,
  },
  softRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  linkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  // 안내 문장이 길어도 스위치를 밀어내지 않게 글자 쪽이 줄어든다.
  rowBody: { flex: 1 },
  rowText: { fontSize: 15, fontFamily: fontFamily.regular, color: redesignColors.onDarkPrimary },
  rowSubtext: {
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
    marginTop: 2,
  },
  // 권한 꺼짐 안내(2026-10-31) — 누를 수 있는 글자라 라임(설정 화면의 다른 강조와 같은 토큰).
  rowWarning: { color: redesignColors.onDarkAccent },
});
