import { useEffect } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';

import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsType } from '@/theme/design-system';

import { notificationAgeLabel, type ChatNotificationContent } from './chat-notification-model';

/**
 * 포그라운드 인앱 알림 배너(Figma 3592:39932) — 앱이 켜져 있을 때 새 메시지를 안드로이드 OS
 * 알림 대신 앱 UI(상단 토스트)로 보여준다. 1:1 은 단톡방 이름 줄이 없고, 높이는 글자 양을 따른다.
 * 본문은 2줄까지만 보이고 뒤는 … 로 줄인다. 내용 규율은 OS 알림과 동일
 * (비밀방은 content-free 문구만). 탭하면 그 방으로 이동, 4초 후 자동 사라짐.
 * OS 알림은 백그라운드(WS 생존) 전용으로 남는다.
 */

interface InAppBannerState {
  current: ChatNotificationContent | null;
  /** 배너가 뜬 순간의 시각 표시 — 떠 있는 4초 동안은 그대로다. */
  ageLabel: string;
  show(content: ChatNotificationContent): void;
  dismiss(): void;
}

export const useInAppBannerStore = create<InAppBannerState>((set) => ({
  current: null,
  ageLabel: '',
  show: (content) =>
    set({ current: content, ageLabel: notificationAgeLabel(content.sentAt, Date.now()) }),
  dismiss: () => set({ current: null }),
}));

const AUTO_DISMISS_MS = 4000;

export function InAppNotificationBanner() {
  const current = useInAppBannerStore((s) => s.current);
  const ageLabel = useInAppBannerStore((s) => s.ageLabel);
  const dismiss = useInAppBannerStore((s) => s.dismiss);
  const insets = useSafeAreaInsets();
  const openChatRoom = useOpenChatRoom();
  const t = useT();

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(dismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  if (!current) return null;

  const open = () => {
    dismiss();
    // 그 방 위의 화면(그룹 정보 · 프로필)에서 배너를 눌러도 같은 방이 또 쌓이지 않게,
    // 언제나 [목록, 방] 으로 연다 (2026-10-21 · `openChatRoom`).
    openChatRoom(
      conversationOpenRoute(
        current.conversationId,
        current.isSecret,
        current.isSecretGroup === true,
      ),
    );
  };

  return (
    <View style={[styles.overlay, { top: insets.top + 1 }]} pointerEvents="box-none">
      <Pressable
        testID="in-app-banner"
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={t('Open new message', '새 메시지 열기')}
        style={styles.card}
      >
        {current.senderAvatarUri !== undefined ? (
          <Image
            testID="in-app-banner-avatar"
            source={{ uri: current.senderAvatarUri }}
            style={styles.avatar}
          />
        ) : (
          <Image source={require('../../../assets/images/icon.png')} style={styles.icon} />
        )}
        <View style={styles.textBox}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {current.title}
            </Text>
            <Text style={styles.age} numberOfLines={1} testID="in-app-banner-age">
              {ageLabel}
            </Text>
          </View>
          {current.groupName !== undefined ? (
            <Text style={styles.group} numberOfLines={1} testID="in-app-banner-group">
              {current.groupName}
            </Text>
          ) : null}
          <Text style={styles.body} numberOfLines={2} testID="in-app-banner-body">
            {current.body}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 10,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: 360,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  icon: { width: 40, height: 40, borderRadius: 7.554 },
  avatar: { width: 40, height: 40, borderRadius: 7.554, backgroundColor: dsColor.neutral.n600 },
  textBox: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n0, flexShrink: 1 },
  age: { ...dsType.ko.labelRegular12, color: dsColor.neutral.n0 },
  group: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n0 },
  body: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n0 },
});
