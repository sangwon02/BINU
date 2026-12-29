import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { useMe, useSetPrivacy } from '@/api/hooks/useProfile';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import {
  CONTACT_SYNC_OUTCOME,
  CONTACTS_PERMISSION,
  ensureContactsPermission,
  requestContactsPermission,
  syncContactsNow,
  useContactAutoAddStore,
} from '@/features/friends/contact-sync';
import { askToOpenContactsSettings } from '@/features/friends/use-contact-auto-add';
import {
  ACCOUNT_DELETE_FEATURE,
  isContactSyncCapable,
  isSocialCapable,
} from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';
import { PrivacySection } from '@/features/settings/components/privacy-section';
import { SettingsLinkRow, SettingsSubpage } from '@/features/settings/components/settings-subpage';

/**
 * 설정 › 개인정보 (2026-11-09 설정 묶기) — 비공개 계정 · 연락처로 친구 자동 추가 · 차단한 사용자 · 개인정보 처리방침 ·
 * 회원 탈퇴(2026-12-10 · 서버가 알 때만). "개인정보 처리방침" 은 늘 보인다. 위 세 항목은 서버가 이 기능을 알 때(`isSocialCapable`)만 그린다.
 */
export function SettingsPrivacyScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const t = useT();
  const me = useMe().data;
  const socialCapable = isSocialCapable(me);
  const setPrivacy = useSetPrivacy();
  const onTogglePrivate = useCallback(
    (next: boolean) => {
      setPrivacy.mutate(next, {
        // 스위치는 낙관적으로 이미 넘어가 있다 — 실패하면 훅이 되돌리고 여기서 알린다.
        onError: () =>
          useToastStore
            .getState()
            .show(
              t(
                "Couldn't change the setting. Please try again in a moment.",
                '설정을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요.',
              ),
              { variant: TOAST_VARIANT.error, placement: TOAST_PLACEMENT.top },
            ),
      });
    },
    [setPrivacy, t],
  );
  // 연락처로 친구 자동 추가(2026-10-30) — 켜면 연락처 권한을 받고 바로 한 번 맞춘다(`contact-sync.ts`).
  // 서버가 이 기능을 알 때만(`/me` 의 `features` · 2026-10-31) 행을 그린다 — 한쪽 추가만 아는 서버에서는
  // 권한까지 받은 뒤 404 로 끝났다.
  const contactSyncCapable = isContactSyncCapable(me);
  const contactAutoAdd = useContactAutoAddStore((s) => s.enabled === true);
  const [contactSyncing, setContactSyncing] = useState(false);
  // 켜 두었는데 OS 연락처 권한이 꺼져 있으면(나중에 설정에서 껐다 등) 행에 알린다 (2026-10-31) — 예전엔
  // 스위치가 켜진 채 아무것도 맞추지 않았다. 화면에 올 때와 앱이 앞으로 나올 때(설정 앱에서 돌아올 때)
  // 다시 본다.
  const [contactPermissionOff, setContactPermissionOff] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (!contactSyncCapable || !contactAutoAdd) {
        setContactPermissionOff(false);
        return undefined;
      }
      let alive = true;
      const check = () => {
        void ensureContactsPermission(false).then((granted) => {
          if (alive) setContactPermissionOff(!granted);
        });
      };
      check();
      const sub = AppState.addEventListener('change', (next) => {
        if (next === 'active') check();
      });
      return () => {
        alive = false;
        sub.remove();
      };
    }, [contactSyncCapable, contactAutoAdd]),
  );
  const onToggleContactAutoAdd = useCallback(
    (next: boolean) => {
      const store = useContactAutoAddStore.getState();
      if (!next) {
        store.setEnabled(false);
        return;
      }
      void (async () => {
        setContactSyncing(true);
        try {
          const permission = await requestContactsPermission();
          if (permission !== CONTACTS_PERMISSION.granted) {
            store.setEnabled(false);
            // 권한이 없으면 설정 앱으로 가는 길을 알린다 (2026-10-31) — OS 가 더는 묻지 않으면 여기서
            // 켤 수 없다. "설정 열기" 를 고르면 켜 둔다 — 권한을 켜고 돌아오면 바로 맞춘다.
            askToOpenContactsSettings({
              onOpen: () => {
                useContactAutoAddStore.getState().setEnabled(true);
                setContactPermissionOff(true);
              },
            });
            return;
          }
          store.setEnabled(true);
          setContactPermissionOff(false);
          // 앱이 앞으로 나올 때의 맞추기와 겹치면 같은 맞추기를 함께 기다린다(`syncContactsNow`).
          const result = await syncContactsNow();
          if (result === null) return;
          if (result.added > 0) {
            void queryClient.invalidateQueries({ queryKey: ['friends'] });
          }
          const failed =
            result.outcome === CONTACT_SYNC_OUTCOME.failed ||
            result.outcome === CONTACT_SYNC_OUTCOME.unsupported;
          let message: string;
          if (result.added > 0) {
            message = t(
              `Added ${result.added} ${result.added === 1 ? 'friend' : 'friends'} from your contacts.`,
              `연락처에서 친구 ${result.added}명을 추가했어요`,
            );
          } else if (failed) {
            message = t(
              "Couldn't check your contacts. We'll try again later.",
              '연락처를 확인하지 못했어요. 나중에 다시 해 볼게요',
            );
          } else if (result.outcome === CONTACT_SYNC_OUTCOME.limited) {
            message = t(
              "You've checked a lot of contacts today. We'll continue tomorrow.",
              '오늘은 연락처를 더 확인할 수 없어요. 내일 이어서 할게요',
            );
          } else {
            message = t(
              'No new friends to add from your contacts.',
              '연락처에서 새로 추가할 친구가 없어요',
            );
          }
          useToastStore.getState().show(message, {
            variant: failed && result.added === 0 ? TOAST_VARIANT.error : TOAST_VARIANT.success,
            placement: TOAST_PLACEMENT.top,
          });
        } catch {
          useToastStore
            .getState()
            .show(
              t(
                "Couldn't check your contacts. We'll try again later.",
                '연락처를 확인하지 못했어요. 나중에 다시 해 볼게요',
              ),
              { variant: TOAST_VARIANT.error, placement: TOAST_PLACEMENT.top },
            );
        } finally {
          setContactSyncing(false);
        }
      })();
    },
    [queryClient, t],
  );

  return (
    <SettingsSubpage title={t('Privacy', '개인정보')} testID="settings-privacy-screen">
      {/* 비공개 계정 · 연락처 · 차단 — 서버가 아는 경우(`/me` 에 `is_private`)에만. 옛 서버에서는 404 로
          실패한다. 처리방침 줄은 서버와 상관없이 늘 보인다. */}
      {socialCapable ? (
        <PrivacySection
          hideLabel
          isPrivate={me?.is_private === true}
          updating={setPrivacy.isPending}
          onTogglePrivate={onTogglePrivate}
          onOpenBlockedUsers={() => router.push('/blocked-users')}
          contactAutoAdd={contactAutoAdd}
          contactAutoAddBusy={contactSyncing}
          contactPermissionOff={contactPermissionOff}
          onOpenContactSettings={() => void Linking.openSettings()}
          onToggleContactAutoAdd={contactSyncCapable ? onToggleContactAutoAdd : undefined}
        />
      ) : null}
      {/* 개인정보 처리방침 (2026-11-09) — 가입 흐름에서 빼고 여기서만 본다(사용자 결정). */}
      <SettingsLinkRow
        testID="settings-privacy-policy"
        icon="scrollText"
        label={t('Privacy Policy', '개인정보 처리방침')}
        onPress={() => router.push('/privacy-policy')}
      />
      {me?.features?.includes(ACCOUNT_DELETE_FEATURE) === true ? (
        <SettingsLinkRow
          testID="settings-delete-account"
          icon="userRoundX"
          label={t('Delete Account', '회원 탈퇴')}
          onPress={() => router.push('/delete-account')}
        />
      ) : null}
    </SettingsSubpage>
  );
}
