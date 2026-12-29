import { useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton, DsSheetFooter } from '@/components/ds';

import { useFriends } from '@/api/hooks/useFriends';
import type { FriendSummary } from '@/api/schemas/friends';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { displayName } from '@/features/friends/friends-model';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsSheet } from '@/theme/design-system';

/**
 * 친구 목록에서 한 명을 고르는 시트 — 첨부 → "친구 공유" (#17) 가 `[[BINU_FRIEND]]` 카드 메시지를 보낸다.
 * 그룹 초대는 여러 명을 골라 확정하는 `Invite Members` 화면을 쓴다.
 *
 * ⚠️ 회귀 (2026-08-18): 제목이 `친구 공유` 로 **하드코딩**돼 있었다. 초대 버튼이
 * 이 시트를 재사용하는데, 누르면 "친구 공유" 라고 적힌 창이 떠서 사용자는 초대
 * 기능이 없다고 판단했다 — 제보: "초대는 아니야". 기능은 처음부터 붙어 있었고
 * **화면이 자기가 무엇인지 잘못 말하고 있었다.**
 *
 * 그래서 문구는 호출부가 정한다. 기본값은 공유 쪽이라 기존 호출부는 그대로다.
 */
export function FriendCardModal({
  visible,
  onClose,
  onPick,
  title,
  subtitle,
  /** 행 testID 접두사. 초대 쪽은 `invite-friend-…` 로 갈라 테스트가 섞이지 않게 한다. */
  testIDPrefix = 'share-friend',
  excludeUsernames,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (friend: FriendSummary) => void;
  title?: string;
  subtitle?: string;
  testIDPrefix?: string;
  /**
   * 목록에서 뺄 사람들. 초대에서 **이미 방에 있는 멤버**를 지우는 데 쓴다 —
   * 골라 봐야 서버가 "이미 멤버" 로 건너뛰므로, 고를 수 있게 두면 아무 일도 안
   * 일어나는 선택지를 보여 주는 셈이다.
   */
  excludeUsernames?: readonly string[];
}) {
  const t = useT();
  const friends = useFriends();
  const pool = friends.data;
  const rows = useMemo(() => {
    const all = pool ?? [];
    if (excludeUsernames === undefined || excludeUsernames.length === 0) return all;
    // 대소문자는 서버 매칭 규칙과 같은 축으로 맞춘다.
    const skip = new Set(excludeUsernames.map((u) => u.toLowerCase()));
    return all.filter((f) => !skip.has(f.username.toLowerCase()));
  }, [pool, excludeUsernames]);
  return (
    // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임).
    <BottomSheetModal visible={visible} onClose={onClose} sheetWrapStyle={styles.sheetWrap}>
      {({ close, pan }) => (
        <View style={styles.sheet}>
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <View style={styles.contents}>
            <Text style={styles.title}>{title ?? t('Share Friend', '친구 공유')}</Text>
            {subtitle !== undefined && subtitle.length > 0 ? (
              <Text style={styles.subtitle}>{subtitle}</Text>
            ) : null}
            <FlatList
              data={rows}
              keyExtractor={(f) => f.user_id}
              style={styles.list}
              ListEmptyComponent={
                <Text style={styles.empty}>
                  {(pool ?? []).length > 0
                    ? t(
                        'No friends to invite. (They are all here already)',
                        '초대할 수 있는 친구가 없어요. (이미 다 들어와 있어요)',
                      )
                    : t('No friends yet.', '친구가 없어요.')}
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  testID={`${testIDPrefix}-${item.username}`}
                  onPress={() => onPick(item)}
                  style={styles.row}
                  accessibilityRole="button"
                >
                  {/* 친구 목록과 같은 아바타 — 프사가 없으면 기본 프로필(픽셀 B). */}
                  <PixelAvatar
                    imageUri={resolveProfileImageUri(item.profile_image_url)}
                    online={item.is_online}
                    size={44}
                    showBadge={false}
                  />
                  <Text style={styles.name} numberOfLines={1}>
                    {displayName(item)}
                  </Text>
                </Pressable>
              )}
            />
          </View>
          <DsSheetFooter>
            <DsSheetButton label={t('Cancel', '취소')} onPress={() => close()} />
          </DsSheetFooter>
        </View>
      )}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  // 높이 제한은 래퍼가(퍼센트는 래퍼에 있어야 풀린다 — `BottomSheetModal` 주석).
  sheetWrap: { maxHeight: '70%' },
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975) — 아래 버튼 줄 · 홈 바는 `DsSheetFooter`.
  sheet: {
    flexShrink: 1,
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
  },
  // 목록만 줄어들게 — 손잡이 · 버튼 줄은 그대로 둔다.
  contents: { flexShrink: 1, paddingHorizontal: 16 },
  // 다른 시트와 같은 그랩바 — 아래로 끌면 닫힌다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  subtitle: {
    color: palette.binuChatDarkSubText,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    marginTop: 4,
  },
  title: {
    color: palette.binuChatDarkText,
    fontSize: 17,
    fontFamily: fontFamily.semibold,
    textAlign: 'center',
    marginBottom: 8,
  },
  list: { flexGrow: 0 },
  empty: { color: palette.binuChatDarkSubText, textAlign: 'center', paddingVertical: 32 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  name: { flex: 1, color: palette.binuChatDarkText, fontSize: 16, fontFamily: fontFamily.semibold },
});
