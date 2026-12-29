import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useJoinByInvite } from '@/api/hooks/useGroups';
import { PrimaryButton } from '@/features/chats/components/primary-button';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsColor } from '@/theme/design-system';

/**
 * Invite-join screen (#17), the target of `binu://join/{token}` and the
 * GroupInfo QR flow. Shows the token and joins via `POST /conversations/join`,
 * then replaces into the group room. Ported from Kotlin `InviteJoinScreen`.
 */
export default function InviteJoinRoute() {
  const { token: rawToken } = useLocalSearchParams<{ token: string }>();
  const token = rawToken ?? '';
  const join = useJoinByInvite();
  const openChatRoom = useOpenChatRoom();
  const t = useT();

  const onJoin = () => {
    if (!token || join.isPending) return;
    join.mutate(
      { token },
      {
        // replace 대신 [목록, 방] — 링크로 앱이 켜졌을 때도 방 밑에 목록이 깔려 뒤로가기가
        // 목록으로 간다 (2026-10-21 · `openChatRoom`).
        onSuccess: (summary) => openChatRoom(conversationOpenRoute(summary.conversation_id, false)),
      },
    );
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('Group Chat Invite', '단톡방 초대')}</Text>
      </View>
      <View style={styles.body}>
        <Text style={styles.heading}>
          {t("You're invited to a group chat", '단톡방에 초대받았어요')}
        </Text>
        <Text style={styles.sub}>
          {t('Join the group chat for the token below?', '아래 토큰의 단톡방에 참여할까요?')}
        </Text>
        <View style={styles.tokenBox}>
          <Text style={styles.token} numberOfLines={1}>
            {token || t('No token', '토큰 없음')}
          </Text>
        </View>
        {join.isError ? (
          <Text style={styles.error}>
            {t(
              "Couldn't join. The invite may have expired or be invalid.",
              '참여하지 못했습니다. 초대가 만료되었거나 유효하지 않을 수 있어요.',
            )}
          </Text>
        ) : null}
        <PrimaryButton
          testID="invite-join"
          label={join.isPending ? t('Joining…', '참여 중…') : t('Join', '참여')}
          onPress={onJoin}
          disabled={!token || join.isPending}
        />
        <Text testID="invite-join-close" style={styles.close} onPress={() => router.back()}>
          {t('Close', '닫기')}
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.binuChatDarkBg },
  header: { paddingHorizontal: 20, paddingVertical: 14, alignItems: 'center' },
  headerTitle: { color: palette.binuChatDarkText, fontSize: 18, fontFamily: fontFamily.semibold },
  body: { paddingHorizontal: 24, paddingTop: 40, gap: 12 },
  heading: { color: palette.binuChatDarkText, fontSize: 22, fontFamily: fontFamily.bold },
  sub: { color: palette.binuChatDarkSubText, fontSize: 14, fontFamily: fontFamily.regular },
  tokenBox: {
    marginTop: 12,
    padding: 16,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n800,
  },
  token: { color: palette.binuLime, fontSize: 15, fontFamily: fontFamily.medium },
  error: { color: dsColor.accent.red.a500, fontSize: 13, fontFamily: fontFamily.medium },
  close: {
    color: palette.binuChatDarkSubText,
    fontSize: 15,
    fontFamily: fontFamily.medium,
    textAlign: 'center',
    paddingVertical: 12,
  },
});
