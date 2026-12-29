import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { GroupMember } from '@/api/schemas/group';
import { friendHandle, initials } from '@/features/friends/friends-model';
import { fontFamily } from '@/theme';
import { palette } from '@/theme/colors';
import { dsColor } from '@/theme/design-system';

/**
 * @mention autocomplete (#17) shown above the composer while the user types an
 * `@` token in a group room. Filters members by the active query (from
 * `extractMentionQuery`); tapping a row inserts the nickname via the parent's
 * `replaceMentionToken`. Renders nothing when there is no match.
 */
export function MentionAutocomplete({
  members,
  query,
  onPick,
}: {
  members: GroupMember[];
  query: string;
  onPick: (nickname: string) => void;
}) {
  const q = query.trim().toLowerCase();
  const matches = members
    .filter(
      (m) => !q || m.nickname.toLowerCase().includes(q) || m.username.toLowerCase().includes(q),
    )
    .slice(0, 6);
  if (matches.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {matches.map((m) => (
        <Pressable
          key={m.username}
          testID={`mention-${m.username}`}
          onPress={() => onPick(m.nickname)}
          style={styles.row}
          accessibilityRole="button"
          accessibilityLabel={`${m.nickname} 멘션`}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials(m.nickname || m.username)}</Text>
          </View>
          <Text style={styles.name} numberOfLines={1}>
            {m.nickname}
          </Text>
          {/* ⚠️ username 이 아니라 handle 이다 — 그룹 정보 화면과 같은 규칙.
              (고르면 삽입되는 것은 계속 **닉네임**이다: `onPick(m.nickname)`) */}
          <Text style={styles.handle} numberOfLines={1}>
            @{friendHandle(m)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.binuChatDarkOutline,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 10,
    backgroundColor: '#D7E7FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#000000', fontSize: 11, fontFamily: fontFamily.bold },
  name: {
    color: palette.binuChatDarkText,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
    maxWidth: 140,
  },
  handle: { color: palette.binuChatDarkSubText, fontSize: 12, flex: 1 },
});
