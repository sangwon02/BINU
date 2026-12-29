import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { hasPin } from '../secret-pin-lock';
import { dsColor } from '@/theme/design-system';

/**
 * Settings-sheet PIN entry ROW (#88). Set/clear live on the own-screen
 * `(app)/secret-pin/[conversationId]`; this is just a single additive nav row so
 * it stays out of the way of the parallel Leave/Blast section (#70). Closes the
 * sheet (a Modal) before navigating, so the pushed screen isn't hidden behind it.
 */
export function SecretPinSection({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const router = useRouter();
  const t = useT();
  const [hasSet, setHasSet] = useState<boolean | null>(null);

  // Status is re-read each time the sheet opens (this remounts), so it stays fresh
  // after the user changes the PIN on the own-screen.
  useEffect(() => {
    let active = true;
    void hasPin(roomId).then((v) => {
      if (active) setHasSet(v);
    });
    return () => {
      active = false;
    };
  }, [roomId]);

  return (
    <Pressable
      testID="pin-row"
      accessibilityRole="button"
      style={styles.row}
      onPress={() => {
        onClose();
        router.push({
          pathname: '/secret-pin/[conversationId]',
          params: { conversationId: roomId },
        });
      }}
    >
      <View style={styles.labelBox}>
        {/* 이름이 '화면잠금' → '방 비밀번호' → 'Chat Password'(2026-09-28 목업). '화면잠금' 은
            이 기능이 하는 두 가지(입장 시 비밀번호 확인 · 앱 전환기 가림) 중 뒤쪽만 가리켜서,
            진짜 잠금을 찾는 사람이 못 찾았다. */}
        <Text style={styles.label}>{t('Chat Password', '채팅 비밀번호')}</Text>
        <Text style={styles.description}>
          {t('Require a password to enter this chat', '이 채팅에 들어올 때 비밀번호를 물어요')}
        </Text>
      </View>
      {/* 확인 전(null)에는 상태를 비워 둔다 — 'Unlocked' 를 먼저 그렸다가 바꾸면 깜빡인다. */}
      {hasSet === null ? null : (
        <View style={styles.right}>
          <LucideIcon
            name={hasSet ? 'lockKeyhole' : 'lockKeyholeOpen'}
            size={18}
            color={hasSet ? LOCKED_COLOR : STATUS_COLOR}
          />
          <Text style={[styles.status, hasSet && styles.statusLocked]}>
            {hasSet ? t('Locked', '잠김') : t('Unlocked', '잠금 해제')}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** 목업 실측 #C5C6CA — 상태 글자와 자물쇠. 설명 회색(#787878)보다 한 단계 밝다. */
const STATUS_COLOR = dsColor.neutral.n300;
/** 잠겨 있으면 라임(목업) — 걸려 있다는 것을 한눈에. */
const LOCKED_COLOR = redesignColors.lime;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  // 라벨 + 설명 두 줄. 옆의 토글 줄들과 같은 리듬으로 읽히게 맞춘다.
  labelBox: { flex: 1, paddingRight: 12, gap: 2 },
  label: { color: redesignColors.onDarkPrimary, fontSize: 16, fontFamily: fontFamily.medium },
  description: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
  },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  status: { color: STATUS_COLOR, fontSize: 13, fontFamily: fontFamily.medium },
  statusLocked: { color: LOCKED_COLOR },
});
