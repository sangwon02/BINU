import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useT } from '@/features/i18n/language-store';
import { SettingsSubpage } from '@/features/settings/components/settings-subpage';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors, redesignLayout, redesignType } from '@/theme/redesign';

/**
 * 설정 › 개인정보 › 회원 탈퇴 (2026-12-10) — 무엇이 지워지는지 알리고, 확인 창을 거쳐 `DELETE /me`.
 *
 * 서버가 지웠다고 답한 뒤에만 이 기기를 지운다 — 실패했는데 대화부터 지우면 되돌릴 수 없다. 응답을
 * 잃어버려도 괜찮다: 다음 요청이 `/me` 404 를 받아 "계정 없음" 처리(`auth.ts`)가 같은 정리를 한다.
 */
export function DeleteAccountScreen() {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  const onDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await apiClient.request(endpoints.me, { method: 'DELETE' });
    } catch {
      deletingRef.current = false;
      setDeleting(false);
      setAsking(false);
      // 응답을 잃은 뒤 다시 눌러 404 를 받은 경우 — 이미 "계정 없음" 안내와 정리가 시작됐다.
      if (useAuthStore.getState().signingOut) return;
      useToastStore
        .getState()
        .show(
          t(
            "Couldn't delete your account. Please try again in a moment.",
            '탈퇴하지 못했어요. 잠시 후 다시 시도해 주세요.',
          ),
          { variant: TOAST_VARIANT.error, placement: TOAST_PLACEMENT.top },
        );
      return;
    }
    await useAuthStore.getState().signOut(null, { wipeLocalData: true });
    useToastStore
      .getState()
      .show(t('Your account has been deleted.', '탈퇴했어요. 그동안 이용해 주셔서 고마워요.'), {
        variant: TOAST_VARIANT.success,
        placement: TOAST_PLACEMENT.top,
      });
  };

  return (
    <SettingsSubpage
      title={t('Delete Account', '회원 탈퇴')}
      testID="delete-account-screen"
      overlay={
        <ConfirmDialog
          visible={asking}
          title="Delete Account"
          body={t(
            "Delete your account now?\nThis can't be undone.",
            '지금 탈퇴할까요?\n탈퇴하면 되돌릴 수 없어요.',
          )}
          confirmLabel={t('Delete', '탈퇴')}
          pendingLabel={t('Deleting…', '탈퇴하는 중…')}
          isPending={deleting}
          testIDPrefix="delete-account"
          onConfirm={() => void onDelete()}
          onDismiss={() => setAsking(false)}
        />
      }
    >
      <View style={styles.list}>
        {[
          t(
            'Your profile, friends, linked PC and security module registration are deleted from the server.',
            '프로필, 친구, PC 연결, 보안 모듈 등록 정보가 서버에서 지워져요.',
          ),
          t(
            'All chats and photos on this phone are deleted.',
            '이 휴대폰에 있는 대화와 사진이 모두 지워져요.',
          ),
          t('You leave every group chat.', '들어가 있는 단톡방에서 모두 나가요.'),
          t(
            'People you messaged can still see what you sent.',
            '이미 보낸 메시지와 사진은 상대방에게 남아요.',
          ),
          t(
            "You can sign up again with the same number, but your chats and friends won't come back.",
            '같은 번호로 다시 가입할 수 있지만, 대화와 친구는 돌아오지 않아요.',
          ),
        ].map((line) => (
          <Text key={line} style={styles.text}>
            · {line}
          </Text>
        ))}
      </View>
      <Pressable
        testID="delete-account-open"
        accessibilityRole="button"
        onPress={() => setAsking(true)}
        style={styles.cta}
      >
        <Text style={styles.ctaText}>{t('Delete Account', '회원 탈퇴')}</Text>
      </Pressable>
    </SettingsSubpage>
  );
}

const styles = StyleSheet.create({
  list: { gap: 12, marginTop: 6, marginBottom: 20 },
  text: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    lineHeight: 23,
    fontFamily: fontFamily.regular,
  },
  cta: {
    height: redesignLayout.ctaHeight,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.surface,
  },
  ctaText: { ...redesignType.ctaLabel, color: dsColor.accent.red.a500 },
});
